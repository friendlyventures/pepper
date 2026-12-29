//! Foreground calling. The home serializes decisions for all its accounts,
//! taking only one archive lock at a time. No network operations under locks.
use super::{Denied, Shared, Store, WeakShared, digest, now};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc, time::Duration};
use uuid::Uuid;

#[path = "call_home.rs"]
pub(crate) mod home;
#[path = "call_observer.rs"]
pub(crate) mod observer;
#[path = "call_peer.rs"]
pub(crate) mod peer;

const RING_MS: i64 = 30_000;
const LEASE_MS: i64 = 45_000;
const PAGE: usize = 100;
const MAX_SEQ: i64 = (1 << 53) - 1;
type Device = [u8; 32];

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Sync {
        after: Option<i64>,
        probe: Option<EndpointId>,
    },
    Homes {
        id: Uuid,
    },
    OfferHome(home::Offer),
    Home(home::Agreement),
    ReleaseHome(home::Agreement),
    Observe {
        id: Uuid,
        generation: i64,
        endpoint: EndpointId,
    },
    Observation {
        id: Uuid,
        generation: i64,
        endpoint: EndpointId,
    },
    Invite {
        peer: EndpointId,
        id: Uuid,
    },
    Accept {
        id: Uuid,
    },
    Decline {
        id: Uuid,
    },
    Cancel {
        id: Uuid,
    },
    End {
        id: Uuid,
    },
    Signal {
        id: Uuid,
        generation: i64,
        data: String,
    },
    Seen {
        through: i64,
    },
}

struct Member {
    db: WeakShared,
    leases: HashMap<Device, i64>,
    attempts: Vec<i64>,
    inbound: Vec<i64>,
    probes: HashMap<EndpointId, peer::Capability>,
}

impl Member {
    fn with<T>(&self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        let db = self.db.upgrade().ok_or(Denied::CallUnavailable)?;
        let store = db
            .store
            .lock()
            .map_err(|_| anyhow::anyhow!("archive lock failed"))?;
        f(&store)
    }
    fn wake(&self) {
        let _ = self.with(|s| {
            s.notify_calls();
            Ok(())
        });
    }
    fn eligible(&self, peer: EndpointId, device: Option<Device>, time: i64) -> Result<bool> {
        if !self
            .leases
            .iter()
            .any(|(key, until)| *until > time && device.is_none_or(|id| id == *key))
        {
            return Ok(false);
        }
        self.with(|s| {
            if !s.trusted(peer)? || s.retired(peer)? || s.is_bot(peer)? {
                return Ok(false);
            }
            for (key, until) in &self.leases {
                if *until > time
                    && device.is_none_or(|id| id == *key)
                    && Store::authorized_digest(&s.db, key)?
                {
                    return Ok(true);
                }
            }
            Ok(false)
        })
    }
}

#[derive(Default)]
pub(super) struct Hub {
    members: HashMap<EndpointId, Member>,
    live: Vec<Call>,
    operator: Option<home::Operator>,
    ticking: bool,
}

struct Call {
    id: Uuid,
    parties: [EndpointId; 2],
    devices: [Option<Device>; 2],
    started: i64,
    answered: Option<i64>,
    signals: [Option<(i64, String)>; 2],
    observations: [observer::Slot; 2],
    routes: home::Routes,
    remote: Option<peer::Session>,
}

impl Call {
    fn local(&self, side: usize) -> bool {
        self.remote
            .as_ref()
            .is_none_or(|remote| remote.local == side)
    }

    fn side(&self, who: EndpointId) -> usize {
        usize::from(self.parties[1] == who)
    }

