//! Bounded ordinary attachments live beside the account DB once published.
//! Keep the original content digest as the lifetime key. A reference can be
//! invisible to clients but still needed for delivery or signed group replay.
use super::super::{digest, images, large_files as files, now};
use anyhow::{Context, Result, ensure};
use rusqlite::{
    Connection, OptionalExtension, Transaction, TransactionBehavior, functions::FunctionFlags,
    params,
};
use std::path::{Path, PathBuf};

const INLINE: usize = 256 * 1024;
const BATCH: usize = 4;

fn root(db: &Connection) -> Result<Option<PathBuf>> {
    let path = db.path().context("missing account path")?;
    Ok((!path.is_empty()).then(|| PathBuf::from(format!("{path}.media"))))
}

// Only a digest can select a path. Treat missing or damaged content as a
// failed query: a SQL NULL would silently change the serialized event.
fn read(dir: &Path, hash: &[u8; 32], length: usize) -> Result<Vec<u8>> {
    ensure!(
        (INLINE + 1..=images::MAX_MEDIA).contains(&length),
        "invalid attachment length"
    );
    let path = files::chunk_path(dir, hash, false)?.context("missing media directory")?;
    let bytes = files::read_file(&path, length)?;
    ensure!(
        bytes.len() == length && digest(&bytes) == *hash,
        "damaged attachment"
    );
    Ok(bytes)
}

fn publish(dir: &Path, hash: &[u8; 32], bytes: &[u8]) -> Result<()> {
    ensure!(
        bytes.len() <= images::MAX_MEDIA && digest(bytes) == *hash,
        "invalid original attachment"
    );
    // The writer lock excludes another publisher and the orphan collector.
    // The shared publisher syncs the file and directory even on retry.
    // Verify the persisted copy before releasing the SQLite original.
    files::publish(dir, hash, bytes)?;
    read(dir, hash, bytes.len())?;
    Ok(())
}

pub(in crate::store) fn upgrade(db: &mut Connection) -> Result<()> {
    let dir = root(db)?;
    db.create_scalar_function("pepper_media", 2, FunctionFlags::SQLITE_UTF8, move |ctx| {
        let hash = ctx.get::<[u8; 32]>(0)?;
        let size = usize::try_from(ctx.get::<i64>(1)?)
            .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))?;
        let bytes = dir
            .as_deref()
            .context("missing account directory")
            .and_then(|dir| read(dir, &hash, size));
        bytes.map_err(|e| rusqlite::Error::UserFunctionError(e.into()))
    })?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match tx.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? {
        4 => {
            // Views persist the function name. Resolve the view
            // before starting service, without reading any attachment bytes.
            tx.prepare("SELECT bytes FROM media_content LIMIT 0")
                .context("invalid Pepper media view: check archive integrity")?;
            return Ok(());
        }
        3 => (),
        _ => anyhow::bail!("unsupported database version"),
    }

    // Only metadata changes at open. All committed rows remain readable
    // while a single durable cursor advances through the old digest index.
    tx.execute_batch(
        "
        ALTER TABLE media_blobs ADD COLUMN file_size INTEGER;
        CREATE TABLE media_migration(cursor BLOB NOT NULL) STRICT;
        INSERT INTO media_migration SELECT x'' WHERE EXISTS(SELECT 1 FROM media_blobs);
        CREATE TABLE media_gc(hash BLOB PRIMARY KEY CHECK(length(hash)=32)) STRICT;
        CREATE TRIGGER release_media_file AFTER DELETE ON media_blobs
        WHEN OLD.file_size IS NOT NULL BEGIN
            INSERT OR IGNORE INTO media_gc VALUES(OLD.hash);
        END;
        DROP VIEW message_images;
        DROP VIEW IF EXISTS media_content;
        CREATE VIEW media_content AS
          SELECT hash, CASE WHEN file_size IS NULL THEN bytes
                            ELSE pepper_media(hash,file_size) END AS bytes,
                 coalesce(file_size,length(bytes)) AS byte_length
          FROM media_blobs;
        CREATE VIEW message_images AS
          SELECT sender,id,hash,(SELECT bytes FROM media_content WHERE hash=r.hash) AS jpeg
          FROM message_media r WHERE NOT EXISTS(
             SELECT 1 FROM dm_deletions d WHERE d.sender=r.sender AND d.id=r.id);
        PRAGMA user_version=4;
    ",
    )?;
    tx.commit()?;
    Ok(())
}

pub(super) fn insert(db: &Connection, hash: &[u8; 32], bytes: &[u8]) -> Result<()> {
    // Version 2 archives first run the existing all-SQL v3 conversion.
    if bytes.len() > INLINE
        && db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 4
        && let Some(dir) = root(db)?
    {
        publish(&dir, hash, bytes)?;
        db.execute(
            "INSERT INTO media_blobs(hash,bytes,file_size) VALUES(?,x'',?)",
            params![hash, crate::sql_numbers::SqlUnsigned(bytes.len())],
        )?;
    } else {
        db.execute(
            "INSERT INTO media_blobs(hash,bytes) VALUES(?,?)",
            params![hash, bytes],
        )?;
    }
    Ok(())
}

