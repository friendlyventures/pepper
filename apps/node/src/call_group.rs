//! Three-party voice signaling for accounts sharing one Hub. The group
//! creator signs the roster. Each person chooses their own device by joining.
use super::*;
#[path = "call_group_mesh.rs"]
mod mesh;
use mesh::Edge;

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Op {
    Sync {
        probe: Option<String>,
        after: Option<i64>,
    },
    Seen {
        through: i64,
    },
    Start {
        group: String,
        id: Uuid,
    },
    Join {
        id: Uuid,
    },
    Leave {
        id: Uuid,
    },
    Signal {
        id: Uuid,
        peer: EndpointId,
        edge: Uuid,
        generation: i64,
        data: String,
    },
    Ready {
        id: Uuid,
        peer: EndpointId,
        edge: Uuid,
        generation: i64,
        peer_generation: i64,
    },
    Failed {
        id: Uuid,
        peer: EndpointId,
        edge: Uuid,
    },
}

type Roster = ([EndpointId; 3], [u8; 32]);

#[derive(Default)]
struct Seat {
    device: Option<Device>,
    admitted: bool,
    done: bool,
}

pub(super) struct Room {
    id: Uuid,
    group: String,
    starter: EndpointId,
    started: i64,
    roster: Roster,
    seats: [Seat; 3],
    edges: Vec<Edge>,
}

