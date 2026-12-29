//! Authenticated home-to-home signaling only. A call has one local participant
//! per home. Neither side can choose the other home's device or its identity.
use super::*;
use crate::federation::{CapabilityProbe, connect_peer};
use iroh::endpoint::Connection;
use serde::Serialize;
use tokio::{
    sync::watch,
    time::{sleep, timeout},
};

pub(crate) const PROTOCOL: &[u8] = b"pepper/calls/1";
pub(crate) const MEDIA_PROTOCOL: &[u8] = b"pepper/calls/2";
const DEADLINE: Duration = Duration::from_secs(3);
const MAX_FRAME: usize = 100 * 1024; // 16 KiB of UTF-8 after worst-case JSON escaping
const LEASE: i64 = 35_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Frame {
    Probe,
    Ring {
        id: Uuid,
        started: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<Mode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media: Option<media::Track>,
    },
    Connected {
        id: Uuid,
        signal: Option<(i64, String)>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media: Option<media::Track>,
    },
    Finished {
        id: Uuid,
        outcome: String,
    },
}

async fn exchange(
    route: &CapabilityProbe,
    peer: EndpointId,
    frame: &Frame,
    extended: bool,
) -> Result<(bool, u8)> {
    // A probe may negotiate either version in one handshake. Every subsequent
    // exchange pins the version chosen for that call, including finalization.
    let protocols: &[&[u8]] = if matches!(frame, Frame::Probe) {
        &[MEDIA_PROTOCOL, PROTOCOL]
    } else if extended {
        &[MEDIA_PROTOCOL]
    } else {
        &[PROTOCOL]
    };
    let connection = connect_peer(&route.0, route.1.address(peer), protocols).await?;
    let extended = connection.alpn() == MEDIA_PROTOCOL;
    ensure!(connection.remote_id() == peer);
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&serde_json::to_vec(frame)?).await?;
    send.finish()?;
    let reply = recv.read_to_end(1).await?;
    connection.close(0u32.into(), b"done");
    match reply.as_slice() {
        [code @ 0..=1] => Ok((extended, *code)),
        [code @ 2..=31] if extended && matches!(frame, Frame::Probe) => Ok((true, *code)),
        _ => anyhow::bail!("invalid call response"),
    }
}

pub(super) struct Capability {
    expires: i64,
    ready: bool,
    pub(super) extended: bool,
    video_until: i64,
}
impl Capability {
    pub(super) fn ready(&self, time: i64, mode: Mode) -> bool {
        self.ready
            && self.expires > time
            && (mode == Mode::Voice || (self.extended && self.video_until > time))
    }
}

pub(super) async fn probe(home: &Shared, token: &str, peer: EndpointId) -> Result<()> {
    let Some(route) = home.probe.clone() else {
        return Ok(());
    };
    let me = route.0.id();
    let token = token.to_owned();
    let local = home.clone();
    let should_probe = home
        .with_calls(move |hub| {
            let time = now();
            let local_contact = hub.members.contains_key(&peer);
            let s = local
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("archive lock failed"))?;
            s.authorize(&token)?;
            if me == peer
                || hub.in_room(me)
                || local_contact
                || !s.trusted(peer)?
                || s.is_bot(peer)?
                || s.retired(peer)?
            {
                return Ok(false);
            }
            drop(s);
            if !hub.members.contains_key(&me) {
                hub.handle(
                    &local,
                    &token,
                    Request::Sync {
                        holding: None,
                        media: None,
                        after: None,
                        probe: None,
                    },
                    time,
                )?;
            }
            let member = hub.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
            member.probes.retain(|_, probe| probe.expires > time);
            // Cache negative answers too. Limit concurrent work per authenticated home.
            if member.probes.contains_key(&peer) || member.probes.len() >= 16 {
                return Ok(false);
            }
            member.probes.insert(
                peer,
                Capability {
                    expires: time + 5000,
                    ready: false,
                    extended: false,
                    video_until: 0,
                },
            );
            Ok(true)
        })
        .await?;
    if should_probe {
        let start = now();
        if let Ok(Ok((extended, code @ 1..))) =
            timeout(DEADLINE, exchange(&route, peer, &Frame::Probe, false)).await
        {
            home.with_calls(move |hub| {
                if let Some(member) = hub.members.get_mut(&me) {
                    // The probing device receives this result in its sync.
                    member.probes.insert(
                        peer,
                        Capability {
                            expires: start + if extended { 15_000 } else { 30_000 },
                            ready: true,
                            extended,
                            video_until: start + i64::from(code - 1) * 1000,
                        },
                    );
                }
                Ok(())
            })
            .await?;
        }
    }
    Ok(())
}