fn migrate_batch(db: &Connection, dir: &Path) -> Result<()> {
    if !db.query_row("SELECT EXISTS(SELECT 1 FROM media_migration)", [], |r| {
        r.get::<_, bool>(0)
    })? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    // Bound both the number of small/inline rows inspected and the bytes
    // copied per tick. SQLite can answer length(BLOB) without fetching it.
    let rows = tx
        .prepare(
            "SELECT hash,length(bytes) FROM media_blobs
         WHERE hash>(SELECT cursor FROM media_migration) ORDER BY hash LIMIT 128",
        )?
        .query_map([], |r| {
            Ok((
                r.get::<_, [u8; 32]>(0)?,
                crate::sql_numbers::get_unsigned::<usize>(r, 1)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut moved = 0;
    let mut last = None;
    for (hash, length) in &rows {
        last = Some(hash);
        if *length <= INLINE {
            continue;
        }
        ensure!(
            *length <= images::MAX_MEDIA,
            "oversized original attachment"
        );
        let bytes: Vec<u8> =
            tx.query_row("SELECT bytes FROM media_blobs WHERE hash=?", [hash], |r| {
                r.get(0)
            })?;
        publish(dir, hash, &bytes)?;
        ensure!(
            tx.execute(
                "UPDATE media_blobs SET bytes=x'', file_size=? WHERE hash=? AND file_size IS NULL",
                params![crate::sql_numbers::SqlUnsigned(*length), hash]
            )? == 1
        );
        moved += 1;
        if moved == BATCH {
            break;
        }
    }
    if let Some(hash) = last
        && (moved == BATCH || rows.len() == 128)
    {
        tx.execute("UPDATE media_migration SET cursor=?", [hash])?;
    } else {
        tx.execute("DELETE FROM media_migration", [])?;
    }
    tx.commit()?;
    Ok(())
}

fn unused(db: &Connection, hash: &[u8; 32]) -> Result<bool> {
    Ok(db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM media_blobs WHERE hash=?)",
        [hash],
        |r| r.get(0),
    )?)
}

// Always collect outside the transaction which released the final reference.
// A crash or a rollback can leave a duplicate on disk but cannot unlink live
// bytes. Recheck a reused digest under the account writer lock.
fn collect(db: &Connection, dir: &Path) -> Result<()> {
    // Retirement can be the last time this account is opened. Drain the
    // entire queue, yielding the writer lock between batches.
    while db.query_row("SELECT EXISTS(SELECT 1 FROM media_gc)", [], |r| {
        r.get::<_, bool>(0)
    })? {
        let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
        let hashes = tx
            .prepare("SELECT hash FROM media_gc LIMIT 128")?
            .query_map([], |r| r.get::<_, [u8; 32]>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for hash in hashes {
            if unused(&tx, &hash)?
                && let Some(path) = files::chunk_path(dir, &hash, false)?
            {
                files::unlink(&path)?;
            }
            tx.execute("DELETE FROM media_gc WHERE hash=?", [hash])?;
        }
        tx.commit()?;
    }
    Ok(())
}

pub(in crate::store) fn maintain(db: &Connection) -> Result<()> {
    ensure!(db.is_autocommit(), "media maintenance inside transaction");
    let Some(dir) = root(db)? else { return Ok(()) };
    collect(db, &dir)?;
    // Recover uncommitted filesystem publications on reopen and daily. The
    // release queue handles normal deletions without scanning the archive.
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS media_sweep(last INTEGER)")?;
    let last: Option<i64> = db
        .query_row("SELECT last FROM temp.media_sweep", [], |r| r.get(0))
        .optional()?;
    if last.is_none_or(|time| now().abs_diff(time) >= 86_400_000) {
        files::sweep(db, &dir, unused)?;
        db.execute("DELETE FROM temp.media_sweep", [])?;
        db.execute("INSERT INTO temp.media_sweep VALUES(?)", [now()])?;
    }
    migrate_batch(db, &dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{MessageRef, Store, media};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use iroh::SecretKey;
    use serde_json::{from_value, json};
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn interrupted_upgrade_stays_readable_and_resumes_in_batches() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("node.sqlite");
        let mut db = Connection::open(&path)?;
        db.pragma_update(None, "foreign_keys", true)?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(crate::store::deletions::SCHEMA)?;
        db.execute_batch(crate::store::activity::SCHEMA)?;
        db.execute_batch(crate::store::groups::SCHEMA)?;
        media::migrate(&mut db)?;
        // Version 3 as shipped had only the message_images view.
        db.execute_batch("DROP VIEW media_content")?;
        let mut originals = Vec::new();
        for n in 0..BATCH + 2 {
            let data = vec![n as u8; INLINE + n];
            let hash = digest(&data);
            db.execute("INSERT INTO media_blobs VALUES(?,?)", params![hash, data])?;
            db.execute(
                "INSERT INTO messages VALUES(?1,'me','peer',?2,x'01',NULL,'saved',?2)",
                params![n.to_string(), crate::sql_numbers::SqlUnsigned(n + 1)],
            )?;
            db.execute(
                "INSERT INTO message_media VALUES('me',?,?)",
                params![n.to_string(), hash],
            )?;
            originals.push((hash, data));
        }
        upgrade(&mut db)?;
        let verify = |db: &Connection| -> Result<()> {
            for (hash, data) in &originals {
                ensure!(media::visible(db, hash)?.as_ref() == Some(data));
                ensure!(db.query_row(
                    "SELECT jpeg=? FROM message_images WHERE hash=?",
                    params![data, hash],
                    |r| r.get::<_, bool>(0)
                )?);
            }
            Ok(())
        };
        let inline = |db: &Connection| {
            db.query_row(
                "SELECT count(*) FROM media_blobs WHERE length(bytes)>0",
                [],
                |r| crate::sql_numbers::get_unsigned::<usize>(r, 0),
            )
        };
        // Interrupt after file publication but before SQLite makes it authoritative.
        db.execute_batch(
            "CREATE TRIGGER simulate_full_disk BEFORE UPDATE ON media_blobs BEGIN
            SELECT RAISE(ABORT, 'disk full'); END;",
        )?;
        assert!(maintain(&db).is_err());
        verify(&db)?;
        assert_eq!(inline(&db)?, originals.len());
        db.execute_batch("DROP TRIGGER simulate_full_disk")?;
        drop(db);
        let mut db = Connection::open(&path)?;
        upgrade(&mut db)?;
        maintain(&db)?;
        verify(&db)?;
        assert_eq!(inline(&db)?, originals.len() - BATCH);
        drop(db);
        let mut db = Connection::open(&path)?;
        upgrade(&mut db)?;
        maintain(&db)?;
        verify(&db)?;
        assert_eq!(inline(&db)?, 1);
        assert_eq!(
            db.query_row(
                "SELECT length(bytes) FROM media_blobs WHERE hash=?",
                [originals[0].0],
                |r| crate::sql_numbers::get_unsigned::<usize>(r, 0)
            )?,
            INLINE
        );
        Ok(())
    }

    #[test]
    fn new_files_fail_closed_and_survive_until_hidden_delivery_finishes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let account = dir.path().join("a");
        let mut store = Store::open(&account, Some("A"))?;
        let sender = store.account.id;
        let peer = SecretKey::generate().public();
        store.peer(peer, "B")?;
        let data = vec![42; INLINE + 1];
        let encoded = STANDARD.encode(&data);
        let file =
            from_value(json!({"kind":"file","name":"same.dat","size":data.len(),"jpeg":encoded}))?;
        let id = store
            .submit_message(peer, Uuid::new_v4(), String::new(), None, Some(file))?
            .id;
        let wire = store.pending(peer)?.unwrap();
        let media_dir = root(&store.db)?.unwrap();
        let path = files::chunk_path(&media_dir, &digest(&data), false)?.unwrap();
        assert_eq!(fs::read(&path)?, data);
        let tx = store.db.transaction()?;
        let abandoned = media::intern(&tx, &vec![13; INLINE + 2])?;
        tx.rollback()?;
        assert!(
            files::chunk_path(&media_dir, &abandoned, false)?
                .unwrap()
                .is_file()
        );
        drop(store);

        // Restoring the complete stopped directory to a different path must
        // preserve live content and allow the orphan sweep to finish.
        let restored = dir.path().join("restored");
        fs::rename(&account, &restored)?;
        let mut store = Store::open(&restored, None)?;
        let media_dir = root(&store.db)?.unwrap();
        let path = files::chunk_path(&media_dir, &digest(&data), false)?.unwrap();
        assert!(
            !files::chunk_path(&media_dir, &abandoned, false)?
                .unwrap()
                .exists()
        );
        let target = MessageRef { sender, id };
        assert!(store.message_image(target)? == encoded);
        fs::write(&path, vec![43; data.len()])?;
        assert!(store.pending(peer).is_err());
        fs::remove_file(&path)?;
        assert!(store.message_image(target).is_err());
        publish(&media_dir, &digest(&data), &data)?;
        store.delete_message(from_value(json!({"sender":sender,"id":id,"scope":"me"}))?)?;
        maintain(&store.db)?;
        assert!(store.message_image(target).is_err());
        assert!(store.pending(peer)?.unwrap() == wire);
        // Simulate a final maintenance pass with more than one batch of
        // releases and no future reopen to finish the job.
        let tx = store.db.transaction()?;
        for n in 0..128u8 {
            tx.execute("INSERT INTO media_gc VALUES(?)", [digest(&[n])])?;
        }
        tx.commit()?;
        store.delivered(id)?;
        maintain(&store.db)?;
        assert!(!path.exists());
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM media_gc", [], |r| {
                    crate::sql_numbers::get_unsigned::<usize>(r, 0)
                })?,
            0
        );
        Ok(())
    }
}