impl Member {
    fn group_device(&self, store: &Store, device: Option<Device>, time: i64) -> Result<bool> {
        for (d, until) in &self.group_leases {
            if *until > time
                && device.is_none_or(|want| want == *d)
                && Store::authorized_digest(&store.db, d)?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

impl Store {
    fn mark_group_calls_seen(&self, through: i64) -> Result<()> {
        let latest: i64 = self.db.query_row(
            "SELECT coalesce(max(seq),0) FROM group_call_history WHERE ended IS NOT NULL",
            [],
            |r| r.get(0),
        )?;
        ensure!(
            (0..=latest.min(MAX_SEQ)).contains(&through),
            Denied::Invalid
        );
        // Each missed row is counted at most once as the account cursor advances.
        let changed = self.db.execute(
            "UPDATE group_call_cursor SET seen=?1, missed=missed-(
                 SELECT count(*) FROM group_call_history
                 WHERE outcome='missed' AND seq>group_call_cursor.seen AND seq<=?1
             ) WHERE singleton=1 AND seen<?1",
            [through],
        )?;
        if changed > 0 {
            self.notify_calls();
        }
        Ok(())
    }

    fn group_history(&self, after: Option<i64>) -> Result<Value> {
        let (seen, missed): (i64, i64) = self
            .db
            .query_row(
                "SELECT seen,missed FROM group_call_cursor WHERE singleton=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .unwrap_or_default();
        let order = if after.is_some() { "ASC" } else { "DESC" };
        let mut stmt = self.db.prepare(&format!(
            "SELECT seq,id,group_id,starter,started,joined,ended,outcome
            FROM group_call_history WHERE ended IS NOT NULL AND seq>? ORDER BY seq {order} LIMIT ?"
        ))?;
        let rows = stmt.query_map(params![after.unwrap_or_default(), PAGE as i64 + 1], |r| {
            Ok(json!({
                "seq":r.get::<_,i64>(0)?, "id":r.get::<_,String>(1)?, "group":r.get::<_,String>(2)?,
                "starter":r.get::<_,String>(3)?, "startedAt":r.get::<_,i64>(4)?,
                "joinedAt":r.get::<_,Option<i64>>(5)?, "endedAt":r.get::<_,i64>(6)?,
                "outcome":r.get::<_,String>(7)?
            }))
        })?;
        let mut rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = rows.len() > PAGE;
        rows.truncate(PAGE);
        if after.is_none() {
            rows.reverse();
        }
        Ok(
            json!({"version":1,"callsRevision":self.calls_revision.get(),"active":null,
            "eligible":null,"history":rows,"seen":seen,"missed":missed,"more":more}),
        )
    }
}

impl Room {
    fn index(&self, who: EndpointId) -> Option<usize> {
        self.roster
            .0
            .iter()
            .enumerate()
            .position(|(i, id)| *id == who && !self.seats[i].done)
    }
    fn finished(&self) -> bool {
        self.seats.iter().all(|s| s.done)
    }
    fn wake(&self, members: &HashMap<EndpointId, Member>) {
        for (i, who) in self.roster.0.iter().enumerate() {
            if !self.seats[i].done
                && let Some(m) = members.get(who)
            {
                m.wake()
            }
        }
    }
    fn record_end(
        &mut self,
        members: &HashMap<EndpointId, Member>,
        i: usize,
        time: i64,
        outcome: &str,
    ) -> Result<()> {
        if self.seats[i].done {
            return Ok(());
        }
        if let Some(m) = members.get(&self.roster.0[i])
            && m.db.upgrade().is_some()
        {
            m.with(|s| {
                if s.db.execute(
                    "UPDATE group_call_history SET ended=max(?,coalesce(joined,started)),outcome=?
                    WHERE id=? AND ended IS NULL",
                    params![time, outcome, self.id.to_string()],
                )? > 0
                {
                    s.notify_calls();
                }
                Ok(())
            })?;
        }
        self.seats[i].done = true;
        self.edges.retain(|e| !e.includes(i));
        Ok(())
    }
    fn close(
        &mut self,
        members: &HashMap<EndpointId, Member>,
        time: i64,
        outcome: &str,
    ) -> Result<()> {
        for i in 0..3 {
            self.record_end(members, i, time, outcome)?;
        }
        Ok(())
    }
    fn remove(
        &mut self,
        members: &HashMap<EndpointId, Member>,
        i: usize,
        time: i64,
        outcome: &str,
    ) -> Result<()> {
        self.record_end(members, i, time, outcome)?;
        // Never turn a pending third participant into a replacement peer.
        let live = self.seats.iter().filter(|s| !s.done).count();
        let admitted = self.seats.iter().filter(|s| s.admitted && !s.done).count();
        if admitted == 1 || live < 2 || (admitted == 0 && self.index(self.starter).is_none()) {
            for n in 0..3 {
                let status = if self.seats[n].admitted {
                    "completed"
                } else if self.seats[n].device.is_none() {
                    "missed"
                } else if self.roster.0[n] == self.starter {
                    "canceled"
                } else {
                    "interrupted"
                };
                self.record_end(members, n, time, status)?;
            }
        } else {
            self.connect(time);
            self.wake(members);
        }
        Ok(())
    }
    fn refresh(&mut self, members: &HashMap<EndpointId, Member>, time: i64) -> Result<()> {
        // Each archive is locked separately. A changed signed head, stale grant
        // or withdrawn membership invalidates the entire authorization.
        for i in 0..3 {
            let Some(m) = members.get(&self.roster.0[i]) else {
                return self.close(members, time, "interrupted");
            };
            let status = m.with(|s| {
                ensure!(
                    s.voice_roster(&self.group)? == self.roster,
                    Denied::CallUnavailable
                );
                m.group_device(s, self.seats[i].device, time)
            });
            match status {
                Err(_) => return self.close(members, time, "interrupted"),
                Ok(false) if !self.seats[i].done => self.remove(members, i, time, "interrupted")?,
                _ => {}
            }
            if self.finished() {
                return Ok(());
            }
        }
        for i in 0..3 {
            if !self.seats[i].done
                && self.seats[i].device.is_none()
                && time >= self.started + RING_MS
            {
                self.remove(members, i, time, "missed")?;
            }
        }
        if let Some(e) = self.edges.iter().position(|e| e.expired(time)) {
            self.failed(members, e, time)?;
        }
        for edge in &mut self.edges {
            edge.prune(time);
        }
        Ok(())
    }
    fn active(&self, who: EndpointId, device: Device, member: &Member, time: i64) -> Option<Value> {
        let i = self.index(who)?;
        let seat = &self.seats[i];
        let until = *member.group_leases.get(&device)?;
        if until <= time || seat.device.is_some_and(|d| d != device) {
            return None;
        }
        let mut admitted = vec![];
        let mut joining = vec![];
        for (n, other) in self.seats.iter().enumerate() {
            if !other.done && other.device.is_some() {
                if other.admitted {
                    admitted.push(self.roster.0[n]);
                } else {
                    joining.push(self.roster.0[n]);
                }
            }
        }
        let edges: Vec<_> = self
            .edges
            .iter()
            .filter(|e| e.includes(i))
            .map(|e| e.view(i, &self.roster.0))
            .collect();
        let state = if seat.device.is_none() {
            "invited"
        } else if seat.admitted {
            "connected"
        } else if edges.is_empty() {
            "waiting"
        } else {
            "joining"
        };
        let expires = if seat.device.is_none() {
            until.min(self.started + RING_MS)
        } else {
            until
        };
        Some(
            json!({"id":self.id,"group":self.group,"starter":self.starter,"startedAt":self.started,
            "expiresAt":expires,"state":state,"members":admitted,"joining":joining,"edges":edges}),
        )
    }
}

impl Hub {
    pub(super) fn in_room(&self, who: EndpointId) -> bool {
        self.rooms.iter().any(|r| r.index(who).is_some())
    }
    pub(in crate::store) fn expire_rooms(
        &mut self,
        account: Option<EndpointId>,
        time: i64,
    ) -> Result<()> {
        for room in &mut self.rooms {
            if account.is_none_or(|a| room.index(a).is_some()) {
                room.refresh(&self.members, time)?;
            }
        }
        self.rooms.retain(|r| !r.finished());
        Ok(())
    }
    fn check_group(
        &self,
        me: EndpointId,
        device: Device,
        group: &str,
        time: i64,
    ) -> Result<Roster> {
        ensure!(
            group.len() <= 128 && self.position(me).is_none() && !self.in_room(me),
            Denied::CallUnavailable
        );
        let roster = self.members[&me].with(|s| s.voice_roster(group))?;
        ensure!(roster.0.contains(&me), Denied::CallUnavailable);
        for id in roster.0 {
            let member = self.members.get(&id).ok_or(Denied::CallUnavailable)?;
            ensure!(
                self.position(id).is_none() && !self.in_room(id),
                Denied::CallUnavailable
            );
            member.with(|s| {
                ensure!(
                    (me == id || s.voice_roster(group)? == roster)
                        && member.group_device(s, (me == id).then_some(device), time)?,
                    Denied::CallUnavailable
                );
                Ok(())
            })?;
        }
        Ok(roster)
    }
    fn start_group(
        &mut self,
        me: EndpointId,
        device: Device,
        id: Uuid,
        group: String,
        time: i64,
    ) -> Result<()> {
        ensure!(id.get_version_num() == 4, Denied::Invalid);
        let duplicate: bool = self.members[&me].with(|s| {
            Ok(s.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_call_history WHERE id=? AND group_id=? AND starter=?)",
                params![id.to_string(), group, me.to_string()],
                |r| r.get(0),
            )?)
        })?;
        if duplicate {
            return Ok(());
        }
        let caller = self.members.get_mut(&me).unwrap();
        caller.attempts.retain(|t| *t > time - 60_000);
        ensure!(caller.attempts.len() < 6, Denied::Capacity);
        caller.attempts.push(time);
        let roster = self
            .check_group(me, device, &group, time)
            .map_err(|_| Denied::CallUnavailable)?;
        let mut room = Room {
            id,
            group,
            starter: me,
            started: time,
            roster,
            seats: Default::default(),
            edges: vec![],
        };
        let starter = room.index(me).unwrap();
        room.seats[starter].device = Some(device);
        for (i, who) in roster.0.into_iter().enumerate() {
            let result = self.members[&who].with(|s| {
                ensure!(s.prior(id)?.is_none(), Denied::CallUnavailable);
                s.db.execute(
                    "INSERT INTO group_call_history(id,group_id,starter,started,joined)
                    VALUES(?,?,?,?,?)",
                    params![
                        id.to_string(),
                        room.group,
                        me.to_string(),
                        time,
                        (me == who).then_some(time)
                    ],
                )?;
                Ok(())
            });
            if result.is_err() {
                for old in &roster.0[..i] {
                    self.members[old].with(|s| {
                        s.db.execute(
                            "DELETE FROM group_call_history WHERE id=? AND ended IS NULL",
                            [id.to_string()],
                        )?;
                        Ok(())
                    })?;
                }
                return Err(Denied::CallUnavailable.into());
            }
        }
        room.wake(&self.members);
        self.rooms.push(room);
        Ok(())
    }
    pub(super) fn group_command(
        &mut self,
        me: EndpointId,
        device: Device,
        token: &str,
        op: Op,
        time: i64,
    ) -> Result<Value> {
        let mut after = None;
        let mut eligible = None;
        match op {
            Op::Sync {
                probe,
                after: cursor,
            } => {
                ensure!(
                    cursor.is_none_or(|s| (0..=MAX_SEQ).contains(&s)),
                    Denied::Invalid
                );
                after = cursor;
                let m = self.members.get_mut(&me).unwrap();
                m.group_leases.retain(|_, t| *t > time);
                if !m
                    .leases
                    .get(&device)
                    .is_some_and(|l| l.holding.is_some() && l.until > time)
                {
                    m.group_leases.insert(device, time + LEASE_MS);
                }
                if let Some(g) = probe
                    && self.check_group(me, device, &g, time).is_ok()
                {
                    eligible = Some(g)
                }
            }
            Op::Seen { through } => self.members[&me].with(|s| {
                s.authorize(token)?;
                s.mark_group_calls_seen(through)
            })?,
            Op::Start { id, group } => self.start_group(me, device, id, group, time)?,
            op => {
                let id = match op {
                    Op::Join { id }
                    | Op::Leave { id }
                    | Op::Signal { id, .. }
                    | Op::Ready { id, .. }
                    | Op::Failed { id, .. } => id,
                    _ => unreachable!(),
                };
                let m = &self.members[&me];
                ensure!(
                    m.group_leases.get(&device).is_some_and(|t| *t > time),
                    Denied::CallUnavailable
                );
                let room = self
                    .rooms
                    .iter_mut()
                    .find(|r| r.id == id && r.index(me).is_some());
                if let Some(r) = room {
                    let i = r.index(me).unwrap();
                    ensure!(
                        r.seats[i].device.is_none_or(|d| d == device),
                        Denied::CallUnavailable
                    );
                    match op {
                        Op::Join { .. } if r.seats[i].device.is_none() => {
                            m.with(|s| {
                                let affected = s.db.execute(
                                    "UPDATE group_call_history SET joined=? WHERE id=? AND ended IS NULL",
                                    params![time, id.to_string()],
                                )?;
                                ensure!(affected == 1, Denied::CallUnavailable);
                                Ok(())
                            })?;
                            r.seats[i].device = Some(device);
                            r.connect(time);
                            r.wake(&self.members);
                        }
                        Op::Join { .. } => {}
                        Op::Leave { .. } => {
                            let status = if r.seats[i].device.is_none() {
                                "declined"
                            } else if r.seats[i].admitted {
                                "completed"
                            } else {
                                "canceled"
                            };
                            r.remove(&self.members, i, time, status)?;
                        }
                        _ => r.exchange(&self.members, i, op, time)?,
                    }
                    self.rooms.retain(|r| !r.finished());
                } else {
                    ensure!(matches!(op, Op::Leave { .. }), Denied::CallUnavailable);
                    let ended: bool = m.with(|s| {
                        Ok(s.db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM group_call_history WHERE id=? AND ended IS NOT NULL)",
                            [id.to_string()],
                            |r| r.get(0),
                        )?)
                    })?;
                    ensure!(ended, Denied::CallUnavailable);
                }
            }
        }
        let m = &self.members[&me];
        let mut response = m.with(|s| {
            s.authorize(token)?;
            s.group_history(after)
        })?;
        response["eligible"] = json!(eligible);
        if let Some(active) = self
            .rooms
            .iter()
            .find_map(|r| r.active(me, device, m, time))
        {
            response["active"] = active;
        }
        Ok(response)
    }
}
