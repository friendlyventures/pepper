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

#[path = "call_group.rs"]
mod group;
#[path = "call_home.rs"]
pub(crate) mod home;
#[path = "call_media.rs"]
mod media;
#[path = "call_ring.rs"]
mod ring;
use media::{Media, Mode, Pair};
#[path = "call_observer.rs"]
pub(crate) mod observer;
#[path = "call_peer.rs"]
pub(crate) mod peer;

const RING_MS: i64 = 30_000;
const LEASE_MS: i64 = 45_000;
const PAGE: usize = 100;
const MAX_SEQ: i64 = (1 << 53) - 1;
type Device = [u8; 32];

// An explicitly null binding must not become a foreground registration.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AdoptVisual {
    id: Uuid,
    event: Uuid,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Group(group::Op),
    Sync {
        after: Option<i64>,
        #[serde(default, deserialize_with = "present")]
        holding: Option<Uuid>,
        #[serde(rename = "adoptVisual", default, deserialize_with = "present")]
        adopt_visual: Option<AdoptVisual>,
        #[serde(rename = "ringVideo", default, deserialize_with = "present")]
        ring_video: Option<bool>,
        probe: Option<EndpointId>,
        media: Option<Media>,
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
        #[serde(default)]
        mode: Mode,
    },
    Ringing {
        id: Uuid,
    },
    Accept {
        id: Uuid,
        #[serde(default)]
        mode: Mode,
    },
    Camera {
        id: Uuid,
        enabled: bool,
    },
    Screen {
        id: Uuid,
        enabled: bool,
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

struct Lease {
    // A continuation is never eligible for a probe or a new invitation.
    holding: Option<Uuid>,
    until: i64,
    media: Option<Media>,
}
impl Lease {
    fn supports(&self, mode: Mode, time: i64) -> bool {
        self.holding.is_none()
            && self.until > time
            && (mode == Mode::Voice || self.media.is_some_and(|m| m.video))
    }
}

struct Member {
    ringer: Option<ring::Sender>,
    db: WeakShared,
    leases: HashMap<Device, Lease>,
    group_leases: HashMap<Device, i64>,
    attempts: Vec<i64>,
    inbound: Vec<i64>,
    probes: HashMap<EndpointId, peer::Capability>,
    delivery: peer::Delivery,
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
    fn eligible(
        &self,
        peer: EndpointId,
        device: Option<Device>,
        time: i64,
        mode: Mode,
    ) -> Result<bool> {
        Ok(
            self.authorized(peer, device, |lease| lease.supports(mode, time))?
                || (device.is_none() && self.ring_eligible(peer, mode, time)?),
        )
    }

    fn authorized(
        &self,
        peer: EndpointId,
        device: Option<Device>,
        allowed: impl Fn(&Lease) -> bool,
    ) -> Result<bool> {
        if let Some(key) = device
            && !self.leases.get(&key).is_some_and(&allowed)
        {
            return Ok(false);
        }
        self.with(|s| {
            if !s.trusted(peer)? || s.retired(peer)? || s.is_bot(peer)? {
                return Ok(false);
            }
            if let Some(key) = device {
                return Store::authorized_digest(&s.db, &key);
            }
            for (key, lease) in &self.leases {
                if allowed(lease) && Store::authorized_digest(&s.db, key)? {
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
    rooms: Vec<group::Room>,
    operator: Option<home::Operator>,
    ticking: bool,
}

struct Call {
    rings: ring::Rings,
    media: Pair,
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
    // The caller learns only that at least one eligible recipient reported
    // presenting this invitation. No wake for duplicate or sibling reports.
    fn presented(&mut self, members: &HashMap<EndpointId, Member>) {
        if self.rings.ringing {
            return;
        }
        self.rings.ringing = true;
        if let Some(remote) = &self.remote {
            remote.update(self);
        } else {
            members[&self.parties[0]].wake();
        }
    }

    fn local(&self, side: usize) -> bool {
        self.remote
            .as_ref()
            .is_none_or(|remote| remote.local == side)
    }

    fn changed(&self, members: &HashMap<EndpointId, Member>) {
        for (side, party) in self.parties.iter().enumerate() {
            if self.local(side) {
                members[party].wake();
            }
        }
        if let Some(remote) = &self.remote {
            remote.update(self);
        }
    }

    fn side(&self, who: EndpointId) -> usize {
        usize::from(self.parties[1] == who)
    }

    fn allows(&self, side: usize, lease: &Lease, time: i64) -> bool {
        if self.answered.is_some() {
            lease.until > time && lease.holding.is_none_or(|id| id == self.id)
        } else {
            lease.supports(
                if side == 1 {
                    self.media.mode
                } else {
                    Mode::Voice
                },
                time,
            )
        }
    }

    fn active(&self, who: EndpointId, device: Device, hub: &Hub, time: i64) -> Option<Value> {
        let side = self.side(who);
        if self.devices[side].is_some_and(|d| d != device)
            || (self.devices[side].is_none()
                && !hub.members[&who]
                    .leases
                    .get(&device)?
                    .supports(self.media.mode, time))
        {
            return None;
        }
        let mut active = self.view(side, device, hub)?;
        self.media
            .describe(&mut active, side, self.answered.is_some());
        if self.native_winner(who, device) && self.media.has_caps(side) {
            active["adoptVisual"] = json!(true);
        }
        Some(active)
    }
    // The scoped wake credential may receive this view, never the full
    // owner's negotiated camera and presentation state.
    fn view(&self, side: usize, device: Device, hub: &Hub) -> Option<Value> {
        let expires = if self.answered.is_some() {
            (0..2)
                .filter_map(|i| {
                    if self.local(i) {
                        hub.members
                            .get(&self.parties[i])?
                            .leases
                            .get(&self.devices[i]?)
                            .map(|lease| lease.until)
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
        let mut active = json!({"id":self.id,"peer":self.parties[1-side],"mode":self.media.mode,
            "direction":if side==0 {"outgoing"} else {"incoming"},
            "state":if self.answered.is_some() {"connected"} else {"ringing"},
            "startedAt":self.started,"answeredAt":self.answered,"expiresAt":expires,"signal":signal});
        if side == 0
            && self.answered.is_none()
            && self
                .remote
                .as_ref()
                .is_none_or(peer::Session::supports_ringing)
        {
            active["ringing"] = json!(self.rings.ringing);
        }
        if side == 1
            && let Some(event) = self.rings.event(device)
        {
            active["ringEvent"] = json!(event);
        }
        Some(active)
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
            "SELECT seq,id,peer,direction,started,answered,ended,outcome,mode
             FROM call_history WHERE ended IS NOT NULL AND seq>? ORDER BY seq {order} LIMIT ?"
        ))?;
        let mut rows = stmt.query_map(params![after.unwrap_or(0), PAGE as i64 + 1], |r| {
            Ok(json!({
            "seq":r.get::<_,i64>(0)?, "id":r.get::<_,String>(1)?, "peer":r.get::<_,String>(2)?,
            "direction":r.get::<_,String>(3)?, "startedAt":r.get::<_,i64>(4)?,
            "answeredAt":r.get::<_,Option<i64>>(5)?, "endedAt":r.get::<_,i64>(6)?,
            "outcome":r.get::<_,String>(7)?, "mode":r.get::<_,String>(8)?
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
    fn prior(&self, id: Uuid) -> Result<Option<(String, String, Option<String>, String)>> {
        Ok(self
            .db
            .query_row(
                "SELECT peer,direction,outcome,mode FROM call_history WHERE id=?",
                [id.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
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
        if call.local(1)
            && let Some(m) = self.members.get(&call.parties[1])
        {
            let expires = call.started + RING_MS;
            self.live[index].rings.stop_except(m, None, expires);
        }
        self.live.swap_remove(index);
        Ok(())
    }

    fn expire(&mut self, time: i64) -> Result<()> {
        for i in (0..self.live.len()).rev() {
            self.expire_at(i, time)?;
        }
        self.expire_rooms(None, time)?;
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
        let call = &mut self.live[i];
        if call.local(1) && call.rings.pending() {
            let m = &self.members[&call.parties[1]];
            if m.db.upgrade().is_none() || !call.rings.refresh(m, time, call.started + RING_MS)? {
                return self.complete(i, time, "interrupted");
            }
        }
        if call.remote.as_ref().is_some_and(|r| r.until <= time) {
            self.complete(i, time, "interrupted")?;
        } else if call.answered.is_none() && time >= call.started + RING_MS {
            let deadline = call.started + RING_MS;
            self.complete(i, deadline, "missed")?;
        } else {
            for side in 0..2 {
                if !call.local(side) {
                    continue;
                }
                let m = &self.members[&call.parties[side]];
                if side == 1
                    && call.answered.is_none()
                    && call.rings.pending()
                    && m.ring_eligible(call.parties[0], call.media.mode, time)?
                {
                    continue;
                }
                // A foreground lease must be valid at invitation time.
                // Backgrounding mid-ring still permits a missed call.
                let cutoff = if side == 1 && call.answered.is_none() {
                    time - RING_MS
                } else {
                    time
                };
                if m.db.upgrade().is_none()
                    || !m.authorized(call.parties[1 - side], call.devices[side], |lease| {
                        call.allows(side, lease, cutoff)
                    })?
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
        mode: Mode,
        time: i64,
    ) -> Result<()> {
        ensure!(id.get_version_num() == 4 && me != peer, Denied::Invalid);
        if let Some((other, dir, _, initial)) = self.members[&me].with(|s| s.prior(id))? {
            ensure!(
                other == peer.to_string() && dir == "outgoing" && initial == mode.name(),
                Denied::CallUnavailable
            );
            return Ok(());
        }
        ensure!(
            self.position(me).is_none()
                && self.position(peer).is_none()
                && !self.in_room(me)
                && !self.in_room(peer),
            Denied::CallUnavailable
        );
        ensure!(
            self.members[&me].eligible(peer, Some(device), time, mode)?,
            Denied::CallUnavailable
        );
        let caps = self.members[&me].leases[&device].media;
        let local = self.members.get(&peer);
        if let Some(m) = local {
            ensure!(m.eligible(me, None, time, mode)?, Denied::CallUnavailable);
        } else {
            ensure!(
                home.probe.is_some()
                    && self.members[&me]
                        .probes
                        .get(&peer)
                        .is_some_and(|c| c.ready(time, mode)),
                Denied::CallUnavailable
            );
        }
        let rings = local
            .map(|m| ring::Rings::new(m, mode, time))
            .transpose()?
            .unwrap_or_default();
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
                    "INSERT INTO call_history(id,peer,direction,started,mode) VALUES(?,?,?,?,?)",
                    params![id.to_string(), other.to_string(), dir, time, mode.name()],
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
        let call = Call {
            rings,
            media: Pair::new(mode, caps),
            id,
            parties: [me, peer],
            devices: [Some(device), None],
            started: time,
            answered: None,
            signals: [None, None],
            observations: Default::default(),
            routes: Default::default(),
            remote: (!local).then(|| {
                let member = self.members.get_mut(&me).unwrap();
                let protocol = member.probes[&peer].protocol(caps.is_some());
                peer::Session::new(home, peer, id, 0, protocol, &mut member.delivery)
            }),
        };
        if let Some(remote) = &call.remote {
            remote.update(&call);
        }
        if local {
            call.rings.start(&self.members[&peer], time + RING_MS);
        }
        self.live.push(call);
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
        scoped: bool,
    ) -> Result<Option<i64>> {
        use Request::*;
        let id = match request {
            Sync { after, .. } => return Ok(after),
            Group(_)
            | Homes { .. }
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
            Invite { peer, id, mode } => {
                self.invite(home, me, device, peer, id, mode, time)?;
                return Ok(None);
            }
            Ringing { id }
            | Accept { id, .. }
            | Camera { id, .. }
            | Screen { id, .. }
            | Decline { id }
            | Cancel { id }
            | End { id }
            | Signal { id, .. } => id,
        };
        let Some(i) = self.position(me).filter(|i| self.live[*i].id == id) else {
            if let Some((_, _, Some(outcome), _)) = self.members[&me].with(|s| s.prior(id))? {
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
        // A losing foreground answer may send cleanup after the same
        // phone won via the OS. Only the native worker owns that audio.
        if !scoped && call.media.mode == Mode::Video && call.native_winner(me, device) {
            ensure!(
                !matches!(request, End { .. } | Signal { .. }),
                Denied::CallUnavailable
            );
        }
        let lease = self.members[&me]
            .leases
            .get(&device)
            .ok_or(Denied::CallUnavailable)?;
        // The scoped event already authenticated the target. It may only
        // decline or answer with audio, even when the original offer was video.
        let audio_answer = scoped
            && side == 1
            && call.answered.is_none()
            && matches!(
                request,
                Accept {
                    mode: Mode::Voice,
                    ..
                } | Decline { .. }
            );
        ensure!(
            (audio_answer || call.allows(side, lease, time))
                && !(lease.holding.is_some() && matches!(request, Accept { .. })),
            Denied::CallUnavailable
        );
        match request {
            Ringing { .. } if side == 1 && call.answered.is_none() => {
                call.rings.foreground_presented(device);
                call.presented(&self.members);
            }
            Camera { enabled, .. }
                if call.answered.is_some()
                    || (side == 0 && !enabled && call.media.mode == Mode::Video) =>
            {
                let old = call.media.tracks[side];
                call.media.camera(side, enabled)?;
                if old != call.media.tracks[side] {
                    call.changed(&self.members);
                }
            }
            Screen { enabled, .. } if call.answered.is_some() => {
                let old = call.media.tracks[side];
                call.media.screen(side, enabled, call.remote.is_none())?;
                if old != call.media.tracks[side] {
                    call.changed(&self.members);
                }
            }
            Accept { mode, .. } if side == 1 => {
                ensure!(
                    mode == Mode::Voice || call.media.mode == Mode::Video,
                    Denied::CallUnavailable
                );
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
                    call.rings.stop_except(
                        &self.members[&me],
                        (scoped || call.media.mode == Mode::Voice).then_some(device),
                        call.started + RING_MS,
                    );
                    call.media.select(1, lease.media, mode);
                    if scoped && call.remote.is_none() {
                        // A late foreground adoption must not revive caller video.
                        call.media.camera(0, false)?;
                    }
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

    // A background heartbeat never reads the archive history or advances
    // the foreground cursor. Clients keep their last foreground snapshot.
    fn continuation() -> Value {
        json!({"version":1,"active":null,"peers":[],"history":[],"more":false})
    }

    fn attach_member(&mut self, home: &Shared, s: &Store, time: i64) -> Result<&mut Member> {
        // Reconcile interrupted calls only on service attachment, never on CLI archive open.
        if !self.members.contains_key(&s.account.id) {
            let direct = s.db.execute(
                    "UPDATE call_history SET ended=max(coalesce(answered,started),min(?,coalesce(answered,started)+?)),
                        outcome='interrupted' WHERE ended IS NULL",
                    params![time, LEASE_MS],
                )?;
            let groups = s.db.execute(
                    "UPDATE group_call_history SET ended=max(coalesce(joined,started),min(?,coalesce(joined,started)+?)),
                        outcome='interrupted' WHERE ended IS NULL",
                    params![time, LEASE_MS],
                )?;
            if direct + groups > 0 {
                s.notify_calls();
            }
        }
        Ok(self.members.entry(s.account.id).or_insert_with(|| Member {
            db: home.downgrade(),
            ringer: None,
            leases: HashMap::new(),
            group_leases: HashMap::new(),
            attempts: Vec::new(),
            inbound: Vec::new(),
            probes: HashMap::new(),
            delivery: peer::Delivery::default(),
        }))
    }

    fn handle(&mut self, home: &Shared, token: &str, request: Request, time: i64) -> Result<Value> {
        let device = digest(token.as_bytes());
        let holding = match &request {
            Request::Sync { holding, .. } => *holding,
            _ => None,
        };
        let me = {
            let s = home
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("archive lock failed"))?;
            s.authorize(token)?;
            if let Request::Sync {
                ring_video: Some(enabled),
                ..
            } = &request
            {
                s.set_ring_video(device, *enabled, time)?;
            }
            if holding.is_none() {
                self.attach_member(home, &s, time)?;
            }
            s.account.id
        };
        self.expire_for(me, time)?;
        self.expire_rooms(Some(me), time)?;
        if let Some(id) = holding {
            // Expiry rechecked both parties and their selected device leases.
            // A delayed request must never alter a newer call or select a sibling.
            let current = self.position(me).map(|i| &self.live[i]);
            if !current.is_some_and(|c| {
                c.id == id && c.answered.is_some() && c.devices[c.side(me)] == Some(device)
            }) {
                if current.is_none_or(|c| c.id == id)
                    && let Some(member) = self.members.get_mut(&me)
                {
                    member.leases.remove(&device);
                }
                return Ok(Self::continuation());
            }
        }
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
        // Only the native owner proves audio liveness. A foreground owner
        // may advertise visual support for this exact answered event.
        let native = self
            .position(me)
            .filter(|&i| self.live[i].native_winner(me, device));
        let native_winner = native.is_some();
        if let Request::Sync {
            adopt_visual: Some(binding),
            media,
            ..
        } = &request
        {
            let i = native.ok_or(Denied::CallUnavailable)?;
            let call = &mut self.live[i];
            ensure!(
                call.id == binding.id
                    && call.answered.is_some()
                    && call.rings.event(device) == Some(binding.event)
                    // Both sides must have published audio setup. A route
                    // change can put their generation numbers out of step.
                    && call.signals.iter().all(Option::is_some)
                    && call.remote.as_ref().is_none_or(peer::Session::supports_media),
                Denied::CallUnavailable
            );
            if call.media.renew(1, *media, call.remote.is_none()) {
                call.changed(&self.members);
            }
        }
        let member = self.members.get_mut(&me).ok_or(Denied::CallUnavailable)?;
        if let Request::Group(op) = request {
            return self.group_command(me, device, token, op, time);
        }
        if holding.is_some() {
            member.group_leases.remove(&device);
        }
        if holding.is_none() {
            member
                .leases
                .retain(|_, lease| lease.until > time - RING_MS);
        }
        if !native_winner && let Request::Sync { media, .. } = &request {
            let caps = *media;
            member.leases.insert(
                device,
                Lease {
                    holding,
                    until: time + LEASE_MS,
                    media: caps,
                },
            );
            if let Some(i) = self.position(me) {
                let call = &mut self.live[i];
                let side = call.side(me);
                if call.answered.is_none()
                    && call.media.mode == Mode::Video
                    && call.devices[0] == Some(device)
                    && side == 0
                    && !caps.is_some_and(|m| m.video)
                {
                    // The caller restarted without video support. Do not let a
                    // later answer restore the original camera preference.
                    self.complete(i, time, "interrupted")?;
                } else if call.devices[side] == Some(device)
                    && call.media.renew(side, caps, call.remote.is_none())
                {
                    call.changed(&self.members);
                }
            }
        }
        // A delayed presentation receipt is not a foreground heartbeat.
        let renew = !native_winner && !matches!(request, Request::Ringing { .. });
        let after = self.apply(home, me, device, request, time, false)?;
        if renew
            && let Some(lease) = self.members.get_mut(&me).unwrap().leases.get_mut(&device)
            && lease.until > time
        {
            lease.until = time + LEASE_MS;
        }
        let member = &self.members[&me];
        let mut response = member.with(|s| {
            if holding.is_none() && member.ringer.is_some() && home.observer.is_some() {
                let registered = s.authorize_ring_status(device, time)?;
                let mut page = s.history(after)?;
                page["callsRing"] = json!(1);
                page["ringRegistered"] = json!(registered);
                return Ok(page);
            }
            s.authorize(token)?;
            if holding.is_some() {
                Ok(Self::continuation())
            } else {
                s.history(after)
            }
        })?;
        // The account list can be large. An idle heartbeat never visits
        // another archive, and visibility on one device cannot reveal a
        // sibling's connected call.
        let mut peers = Vec::new();
        let mut video_peers = Vec::new();
        if let Some(peer) = probe
            && !self.in_room(me)
            && !self.in_room(peer)
            && self.position(peer).is_none()
            && peer != me
            && self.members[&me].eligible(peer, Some(device), time, Mode::Voice)?
            && match self.members.get(&peer) {
                Some(member) => member.eligible(me, None, time, Mode::Voice)?,
                None => self.members[&me]
                    .probes
                    .get(&peer)
                    .is_some_and(|c| c.ready(time, Mode::Voice)),
            }
        {
            peers.push(peer);
            if self.members[&me].leases[&device].supports(Mode::Video, time)
                && match self.members.get(&peer) {
                    Some(member) => member.eligible(me, None, time, Mode::Video)?,
                    None => self.members[&me].probes[&peer].ready(time, Mode::Video),
                }
            {
                video_peers.push(peer);
            }
        }
        if holding.is_none()
            && self.members[&me]
                .leases
                .get(&device)
                .is_some_and(|lease| lease.media.is_some() && lease.until > time)
        {
            response["videoPeers"] = json!(video_peers);
        }
        response["active"] = Value::Null;
        if let Some(i) = self.position(me) {
            let call = &self.live[i];
            if let Some(active) = call.active(me, device, self, time) {
                let peer = call.parties[1 - call.side(me)];
                if !peers.contains(&peer) {
                    peers.push(peer);
                }
                response["active"] = active;
            }
        }
        response["peers"] = json!(peers);
        if holding.is_none() {
            response["callsGroupVoice"] = json!(1);
            response["callsRingback"] = json!(1);
            response["callsRingVideo"] = json!(1);
            response["callsAdoptVisual"] = json!(1);
        }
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
            ring_video: Some(enabled),
            media,
            adopt_visual,
            holding,
            ..
        } = &request
        {
            ensure!(
                holding.is_none()
                    && adopt_visual.is_none()
                    && (!enabled || media.is_some_and(|caps| caps.video)),
                Denied::Invalid
            );
        }
        if let Request::Sync {
            after: Some(seq), ..
        } = &request
        {
            ensure!((0..=MAX_SEQ).contains(seq), Denied::Invalid);
        }
        if let Request::Sync {
            adopt_visual: Some(_),
            media,
            holding,
            probe,
            ..
        } = &request
        {
            ensure!(
                holding.is_none() && probe.is_none() && media.is_some(),
                Denied::Invalid
            );
        }
        if let Request::Sync {
            probe: Some(peer),
            holding,
            ..
        } = &request
        {
            ensure!(holding.is_none(), Denied::Invalid);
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
            if (!hub.live.is_empty() || !hub.rooms.is_empty()) && !hub.ticking {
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
                            hub.ticking = !hub.live.is_empty() || !hub.rooms.is_empty();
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
    fn voice_archive_upgrades_and_accepts_older_writers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("account");
        let store = Store::open(&path, Some("Alice"))?;
        store
            .db
            .execute_batch("ALTER TABLE call_history DROP COLUMN mode;")?;
        let old_insert = "INSERT INTO call_history(id,peer,direction,started,ended,outcome)
            VALUES(?,?,'outgoing',1,2,'completed')";
        store.db.execute(
            old_insert,
            params![Uuid::new_v4().to_string(), store.account.id.to_string()],
        )?;
        drop(store);
        let store = Store::open(&path, None)?;
        store.db.execute(
            old_insert,
            params![Uuid::new_v4().to_string(), store.account.id.to_string()],
        )?;
        let history = store.history(None)?;
        assert_eq!(history["history"][0]["mode"], "voice");
        assert_eq!(history["history"][1]["mode"], "voice");
        Ok(())
    }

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
            adopt_visual: None,
            ring_video: None,
            holding: None,
            media: None,
            after: None,
            probe: None,
        };
        let now = now();
        // Only one millisecond remains on the laptop's foreground lease.
        hub.handle(&b, &laptop, sync(), now - LEASE_MS + 1)?;
        hub.handle(&a, &phone, sync(), now)?;
        let id = Uuid::new_v4();
        hub.handle(
            &a,
            &phone,
            Request::Invite {
                peer: bob,
                id,
                mode: Mode::Voice,
            },
            now,
        )?;
        wake.borrow_and_update();
        let t = now + RING_MS;
        // Receipt confirms the alert, not that the app is still foreground.
        hub.handle(&b, &laptop, Request::Ringing { id }, now)?;
        hub.expire(now + 2)?;
        assert!(
            hub.handle(
                &b,
                &laptop,
                Request::Accept {
                    id,
                    mode: Mode::Voice
                },
                now + 2
            )
            .is_err()
        );
        assert!(hub.position(bob).is_some());
        hub.expire(t)?;
        assert!(wake.has_changed()?);
        assert!(
            hub.handle(
                &b,
                &laptop,
                Request::Accept {
                    id,
                    mode: Mode::Voice
                },
                t
            )
            .is_err()
        );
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
        hub.handle(
            &a,
            &phone,
            Request::Invite {
                peer: bob,
                id,
                mode: Mode::Voice,
            },
            t,
        )?;
        hub.handle(
            &b,
            &laptop,
            Request::Accept {
                id,
                mode: Mode::Voice,
            },
            t,
        )?;
        let hold = || Request::Sync {
            adopt_visual: None,
            ring_video: None,
            holding: Some(id),
            media: None,
            probe: None,
            after: None,
        };
        let renewed = t + LEASE_MS - 1;
        hub.handle(&a, &phone, hold(), renewed)?;
        hub.handle(&b, &laptop, hold(), renewed)?;
        let t = renewed + 2;
        let continued = hub.handle(&a, &phone, hold(), t)?;
        assert_eq!(continued["active"]["id"], id.to_string());
        let laptop_id = b.store.lock().unwrap().devices()?[0].0.clone();
        b.store.lock().unwrap().revoke(&laptop_id)?;
        assert!(hub.handle(&b, &laptop, hold(), t).is_err());
        assert!(hub.handle(&a, &phone, hold(), t)?["active"].is_null());
        hub.handle(&a, &phone, sync(), t)?;
        hub.handle(&b, &sibling, sync(), t)?;
        let id = Uuid::new_v4();
        hub.handle(
            &a,
            &phone,
            Request::Invite {
                peer: bob,
                id,
                mode: Mode::Voice,
            },
            t,
        )?;
        drop(hub);
        drop(a);
        drop(b);
        let b = Shared::new(Store::open(&path, None)?);
        let page = b.calls.lock().unwrap().handle(
            &b,
            &sibling,
            Request::Sync {
                adopt_visual: None,
                ring_video: None,
                holding: None,
                media: None,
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
