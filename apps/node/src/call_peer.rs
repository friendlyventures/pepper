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
pub(crate) const RINGBACK_PROTOCOL: &[u8] = b"pepper/calls/3";

#[derive(Copy, Clone, PartialEq, Eq)]
pub(super) enum Protocol {
    Voice,
    Media,
    Ringback,
}

impl Protocol {
    fn negotiated(connection: &Connection) -> Result<Self> {
        match connection.alpn() {
            PROTOCOL => Ok(Self::Voice),
            MEDIA_PROTOCOL => Ok(Self::Media),
            RINGBACK_PROTOCOL => Ok(Self::Ringback),
            _ => anyhow::bail!("unknown call protocol"),
        }
    }
}

const DEADLINE: Duration = Duration::from_secs(3);
const MAX_FRAME: usize = 100 * 1024; // 16 KiB of UTF-8 after worst-case JSON escaping
const LEASE: i64 = 35_000;
const CLOCK_SKEW: i64 = 5_000;

// Per account. Attempts and incoming calls are rate-limited. Neither the
// ordering guard nor the canceled-ID cache retains any signaling payloads.
#[derive(Default)]
pub(super) struct Delivery {
    pending: HashMap<EndpointId, watch::Sender<()>>,
    canceled: HashMap<(EndpointId, Uuid), i64>,
}

async fn after_previous(previous: Option<watch::Sender<()>>) {
    if let Some(previous) = previous {
        // A busy reply ends the new call. Let the preceding cancellation
        // finish its first exchange, without waiting for its retry budget.
        let _ = timeout(DEADLINE, previous.closed()).await;
    }
}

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
    Ringing {
        id: Uuid,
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
    protocol: Protocol,
) -> Result<(Protocol, u8)> {
    // A probe may negotiate a version in one handshake. Every subsequent
    // exchange pins the version chosen for that call, including finalization.
    let protocols: &[&[u8]] = if matches!(frame, Frame::Probe) {
        &[RINGBACK_PROTOCOL, MEDIA_PROTOCOL, PROTOCOL]
    } else {
        match protocol {
            Protocol::Voice => &[PROTOCOL],
            Protocol::Media => &[MEDIA_PROTOCOL],
            Protocol::Ringback => &[RINGBACK_PROTOCOL],
        }
    };
    let connection = connect_peer(&route.0, route.1.address(peer), protocols).await?;
    let protocol = Protocol::negotiated(&connection)?;
    ensure!(connection.remote_id() == peer);
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&serde_json::to_vec(frame)?).await?;
    send.finish()?;
    let reply = recv.read_to_end(1).await?;
    connection.close(0u32.into(), b"done");
    match reply.as_slice() {
        [code @ 0..=1] => Ok((protocol, *code)),
        [code @ 2..=31] if protocol != Protocol::Voice && matches!(frame, Frame::Probe) => {
            Ok((protocol, *code))
        }
        _ => anyhow::bail!("invalid call response"),
    }
}

pub(super) struct Capability {
    expires: i64,
    ready: bool,
    protocol: Protocol,
    video_until: i64,
}
impl Capability {
    pub(super) fn protocol(&self, has_media: bool) -> Protocol {
        // Preserve the old v2-to-v1 fallback for a voice-only device.
        // With v3 both homes can explicitly represent absent capabilities.
        match self.protocol {
            Protocol::Media if !has_media => Protocol::Voice,
            other => other,
        }
    }

    pub(super) fn ready(&self, time: i64, mode: Mode) -> bool {
        self.ready
            && self.expires > time
            && (mode == Mode::Voice
                || (self.protocol != Protocol::Voice && self.video_until > time))
    }
}

