//! Only the latest typing action crosses the node boundary. Device identities
//! stay local, and receiving clients inherit the remaining lifetime on sync.
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

pub(super) const TTL: Duration = Duration::from_secs(6);
// Don't replay a queued keystroke after an offline peer reconnects.
pub(super) const QUEUE_TTL: Duration = Duration::from_secs(3);

#[derive(Default)]
pub(super) struct Devices(HashMap<[u8; 32], Instant>);

impl Devices {
    // A cancellation is meaningful only when the last active device stops.
    pub fn publish(&mut self, device: [u8; 32], active: bool, now: Instant) -> bool {
        if active {
            self.0.insert(device, now + TTL);
            return true;
        }
        self.0.remove(&device).is_some() && !self.live(now)
    }

    pub fn live(&mut self, now: Instant) -> bool {
        self.0.retain(|_, until| *until > now);
        !self.0.is_empty()
    }
}

pub(super) fn remaining_ms(until: Instant, now: Instant) -> Option<u64> {
    until
        .checked_duration_since(now)
        .filter(|d| !d.is_zero())
        .map(|d| d.as_millis().max(1) as u64)
}

#[cfg(test)]
#[test]
fn direct_typing_overlapping_devices_expiry_and_replays() -> anyhow::Result<()> {
    use super::Store;
    use serde_json::json;

    let root = tempfile::tempdir()?;
    let mut sender = Store::open(&root.path().join("sender"), Some("Alice"))?;
    let mut reader = Store::open(&root.path().join("reader"), Some("Bob"))?;
    let (a, b) = (sender.account.id, reader.account.id);
    sender.peer(b, "Bob")?;
    reader.peer(a, "Alice")?;
    let (phone, laptop) = (sender.test_device()?, sender.test_device()?);
    let hint = |active: bool| json!({"peer":b,"typing":active});
    for device in [&phone, &laptop] {
        sender.authorized_activity(device, "/v1/activity", hint(true))?;
    }
    sender.authorized_activity(&phone, "/v1/activity", hint(false))?;
    reader.receive_activity(a, sender.next_activity(b)?.unwrap())?;
    let page = serde_json::to_value(reader.sync(0)?)?;
    assert_eq!(page["typing"], json!([a]));
    assert!((1..=6000).contains(&page["typingRemainingMs"][a.to_string()].as_u64().unwrap()));
    sender.authorized_activity(&laptop, "/v1/activity", hint(false))?;
    reader.receive_activity(a, sender.next_activity(b)?.unwrap())?;
    assert!(reader.typing().is_empty());

    sender.submit(b, uuid::Uuid::new_v4(), "Hello".into(), None)?;
    let message = sender.pending(b)?.unwrap();
    for replay in [false, true] {
        sender.authorized_activity(&phone, "/v1/activity", hint(true))?;
        reader.receive_activity(a, sender.next_activity(b)?.unwrap())?;
        reader.receive(a, &message)?;
        assert_eq!(reader.typing().contains_key(&a), replay);
    }
    let now = Instant::now();
    reader
        .activity
        .incoming
        .insert(a, now + Duration::from_millis(1350));
    assert!(reader.typing()[&a] <= 1350);
    reader.activity.incoming.insert(a, now);
    assert!(reader.typing().is_empty());
    Ok(())
}