pub(super) struct Session {
    pub(super) local: usize,
    pub(super) until: i64,
    extended: bool,
    tx: watch::Sender<Option<Frame>>,
}

impl Session {
    pub(super) fn new(
        home: &Shared,
        peer: EndpointId,
        id: Uuid,
        local: usize,
        extended: bool,
    ) -> Self {
        let (tx, rx) = watch::channel(None);
        tokio::spawn(pump(home.clone(), peer, id, rx, extended));
        Self {
            local,
            until: now() + LEASE,
            extended,
            tx,
        }
    }
    pub(super) fn update(&self, call: &Call) {
        if call.answered.is_none() {
            // Send the selected caller's current intent with the invitation.
            // A later camera-off tap supersedes any ring still in flight.
            if self.local == 0 {
                self.tx.send_replace(Some(Frame::Ring {
                    id: call.id,
                    started: call.started,
                    mode: self.extended.then_some(call.media.mode),
                    media: self.extended.then_some(call.media.tracks[0]),
                }));
            }
            return;
        }
        self.tx.send_replace(Some(Frame::Connected {
            id: call.id,
            signal: call.signals[self.local].clone(),
            media: self.extended.then_some(call.media.tracks[self.local]),
        }));
    }
    pub(super) fn finish(&self, id: Uuid, outcome: &str) {
        self.tx.send_replace(Some(Frame::Finished {
            id,
            outcome: outcome.to_owned(),
        }));
    }
}

// Latest state supersedes stale candidates, including during outages. Retry a
// terminal decision only briefly. An unresponsive peer's lease expires independently.
async fn pump(
    home: Shared,
    peer: EndpointId,
    id: Uuid,
    mut rx: watch::Receiver<Option<Frame>>,
    extended: bool,
) {
    let Some(route) = &home.probe else { return };
    let me = route.0.id();
    let mut retries = 0u8;
    let mut delivered = 0;
    loop {
        let frame = rx.borrow_and_update().clone();
        let Some(mut frame) = frame else {
            if rx.changed().await.is_err() {
                return;
            }
            continue;
        };
        // Keep the remote lease alive without resending previously acknowledged
        // negotiation data. A new generation supersedes any outstanding one.
        let mut generation = delivered;
        if let Frame::Connected { signal, .. } = &mut frame
            && let Some((seq, _)) = signal
        {
            if *seq <= delivered {
                *signal = None;
            } else {
                generation = *seq;
            }
        }
        let terminal = matches!(frame, Frame::Finished { .. });
        let result = timeout(DEADLINE, exchange(route, peer, &frame, extended)).await;
        if terminal {
            if matches!(result, Ok(Ok(_))) || retries >= 2 {
                return;
            }
            retries += 1;
            sleep(Duration::from_millis(500)).await;
            continue;
        }
        let delay = match result {
            Ok(Ok((_, 1))) => {
                delivered = generation;
                Duration::from_secs(10)
            }
            Ok(Ok((_, 0))) => {
                let _ = home
                    .with_calls(move |hub| {
                        if let Some(i) = hub.position(me)
                            && hub.live[i].id == id
                            && hub.live[i].parties.contains(&peer)
                        {
                            hub.complete(i, now(), "interrupted")?;
                        }
                        Ok(())
                    })
                    .await;
                return;
            }
            _ => Duration::from_secs(1),
        };
        // A stalled delivery must not spin while hundreds of updates are coalescing.
        if delay == Duration::from_secs(1) {
            sleep(delay).await;
            continue;
        }
        if matches!(timeout(delay, rx.changed()).await, Ok(Err(_))) {
            return;
        }
    }
}