pub(super) async fn probe(home: &Shared, token: &str, peer: EndpointId) -> Result<()> {
    let Some(route) = home.probe.clone() else {
        return Ok(());
    };
    let me = route.0.id();
    let token = token.to_owned();
    let local = home.clone();
    let attempt = home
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
                || hub.position(me).is_some()
                || local_contact
                || !s.trusted(peer)?
                || s.is_bot(peer)?
                || s.retired(peer)?
            {
                return Ok(None);
            }
            drop(s);
            if !hub.members.contains_key(&me) {
                hub.handle(
                    &local,
                    &token,
                    Request::Sync {
                        adopt_visual: None,
                        ring_video: None,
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
                return Ok(None);
            }
            member.probes.insert(
                peer,
                Capability {
                    expires: time + 5000,
                    ready: false,
                    protocol: Protocol::Voice,
                    video_until: 0,
                },
            );
            Ok(Some(member.delivery.pending.get(&peer).cloned()))
        })
        .await?;
    if let Some(previous) = attempt {
        after_previous(previous).await;
        let start = now();
        if let Ok(Ok((protocol, code @ 1..))) = timeout(
            DEADLINE,
            exchange(&route, peer, &Frame::Probe, Protocol::Voice),
        )
        .await
        {
            home.with_calls(move |hub| {
                if let Some(member) = hub.members.get_mut(&me) {
                    // The probing device receives this result in its sync.
                    member.probes.insert(
                        peer,
                        Capability {
                            expires: start
                                + if protocol != Protocol::Voice {
                                    15_000
                                } else {
                                    30_000
                                },
                            ready: true,
                            protocol,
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
    protocol: Protocol,
    tx: watch::Sender<Option<Frame>>,
}

impl Session {
    pub(super) fn new(
        home: &Shared,
        peer: EndpointId,
        id: Uuid,
        local: usize,
        protocol: Protocol,
        delivery: &mut Delivery,
    ) -> Self {
        let (tx, rx) = watch::channel(None);
        // Register under the hub lock, wait only on the network task. An
        // immediate redial must not race the prior Finished for this peer.
        delivery.pending.retain(|_, sender| !sender.is_closed());
        let (waiter, guard) = watch::channel(());
        let previous = delivery.pending.insert(peer, waiter);
        let home = home.clone();
        tokio::spawn(async move {
            if local == 0 {
                after_previous(previous).await;
            }
            pump(home, peer, id, rx, protocol).await;
            drop(guard);
        });
        Self {
            local,
            until: now() + LEASE,
            protocol,
            tx,
        }
    }
    pub(super) fn supports_ringing(&self) -> bool {
        self.protocol == Protocol::Ringback
    }
    pub(super) fn supports_media(&self) -> bool {
        self.protocol != Protocol::Voice
    }
    pub(super) fn update(&self, call: &Call) {
        let extended = self.supports_media();
        if call.answered.is_none() {
            // Send the selected caller's current intent with the invitation.
            // A later camera-off tap supersedes any ring still in flight.
            if self.local == 0 {
                self.tx.send_replace(Some(Frame::Ring {
                    id: call.id,
                    started: call.started,
                    mode: extended.then_some(call.media.mode),
                    media: extended.then_some(call.media.tracks[0]),
                }));
            } else if self.supports_ringing() && call.rings.ringing {
                self.tx.send_if_modified(|pending| {
                    if pending.is_some() {
                        return false;
                    }
                    *pending = Some(Frame::Ringing { id: call.id });
                    true
                });
            }
            return;
        }
        self.tx.send_replace(Some(Frame::Connected {
            id: call.id,
            signal: call.signals[self.local].clone(),
            media: extended.then_some(call.media.tracks[self.local]),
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
    protocol: Protocol,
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
        // A terminal update must not wait behind a stalled invitation or
        // a retry sleep. A separate cursor preserves ordinary watch updates.
        let mut priority = rx.clone();
        // A presentation receipt is advisory. It never delays an answer,
        // refreshes a lease, or terminates a call if refused.
        let receipt = matches!(frame, Frame::Ringing { .. });
        let superseded = |f: &Option<Frame>| {
            matches!(f, Some(Frame::Finished { .. }))
                || (receipt && matches!(f, Some(Frame::Connected { .. })))
        };
        let result = tokio::select! {
            biased;
            stop = priority.wait_for(superseded), if !terminal => {
                if stop.is_err() { return; }
                continue;
            }
            result = timeout(DEADLINE, exchange(route, peer, &frame, protocol)) => result,
        };
        if receipt && matches!(result, Ok(Ok(_))) {
            if rx.changed().await.is_err() {
                return;
            }
            continue;
        }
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
            let _ = timeout(delay, priority.wait_for(superseded)).await;
            continue;
        }
        if matches!(timeout(delay, rx.changed()).await, Ok(Err(_))) {
            return;
        }
    }
}

pub(crate) async fn accept(db: Shared, connection: Connection) -> Result<()> {
    let protocol = Protocol::negotiated(&connection)?;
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
        .with_calls(move |hub| hub.receive(&local, me, peer, frame, protocol, now()))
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
        protocol: Protocol,
        time: i64,
    ) -> Result<u8> {
        ensure!(
            home.probe.is_some() && me != peer && !self.members.contains_key(&peer),
            Denied::Unknown
        );
        let account = self.members.get(&me).ok_or(Denied::CallUnavailable)?;
        let extended = protocol != Protocol::Voice;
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
                        if account.ringer.is_some() {
                            seconds = s.ring_video_seconds(time)?;
                        }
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
                    .incoming(home, me, peer, id, started, mode, media, protocol, time)
                    .map(|()| 1);
            }
            Frame::Ringing { id } | Frame::Connected { id, .. } | Frame::Finished { id, .. } => id,
        };
        self.expire_for(me, time)?;
        let current = self.position(me);
        let account = self.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
        if let Frame::Finished { outcome, .. } = &frame
            && matches!(outcome.as_str(), "canceled" | "missed" | "interrupted")
            && id.get_version_num() == 4
            && current.is_none_or(|i| self.live[i].id != id)
            && account.with(|s| s.prior(id))?.is_none()
        {
            // A delayed invitation may still arrive on a different stream.
            // Do not create history or wake a device for an unseen call.
            let canceled = &mut account.delivery.canceled;
            canceled.retain(|_, until| *until > time);
            if canceled.len() < 64 {
                canceled.insert((peer, id), time + RING_MS + CLOCK_SKEW);
            }
            return Err(Denied::CallUnavailable.into());
        }
        let i = current.ok_or(Denied::CallUnavailable)?;
        let call = &mut self.live[i];
        let remote = call.remote.as_mut().ok_or(Denied::CallUnavailable)?;
        let side = remote.local;
        ensure!(
            remote.protocol == protocol && call.id == id && call.parties[1 - side] == peer,
            Denied::CallUnavailable
        );
        match frame {
            Frame::Ringing { .. } => {
                ensure!(
                    remote.supports_ringing() && side == 0 && call.answered.is_none(),
                    Denied::CallUnavailable
                );
                if !call.rings.ringing {
                    call.rings.ringing = true;
                    account.wake();
                }
            }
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
        protocol: Protocol,
        time: i64,
    ) -> Result<()> {
        ensure!(
            id.get_version_num() == 4 && started > time - RING_MS && started <= time + CLOCK_SKEW,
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
                        && call.remote.as_ref().is_some_and(|r| r.protocol == protocol),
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
            member
                .delivery
                .canceled
                .get(&(peer, id))
                .is_none_or(|until| *until <= time)
                && member.eligible(peer, None, time, mode)?,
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
            remote: Some(Session::new(
                home,
                peer,
                id,
                1,
                protocol,
                &mut member.delivery,
            )),
        });
        member.wake();
        Ok(())
    }
}

#[cfg(test)]
#[path = "call_peer_tests.rs"]
mod tests;
