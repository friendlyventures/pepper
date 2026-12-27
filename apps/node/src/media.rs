//! One content store per account. Only visible messages grant reuse.
use super::{digest, groups, images, split_event};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

#[path = "media_files.rs"]
mod files;
pub(super) use files::{maintain, upgrade};

// The caller attaches the reference before committing. Never replace the
// contents of an existing blob, even when a damaged archive disagrees.
pub(super) fn intern(db: &Connection, bytes: &[u8]) -> Result<[u8; 32]> {
    ensure!(!db.is_autocommit(), "media requires a transaction");
    let hash = digest(bytes);
    let matches = db
        .query_row(
            "SELECT bytes=? FROM media_content WHERE hash=?",
            params![bytes, hash],
            |r| r.get::<_, bool>(0),
        )
        .optional()?;
    if let Some(same) = matches {
        ensure!(same, "media content mismatch");
    } else {
        files::insert(db, &hash, bytes)?;
    }
    Ok(hash)
}

pub(super) fn visible(db: &Connection, hash: &[u8; 32]) -> Result<Option<Vec<u8>>> {
    let bytes: Option<Vec<u8>> = db.query_row(
        "SELECT bytes FROM media_content WHERE hash=?1 AND (
            EXISTS(SELECT 1 FROM message_images WHERE hash=?1)
            OR EXISTS(SELECT 1 FROM group_media r JOIN group_posts p USING(group_id,grant,seq)
                JOIN group_messages m ON m.group_id=p.group_id AND m.sender=p.author AND m.operation=p.operation
                JOIN group_chats c ON c.id=p.group_id AND c.state='joined'
                WHERE r.hash=?1 AND m.image IS NOT NULL))",
        [hash],
        |r| r.get(0),
    ).optional()?;
    if let Some(data) = &bytes {
        ensure!(digest(data) == *hash, "media content mismatch");
    }
    Ok(bytes)
}

