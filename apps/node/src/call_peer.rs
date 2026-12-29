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
    },
    Connected {
        id: Uuid,
        signal: Option<(i64, String)>,
    },
    Finished {
        id: Uuid,
        outcome: String,
    },
}

async fn exchange(route: &CapabilityProbe, peer: EndpointId, frame: &Frame) -> Result<bool> {
    let connection = connect_peer(&route.0, route.1.address(peer), &[PROTOCOL]).await?;
    ensure!(connection.remote_id() == peer);
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&serde_json::to_vec(frame)?).await?;
    send.finish()?;
    let reply = recv.read_to_end(1).await?;
    connection.close(0u32.into(), b"done");
    match reply.as_slice() {
        [1] => Ok(true),
        [0] => Ok(false),
        _ => anyhow::bail!("invalid call response"),
    }
}

pub(super) struct Capability {
    expires: i64,
    ready: bool,
}
impl Capability {
    pub(super) fn ready(&self, time: i64) -> bool {
        self.ready && self.expires > time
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
                },
            );
            Ok(true)
        })
        .await?;
    if should_probe {
        let ready = matches!(
            timeout(DEADLINE, exchange(&route, peer, &Frame::Probe)).await,
            Ok(Ok(true))
        );
        if ready {
            home.with_calls(move |hub| {
                if let Some(member) = hub.members.get_mut(&me) {
                    // The probing device receives this result in its sync.
                    member.probes.insert(
                        peer,
                        Capability {
                            expires: now() + 30_000,
                            ready: true,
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
    tx: watch::Sender<Option<Frame>>,
}

impl Session {
    pub(super) fn new(
        home: &Shared,
        peer: EndpointId,
        id: Uuid,
        started: i64,
        local: usize,
    ) -> Self {
        let (tx, rx) = watch::channel((local == 0).then_some(Frame::Ring { id, started }));
        tokio::spawn(pump(home.clone(), peer, id, rx));
        Self {
            local,
            until: now() + LEASE,
            tx,
        }
    }
    pub(super) fn update(&self, call: &Call) {
        self.tx.send_replace(Some(Frame::Connected {
            id: call.id,
            signal: call.signals[self.local].clone(),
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
async fn pump(home: Shared, peer: EndpointId, id: Uuid, mut rx: watch::Receiver<Option<Frame>>) {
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
        let result = timeout(DEADLINE, exchange(route, peer, &frame)).await;
        if terminal {
            if matches!(result, Ok(Ok(_))) || retries >= 2 {
                return;
            }
            retries += 1;
            sleep(Duration::from_millis(500)).await;
            continue;
        }
        let delay = match result {
            Ok(Ok(true)) => {
                delivered = generation;
                Duration::from_secs(10)
            }
            Ok(Ok(false)) => {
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
        .with_calls(move |hub| hub.receive(&local, me, peer, frame, now()))
        .await;
    // An unavailable account, stale invitation and unsupported mode are indistinguishable.
    let ok = match accepted {
        Ok(()) => true,
        Err(e) if e.is::<Denied>() => false,
        Err(e) => return Err(e),
    };
    send.write_all(&[u8::from(ok)]).await?;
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
        time: i64,
    ) -> Result<()> {
        ensure!(
            home.probe.is_some() && me != peer && !self.members.contains_key(&peer),
            Denied::Unknown
        );
        let account = self.members.get(&me).ok_or(Denied::CallUnavailable)?;
        let id = match frame {
            Frame::Probe => {
                ensure!(account.eligible(peer, None, time)?, Denied::CallUnavailable);
                return Ok(());
            }
            Frame::Ring { id, started } => {
                self.expire_for(me, time)?;
                return self.incoming(home, me, peer, id, started, time);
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
            call.id == id && call.parties[1 - side] == peer,
            Denied::CallUnavailable
        );
        match frame {
            Frame::Connected { signal, .. } => {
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
                remote.until = time + LEASE;
                let mut changed = false;
                if call.answered.is_none() {
                    account.with(|s| {
                        let updated = s.db.execute(
                            "UPDATE call_history SET answered=? WHERE id=? AND ended IS NULL",
                            params![time, id.to_string()],
                        )?;
                        ensure!(updated == 1, Denied::CallUnavailable);
                        Ok(())
                    })?;
                    call.answered = Some(time);
                    if let Some(remote) = &call.remote {
                        remote.update(call);
                    }
                    changed = true;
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
        Ok(())
    }

    fn incoming(
        &mut self,
        home: &Shared,
        me: EndpointId,
        peer: EndpointId,
        id: Uuid,
        started: i64,
        time: i64,
    ) -> Result<()> {
        ensure!(
            id.get_version_num() == 4 && started > time - RING_MS && started <= time + 5_000,
            Denied::Invalid
        );
        let current = self.position(me);
        if let Some(i) = current {
            let call = &self.live[i];
            if call.id == id && call.parties == [peer, me] && call.started == started {
                ensure!(call.remote.is_some(), Denied::CallUnavailable);
                return Ok(());
            }
            // Both people dialed. Keep the same direction on both homes.
            ensure!(
                call.parties == [me, peer] && call.answered.is_none() && peer < me,
                Denied::CallUnavailable
            );
        }
        let member = self.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
        ensure!(member.eligible(peer, None, time)?, Denied::CallUnavailable);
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
        member.with(|s| {
            ensure!(
                s.trusted(peer)? && s.prior(id)?.is_none(),
                Denied::CallUnavailable
            );
            s.db.execute(
                "INSERT INTO call_history(id,peer,direction,started) VALUES(?,?,'incoming',?)",
                params![id.to_string(), peer.to_string(), started],
            )?;
            Ok(())
        })?;
        member.inbound.push(time);
        self.live.push(Call {
            id,
            parties: [peer, me],
            devices: [None, None],
            started,
            answered: None,
            signals: [None, None],
            observations: Default::default(),
            routes: Default::default(),
            remote: Some(Session::new(home, peer, id, started, 1)),
        });
        member.wake();
        Ok(())
    }
}
