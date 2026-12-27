//! Short-lived foreground leases only. Sync, notification handling and an
//! always-on node do not imply that a person is using a client.
use super::{Denied, Shared, Store, activity::Update, digest};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, params};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Notify;

const LEASE: Duration = Duration::from_secs(35);
const LAST_SEEN_WINDOW: Duration = Duration::from_secs(24 * 60 * 60);
const MINUTE_MS: i64 = 60_000;
const WINDOW_MINUTES: i64 = LAST_SEEN_WINDOW.as_secs() as i64 / 60;
const FLUSH_DELAY: Duration = Duration::from_secs(1);
const BATCH: usize = 256;

// Use the existing presence worker for checkpoints and expiry. No polling
// or separate task is needed when the local devices are all offline.
#[derive(Default)]
pub struct PresenceWake {
    changed: Notify,
    cleanup: Mutex<Option<Instant>>,
}

impl PresenceWake {
    pub fn notify_one(&self) {
        self.changed.notify_one();
    }

    pub async fn notified(&self) {
        let deadline = *self.cleanup.lock().unwrap();
        if let Some(at) = deadline {
            let _ = tokio::time::timeout_at(at.into(), self.changed.notified()).await;
        } else {
            self.changed.notified().await;
        }
    }
}

struct Contact {
    online_until: Option<Instant>,
    expires: Instant,
    minute: i64,
}

impl Contact {
    fn next_change(&self) -> Instant {
        self.online_until.unwrap_or(self.expires)
    }
}

#[derive(Default)]
pub(super) struct Presence {
    wake: Arc<PresenceWake>,
    devices: HashMap<[u8; 32], Instant>,
    contacts: HashMap<EndpointId, Contact>,
    // One deadline per contact, even during a burst of renewals.
    deadlines: BTreeSet<(Instant, EndpointId)>,
    dirty: BTreeMap<EndpointId, Option<i64>>,
    flush_at: Option<Instant>,
    advertised: Option<Instant>,
    pending: HashSet<EndpointId>,
    clear_deadline: Option<Instant>,
}

