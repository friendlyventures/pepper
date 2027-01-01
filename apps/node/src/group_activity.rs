//! One receipt per original recipient. Only the author sees acknowledgments.
//! Receipt work survives restarts, typing exists only in memory.
use super::{Denied, Shared, Store, activity::read_time, digest, now, push, typing};
use anyhow::{Result, ensure};
use iroh::{Endpoint, EndpointId, endpoint::Connection};
use pepper_relays::Relays;
use rusqlite::{Connection as Db, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::{Duration, Instant},
};
use tokio::{
    task::JoinSet,
    time::{interval, timeout},
};
use uuid::Uuid;

pub(crate) const PROTOCOL: &[u8] = b"pepper/group-activity/1";
pub(crate) const TIMED_PROTOCOL: &[u8] = b"pepper/group-activity/2";

pub(super) fn initialize(db: &Db) -> Result<()> {
    db.execute_batch(
        "
     CREATE TABLE IF NOT EXISTS group_receipts(
        message TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
        peer TEXT NOT NULL, local_grant TEXT NOT NULL, peer_grant TEXT NOT NULL,
        phase INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(message,peer)
     ) STRICT;
     CREATE INDEX IF NOT EXISTS group_pending_receipts
       ON group_receipts(peer,local_grant,peer_grant) WHERE pending=1;
     CREATE TABLE IF NOT EXISTS group_storage(
        group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
        local_grant TEXT NOT NULL, peer_grant TEXT NOT NULL, through INTEGER NOT NULL,
        PRIMARY KEY(group_id,local_grant,peer_grant)
     ) STRICT;
     CREATE VIEW IF NOT EXISTS group_routes AS
       SELECT c.id AS chat,c.grant AS local_grant,p.id AS peer,p.grant AS peer_grant
       FROM group_chats c JOIN group_members p ON c.id=p.group_id
       WHERE c.state='joined' AND p.pending=0 AND EXISTS(
          SELECT 1 FROM group_members m WHERE m.group_id=c.id AND m.grant=c.grant AND m.pending=0
       );
    ",
    )?;
    if !db.column_exists(None, "group_receipts", "read_at")? {
        db.execute_batch("ALTER TABLE group_receipts ADD COLUMN read_at INTEGER;")?;
    }
    Ok(())
}

// Insert in the same transaction as the post, from its verified roster revision.
// For a received post keep only the return path to its author. A post sent
// before we joined has no such path, even when it appears in our history.
pub(super) fn record(
    db: &Db,
    g: &str,
    id: Uuid,
    author: EndpointId,
    me: EndpointId,
    audience: impl Iterator<Item = (EndpointId, Uuid)>,
) -> Result<()> {
    let members: Vec<_> = audience.collect();
    let Some((_, local)) = members.iter().find(|(account, _)| *account == me) else {
        return Ok(());
    };
    let local = local.to_string();
    if author != me
        && !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_chats WHERE id=? AND grant=?)",
            params![g, local],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(());
    }
    let mut insert = db.prepare_cached(
        "INSERT INTO group_receipts(message,peer,local_grant,peer_grant) VALUES(?,?,?,?)",
    )?;
    for (peer, grant) in members {
        if peer != me && (author == me || peer == author) {
            insert.execute(params![
                id.to_string(),
                peer.to_string(),
                local,
                grant.to_string()
            ])?;
        }
    }
    Ok(())
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Route {
    group: String,
    peer: EndpointId,
    local_grant: Uuid,
    peer_grant: Uuid,
}

