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
        track: Option<Track>,
    },
    Keyframe {
        generation: u64,
        track: Option<Track>,
    },
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Track {
    Camera,
    Screen,
}

impl Track {
    const ALL: [Self; 2] = [Self::Camera, Self::Screen];

    fn from_kind(kind: u8) -> Option<Self> {
        match kind {
            1 => Some(Self::Camera),
            2 => Some(Self::Screen),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Camera => "camera",
            Self::Screen => "screen",
        }
    }
}

#[derive(Default)]
struct Slot {
    local: Option<(u64, u64)>,
    remote: Option<Metadata>,
    repair: bool,
}

impl Slot {
    fn reconcile(&mut self, track: Track, generation: u64, state: &mut Value) {
        if state["local"] != track.label()
            || self
                .local
                .is_some_and(|(g, e)| g != generation || state["epoch"] != e)
        {
            self.local = None;
            self.repair = false;
        }
        if self.repair {
            state["keyframe"] = json!(true);
        }
        if let Some(m) = self.remote.filter(|m| {
            m.generation == generation
                && state["remoteEpoch"] == m.epoch
                && state["remote"] == track.label()
        }) {
            state["remoteWidth"] = json!(m.width);
            state["remoteHeight"] = json!(m.height);
        } else {
            self.remote = None;
        }
    }
}

#[derive(Default)]
struct Lease {
    poll: Option<(u64, Instant)>,
    dual: bool,
    slots: [Slot; 2],
}

impl Lease {
    fn fresh(&self, generation: u64) -> bool {
        self.poll
            .is_some_and(|(g, t)| g == generation && t.elapsed() < LEASE)
    }

    fn permits(&self, m: &Metadata) -> bool {
        Track::from_kind(m.kind)
            .is_some_and(|track| self.slots[track as usize].local == Some((m.generation, m.epoch)))
            && self.fresh(m.generation)
    }

    fn stop(&mut self, handle: u64, track: Option<Track>) -> Option<u64> {
        let mut generation = None;
        for id in Track::ALL {
            if track.is_some_and(|selected| selected != id) {
                continue;
            }
            let slot = &mut self.slots[id as usize];
            if let Some((g, _)) = slot.local.take() {
                generation = Some(g);
            }
            slot.repair = false;
        }
        source(handle, generation?, "off", track)
    }

    fn status(&mut self, handle: u64, at: Instant) -> Option<Value> {
        let mut state = video(handle, json!({"op":"status"}), None)?;
        let generation = state["generation"].as_u64()?;
        if state["ready"] != true || generation == 0 || at.elapsed() >= LEASE {
            self.stop(handle, None);
            *self = Self::default();
            return Some(json!({"generation":0,"ready":false,"local":"off","remote":"off"}));
        }
        let dual = state["dual"] == true;
        for track in Track::ALL {
            let slot = &mut self.slots[track as usize];
            if dual {
                let mut detail = video(handle, json!({"op":"status"}), Some(track))?;
                if detail["ready"] != true
                    || detail["generation"] != generation
                    || detail["dual"] != true
                {
                    return None;
                }
                slot.reconcile(track, generation, &mut detail);
                state["tracks"][track.label()] = detail;
            } else {
                slot.reconcile(track, generation, &mut state);
            }
        }
        if dual {
            // The aggregate poll and each track poll are separate calls.
            // Publish one consistent view using the two scoped snapshots.
            for side in ["local", "remote"] {
                let camera = state["tracks"]["camera"][side] == "camera";
                let screen = state["tracks"]["screen"][side] == "screen";
                let preferred = if screen {
                    "screen"
                } else if camera {
                    "camera"
                } else {
                    "off"
                };
                state[side] = json!(preferred);
                state[format!("{side}Camera")] = json!(camera);
                if preferred == "off" {
                    continue;
                }
                let keys = if side == "remote" {
                    &["remoteEpoch", "remoteWidth", "remoteHeight"][..]
                } else {
                    &["epoch", "keyframe"][..]
                };
                for key in keys {
                    if let Some(value) = state["tracks"][preferred].get(*key) {
                        state[*key] = value.clone();
                    }
                }
            }
        }
        self.poll = Some((generation, at));
        self.dual = dual;
        Some(state)
    }