#[cfg(test)]
#[test]
fn presence_expires_and_checks_both_identities() -> Result<()> {
    use iroh::SecretKey;
    let root = tempfile::tempdir()?;
    let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
    let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
    let (a, b) = (alice.account.id, bob.account.id);
    alice.peer(b, "Bob")?;
    bob.peer(a, "Alice")?;
    let key = alice.test_device()?;
    let mut wake = bob.subscribe(&bob.test_device()?)?;
    let unknown = SecretKey::from_bytes(&[42; 32]).public();
    assert!(bob.receive_activity(unknown, Update::presence(10)).is_err());
    assert!(bob.receive_activity(a, Update::presence(255)).is_err());
    assert!(bob.sync(0)?.online.is_empty());
    assert!(bob.sync(0)?.last_seen_minutes.is_empty());
    alice.device_presence(&key, true)?;
    assert!(alice.waiting_presence()?.0.contains(&b));
    bob.receive_activity(a, alice.next_presence(b)?.unwrap())?;
    assert!(wake.has_changed()?);
    wake.borrow_and_update();
    bob.receive_activity(a, Update::presence(10))?;
    assert!(!wake.has_changed()?);
    assert_eq!(bob.sync(0)?.online, vec![a]);
    assert!(bob.sync(0)?.last_seen_minutes.is_empty());

    // Revocation may come from a different process. No additional device
    // request is needed to broadcast the withdrawal.
    let cli = Store::open(&root.path().join("alice"), None)?;
    cli.revoke(&cli.devices()?[0].0)?;
    assert!(alice.device_presence(&key, true).is_err());
    assert!(alice.waiting_presence()?.0.contains(&b));
    bob.receive_activity(a, alice.next_presence(b)?.unwrap())?;
    assert!(bob.sync(0)?.online.is_empty());
    assert_eq!(
        serde_json::to_value(bob.sync(0)?)?["lastSeenMinutes"][a.to_string()],
        0
    );

    // An older frame must not resurrect the lease after the withdrawal.
    bob.receive_activity(a, Update::presence(20))?;
    assert!(bob.sync(0)?.online.is_empty());
    bob.receive_activity(a, Update::presence(35))?;
    assert_eq!(bob.sync(0)?.online, vec![a]);
    wake.borrow_and_update();
    bob.maintain_presence(Instant::now() + LEASE);
    assert!(bob.waiting_presence()?.1);
    assert!(wake.has_changed()?);
    assert!(bob.sync(0)?.online.is_empty());
    assert!(bob.sync(0)?.last_seen_minutes.contains_key(&a.to_string()));
    bob.retire_peer(a)?;
    assert!(bob.sync(0)?.last_seen_minutes.is_empty());
    drop(bob);
    assert!(
        Store::open(&root.path().join("bob"), None)?
            .sync(0)?
            .last_seen_minutes
            .is_empty()
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn last_seen_uses_renewal_time_and_expires_without_a_clear() {
    let peer = iroh::SecretKey::from_bytes(&[42; 32]).public();
    let mut presence = Presence::default();
    let renewal = Instant::now();
    // A delayed lease arrives with only five seconds remaining.
    presence.observe(
        peer,
        Duration::from_secs(5),
        renewal + Duration::from_secs(30),
        super::now(),
    );
    let minute = renewal + Duration::from_secs(60);
    let (online, seen) = presence.snapshot(minute);
    assert!(online.is_empty());
    assert_eq!(seen[&peer.to_string()], 1);
    presence.observe(peer, Duration::ZERO, minute, super::now());
    assert_eq!(presence.snapshot(minute).1, seen);
    assert!(presence.snapshot(renewal + LAST_SEEN_WINDOW).1.is_empty());
    presence.expire(minute);
    assert_eq!(
        presence.deadlines.first().map(|entry| entry.0),
        Some(renewal + LAST_SEEN_WINDOW)
    );
    presence.expire(renewal + LAST_SEEN_WINDOW);
    assert!(presence.contacts.is_empty());
    assert!(presence.deadlines.is_empty());
}

#[cfg(test)]
#[tokio::test]
async fn checkpoint_is_private_and_restores_only_offline_age() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let peer = iroh::SecretKey::from_bytes(&[8; 32]).public();
    let mut store = Store::open(&dir.path().join("home"), Some("Me"))?;
    store.peer(peer, "Alice")?;
    let device = store.test_device()?;
    let second = store.test_device()?;
    store.receive_activity(peer, Update::presence(35))?;
    let watch = store.subscribe(&device)?;
    // A failed transaction must leave the checkpoint queued.
    store.db.execute_batch(
        "CREATE TEMP TRIGGER fail_save BEFORE INSERT ON last_seen
         BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END;",
    )?;
    store.maintain_presence(Instant::now() + FLUSH_DELAY);
    store.db.execute_batch("DROP TRIGGER fail_save")?;
    assert_eq!(store.presence.dirty.len(), 1);
    store.presence.flush_at = Some(Instant::now());
    let shared = Shared::new(store);
    shared.poll_presence().await?;
    assert!(!watch.has_changed()?);

    // Reopen while the writer is still live, without any graceful shutdown.
    let mut restored = Store::open(&dir.path().join("home"), None)?;
    assert!(restored.waiting_presence()?.1);
    assert!(restored.presence.wake.cleanup.lock().unwrap().is_some());
    for token in [device, second] {
        let page = restored.sync_device(&token, 0)?;
        assert!(page.online.is_empty());
        assert!(page.last_seen_minutes[&peer.to_string()] <= 1);
    }
    restored.maintain_presence(Instant::now() + LAST_SEEN_WINDOW);
    assert!(restored.sync(0)?.last_seen_minutes.is_empty());
    assert!(
        Store::open(&dir.path().join("home"), None)?
            .sync(0)?
            .last_seen_minutes
            .is_empty()
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn startup_rejects_stale_and_future_observations() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("home");
    let store = Store::open(&path, Some("Me"))?;
    let minute = super::now() / MINUTE_MS;
    for (n, stamp) in [minute - WINDOW_MINUTES, minute + 5, minute - 10]
        .into_iter()
        .enumerate()
    {
        let peer = iroh::SecretKey::from_bytes(&[n as u8; 32]).public();
        store.peer(peer, "Peer")?;
        store.db.execute(
            "INSERT INTO last_seen VALUES (?, ?)",
            params![peer.to_string(), stamp],
        )?;
    }
    drop(store);
    let restored = Store::open(&path, None)?;
    assert_eq!(
        restored
            .db
            .query_row("SELECT count(*) FROM last_seen", [], |r| r.get::<_, i64>(0))?,
        1
    );
    let ages = restored.sync(0)?.last_seen_minutes;
    assert_eq!(ages.len(), 1);
    assert!((10..=11).contains(ages.values().next().unwrap()));
    Ok(())
}

#[cfg(test)]
#[test]
fn checkpoints_coalesce_and_bound_large_renewals() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut store = Store::open(&root.path().join("home"), Some("Me"))?;
    let peers: Vec<_> = (0_u32..1000)
        .map(|i| iroh::SecretKey::from_bytes(&digest(&i.to_le_bytes())).public())
        .collect();
    let tx = store.db.transaction()?;
    for peer in &peers {
        tx.execute("INSERT INTO peers VALUES (?, 'Peer')", [peer.to_string()])?;
    }
    tx.commit()?;
    let before = store.db.total_changes();
    let wall = (super::now() / MINUTE_MS - 1) * MINUTE_MS;
    let now = Instant::now();
    for &peer in &peers {
        store.presence.observe(peer, LEASE, now, wall);
    }
    assert_eq!(store.db.total_changes(), before);
    for tick in 1..=4 {
        store.maintain_presence(now + Duration::from_secs(tick));
        assert_eq!(
            store.db.total_changes() - before,
            (tick * BATCH as u64).min(1000)
        );
    }
    for tick in [12, 24, 36, 48, 60] {
        let at = now + Duration::from_secs(tick);
        for &peer in &peers {
            store
                .presence
                .observe(peer, LEASE, at, wall + tick as i64 * 1000);
        }
        store.maintain_presence(at + FLUSH_DELAY);
        assert_eq!(store.presence.deadlines.len(), peers.len());
        assert_eq!(
            store.db.total_changes() - before,
            if tick == 60 {
                1000 + BATCH as u64
            } else {
                1000
            }
        );
    }
    // A graceful close drains the remaining bounded batches.
    drop(store);
    let mut store = Store::open(&root.path().join("home"), None)?;
    assert_eq!(
        store.db.query_row(
            "SELECT count(*) FROM last_seen WHERE minute = ?",
            [wall / MINUTE_MS + 1],
            |r| crate::sql_numbers::get_unsigned::<usize>(r, 0)
        )?,
        peers.len()
    );
    let page = store.sync(0)?;
    assert!(page.online.is_empty());
    assert_eq!(page.last_seen_minutes.len(), peers.len());
    let mut watch = store.subscribe(&store.test_device()?)?;
    let now = Instant::now();
    for (millis, &peer) in peers.iter().enumerate() {
        store.presence.observe(
            peer,
            LEASE,
            now + Duration::from_millis(millis as u64),
            wall + MINUTE_MS,
        );
    }
    store.presence.schedule();
    let expiry = store.presence.wake.cleanup.lock().unwrap().unwrap();
    let revision = *watch.borrow_and_update();
    store.maintain_presence(expiry);
    assert_eq!(*watch.borrow(), revision + 1);
    assert!(store.sync(0)?.online.is_empty());
    Ok(())
}

impl Presence {
    pub(super) fn load(db: &Connection) -> Result<Self> {
        // The contact FK makes retirement and account erasure atomic. Never
        // store device leases, live state, withdrawals, or a history of visits.
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS last_seen (
               peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE,
               minute INTEGER NOT NULL
             ) STRICT, WITHOUT ROWID;",
        )?;
        let wall = super::now();
        let minute = wall / MINUTE_MS;
        db.execute(
            "DELETE FROM last_seen WHERE minute <= ? OR minute > ?
             OR peer NOT IN (SELECT id FROM peers)",
            params![minute - WINDOW_MINUTES, minute],
        )?;
        let now = Instant::now();
        let mut result = Self::default();
        let mut query = db.prepare(
            "SELECT peer, minute FROM last_seen
            WHERE minute > ? AND minute <= ? AND peer IN (SELECT id FROM peers)",
        )?;
        let mut rows = query.query(params![minute - WINDOW_MINUTES, minute])?;
        while let Some(row) = rows.next()? {
            let peer = row.get::<_, String>(0)?.parse()?;
            let seen: i64 = row.get(1)?;
            // Round down on disk. A restart may shorten retention by <1 min,
            // but can never grant a fresh 24 hours or restore an online lease.
            let age = Duration::from_millis((wall - seen * MINUTE_MS) as u64);
            let expires = now + LAST_SEEN_WINDOW.saturating_sub(age);
            result.contacts.insert(
                peer,
                Contact {
                    online_until: None,
                    expires,
                    minute: seen,
                },
            );
            result.deadlines.insert((expires, peer));
        }
        result.schedule();
        Ok(result)
    }

    pub(super) fn forget(&mut self, peer: EndpointId) {
        if let Some(contact) = self.contacts.remove(&peer) {
            self.deadlines.remove(&(contact.next_change(), peer));
        }
        self.dirty.remove(&peer);
        self.pending.remove(&peer);
    }

    fn schedule(&self) -> bool {
        // Batch neighboring expirations into a single device wake. Snapshots
        // always check the exact lease and retention cutoffs independently.
        let next = self
            .deadlines
            .first()
            .map(|entry| entry.0 + Duration::from_secs(1));
        let mut cleanup = self.wake.cleanup.lock().unwrap();
        let previous = *cleanup;
        *cleanup = next.into_iter().chain(self.flush_at).min();
        cleanup.is_some_and(|at| previous.is_none_or(|old| at < old))
    }

    fn expire(&mut self, now: Instant) -> bool {
        let mut changed = false;
        while let Some(&(at, peer)) = self.deadlines.first() {
            if at > now {
                break;
            }
            self.deadlines.pop_first();
            let contact = self.contacts.get_mut(&peer).unwrap();
            if contact.expires <= now {
                self.contacts.remove(&peer);
                self.dirty.insert(peer, None);
                self.flush_at.get_or_insert(now);
            } else {
                contact.online_until = None;
                self.deadlines.insert((contact.expires, peer));
            }
            changed = true;
        }
        changed
    }

    // Keep the store lock bounded during mass reconnects. A failed commit
    // leaves the coalesced work in memory for the next attempt.
    fn flush(&mut self, db: &mut Connection) -> Result<()> {
        let tx = db.transaction()?;
        let mut save = tx.prepare_cached(
            "INSERT INTO last_seen SELECT id, ? FROM peers WHERE id=?
             ON CONFLICT(peer) DO UPDATE SET minute=excluded.minute
             WHERE excluded.minute > last_seen.minute",
        )?;
        let mut remove = tx.prepare_cached("DELETE FROM last_seen WHERE peer=?")?;
        for (peer, seen) in self.dirty.iter().take(BATCH) {
            if let Some(minute) = seen {
                save.execute(params![minute, peer.to_string()])?;
            } else {
                remove.execute([peer.to_string()])?;
            }
        }
        drop(save);
        drop(remove);
        tx.commit()?;
        for _ in 0..self.dirty.len().min(BATCH) {
            self.dirty.pop_first();
        }
        Ok(())
    }

    fn observe(&mut self, peer: EndpointId, duration: Duration, now: Instant, wall: i64) -> bool {
        if duration.is_zero() {
            let Some(contact) = self.contacts.get_mut(&peer) else {
                return false;
            };
            let Some(until) = contact.online_until.take() else {
                return false;
            };
            self.deadlines.remove(&(until, peer));
            self.deadlines.insert((contact.expires, peer));
            return true;
        }
        // Only a foreground renewal is evidence of activity. Forwarded
        // leases carry their remaining lifetime, including transit delays.
        let delay = LEASE - duration;
        let expires = now + (LAST_SEEN_WINDOW - delay);
        let minute = (wall - delay.as_millis() as i64) / MINUTE_MS;
        let previous = self.contacts.get(&peer);
        if let Some(old) = previous {
            if expires <= old.expires {
                return false;
            }
            self.deadlines.remove(&(old.next_change(), peer));
        }
        if previous.is_none_or(|old| old.minute != minute) {
            self.dirty.insert(peer, Some(minute));
            self.flush_at.get_or_insert(now + FLUSH_DELAY);
        }
        let changed = previous
            .and_then(|old| old.online_until)
            .is_none_or(|until| until <= now);
        let until = now + duration;
        self.contacts.insert(
            peer,
            Contact {
                online_until: Some(until),
                expires,
                minute,
            },
        );
        self.deadlines.insert((until, peer));
        changed
    }

    pub(super) fn snapshot(&self, now: Instant) -> (Vec<EndpointId>, HashMap<String, u64>) {
        let mut online = Vec::new();
        let mut minutes = HashMap::new();
        for (&peer, contact) in &self.contacts {
            if contact.online_until.is_some_and(|until| until > now) {
                online.push(peer);
            } else if contact.expires > now {
                let age = LAST_SEEN_WINDOW.saturating_sub(contact.expires - now);
                minutes.insert(peer.to_string(), age.as_secs() / 60);
            }
        }
        online.sort_unstable();
        (online, minutes)
    }
}