pub(crate) async fn accept(db: Shared, connection: Connection) -> Result<()> {
    let extended = connection.alpn() == MEDIA_PROTOCOL;
    let peer = connection.remote_id();
    let me = db
        .run(move |s| {
            ensure!(
                s.trusted(peer)? && !s.retired(peer)? && !s.is_bot(peer)?,
                Denied::Unknown
            );
            Ok(s.account.id)
        })
        .await?;
    let (mut send, mut recv) = connection.accept_bi().await?;
    let frame: Frame = serde_json::from_slice(&recv.read_to_end(MAX_FRAME).await?)?;
    let local = db.clone();
    let accepted = db
        .with_calls(move |hub| hub.receive(&local, me, peer, frame, extended, now()))
        .await;
    // An unavailable account, stale invitation and unsupported mode are indistinguishable.
    let ok = match accepted {
        Ok(code) => code,
        Err(e) if e.is::<Denied>() => 0,
        Err(e) => return Err(e),
    };
    send.write_all(&[ok]).await?;
    send.finish()?;
    connection.closed().await;
    Ok(())
}

impl Hub {
    fn receive(
        &mut self,
        home: &Shared,
        me: EndpointId,
        peer: EndpointId,
        frame: Frame,
        extended: bool,
        time: i64,
    ) -> Result<u8> {
        ensure!(
            home.probe.is_some() && me != peer && !self.members.contains_key(&peer),
            Denied::Unknown
        );
        let account = self.members.get(&me).ok_or(Denied::CallUnavailable)?;
        let id = match frame {
            Frame::Probe => {
                ensure!(
                    !self.in_room(me) && self.position(me).is_none(),
                    Denied::CallUnavailable
                );
                ensure!(
                    account.eligible(peer, None, time, Mode::Voice)?,
                    Denied::CallUnavailable
                );
                // A single byte. 0 unavailable, 1 voice, 2..31 also report
                // whole seconds of video readiness, never device identities.
                let mut seconds = 0;
                if extended {
                    account.with(|s| {
                        for (key, lease) in &account.leases {
                            if lease.supports(Mode::Video, time)
                                && Store::authorized_digest(&s.db, key)?
                            {
                                seconds = seconds.max(((lease.until - time) / 1000).min(30) as u8);
                            }
                        }
                        Ok(())
                    })?;
                }
                return Ok(1 + seconds);
            }
            Frame::Ring {
                id,
                started,
                mode,
                media,
            } => {
                ensure!(
                    mode.is_some() == extended && media.is_some() == extended,
                    Denied::Invalid
                );
                let mode = mode.unwrap_or_default();
                if let Some(track) = media {
                    track.validate_ring(mode)?;
                }
                self.expire_for(me, time)?;
                return self
                    .incoming(home, me, peer, id, started, mode, media, time)
                    .map(|()| 1);
            }
            Frame::Connected { id, .. } | Frame::Finished { id, .. } => id,
        };
        self.expire_for(me, time)?;
        let account = self.members.get(&me).ok_or(Denied::CallUnavailable)?;
        let i = self.position(me).ok_or(Denied::CallUnavailable)?;
        let call = &mut self.live[i];
        let remote = call.remote.as_mut().ok_or(Denied::CallUnavailable)?;
        let side = remote.local;
        ensure!(
            remote.extended == extended && call.id == id && call.parties[1 - side] == peer,
            Denied::CallUnavailable
        );
        match frame {
            Frame::Connected { signal, media, .. } => {
                ensure!(media.is_some() == extended, Denied::Invalid);
                // Only the callee's home can choose a winning device. A caller
                // cannot send a candidate to a ringing or non-winning device.
                ensure!(
                    side == 0 || call.answered.is_some(),
                    Denied::CallUnavailable
                );
                if let Some((seq, data)) = &signal {
                    ensure!(
                        (1..=MAX_SEQ).contains(seq) && (1..=16_384).contains(&data.len()),
                        Denied::Invalid
                    );
                }
                let old = call.media.tracks[side];
                let mut changed = if let Some(track) = media {
                    call.media.receive(side, track)?
                } else {
                    false
                };
                remote.until = time + LEASE;
                let answered = call.answered.is_none();
                if answered {
                    account.with(|s| {
                        let updated = s.db.execute(
                            "UPDATE call_history SET answered=? WHERE id=? AND ended IS NULL",
                            params![time, id.to_string()],
                        )?;
                        ensure!(updated == 1, Denied::CallUnavailable);
                        Ok(())
                    })?;
                    call.answered = Some(time);
                    changed = true;
                }
                if (answered || old != call.media.tracks[side])
                    && let Some(remote) = &call.remote
                {
                    remote.update(call);
                }
                if let Some((seq, data)) = signal
                    && call.signals[1 - side]
                        .as_ref()
                        .is_none_or(|(old, _)| seq > *old)
                {
                    call.signals[1 - side] = Some((seq, data));
                    changed = true;
                }
                if changed {
                    account.wake();
                }
            }
            Frame::Finished { outcome, .. } => {
                let status = match outcome.as_str() {
                    "declined" if side == 0 && call.answered.is_none() => "declined",
                    "canceled" if side == 1 && call.answered.is_none() => "canceled",
                    "missed" if call.answered.is_none() => "missed",
                    "completed" if call.answered.is_some() => "completed",
                    "interrupted" | "completed" | "missed" | "canceled" => "interrupted",
                    _ => return Err(Denied::Invalid.into()),
                };
                self.complete(i, time, status)?;
            }
            _ => unreachable!(),
        }
        Ok(1)
    }