    fn active(&self, who: EndpointId, device: Device, hub: &Hub) -> Option<Value> {
        let side = self.side(who);
        if self.devices[side].is_some_and(|d| d != device) {
            return None;
        }
        let expires = if self.answered.is_some() {
            (0..2)
                .filter_map(|i| {
                    if self.local(i) {
                        hub.members
                            .get(&self.parties[i])?
                            .leases
                            .get(&self.devices[i]?)
                            .copied()
                    } else {
                        self.remote.as_ref().map(|r| r.until)
                    }
                })
                .min()?
        } else {
            self.started + RING_MS
        };
        let signal = self.signals[1 - side]
            .as_ref()
            .map(|(generation, data)| json!({"generation":generation,"data":data}));
        Some(json!({"id":self.id,"peer":self.parties[1-side],
            "direction":if side==0 {"outgoing"} else {"incoming"},
            "state":if self.answered.is_some() {"connected"} else {"ringing"},
            "startedAt":self.started,"answeredAt":self.answered,"expiresAt":expires,"signal":signal}))
    }
}

impl Store {
    fn notify_calls(&self) {
        self.calls_revision
            .set((self.calls_revision.get() + 1) & MAX_SEQ as u64);
        self.calls_missed.set(None);
        self.notify_devices();
    }