impl Shared {
    // Checkpoints change SQLite's total_changes without changing the sync
    // snapshot. Let the presence worker notify only on visible transitions.
    pub(crate) async fn poll_presence(&self) -> Result<(HashSet<EndpointId>, bool)> {
        self.with_store(Store::waiting_presence).await
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        while !self.presence.dirty.is_empty() {
            if let Err(err) = self.presence.flush(&mut self.db) {
                eprintln!("Last seen checkpoint failed: {err}");
                break;
            }
        }
    }
}

impl Store {
    pub fn presence_wake(&self) -> Arc<PresenceWake> {
        self.presence.wake.clone()
    }

    pub fn device_presence(&mut self, token: &str, active: bool) -> Result<()> {
        self.authorize(token)?;
        let device = digest(token.as_bytes());
        if active {
            self.presence.devices.insert(device, Instant::now() + LEASE);
        } else if self.presence.devices.remove(&device).is_none() {
            return Ok(());
        }
        self.presence.wake.notify_one();
        Ok(())
    }

    // Evaluate under the store lock, including revocations made by the CLI.
    fn foreground_until(&self, now: Instant) -> Result<Option<Instant>> {
        let mut until = None;
        for (device, &expires) in &self.presence.devices {
            if expires > now && Self::authorized_digest(&self.db, device)? {
                until = until.max(Some(expires));
            }
        }
        Ok(until)
    }

