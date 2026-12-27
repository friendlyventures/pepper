//! Account defaults apply to new picks only. Keep a separate per-device
//! acknowledgement for each setting so unrelated offline edits can merge.
use super::{Denied, Store, digest};
use anyhow::{Result, ensure};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

pub(super) const MIGRATION: &str = "
ALTER TABLE account ADD COLUMN photo_quality TEXT NOT NULL DEFAULT 'standard'
    CHECK(photo_quality IN ('dataSaver','standard','high'));
ALTER TABLE account ADD COLUMN video_quality TEXT NOT NULL DEFAULT 'standard'
    CHECK(video_quality IN ('dataSaver','standard','high'));
ALTER TABLE devices ADD COLUMN photo_quality_ack INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN video_quality_ack INTEGER NOT NULL DEFAULT 0;";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub photo_quality: String,
    pub video_quality: String,
    pub photo_quality_ack: i64,
    pub video_quality_ack: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    photo_quality: Option<Change>,
    video_quality: Option<Change>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    value: String,
    seq: i64,
}

impl Store {
    pub(crate) fn update_media_quality(&mut self, token: &str, request: Request) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let hash = digest(token.as_bytes());
        ensure!(Self::authorized_digest(&tx, &hash)?, Denied::Auth);
        ensure!(
            request.photo_quality.is_some() || request.video_quality.is_some(),
            Denied::Invalid
        );
        for (change, ack, save) in [
            (
                request.photo_quality,
                "UPDATE devices SET photo_quality_ack=?1 WHERE digest=?2 AND photo_quality_ack<?1",
                "UPDATE account SET photo_quality=? WHERE singleton=1",
            ),
            (
                request.video_quality,
                "UPDATE devices SET video_quality_ack=?1 WHERE digest=?2 AND video_quality_ack<?1",
                "UPDATE account SET video_quality=? WHERE singleton=1",
            ),
        ] {
            let Some(change) = change else { continue };
            ensure!(
                matches!(change.value.as_str(), "dataSaver" | "standard" | "high")
                    && (1..(1i64 << 53)).contains(&change.seq),
                Denied::Invalid
            );
            if tx.execute(ack, params![change.seq, hash])? != 0 {
                tx.execute(save, [change.value])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

#[test]
fn media_quality_upgrade_keeps_paired_devices_and_seeds_standard() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let phone = owner.test_device()?;
    owner.db.execute_batch(
        "ALTER TABLE account DROP COLUMN photo_quality;
         ALTER TABLE account DROP COLUMN video_quality;
         ALTER TABLE devices DROP COLUMN photo_quality_ack;
         ALTER TABLE devices DROP COLUMN video_quality_ack;",
    )?;
    drop(owner);
    let upgraded = Store::open(&path, None)?;
    let snapshot = upgraded.sync_device(&phone, 0)?.media_quality.unwrap();
    assert_eq!(snapshot.photo_quality, "standard");
    assert_eq!(snapshot.video_quality, "standard");
    assert_eq!(
        (snapshot.photo_quality_ack, snapshot.video_quality_ack),
        (0, 0)
    );
    Ok(())
}