impl Route {
    fn active(&self, db: &Db) -> Result<bool> {
        Ok(db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_routes WHERE chat=? AND peer=? AND local_grant=? AND peer_grant=?
               AND peer NOT IN (SELECT id FROM retired_peers))",
            params![self.group,self.peer.to_string(),self.local_grant.to_string(),self.peer_grant.to_string()],
            |row|row.get(0))?)
    }

    // Both device receipts and node storage confirmations advance the same
    // row. Keep the original audience intact even if someone leaves.
    fn advance(
        &self,
        db: &Db,
        author: EndpointId,
        id: &str,
        read: bool,
        read_at: Option<i64>,
    ) -> Result<()> {
        if db
            .prepare_cached(
                "UPDATE group_receipts SET phase=?1,read_at=?8 WHERE message=?2 AND peer=?3
             AND phase<?1 AND local_grant=?4 AND peer_grant=?5 AND EXISTS(
                SELECT 1 FROM group_messages WHERE group_id=?6 AND sender=?7 AND id=?2)",
            )?
            .execute(params![
                if read { 2 } else { 1 },
                id,
                self.peer.to_string(),
                self.local_grant.to_string(),
                self.peer_grant.to_string(),
                self.group,
                author.to_string(),
                read_at
            ])?
            == 0
        {
            return Ok(());
        }
        let minimum: i64 = db
            .prepare_cached("SELECT min(phase) FROM group_receipts WHERE message=?")?
            .query_row([id], |row| row.get(0))?;
        if minimum > 0 {
            let status = if minimum == 2 { "read" } else { "delivered" };
            db.prepare_cached(
                "UPDATE group_messages SET status=?1,cursor=(SELECT cursor+1 FROM group_high)
                 WHERE id=?2 AND (status='sent' OR (status='delivered' AND ?1='read'))",
            )?
            .execute(params![status, id])?;
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Activity {
    devices: HashMap<String, typing::Devices>,
    outgoing: HashMap<Route, (Instant, bool)>,
    incoming: HashMap<Route, Instant>,
}

#[derive(Default)]
pub(super) struct GroupTypers {
    pub remaining: BTreeMap<String, u64>,
    pub members: BTreeMap<String, BTreeMap<String, u64>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    group: String,
    from: Uuid,
    to: Uuid,
    typing: Option<bool>,
    receipts: Vec<Receipt>,
}

// Preserve the original [id, bool] encoding for delivery and unknown times.
// Negotiated peers can send [id, epoch_ms] instead of [id, true].
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Receipt {
    Legacy(Uuid, bool),
    TimedRead(Uuid, i64),
}

impl Receipt {
    fn parts(self) -> (Uuid, bool, Option<i64>) {
        match self {
            Self::Legacy(id, read) => (id, read, None),
            Self::TimedRead(id, at) => (id, true, Some(at)),
        }
    }
}

impl Store {
    // A peer's committed prefix is contiguous. Reconcile only the newly
    // confirmed range of our own stream, bounded even on the first exchange
    // after an upgrade. A true result schedules another pass.
    pub(crate) fn group_stored(
        &self,
        g: &str,
        peer: EndpointId,
        grant: Uuid,
        sequence: i64,
    ) -> Result<bool> {
        let local = grant.to_string();
        let progress = self
            .db
            .query_row(
                "SELECT a.peer_grant,coalesce(s.through,0) FROM group_routes a
             LEFT JOIN group_storage s ON s.group_id=a.chat
                AND s.local_grant=a.local_grant AND s.peer_grant=a.peer_grant
             WHERE a.chat=? AND a.peer=? AND a.local_grant=?
             AND NOT EXISTS(SELECT 1 FROM retired_peers WHERE id=a.peer)",
                params![g, peer.to_string(), local],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        let Some((remote, previous)) = progress else {
            return Ok(false);
        };
        if sequence <= previous {
            return Ok(false);
        }
        let route = Route {
            group: g.to_owned(),
            peer,
            local_grant: grant,
            peer_grant: remote.parse()?,
        };
        let tx = self.db.unchecked_transaction()?;
        let end = sequence.min(previous.saturating_add(256));
        // Only message creations have a matching operation in group_messages.
        // Edits, roster changes, deletions and renames confer no receipt.
        let ids = tx
            .prepare_cached(
                "SELECT m.id FROM group_posts p JOIN group_messages m
             ON m.group_id=p.group_id AND m.sender=p.author AND m.operation=p.operation
             WHERE p.group_id=? AND p.grant=? AND p.seq>? AND p.seq<=? ORDER BY p.seq",
            )?
            .query_map(params![g, local, previous, end], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in ids {
            route.advance(&tx, self.account.id, &id, false, None)?;
        }
        tx.execute(
            "INSERT INTO group_storage VALUES(?,?,?,?)
             ON CONFLICT(group_id,local_grant,peer_grant) DO UPDATE SET through=excluded.through",
            params![g, local, remote, end],
        )?;
        tx.commit()?;
        Ok(sequence > end)
    }

    pub(super) fn group_typing(&mut self, g: &str, device: [u8; 32], active: bool) -> Result<()> {
        self.joined(g)?;
        let now = Instant::now();
        if !self
            .group_activity
            .devices
            .entry(g.to_owned())
            .or_default()
            .publish(device, active, now)
        {
            return Ok(());
        }
        let mut routes = self.db.prepare_cached(
            "SELECT peer,local_grant,peer_grant FROM group_routes WHERE chat=? AND peer!=?
               AND peer NOT IN (SELECT id FROM retired_peers)",
        )?;
        let mut rows = routes.query(params![g, self.account.id.to_string()])?;
        let expires = now + typing::QUEUE_TTL;
        while let Some(row) = rows.next()? {
            let route = Route {
                group: g.to_owned(),
                peer: row.get_ref(0)?.as_str()?.parse()?,
                local_grant: row.get_ref(1)?.as_str()?.parse()?,
                peer_grant: row.get_ref(2)?.as_str()?.parse()?,
            };
            self.group_activity
                .outgoing
                .insert(route, (expires, active));
        }
        Ok(())
    }

    pub(super) fn group_typers(&self) -> Result<GroupTypers> {
        let now = Instant::now();
        let mut groups = GroupTypers::default();
        for (route, &until) in &self.group_activity.incoming {
            if let Some(ms) = typing::remaining_ms(until, now)
                && route.peer != self.account.id
                && route.active(&self.db)?
            {
                // Publish only the public member ID, never the membership grants.
                // A leave/rejoin invalidates the old route even for the same ID.
                groups
                    .members
                    .entry(route.group.clone())
                    .or_default()
                    .insert(route.peer.to_string(), ms);
                let latest = groups.remaining.entry(route.group.clone()).or_default();
                *latest = (*latest).max(ms);
            }
        }
        self.append_group_bot_typing(&mut groups);
        Ok(groups)
    }

    // A relay may deliver a whole batch from several authors. Clear only
    // the grants that actually contributed a new message, never the relay.
    pub(super) fn group_messages_arrived(&mut self, g: &str, authors: &HashSet<Uuid>) {
        if !authors.is_empty() {
            self.group_activity
                .incoming
                .retain(|route, _| route.group != g || !authors.contains(&route.peer_grant));
        }
    }

    pub(super) fn group_receipts(
        &mut self,
        g: &str,
        ids: &[Uuid],
        read: bool,
        mut read_at: HashMap<Uuid, i64>,
        alert_entries: HashMap<Uuid, i64>,
    ) -> Result<()> {
        ensure!(
            ids.len() <= 100
                && read_at.len() <= ids.len()
                && read_at.keys().all(|id| ids.contains(id))
                && alert_entries.len() <= ids.len()
                && alert_entries
                    .iter()
                    .all(|(id, entry)| ids.contains(id) && *entry > 0),
            Denied::Invalid
        );
        let current = now();
        for at in read_at.values_mut() {
            *at = read_time(Some(*at), current).unwrap_or(current);
        }
        let ids = serde_json::to_string(ids)?;
        let tx = self.db.transaction()?;
        // Only ack posts received under our active grant. Never mutate the
        // author's own per-recipient rows via this device-facing method.
        tx.execute(
            "UPDATE group_receipts SET phase=?1,pending=1,
               read_at=CASE WHEN ?1=2 THEN coalesce(json_extract(?4,'$.' || message),?5) END
             WHERE phase<?1 AND message IN (SELECT value FROM json_each(?2))
             AND EXISTS(SELECT 1 FROM group_messages m JOIN group_routes a ON a.chat=m.group_id
               WHERE m.id=group_receipts.message AND m.group_id=?3 AND m.sender=a.peer
               AND a.peer=group_receipts.peer AND a.peer_grant=group_receipts.peer_grant
               AND a.local_grant=group_receipts.local_grant)",
            params![
                if read { 2 } else { 1 },
                ids,
                g,
                serde_json::to_string(&read_at)?,
                current
            ],
        )?;
        // New clients acknowledge the exact edit. For a legacy receipt
        // without a revision, only accept a read recorded after the alert.
        if read
            && tx.execute(
                "UPDATE group_messages SET unread=0 WHERE group_id=?1 AND unread=1
             AND id IN (SELECT value FROM json_each(?2))
             AND NOT EXISTS(SELECT 1 FROM group_edit_alerts e WHERE e.message=group_messages.id
                AND CASE WHEN json_extract(?3,'$.' || e.message) IS NOT NULL
                    THEN json_extract(?3,'$.' || e.message) <> e.entry
                    ELSE coalesce(json_extract(?4,'$.' || e.message),0) < e.alerted END)
             AND EXISTS(SELECT 1 FROM group_chats WHERE id=?1 AND state='joined')",
                params![
                    g,
                    ids,
                    serde_json::to_string(&alert_entries)?,
                    serde_json::to_string(&read_at)?
                ],
            )? > 0
        {
            push::queue_refresh(&tx, now())?;
        }
        tx.commit()?;
        Ok(())
    }

    fn pending_routes(&mut self) -> Result<HashSet<Route>> {
        let mut routes = HashSet::new();
        if self.is_deleted()? {
            return Ok(routes);
        }
        let now = Instant::now();
        self.group_activity
            .outgoing
            .retain(|_, (until, _)| *until > now);
        self.group_activity.incoming.retain(|_, until| *until > now);
        self.group_activity
            .devices
            .retain(|_, devices| devices.live(now));
        routes.extend(self.group_activity.outgoing.keys().cloned());
        // Idle polling touches only the partial index. With a backlog, probe
        // once per active route rather than walking every outstanding receipt.
        if !self
            .db
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM group_receipts WHERE pending=1)")?
            .query_row([], |row| row.get::<_, bool>(0))?
        {
            return Ok(routes);
        }
        let mut stmt = self.db.prepare_cached(
            "SELECT chat,peer,local_grant,peer_grant FROM group_routes a
             WHERE a.peer NOT IN (SELECT id FROM retired_peers)
               AND EXISTS(SELECT 1 FROM group_receipts r JOIN group_messages m ON m.id=r.message
               WHERE r.pending=1 AND r.peer=a.peer AND r.local_grant=a.local_grant
               AND r.peer_grant=a.peer_grant AND m.group_id=a.chat)",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            routes.insert(Route {
                group: row.get(0)?,
                peer: row.get_ref(1)?.as_str()?.parse()?,
                local_grant: row.get_ref(2)?.as_str()?.parse()?,
                peer_grant: row.get_ref(3)?.as_str()?.parse()?,
            });
        }
        Ok(routes)
    }

    fn next_update(&mut self, r: &Route) -> Result<Option<Update>> {
        if self.is_deleted()? || !r.active(&self.db)? {
            self.group_activity.outgoing.remove(r);
            return Ok(None);
        }
        let mut stmt=self.db.prepare_cached(
            "SELECT r.message, r.phase=2, r.read_at FROM group_receipts r JOIN group_messages m ON m.id=r.message
             WHERE r.pending=1 AND r.peer=? AND m.group_id=? AND r.local_grant=? AND r.peer_grant=? LIMIT 100")?;
        let mut rows = stmt.query(params![
            r.peer.to_string(),
            r.group,
            r.local_grant.to_string(),
            r.peer_grant.to_string()
        ])?;
        let mut receipts = vec![];
        while let Some(row) = rows.next()? {
            let id = row.get_ref(0)?.as_str()?.parse()?;
            receipts.push(match (row.get(1)?, row.get(2)?) {
                (true, Some(at)) => Receipt::TimedRead(id, at),
                (read, _) => Receipt::Legacy(id, read),
            });
        }
        // A typing hint need not be retried. Take only the latest value and
        // leave any further changes queued during this network round trip.
        let typing = self
            .group_activity
            .outgoing
            .remove(r)
            .filter(|(until, _)| *until > Instant::now())
            .map(|(_, active)| active);
        if typing.is_none() && receipts.is_empty() {
            return Ok(None);
        }
        Ok(Some(Update {
            group: r.group.clone(),
            from: r.local_grant,
            to: r.peer_grant,
            receipts,
            typing,
        }))
    }

    fn update_sent(&mut self, peer: EndpointId, update: Update) -> Result<()> {
        let tx = self.db.transaction()?;
        for receipt in update.receipts {
            let (id, read, _) = receipt.parts();
            // A read that raced a delivered acknowledgment stays queued.
            tx.execute("UPDATE group_receipts SET pending=0 WHERE message=? AND peer=? AND phase=? AND pending=1",
                params![id.to_string(),peer.to_string(),if read{2}else{1}])?;
        }
        tx.commit()?;
        Ok(())
    }

    fn receive_update(&mut self, peer: EndpointId, update: Update) -> Result<()> {
        ensure!(peer != self.account.id && update.receipts.len() <= 100);
        let route = Route {
            group: update.group,
            peer,
            local_grant: update.to,
            peer_grant: update.from,
        };
        ensure!(!self.is_deleted()? && route.active(&self.db)?);
        let tx = self.db.transaction()?;
        let current = now();
        for receipt in update.receipts {
            let (id, read, at) = receipt.parts();
            route.advance(
                &tx,
                self.account.id,
                &id.to_string(),
                read,
                read_time(at, current),
            )?;
        }
        tx.commit()?;
        if let Some(active) = update.typing {
            if active {
                self.group_activity
                    .incoming
                    .insert(route, Instant::now() + typing::TTL);
            } else if self.group_activity.incoming.remove(&route).is_none() {
                return Ok(());
            }
            self.notify_devices();
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn transfer_typing(&mut self, group: &str, to: &mut Store) -> Result<()> {
        self.group_typing(group, [0; 32], true)?;
        let route = self
            .pending_routes()?
            .into_iter()
            .find(|r| r.group == group && r.peer == to.account.id)
            .unwrap();
        let wire = serde_json::to_vec(&self.next_update(&route)?.unwrap())?;
        to.receive_update(self.account.id, serde_json::from_slice(&wire)?)
    }
}

pub(crate) async fn accept(db: Shared, connection: Connection) -> Result<()> {
    let peer = connection.remote_id();
    let (mut send, mut recv) = connection.accept_bi().await?;
    let bytes = recv.read_to_end(8192).await?;
    let update = serde_json::from_slice(&bytes)?;
    db.run(move |s| s.receive_update(peer, update)).await?;
    send.write_all(&digest(&bytes)).await?;
    send.finish()?;
    connection.closed().await;
    Ok(())
}

async fn transmit(db: Shared, endpoint: Endpoint, relays: Relays, r: Route) -> Result<()> {
    let peer = r.peer;
    let conn = crate::federation::connect_peer(
        &endpoint,
        relays.address(peer),
        &[TIMED_PROTOCOL, PROTOCOL],
    )
    .await?;
    ensure!(conn.remote_id() == peer);
    let (mut send, mut recv) = conn.open_bi().await?;
    let Some(mut update) = db.run(move |s| s.next_update(&r)).await? else {
        return Ok(());
    };
    if crate::federation::peer_protocol(conn.alpn()) == PROTOCOL {
        for receipt in &mut update.receipts {
            if let Receipt::TimedRead(id, _) = receipt {
                *receipt = Receipt::Legacy(*id, true);
            }
        }
    }
    let bytes = serde_json::to_vec(&update)?;
    send.write_all(&bytes).await?;
    send.finish()?;
    ensure!(recv.read_to_end(32).await? == digest(&bytes));
    conn.close(0u32.into(), b"acknowledged");
    db.run(move |s| s.update_sent(peer, update)).await
}

pub(crate) async fn dispatch(db: Shared, endpoint: Endpoint, relays: Relays) -> ! {
    let mut tick = interval(Duration::from_millis(250));
    let mut active = HashSet::new();
    let mut retry = HashMap::new();
    let mut jobs = JoinSet::<(Route, bool)>::new();
    loop {
        tokio::select! {
            Some(result)=jobs.join_next()=>{
                let Ok((route,success))=result else { continue };
                active.remove(&route);
                if !success {retry.insert(route,Instant::now()+Duration::from_secs(5));}
            }
            _=tick.tick()=>{
                if jobs.len()>=16{continue}
                retry.retain(|_,until|*until>Instant::now());
                let Ok(routes)=db.run(Store::pending_routes).await else {continue};
                for route in routes{
                    if jobs.len()>=16 {break}
                    if retry.contains_key(&route)||!active.insert(route.clone()){continue}
                    let job=transmit(db.clone(),endpoint.clone(),relays.clone(),route.clone());
                    jobs.spawn(async move{
                        let result=timeout(Duration::from_secs(4),job).await;
                        (route,matches!(result,Ok(Ok(()))))
                    });
                }
            }
        }
    }
}