pub(super) fn migrate(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Another opener may have upgraded the archive while we waited.
    match tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? {
        3 | 4 => return Ok(()),
        2 => (),
        _ => anyhow::bail!("unsupported database version"),
    }
    tx.execute_batch(include_str!("media.sql"))?;
    // Signed group history is reassembled and verified during this same
    // transaction. Its reader also serves mixed storage after upgrade.
    tx.execute_batch("CREATE VIEW media_content AS SELECT hash,bytes,length(bytes) AS byte_length FROM media_blobs")?;
    if tx.table_exists(None, "message_images")? {
        {
            let mut stmt = tx.prepare("SELECT sender,id,jpeg FROM message_images")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                images::insert(
                    &tx,
                    row.get_ref(0)?.as_str()?,
                    row.get_ref(1)?.as_str()?,
                    row.get_ref(2)?.as_blob()?,
                )?;
            }
        }
        tx.execute_batch("DROP TABLE message_images")?;
    }
    // Older local-only deletions awaiting delivery hold the complete wire
    // event. Retain its bytes but never expose them through message_images.
    let mut cursor = 0;
    while let Some((rowid, sender, id, wire)) = tx
        .query_row(
            "SELECT rowid,sender,id,delivery FROM dm_deletions
         WHERE rowid>? AND delivery IS NOT NULL ORDER BY rowid LIMIT 1",
            [cursor],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Vec<u8>>(3)?,
                ))
            },
        )
        .optional()?
    {
        let (header, media) = split_event(&wire)?;
        if let Some(bytes) = media {
            images::insert(&tx, &sender, &id, bytes)?;
            tx.execute(
                "UPDATE dm_deletions SET delivery=? WHERE rowid=?",
                params![header, rowid],
            )?;
        }
        cursor = rowid;
    }
    groups::migrate_media(&tx)?;
    // The scalar lookup keeps LEFT JOINs in repair and delivery queries
    // from materializing the entire media archive.
    tx.execute_batch(
        "CREATE VIEW message_images AS
         SELECT sender,id,hash,(SELECT bytes FROM media_blobs WHERE hash=r.hash) AS jpeg
         FROM message_media r WHERE NOT EXISTS(
            SELECT 1 FROM dm_deletions d WHERE d.sender=r.sender AND d.id=r.id);
         PRAGMA user_version=3;",
    )?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{MessageRef, Store};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use iroh::SecretKey;
    use serde_json::{from_value, json};
    use uuid::Uuid;

    fn blobs(store: &Store) -> Result<usize> {
        Ok(store
            .db
            .query_row("SELECT count(*) FROM media_blobs", [], |r| {
                crate::sql_numbers::get_unsigned(r, 0)
            })?)
    }

    #[test]
    fn duplicate_sends_release_only_after_last_delivery() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(&dir.path().join("a"), Some("A"))?;
        let sender = store.account.id;
        let peer = SecretKey::generate().public();
        store.peer(peer, "B")?;
        let bytes = b"same bytes";
        let mut ids = Vec::new();
        for n in 0..5 {
            let file = from_value(json!({
                "kind":"file","name":format!("{n}.txt"),"size":bytes.len(),"jpeg":STANDARD.encode(bytes)
            }))?;
            ids.push(
                store
                    .submit_message(peer, Uuid::new_v4(), String::new(), None, Some(file))?
                    .id,
            );
        }
        assert_eq!(blobs(&store)?, 1);
        let wire = store.pending(peer)?.unwrap();
        for (i, &id) in ids.iter().enumerate() {
            store.delete_message(from_value(json!({
                "sender":sender,"id":id,"scope":if i==0 {"me"} else {"everyone"}
            }))?)?;
            assert!(store.message_image(MessageRef { sender, id }).is_err());
            assert_eq!(
                visible(&store.db, &digest(bytes))?.is_some(),
                i + 1 < ids.len()
            );
        }
        assert_eq!(store.pending(peer)?.unwrap(), wire);
        assert_eq!(blobs(&store)?, 1);
        store.delivered(ids[0])?;
        assert_eq!(blobs(&store)?, 0);
        Ok(())
    }

    #[test]
    fn migrate_legacy_images_and_outbox_atomically() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(crate::store::deletions::SCHEMA)?;
        db.execute_batch(crate::store::activity::SCHEMA)?;
        db.execute_batch(crate::store::groups::SCHEMA)?;
        db.execute_batch(
            "CREATE TABLE message_images(sender TEXT,id TEXT,jpeg BLOB,PRIMARY KEY(sender,id));
             INSERT INTO messages VALUES('a','me','peer',1,x'01',NULL,'saved',1);
             INSERT INTO messages VALUES('b','me','peer',2,x'02',NULL,'saved',2);
             INSERT INTO message_images VALUES('me','a',x'00ab');
             INSERT INTO dm_deletions VALUES('me','b',zeroblob(32),0,NULL,x'020000ab');
             CREATE TRIGGER simulate_failure BEFORE UPDATE ON dm_deletions BEGIN
                 SELECT RAISE(ABORT, 'interrupted');
             END;",
        )?;
        assert!(migrate(&mut db).is_err());
        assert!(!db.table_exists(None, "media_blobs")?);
        db.execute_batch("DROP TRIGGER simulate_failure")?;
        migrate(&mut db)?;
        migrate(&mut db)?;
        assert_eq!(
            db.query_row("SELECT count(*) FROM media_blobs", [], |r| {
                crate::sql_numbers::get_unsigned::<usize>(r, 0)
            })?,
            1
        );
        assert_eq!(
            db.query_row("SELECT delivery FROM dm_deletions", [], |r| r
                .get::<_, Vec<u8>>(0))?,
            vec![2]
        );
        assert_eq!(visible(&db, &digest(&[0, 0xab]))?, Some(vec![0, 0xab]));
        db.execute("DELETE FROM messages WHERE id='a'", [])?;
        assert!(visible(&db, &digest(&[0, 0xab]))?.is_none());
        let wire = db.query_row(
            "SELECT delivery,bytes FROM dm_deletions JOIN message_media USING(sender,id)
             JOIN media_blobs USING(hash)",
            [],
            crate::store::event_bytes,
        )?;
        assert_eq!(wire, [2, 0, 0, 0xab]);
        db.execute("UPDATE dm_deletions SET delivery=NULL", [])?;
        assert!(
            !db.query_row("SELECT EXISTS(SELECT 1 FROM media_blobs)", [], |r| r
                .get::<_, bool>(0))?
        );
        Ok(())
    }
}