    fn command(&mut self, handle: u64, command: Command, at: Instant) -> Option<Value> {
        match command {
            Command::Status {} => self.status(handle, at),
            Command::Source {
                generation,
                source: label,
                expected,
                track,
            } => {
                if track.is_some() && !self.dual {
                    return None;
                }
                // A revoke is unconditional, including after a route change.
                if label == "off" {
                    let epoch = self.stop(handle, track);
                    return Some(json!({"ok":true,"epoch":epoch}));
                }
                let id = Track::ALL.into_iter().find(|id| label == id.label())?;
                if !self.fresh(generation)
                    || at.elapsed() >= LEASE
                    || track.is_some_and(|t| t != id)
                    || self.slots[id as usize].local.is_some()
                    || (!self.dual && self.slots.iter().any(|slot| slot.local.is_some()))
                {
                    return None;
                }
                let scope = self.dual.then_some(id);
                if let Some(expected) = expected {
                    // An unscoped legacy handoff compares the preceding stop
                    // epoch, which can belong to the other source.
                    let state = video(handle, json!({"op":"status"}), track)?;
                    if state["epoch"] != expected {
                        return None;
                    }
                }
                let epoch = source(handle, generation, &label, scope)?;
                let slot = &mut self.slots[id as usize];
                slot.local = Some((generation, epoch));
                slot.repair = true;
                Some(json!({"ok":true,"epoch":epoch}))
            }
            Command::Keyframe { generation, track }
                if self.fresh(generation) && (self.dual || track.is_none()) =>
            {
                video(
                    handle,
                    json!({"op":"keyframe","generation":generation}),
                    track,
                )?;
                Some(json!({"ok":true}))
            }
            _ => None,
        }
    }
}

fn video(handle: u64, mut command: Value, track: Option<Track>) -> Option<Value> {
    if let Some(track) = track {
        command["track"] = json!(track.label());
    }
    serde_json::from_str(&engine::video(handle, &command.to_string())?).ok()
}

fn source(handle: u64, generation: u64, label: &str, track: Option<Track>) -> Option<u64> {
    let cmd = json!({"op":"source","generation":generation,"source":label});
    video(handle, cmd, track)?["epoch"].as_u64()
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
        if lease.poll.is_some_and(|(_, at)| at.elapsed() >= LEASE) {
            lease.poll = None;
            lease.stop(handle, None);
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
                let slot = &mut lease.slots[Track::from_kind(meta.kind)? as usize];
                // Dropping a stale delta invalidates the encoder reference
                // chain. Ask for an independent picture before resuming.
                slot.repair = at.elapsed() >= Duration::from_millis(100)
                    || (slot.repair && meta.keyframe == 0)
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
                let track = Track::from_kind(meta.kind).filter(|_| lease.dual);
                let _ = lease.command(
                    handle,
                    Command::Keyframe { generation, track },
                    Instant::now(),
                );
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
            lease.slots[Track::from_kind(meta.kind)? as usize].remote = Some(meta);
        }
    }
    lease.stop(handle, None);
    detach
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacing_or_withdrawing_one_epoch_keeps_the_other_live() {
        let mut lease = Lease {
            poll: Some((7, Instant::now())),
            dual: true,
            ..Lease::default()
        };
        let camera = Metadata {
            generation: 7,
            epoch: 4,
            kind: 1,
            ..Metadata::default()
        };
        let screen = Metadata { kind: 2, ..camera };
        for slot in &mut lease.slots {
            slot.local = Some((7, 4));
        }
        assert!(lease.permits(&camera));
        assert!(lease.permits(&screen));
        let mut state = json!({"local":"screen","epoch":5,"remote":"off"});
        lease.slots[Track::Screen as usize].reconcile(Track::Screen, 7, &mut state);
        assert!(lease.permits(&camera));
        assert!(!lease.permits(&screen));
        assert!(!lease.permits(&Metadata { epoch: 5, ..screen }));
        lease.stop(0, Some(Track::Screen));
        assert!(lease.permits(&camera));
        lease.stop(0, None);
        assert!(!lease.permits(&camera));
    }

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
            ..Lease::default()
        };
        lease.slots[Track::Screen as usize].local = Some((7, 11));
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