    fn maintain_presence(&mut self, now: Instant) {
        if self.presence.expire(now) {
            self.notify_devices();
        }
        if self.presence.flush_at.is_some_and(|at| at <= now) {
            self.presence.flush_at = None;
            if !self.presence.dirty.is_empty() {
                if let Err(err) = self.presence.flush(&mut self.db) {
                    eprintln!("Last seen checkpoint deferred: {err}");
                    self.presence.flush_at = Some(now + Duration::from_secs(5));
                } else if !self.presence.dirty.is_empty() {
                    self.presence.flush_at = Some(now + Duration::from_millis(10));
                }
            }
        }
        self.presence.schedule();
    }

    pub fn waiting_presence(&mut self) -> Result<(HashSet<EndpointId>, bool)> {
        let now = Instant::now();
        self.maintain_presence(now);
        self.presence.devices.retain(|_, expires| *expires > now);
        let until = self.foreground_until(now)?;
        // Coalesce overlapping heartbeats from several devices. Publish the
        // first foreground and last background change immediately.
        let changed = match (self.presence.advertised, until) {
            (Some(old), Some(new)) => new.saturating_duration_since(old) >= Duration::from_secs(8),
            (old, new) => old != new,
        };
        if changed {
            self.presence.pending = self
                .people("SELECT id,name FROM peers", [])?
                .into_iter()
                .map(|contact| contact.id)
                .collect();
            // Never retry an offline announcement beyond the lease it cancels.
            self.presence.clear_deadline = self.presence.advertised.filter(|_| until.is_none());
            self.presence.advertised = until;
        } else if self.presence.clear_deadline.is_some_and(|at| at <= now) {
            self.presence.pending.clear();
            self.presence.clear_deadline = None;
        }
        let idle = self.presence.pending.is_empty() && self.presence.devices.is_empty();
        Ok((self.presence.pending.clone(), idle))
    }

    pub fn next_presence(&mut self, peer: EndpointId) -> Result<Option<Update>> {
        if !self.presence.pending.remove(&peer) || !self.trusted(peer)? {
            return Ok(None);
        }
        // Forward only the remaining lease. A late connection must never
        // extend a lost device's online state by a second full timeout.
        let now = Instant::now();
        let seconds = self
            .foreground_until(now)?
            .map_or(0, |end| (end - now).as_secs() as u8);
        Ok(Some(Update::presence(seconds)))
    }

    pub(super) fn receive_presence(&mut self, peer: EndpointId, seconds: u8) -> Result<()> {
        ensure!(self.trusted(peer)?, Denied::Unknown);
        let duration = Duration::from_secs(seconds.into());
        ensure!(duration <= LEASE, Denied::Invalid);
        let changed = self
            .presence
            .observe(peer, duration, Instant::now(), super::now());
        if changed {
            self.notify_devices();
        }
        // Don't rescan the outgoing queue on every incoming transition.
        // A later expiration can safely reuse the previous, earlier wake.
        if self.presence.schedule() {
            self.presence.wake.notify_one();
        }
        Ok(())
    }
}
