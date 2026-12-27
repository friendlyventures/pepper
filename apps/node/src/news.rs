//! Only the subscription and the furthest post seen belong to an account.
//! Reading on a device with a stale subscription cannot change that choice.
use super::{Denied, Store, digest};
use anyhow::{Result, ensure};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

pub(super) const MIGRATION: &str = "
ALTER TABLE account ADD COLUMN news_subscribed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE account ADD COLUMN news_read_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN news_ack INTEGER NOT NULL DEFAULT 0;";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub subscribed: bool,
    pub read_through: i64,
    pub ack: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    subscription: Option<Subscription>,
    read_through: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Subscription {
    subscribed: bool,
    seq: i64,
}

impl Store {
    pub(crate) fn update_news(&mut self, token: &str, request: Request) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let hash = digest(token.as_bytes());
        ensure!(Self::authorized_digest(&tx, &hash)?, Denied::Auth);
        ensure!(
            request.subscription.is_some() || request.read_through.is_some(),
            Denied::Invalid
        );

        // Only explicit subscription changes advance the device sequence.
        if let Some(change) = request.subscription {
            ensure!((1..(1i64 << 53)).contains(&change.seq), Denied::Invalid);
            if tx.execute(
                "UPDATE devices SET news_ack=?1 WHERE digest=?2 AND news_ack<?1",
                params![change.seq, hash],
            )? != 0
            {
                tx.execute(
                    "UPDATE account SET news_subscribed=? WHERE singleton=1",
                    [change.subscribed],
                )?;
            }
        }
        if let Some(through) = request.read_through {
            ensure!((1..(1i64 << 53)).contains(&through), Denied::Invalid);
            tx.execute(
                "UPDATE account SET news_read_through=?1 WHERE singleton=1 AND news_read_through<?1",
                [through],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[test]
fn news_upgrade_preserves_paired_device_and_starts_subscribed() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let phone = owner.test_device()?;
    owner.db.execute_batch(
        "ALTER TABLE account DROP COLUMN news_subscribed;
         ALTER TABLE account DROP COLUMN news_read_through;
         ALTER TABLE devices DROP COLUMN news_ack;",
    )?;
    drop(owner);
    let upgraded = Store::open(&path, None)?;
    let news = upgraded.sync_device(&phone, 0)?.news.unwrap();
    assert!(news.subscribed);
    assert_eq!((news.read_through, news.ack), (0, 0));
    Ok(())
}
