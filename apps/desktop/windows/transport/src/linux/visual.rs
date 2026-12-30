//! The isolated capture view and sandboxed display view never share a
//! renderer. The broker supplies a pair of inherited, one-way sockets.
//! No pictures, identifiers or paths are accepted via the chat renderer.
use super::{Replies, engine};
use engine::Metadata;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    os::{fd::FromRawFd, unix::net::UnixStream},
    sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError, sync_channel},
    thread,
    time::{Duration, Instant},
};

// The decoder boundary is identical to Windows: in-band SPS/PPS, bounded
// progressive Constrained Baseline, dimensions must match the envelope.
#[path = "../visual/annex_b.rs"]
mod annex_b;
use annex_b::{MAX_UNIT, Size};

const HEADER: usize = 34;
const LEASE: Duration = Duration::from_secs(3);
const TICK: Duration = Duration::from_millis(7);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Media {
    linux: bool,
}

pub(super) struct Owner {
    outgoing: UnixStream,
    incoming: UnixStream,
}

fn channel(fd: i32) -> Option<UnixStream> {
    unsafe extern "C" {
        fn pepper_media_socket(fd: i32) -> i32;
    }
    // The C helper returns a newly owned close-on-exec duplicate of
    // a connected, unnamed Unix socket, or -1 on invalid descriptors.
    let copy = unsafe { pepper_media_socket(fd) };
    (copy >= 0).then(|| unsafe { UnixStream::from_raw_fd(copy) })
}

impl Media {
    pub(super) fn enable(self, handle: u64) -> Option<Owner> {
        let owner = self.owner()?;
        engine::video(handle, r#"{"op":"enable"}"#)?;
        Some(owner)
    }

    fn owner(self) -> Option<Owner> {
        if !self.linux {
            return None;
        }
        let outgoing = channel(3)?;
        let incoming = channel(4)?;
        outgoing.set_nonblocking(false).ok()?;
        incoming.set_nonblocking(false).ok()?;
        incoming
            .set_write_timeout(Some(Duration::from_millis(50)))
            .ok()?;
        Some(Owner { outgoing, incoming })
    }
}

// 32 bit byte count, 3x u64, 2x u16, 2x u8; little endian. The byte count
// excludes this header. Never reinterpret a peer-contributed struct.
fn header(m: &Metadata, len: usize) -> [u8; HEADER] {
    let mut b = [0; HEADER];
    b[..4].copy_from_slice(&(len as u32).to_le_bytes());
    b[4..12].copy_from_slice(&m.generation.to_le_bytes());
    b[12..20].copy_from_slice(&m.epoch.to_le_bytes());
    b[20..28].copy_from_slice(&m.timestamp_us.to_le_bytes());
    b[28..30].copy_from_slice(&m.width.to_le_bytes());
    b[30..32].copy_from_slice(&m.height.to_le_bytes());
    b[32] = m.kind;
    b[33] = m.keyframe;
    b
}

fn size(m: &Metadata) -> Option<Size> {
    let size = Size {
        width: m.width.into(),
        height: m.height.into(),
    };
    (matches!(m.kind, 1 | 2) && m.keyframe <= 1 && m.timestamp_us < 1 << 53 && size.valid())
        .then_some(size)
}

fn read(input: &mut impl Read) -> Option<(Metadata, Vec<u8>)> {
    let mut b = [0; HEADER];
    input.read_exact(&mut b).ok()?;
    let n = u32::from_le_bytes(b[..4].try_into().ok()?) as usize;
    if !(1..=MAX_UNIT).contains(&n) {
        return None;
    }
    let m = Metadata {
        generation: u64::from_le_bytes(b[4..12].try_into().ok()?),
        epoch: u64::from_le_bytes(b[12..20].try_into().ok()?),
        timestamp_us: u64::from_le_bytes(b[20..28].try_into().ok()?),
        width: u16::from_le_bytes(b[28..30].try_into().ok()?),
        height: u16::from_le_bytes(b[30..32].try_into().ok()?),
        kind: b[32],
        keyframe: b[33],
    };
    let mut bytes = vec![0; n];
    input.read_exact(&mut bytes).ok()?;
    let (bytes, key) = annex_b::encoded(bytes, size(&m)?, &[])?;
    (m.keyframe == u8::from(key)).then_some((m, bytes))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Upgrade {
        media: Media,
    },
    Detach {},
    Status {},
    Source {
        generation: u64,
        source: String,
        expected: Option<u64>,
    },
    Keyframe {
        generation: u64,
    },
}

#[derive(Default)]
struct Lease {
    poll: Option<(u64, Instant)>,
    local: Option<(u64, u64, u8)>,
    remote: Option<Metadata>,
    repair: bool,
}

impl Lease {
    fn fresh(&self, generation: u64) -> bool {
        self.poll
            .is_some_and(|(g, t)| g == generation && t.elapsed() < LEASE)
    }