    fn history(&self, after: Option<i64>) -> Result<Value> {
        let seen: i64 =
            self.db
                .query_row("SELECT coalesce(max(seen),0) FROM call_cursor", [], |r| {
                    r.get(0)
                })?;
        let missed = if let Some(count) = self.calls_missed.get() {
            count
        } else {
            let count = self.db.query_row(
                "SELECT count(*) FROM call_history WHERE direction='incoming' AND outcome='missed' AND seq>?",
                [seen], |r| r.get(0))?;
            self.calls_missed.set(Some(count));
            count
        };
        let order = if after.is_some() { "ASC" } else { "DESC" };
        let mut stmt = self.db.prepare(&format!(
            "SELECT seq,id,peer,direction,started,answered,ended,outcome
             FROM call_history WHERE ended IS NOT NULL AND seq>? ORDER BY seq {order} LIMIT ?"
        ))?;
        let mut rows = stmt.query_map(params![after.unwrap_or(0), PAGE as i64 + 1], |r| {
            Ok(json!({
            "seq":r.get::<_,i64>(0)?, "id":r.get::<_,String>(1)?, "peer":r.get::<_,String>(2)?,
            "direction":r.get::<_,String>(3)?, "startedAt":r.get::<_,i64>(4)?,
            "answeredAt":r.get::<_,Option<i64>>(5)?, "endedAt":r.get::<_,i64>(6)?,
            "outcome":r.get::<_,String>(7)?
        }))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = rows.len() > PAGE;
        rows.truncate(PAGE);
        if after.is_none() {
            rows.reverse();
        }
        Ok(
            json!({"version":1,"callsRevision":self.calls_revision.get(),"history":rows,"seen":seen,"missed":missed,"more":more}),
        )
    }
    fn prior(&self, id: Uuid) -> Result<Option<(String, String, Option<String>)>> {
        Ok(self
            .db
            .query_row(
                "SELECT peer,direction,outcome FROM call_history WHERE id=?",
                [id.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }
}

impl Hub {
    fn position(&self, who: EndpointId) -> Option<usize> {
        self.live
            .iter()
            .position(|c| c.parties.contains(&who) && c.local(c.side(who)))
    }

    fn complete(&mut self, index: usize, time: i64, outcome: &str) -> Result<()> {
        let call = &self.live[index];
        for member in (0..2)
            .filter(|&i| call.local(i))
            .filter_map(|i| self.members.get(&call.parties[i]))
        {
            if member.db.upgrade().is_none() {
                continue;
            }
            member.with(|s| {
                if s.db.execute(
                    "UPDATE call_history SET ended=max(?,coalesce(answered,started)),outcome=?
                     WHERE id=? AND ended IS NULL",
                    params![time, outcome, call.id.to_string()],
                )? > 0
                {
                    s.notify_calls();
                }
                Ok(())
            })?;
        }
        if let Some(remote) = &call.remote {
            remote.finish(call.id, outcome);
        }
        self.live.swap_remove(index);
        Ok(())
    }

    fn expire(&mut self, time: i64) -> Result<()> {
        for i in (0..self.live.len()).rev() {
            self.expire_at(i, time)?;
        }
        self.members.retain(|_, m| m.db.upgrade().is_some());
        Ok(())
    }

    fn expire_for(&mut self, who: EndpointId, time: i64) -> Result<()> {
        if let Some(i) = self.position(who) {
            self.expire_at(i, time)?;
        }
        Ok(())
    }

    fn expire_at(&mut self, i: usize, time: i64) -> Result<()> {
        for slot in &mut self.live[i].observations {
            slot.expire();
        }
        let call = &self.live[i];
        if call.remote.as_ref().is_some_and(|r| r.until <= time) {
            self.complete(i, time, "interrupted")?;
        } else if call.answered.is_none() && time >= call.started + RING_MS {
            self.complete(i, call.started + RING_MS, "missed")?;
        } else {
            for side in 0..2 {
                if !call.local(side) {
                    continue;
                }
                let m = &self.members[&call.parties[side]];
                // A foreground lease must be valid at invitation time.
                // Backgrounding mid-ring still permits a missed call.
                let cutoff = if side == 1 && call.answered.is_none() {
                    time - RING_MS
                } else {
                    time
                };
                if m.db.upgrade().is_none()
                    || !m.eligible(call.parties[1 - side], call.devices[side], cutoff)?
                {
                    self.complete(i, time, "interrupted")?;
                    break;
                }
            }
        }
        Ok(())
    }

    fn invite(
        &mut self,
        home: &Shared,
        me: EndpointId,
        device: Device,
        peer: EndpointId,
        id: Uuid,
        time: i64,
    ) -> Result<()> {
        ensure!(id.get_version_num() == 4 && me != peer, Denied::Invalid);
        if let Some((other, dir, _)) = self.members[&me].with(|s| s.prior(id))? {
            ensure!(
                other == peer.to_string() && dir == "outgoing",
                Denied::CallUnavailable
            );
            return Ok(());
        }
        ensure!(
            self.position(me).is_none() && self.position(peer).is_none(),
            Denied::CallUnavailable
        );
        ensure!(
            self.members[&me].eligible(peer, Some(device), time)?,
            Denied::CallUnavailable
        );
        let local = self.members.get(&peer);
        if let Some(m) = local {
            ensure!(m.eligible(me, None, time)?, Denied::CallUnavailable);
        } else {
            ensure!(
                home.probe.is_some()
                    && self.members[&me]
                        .probes
                        .get(&peer)
                        .is_some_and(|c| c.ready(time)),
                Denied::CallUnavailable
            );
        }
        let local = local.is_some();
        let caller = self.members.get_mut(&me).unwrap();
        caller.attempts.retain(|t| *t > time - 60_000);
        ensure!(caller.attempts.len() < 6, Denied::Capacity);
        caller.attempts.push(time);
        let record = |who: EndpointId, other: EndpointId, dir: &str| {
            self.members[&who].with(|s| {
                ensure!(
                    s.trusted(other)? && s.prior(id)?.is_none(),
                    Denied::CallUnavailable
                );
                s.db.execute(
                    "INSERT INTO call_history(id,peer,direction,started) VALUES(?,?,?,?)",
                    params![id.to_string(), other.to_string(), dir, time],
                )?;
                Ok(())
            })
        };
        record(me, peer, "outgoing")?;
        if local && let Err(err) = record(peer, me, "incoming") {
            self.members[&me].with(|s| {
                s.db.execute(
                    "DELETE FROM call_history WHERE id=? AND ended IS NULL",
                    [id.to_string()],
                )?;
                Ok(())
            })?;
            return Err(err);
        }
        self.live.push(Call {
            id,
            parties: [me, peer],
            devices: [Some(device), None],
            started: time,
            answered: None,
            signals: [None, None],
            observations: Default::default(),
            routes: Default::default(),
            remote: (!local).then(|| peer::Session::new(home, peer, id, time, 0)),
        });
        self.members[&me].wake();
        if local {
            self.members[&peer].wake();
        }
        Ok(())
    }

    fn apply(
        &mut self,
        home: &Shared,
        me: EndpointId,
        device: Device,
        request: Request,
        time: i64,
    ) -> Result<Option<i64>> {
        use Request::*;
        let id = match request {
            Sync { after, .. } => return Ok(after),
            Homes { .. }
            | OfferHome(_)
            | Home(_)
            | ReleaseHome(_)
            | Observe { .. }
            | Observation { .. } => unreachable!(),
            Seen { through } => {
                self.members[&me].with(|s| {
                    let latest: i64 = s.db.query_row(
                        "SELECT coalesce(max(seq),0) FROM call_history WHERE ended IS NOT NULL",
                        [],
                        |r| r.get(0),
                    )?;
                    ensure!((0..=latest).contains(&through), Denied::Invalid);
                    if through > 0
                        && s.db.execute(
                            "INSERT INTO call_cursor VALUES(1,?) ON CONFLICT(singleton)
                         DO UPDATE SET seen=excluded.seen WHERE excluded.seen>seen",
                            [through],
                        )? > 0
                    {
                        s.notify_calls();
                    }
                    Ok(())
                })?;
                return Ok(None);
            }
            Invite { peer, id } => {
                self.invite(home, me, device, peer, id, time)?;
                return Ok(None);
            }
            Accept { id } | Decline { id } | Cancel { id } | End { id } | Signal { id, .. } => id,
        };
        let Some(i) = self.position(me).filter(|i| self.live[*i].id == id) else {
            if let Some((_, _, Some(outcome))) = self.members[&me].with(|s| s.prior(id))? {
                if matches!(
                    (request, outcome.as_str()),
                    (End { .. }, "completed")
                        | (Decline { .. }, "declined")
                        | (Cancel { .. }, "canceled")
                ) {
                    return Ok(None);
                }
            }
            return Err(Denied::CallUnavailable.into());
        };
        let call = &mut self.live[i];
        let side = call.side(me);
        ensure!(
            call.devices[side].is_none_or(|d| d == device),
            Denied::CallUnavailable
        );
        match request {
            Accept { .. } if side == 1 => {
                if call.answered.is_none() {
                    for party in call
                        .parties
                        .into_iter()
                        .filter(|&who| call.local(call.side(who)))
                    {
                        self.members[&party].with(|s| {
                            let updated = s.db.execute(
                                "UPDATE call_history SET answered=? WHERE id=? AND ended IS NULL",
                                params![time, id.to_string()],
                            )?;
                            ensure!(updated == 1, Denied::CallUnavailable);
                            s.notify_calls();
                            Ok(())
                        })?;
                    }
                    call.answered = Some(time);
                    call.devices[1] = Some(device);
                    if let Some(remote) = &call.remote {
                        remote.update(call);
                    }
                }
            }
            Signal {
                generation, data, ..
            } if call.answered.is_some() => {
                ensure!(
                    (1..=MAX_SEQ).contains(&generation) && (1..=16_384).contains(&data.len()),
                    Denied::Invalid
                );
                if let Some((seq, old)) = &call.signals[side] {
                    if *seq == generation && *old == data {
                        return Ok(None);
                    }
                    ensure!(generation > *seq, Denied::CallUnavailable);
                }
                call.observations[side].published(generation);
                call.signals[side] = Some((generation, data));
                if let Some(remote) = &call.remote {
                    remote.update(call);
                } else {
                    self.members[&call.parties[1 - side]].wake();
                }
            }
            End { .. } if call.answered.is_some() => self.complete(i, time, "completed")?,
            Cancel { .. } if side == 0 && call.answered.is_none() => {
                self.complete(i, time, "canceled")?
            }
            Decline { .. } if side == 1 && call.answered.is_none() => {
                self.complete(i, time, "declined")?
            }
            _ => return Err(Denied::CallUnavailable.into()),
        }
        Ok(None)
    }

    fn handle(&mut self, home: &Shared, token: &str, request: Request, time: i64) -> Result<Value> {
        let device = digest(token.as_bytes());
        let me = {
            let s = home
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("archive lock failed"))?;
            s.authorize(token)?;
            // A restart loses transient media state. Reconcile only when an
            // authenticated device first connects, never on CLI archive open.
            if !self.members.contains_key(&s.account.id) && s.db.execute(
                "UPDATE call_history SET ended=max(coalesce(answered,started),min(?,coalesce(answered,started)+?)),
                    outcome='interrupted' WHERE ended IS NULL",
                params![time, LEASE_MS],
            )? > 0 { s.notify_calls(); }
            s.account.id
        };
        self.expire_for(me, time)?;
        if matches!(
            request,
            Request::Observe { .. } | Request::Observation { .. }
        ) {
            return self.observation(home, me, device, request, time);
        }
        let probe = match &request {
            Request::Sync { probe, .. } => *probe,
            _ => None,
        };
        let member = self.members.entry(me).or_insert_with(|| Member {
            db: home.downgrade(),
            leases: HashMap::new(),
            attempts: Vec::new(),
            inbound: Vec::new(),
            probes: HashMap::new(),
        });
        member.leases.retain(|_, until| *until > time - RING_MS);
        let renew = matches!(request, Request::Sync { .. } | Request::Accept { .. })
            || member
                .leases
                .get(&device)
                .is_some_and(|&until| until > time);
        let after = self.apply(home, me, device, request, time)?;
        if renew {
            self.members
                .get_mut(&me)
                .unwrap()
                .leases
                .insert(device, time + LEASE_MS);
        }
        let mut response = self.members[&me].with(|s| {
            s.authorize(token)?;
            s.history(after)
        })?;
        // The account list can be large. An idle heartbeat never visits
        // another archive, and visibility on one device cannot reveal a
        // sibling's connected call.
        let mut peers = Vec::new();
        if let Some(peer) = probe
            && peer != me
            && self.members[&me].eligible(peer, Some(device), time)?
            && match self.members.get(&peer) {
                Some(member) => member.eligible(me, None, time)?,
                None => self.members[&me]
                    .probes
                    .get(&peer)
                    .is_some_and(|c| c.ready(time)),
            }
        {
            peers.push(peer);
        }
        response["active"] = Value::Null;
        if let Some(i) = self.position(me) {
            let call = &self.live[i];
            if let Some(active) = call.active(me, device, self) {
                let peer = call.parties[1 - call.side(me)];
                if !peers.contains(&peer) {
                    peers.push(peer);
                }
                response["active"] = active;
            }
        }
        response["peers"] = json!(peers);
        if home
            .observer
            .as_ref()
            .is_some_and(|owner| owner.id() == me && !owner.is_closed())
        {
            response["callsObservation"] = json!(1);
            if response["active"]["state"] == "connected" {
                response["callsHome"] = json!(1);
            }
        }
        Ok(response)
    }
}

impl Shared {
    pub(crate) async fn calls(&self, token: String, request: Request) -> Result<Value> {
        let request = match request {
            Request::Homes { id } => {
                return home::dispatch(self, token, home::Op::Homes { id }).await;
            }
            Request::OfferHome(offer) => {
                return home::dispatch(self, token, home::Op::OfferHome(offer)).await;
            }
            Request::Home(approval) => {
                return home::dispatch(self, token, home::Op::Home(approval)).await;
            }
            Request::ReleaseHome(approval) => {
                return home::dispatch(self, token, home::Op::ReleaseHome(approval)).await;
            }
            other => other,
        };
        if let Request::Sync {
            after: Some(seq), ..
        } = &request
        {
            ensure!((0..=MAX_SEQ).contains(seq), Denied::Invalid);
        }
        if let Request::Sync {
            probe: Some(peer), ..
        } = &request
        {
            peer::probe(self, &token, *peer).await?;
        }
        let home = self.clone();
        self.with_calls(move |hub| hub.handle(&home, &token, request, now()))
            .await
    }

    async fn with_calls<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Hub) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let home = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut hub = home
                .calls
                .lock()
                .map_err(|_| anyhow::anyhow!("call lock failed"))?;
            let result = f(&mut hub);
            if !hub.live.is_empty() && !hub.ticking {
                hub.ticking = true;
                let weak = Arc::downgrade(&home.calls);
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        let Some(hub) = weak.upgrade() else {
                            break;
                        };
                        if !tokio::task::spawn_blocking(move || {
                            let Ok(mut hub) = hub.lock() else {
                                return false;
                            };
                            if hub.expire(now()).is_err() {
                                eprintln!("Could not expire calls");
                            }
                            hub.ticking = !hub.live.is_empty();
                            hub.ticking
                        })
                        .await
                        .unwrap_or(false)
                        {
                            break;
                        }
                    }
                });
            }
            result
        })
        .await?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missed_history_expires_syncs_and_survives_restart() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("b");
        let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
        let mut b = Store::open(&path, Some("Bob"))?;
        let (alice, bob) = (a.account.id, b.account.id);
        let (phone, laptop, sibling) = (a.test_device()?, b.test_device()?, b.test_device()?);
        let mut wake = b.subscribe(&sibling)?;
        a.peer(bob, "Bob")?;
        b.peer(alice, "Alice")?;
        let a = Shared::new(a);
        b.set_inviter(alice, a.clone());
        let b = Shared::new(b);
        let mut hub = a.calls.lock().unwrap();
        let sync = || Request::Sync {
            after: None,
            probe: None,
        };
        let now = now();
        hub.handle(&a, &phone, sync(), now)?;
        hub.handle(&b, &laptop, sync(), now)?;
        let id = Uuid::new_v4();
        hub.handle(&a, &phone, Request::Invite { peer: bob, id }, now)?;
        wake.borrow_and_update();
        let t = now + RING_MS;
        // Simulate backgrounding near the end of a lease.
        for until in hub.members.get_mut(&bob).unwrap().leases.values_mut() {
            *until = now + 1;
        }
        hub.expire(now + 2)?;
        assert!(hub.position(bob).is_some());
        hub.expire(t)?;
        assert!(wake.has_changed()?);
        assert!(hub.handle(&b, &laptop, Request::Accept { id }, t).is_err());
        let missed = hub.handle(&b, &laptop, sync(), t)?;
        assert_eq!(missed["missed"], 1);
        assert_eq!(missed["history"][0]["outcome"], "missed");
        assert_eq!(hub.handle(&a, &phone, sync(), t)?["missed"], 0);
        wake.borrow_and_update();
        hub.handle(&b, &laptop, Request::Seen { through: 1 }, t)?;
        assert!(wake.has_changed()?);
        hub.handle(&b, &sibling, sync(), t)?;
        let seen = hub.handle(&b, &sibling, Request::Seen { through: 0 }, t)?;
        assert_eq!(seen["missed"], 0);
        assert_eq!(seen["seen"], 1);
        assert!(
            hub.handle(&b, &sibling, Request::Seen { through: 2 }, t)
                .is_err()
        );
        let id = Uuid::new_v4();
        hub.handle(&a, &phone, Request::Invite { peer: bob, id }, t)?;
        hub.handle(&b, &laptop, Request::Accept { id }, t)?;
        let laptop_id = b.store.lock().unwrap().devices()?[0].0.clone();
        b.store.lock().unwrap().revoke(&laptop_id)?;
        assert!(hub.handle(&b, &laptop, sync(), t).is_err());
        assert!(hub.handle(&a, &phone, sync(), t)?["active"].is_null());
        let id = Uuid::new_v4();
        hub.handle(&a, &phone, Request::Invite { peer: bob, id }, t)?;
        drop(hub);
        drop(a);
        drop(b);
        let b = Shared::new(Store::open(&path, None)?);
        let page = b.calls.lock().unwrap().handle(
            &b,
            &sibling,
            Request::Sync {
                after: Some(1),
                probe: None,
            },
            t,
        )?;
        assert_eq!(page["seen"], 1);
        assert_eq!(page["history"].as_array().unwrap().len(), 2);
        assert_eq!(page["history"][0]["outcome"], "interrupted");
        assert_eq!(page["history"][1]["outcome"], "interrupted");
        // An older node knows only this retirement statement after rollback.
        let s = b.store.lock().unwrap();
        s.db.execute("INSERT INTO retirement VALUES(1,?)", [t])?;
        let erased = s.history(None)?;
        assert_eq!(erased["history"], json!([]));
        assert_eq!(erased["seen"], 0);
        Ok(())
    }
}
