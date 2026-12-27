//! Admission for contact claims and approval polls, before reading a
//! stream or touching SQLite. Both account listeners and ALPN aliases
//! share the same process budget.
use iroh::EndpointId;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, SemaphorePermit};

pub(super) const DEADLINE: Duration = Duration::from_secs(5);
const PEER_SLOTS: usize = 2;
static SLOTS: Semaphore = Semaphore::const_new(32);
static LIMITS: LazyLock<Mutex<Limits>> = LazyLock::new(Default::default);

pub(super) fn admit(
    local: EndpointId,
    peer: EndpointId,
) -> Option<(SemaphorePermit<'static>, OwnedSemaphorePermit)> {
    let slot = SLOTS.try_acquire().ok()?;
    let peer_slot = LIMITS.lock().ok()?.admit(local, peer, Instant::now())?;
    Some((slot, peer_slot))
}

#[derive(Default)]
struct Limits {
    node: Option<Instant>,
    accounts: HashMap<EndpointId, Instant>,
    peers: HashMap<EndpointId, (Instant, Arc<Semaphore>)>,
    sweep: Option<Instant>,
}

// Record token debt as the instant the bucket will be full again. Compute
// all three charges first: denied retries must not spend anyone else's quota.
fn charge(full: Option<Instant>, now: Instant, interval: Duration, burst: u32) -> Option<Instant> {
    let next = full.unwrap_or(now).max(now) + interval;
    (next <= now + interval * burst).then_some(next)
}

impl Limits {
    fn admit(
        &mut self,
        local: EndpointId,
        peer: EndpointId,
        now: Instant,
    ) -> Option<OwnedSemaphorePermit> {
        // At most 32 accounts with 32 outstanding invitations each can
        // poll every 30 s. Leave room for new invitations and early retries.
        let second = Duration::from_secs(1);
        let node = charge(self.node, now, second / 64, 64)?;
        let account = charge(self.accounts.get(&local).copied(), now, second / 8, 16)?;
        // A peer can have a pending request for each of those accounts.
        let sender = charge(self.peers.get(&peer).map(|p| p.0), now, second / 2, 4)?;

        // Only admitted identities allocate entries. Reap on traffic, never
        // on a timer. Even with constant identity churn the node bucket
        // bounds insertions between sweeps. Keep live permits across a sweep.
        if self.sweep.is_none_or(|due| now >= due) {
            self.sweep = Some(now + DEADLINE);
            self.accounts.retain(|_, full| *full > now);
            self.peers
                .retain(|_, (full, slots)| *full > now || slots.available_permits() < PEER_SLOTS);
        }
        let (full, slots) = self
            .peers
            .entry(peer)
            .or_insert_with(|| (now, Arc::new(Semaphore::new(PEER_SLOTS))));
        let permit = slots.clone().try_acquire_owned().ok()?;
        *full = sender;
        self.accounts.insert(local, account);
        self.node = Some(node);
        Some(permit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;

    fn id(n: u32) -> EndpointId {
        SecretKey::from_bytes(&crate::store::digest(&n.to_le_bytes())).public()
    }

    #[test]
    fn one_sender_cannot_consume_all_slots_or_refresh_its_budget_by_changing_accounts() {
        let mut limits = Limits::default();
        let now = Instant::now();
        let (a, b, sender) = (id(1), id(2), id(3));
        let first = limits.admit(a, sender, now).unwrap();
        let second = limits.admit(b, sender, now).unwrap();
        assert!(limits.admit(a, sender, now).is_none());
        drop((first, second));
        for local in [a, b] {
            assert!(limits.admit(local, sender, now).is_some());
        }
        assert!(limits.admit(b, sender, now).is_none());
        assert!(limits.admit(b, id(4), now).is_some());
        for secs in [1, 3, 7, 15, 31, 61] {
            assert!(
                limits
                    .admit(a, sender, now + Duration::from_secs(secs))
                    .is_some()
            );
        }
    }

    #[test]
    fn identity_churn_is_bounded_per_account_and_node_and_recovers_without_a_timer() {
        let mut limits = Limits::default();
        let now = Instant::now();
        for account in 1..=4 {
            for peer in 0..16 {
                assert!(
                    limits
                        .admit(id(account), id(account * 100 + peer), now)
                        .is_some()
                );
            }
            assert!(limits.admit(id(account), id(999), now).is_none());
        }
        assert!(limits.admit(id(5), id(999), now).is_none());
        assert_eq!(limits.peers.len(), 64);
        assert!(limits.admit(id(5), id(999), now + DEADLINE).is_some());
        assert_eq!(limits.peers.len(), 1);
        assert_eq!(limits.accounts.len(), 1);
    }
}