    fn incoming(
        &mut self,
        home: &Shared,
        me: EndpointId,
        peer: EndpointId,
        id: Uuid,
        started: i64,
        mode: Mode,
        initial: Option<media::Track>,
        time: i64,
    ) -> Result<()> {
        ensure!(
            id.get_version_num() == 4 && started > time - RING_MS && started <= time + 5_000,
            Denied::Invalid
        );
        self.expire_rooms(Some(me), time)?;
        ensure!(!self.in_room(me), Denied::CallUnavailable);
        let current = self.position(me);
        if let Some(i) = current {
            let call = &mut self.live[i];
            if call.id == id && call.parties == [peer, me] && call.started == started {
                ensure!(
                    call.media.mode == mode
                        && call
                            .remote
                            .as_ref()
                            .is_some_and(|r| r.extended == initial.is_some()),
                    Denied::CallUnavailable
                );
                if call.answered.is_none()
                    && let Some(track) = initial
                {
                    call.media.receive(1, track)?;
                }
                return Ok(());
            }
            // Both people dialed. Keep the same direction on both homes.
            ensure!(
                call.parties == [me, peer] && call.answered.is_none() && peer < me,
                Denied::CallUnavailable
            );
        }
        let member = self.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
        ensure!(
            member.eligible(peer, None, time, mode)?,
            Denied::CallUnavailable
        );
        member.inbound.retain(|t| *t > time - 60_000);
        ensure!(member.inbound.len() < 12, Denied::Capacity);
        if let Some(i) = current {
            // Never let a delayed replay displace a newer outgoing call.
            ensure!(
                member.with(|s| s.prior(id))?.is_none(),
                Denied::CallUnavailable
            );
            self.complete(i, time, "canceled")?;
        }
        let member = self.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
        let rings = ring::Rings::new(member, mode, time)?;
        member.with(|s| {
            ensure!(
                s.trusted(peer)? && s.prior(id)?.is_none(),
                Denied::CallUnavailable
            );
            s.db.execute(
                "INSERT INTO call_history(id,peer,direction,started,mode) VALUES(?,?,'incoming',?,?)",
                params![id.to_string(), peer.to_string(), started,mode.name()],
            )?;
            Ok(())
        })?;
        member.inbound.push(time);
        rings.start(member, started + RING_MS);
        self.live.push(Call {
            rings,
            media: Pair {
                mode,
                // Only the winning device sees the caller track, in its accept reply.
                tracks: [initial.unwrap_or_default(), Default::default()],
            },
            id,
            parties: [peer, me],
            devices: [None, None],
            started,
            answered: None,
            signals: [None, None],
            observations: Default::default(),
            routes: Default::default(),
            remote: Some(Session::new(home, peer, id, 1, initial.is_some())),
        });
        member.wake();
        Ok(())
    }
}