    fn permits(&self, m: &Metadata) -> bool {
        self.local == Some((m.generation, m.epoch, m.kind)) && self.fresh(m.generation)
    }

    fn stop(&mut self, handle: u64) -> Option<u64> {
        let (generation, _, _) = self.local.take()?;
        self.repair = false;
        source(handle, generation, "off")
    }

    fn command(&mut self, handle: u64, command: Command, at: Instant) -> Option<Value> {
        match command {
            Command::Status {} => {
                let mut state: Value =
                    serde_json::from_str(&engine::video(handle, r#"{"op":"status"}"#)?).ok()?;
                let generation = state["generation"].as_u64()?;
                if state["ready"] != true || generation == 0 || at.elapsed() >= LEASE {
                    self.poll = None;
                    self.stop(handle);
                    self.remote = None;
                    return Some(
                        json!({"generation":0,"ready":false,"local":"off","remote":"off"}),
                    );
                }
                self.poll = Some((generation, at));
                if self
                    .local
                    .is_some_and(|(g, e, _)| g != generation || state["epoch"] != e)
                {
                    self.local = None;
                }
                if self.local.is_some() && self.repair {
                    state["keyframe"] = json!(true);
                }
                if let Some(m) = self.remote.filter(|m| {
                    m.generation == generation
                        && state["remoteEpoch"] == m.epoch
                        && state["remote"] != "off"
                }) {
                    state["remoteWidth"] = json!(m.width);
                    state["remoteHeight"] = json!(m.height);
                }
                Some(state)
            }
            Command::Source {
                generation,
                source: label,
                expected,
            } => {
                // A revoke is unconditional, including after a route change.
                if label == "off" {
                    let epoch = self.stop(handle);
                    return Some(json!({"ok":true,"epoch":epoch}));
                }
                let kind = match label.as_str() {
                    "camera" => 1,
                    "screen" => 2,
                    _ => return None,
                };
                if !self.fresh(generation) || self.local.is_some() || at.elapsed() >= LEASE {
                    return None;
                }
                if let Some(expected) = expected {
                    let state: Value =
                        serde_json::from_str(&engine::video(handle, r#"{"op":"status"}"#)?).ok()?;
                    if state["epoch"] != expected {
                        return None;
                    }
                }
                let epoch = source(handle, generation, &label)?;
                self.local = Some((generation, epoch, kind));
                self.repair = true;
                Some(json!({"ok":true,"epoch":epoch}))
            }
            Command::Keyframe { generation } if self.fresh(generation) => {
                engine::video(
                    handle,
                    &json!({"op":"keyframe","generation":generation}).to_string(),
                )?;
                Some(json!({"ok":true}))
            }
            _ => None,
        }
    }
}

fn source(handle: u64, generation: u64, label: &str) -> Option<u64> {
    let cmd = json!({"op":"source","generation":generation,"source":label});
    let response = engine::video(handle, &cmd.to_string())?;
    serde_json::from_str::<Value>(&response).ok()?["epoch"].as_u64()
}

type Commands = Receiver<(u32, String, Instant)>;

fn reply(replies: &Replies, sequence: u32, value: Value) -> Option<()> {
    replies.send(json!({"sequence":sequence,"result":value.to_string()}))
}

// An outgoing voice call has no media grant yet. Do not touch either
// inherited socket or bind a visual track before the main process upgrades.
fn await_upgrade(handle: u64, commands: &Commands, replies: &Replies) -> Option<Owner> {
    for (sequence, json, at) in commands {
        if at.elapsed() < LEASE
            && let Ok(Command::Upgrade { media }) = serde_json::from_str(&json)
            && let Some(owner) = media.owner()
            && let Some(result) = engine::video(handle, r#"{"op":"upgrade"}"#)
            && serde_json::from_str::<Value>(&result).is_ok_and(|v| v["ok"] == true)
        {
            if reply(replies, sequence, json!({"ok":true})).is_none() {
                let _ = engine::video(handle, r#"{"op":"detach"}"#);
                return None;
            }
            return Some(owner);
        }
        reply(replies, sequence, json!({"ok":false}))?;
    }
    None
}

pub(super) fn run(handle: u64, owner: Option<Owner>, commands: Commands, replies: Replies) {
    let late = owner.is_none();
    if let Some(owner) = owner.or_else(|| await_upgrade(handle, &commands, &replies)) {
        let detach = serve(handle, owner, late, &commands, &replies);
        if late {
            let _ = engine::video(handle, r#"{"op":"detach"}"#);
        }
        if let Some(sequence) = detach {
            let _ = reply(&replies, sequence, json!({"ok":true}));
        }
    }
    // A lost media socket or delayed control after detach must never
    // disconnect the control channel and tear down the voice session.
    for (sequence, _, _) in commands {
        let _ = reply(&replies, sequence, json!({"ok":false}));
    }
}

fn serve(
    handle: u64,
    mut owner: Owner,
    late: bool,
    commands: &Commands,
    replies: &Replies,
) -> Option<u32> {
    let mut detach = None;
    // Never let a stalled encoder delay a stop request or the audio thread.
    // A single waiting picture provides backpressure on the capture socket.
    let (tx, rx) = sync_channel(1);
    thread::spawn(move || {
        while let Some((meta, bytes)) = read(&mut owner.outgoing) {
            if tx.send((meta, bytes, Instant::now())).is_err() {
                break;
            }
        }
    });
    let mut lease = Lease::default();
    loop {
        if lease.local.is_some_and(|(g, _, _)| !lease.fresh(g)) {
            lease.stop(handle);
        }
        match commands.recv_timeout(TICK) {
            Ok((sequence, json, at)) => {
                let command = serde_json::from_str(&json).ok();
                if late && matches!(command, Some(Command::Detach {})) {
                    detach = Some(sequence);
                    break;
                }
                let result = command
                    .and_then(|command| lease.command(handle, command, at))
                    .unwrap_or_else(|| json!({"ok":false}));
                if reply(replies, sequence, result).is_none() {
                    break;
                }
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        match rx.try_recv() {
            Ok((meta, bytes, at)) if lease.permits(&meta) => {
                // Dropping a stale delta invalidates the encoder reference
                // chain. Ask for an independent picture before resuming.
                lease.repair = at.elapsed() >= Duration::from_millis(100)
                    || (lease.repair && meta.keyframe == 0)
                    || !engine::video_send(handle, meta, &bytes);
            }
            Err(TryRecvError::Disconnected) => break,
            _ => {}
        }
        if let Some((generation, _)) = lease.poll
            && lease.fresh(generation)
            && let Some((meta, bytes)) = engine::video_read(handle)
        {
            if meta.generation != generation
                || !size(&meta)
                    .is_some_and(|size| annex_b::validate(&bytes, size, meta.keyframe == 1))
            {
                let _ = lease.command(handle, Command::Keyframe { generation }, Instant::now());
                continue;
            }
            if owner
                .incoming
                .write_all(&header(&meta, bytes.len()))
                .is_err()
                || owner.incoming.write_all(&bytes).is_err()
            {
                break;
            }
            lease.remote = Some(meta);
        }
    }
    lease.stop(handle);
    detach
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn framed_capture_rejects_truncation_overflow_geometry_and_stale_permissions() {
        let meta = Metadata {
            generation: 7,
            epoch: 11,
            timestamp_us: 101,
            width: 160,
            height: 90,
            kind: 2,
            keyframe: 1,
        };
        let packet = [header(&meta, annex_b::RED.len()).as_slice(), annex_b::RED].concat();
        let (m, data) = read(&mut packet.as_slice()).unwrap();
        assert_eq!(data, annex_b::RED);
        assert_eq!(m.timestamp_us, 101);
        let mut lease = Lease {
            poll: Some((7, Instant::now())),
            local: Some((7, 11, 2)),
            ..Lease::default()
        };
        assert!(lease.permits(&m));
        assert!(!lease.permits(&Metadata { epoch: 10, ..m }));
        assert!(!lease.permits(&Metadata { generation: 6, ..m }));
        assert!(!lease.permits(&Metadata { kind: 1, ..m }));
        lease.poll = Some((7, Instant::now() - LEASE));
        assert!(!lease.permits(&m));
        assert!(read(&mut &packet[..packet.len() - 1]).is_none());
        let mut bad = packet.clone();
        bad[..4].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(read(&mut bad.as_slice()).is_none());
        bad = packet;
        bad[30] = 96;
        assert!(read(&mut bad.as_slice()).is_none());
    }
}
