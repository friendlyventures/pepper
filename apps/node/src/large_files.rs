//! Account-local original files. The regular authenticated message carries a
//! small manifest, never the full file. Only the message owner may resolve a
//! manifest for a device. The federation caller must authorize the peer and
//! the corresponding event before requesting chunks.
//!
//! A local batch is keyed by its 16-byte submission ID. Incoming batches use
//! the 32-byte manifest digest. Never satisfy a peer's request by looking up
//! an arbitrary chunk hash. Reuse requires the *whole* manifest.
use super::{Denied, digest, now};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub(crate) const CHUNK_BYTES: u64 = 1 << 20;
pub(crate) const MAX_FILE_BYTES: u64 = 1 << 32;
const IDLE_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_PENDING: u64 = 32;
const PENDING_BYTES: u64 = 4 * MAX_FILE_BYTES;
const MAGIC: &[u8; 4] = b"CNF1";
const HEADER: usize = 12;

// Created on first use, after the v3 media store exists. Both direct and
// group retention already converge on media_blobs. Publication and release
// therefore run inside the same transactions as the original message.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS large_batches(
    id BLOB PRIMARY KEY CHECK(length(id) IN (16,32)),
    size INTEGER NOT NULL CHECK(size BETWEEN 4194305 AND 4294967296),
    received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND size),
    touched INTEGER NOT NULL,
    manifest BLOB CHECK(length(manifest)=32),
    published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1))
) STRICT;
CREATE INDEX IF NOT EXISTS large_manifest ON large_batches(manifest);
CREATE INDEX IF NOT EXISTS large_expiry ON large_batches(touched) WHERE published=0;

CREATE TABLE IF NOT EXISTS large_chunks(
    hash BLOB PRIMARY KEY CHECK(length(hash)=32),
    data BLOB CHECK(length(data) BETWEEN 1 AND 1048576)
) STRICT;
CREATE TABLE IF NOT EXISTS large_gc(hash BLOB PRIMARY KEY CHECK(length(hash)=32)) STRICT;
CREATE TABLE IF NOT EXISTS large_parts(
    batch BLOB NOT NULL REFERENCES large_batches(id) ON DELETE CASCADE,
    part INTEGER NOT NULL CHECK(part BETWEEN 0 AND 4095),
    hash BLOB NOT NULL REFERENCES large_chunks(hash),
    PRIMARY KEY(batch,part)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS large_references ON large_parts(hash);

CREATE TRIGGER IF NOT EXISTS publish_large_file AFTER INSERT ON media_blobs BEGIN
    UPDATE large_batches SET published=1
      WHERE manifest=NEW.hash AND received=size AND published=0;
END;
CREATE TRIGGER IF NOT EXISTS release_large_file AFTER DELETE ON media_blobs BEGIN
    DELETE FROM large_batches WHERE manifest=OLD.hash AND published=1;
END;
CREATE TRIGGER IF NOT EXISTS release_large_chunk AFTER DELETE ON large_parts
WHEN NOT EXISTS(SELECT 1 FROM large_parts WHERE hash=OLD.hash) BEGIN
    INSERT OR IGNORE INTO large_gc SELECT hash FROM large_chunks
        WHERE hash=OLD.hash AND data IS NULL;
    DELETE FROM large_chunks WHERE hash=OLD.hash;
END;
";

// Only generated names inside the private account directory. Never follow a
// symlink supplied in a restored directory. SQLite databases without a path
// (in-memory tests) use the same lifetime rules with inline chunk storage.
fn root(db: &Connection) -> Result<Option<PathBuf>> {
    let path = db.path().context("missing account path")?;
    Ok((!path.is_empty()).then(|| PathBuf::from(format!("{path}.chunks"))))
}

pub(super) fn directory(path: &Path, create: bool) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(info) => ensure!(
            info.is_dir() && info.mode() & 0o077 == 0,
            "unsafe file store"
        ),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if !create {
                return Ok(false);
            }
            fs::DirBuilder::new().mode(0o700).create(path)?;
            File::open(path.parent().context("missing parent")?)?.sync_all()?;
        }
        Err(e) => return Err(e.into()),
    }
    Ok(true)
}

pub(super) fn chunk_path(root: &Path, hash: &[u8; 32], create: bool) -> Result<Option<PathBuf>> {
    let name = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let bucket = root.join(&name[..2]);
    if !directory(root, create)? || !directory(&bucket, create)? {
        return Ok(None);
    }
    Ok(Some(bucket.join(name)))
}

pub(super) fn read_file(path: &Path, length: usize) -> Result<Vec<u8>> {
    let info = fs::symlink_metadata(path)?;
    ensure!(
        info.is_file() && info.mode() & 0o077 == 0 && info.len() == length as u64,
        "invalid file chunk"
    );
    let mut data = vec![0; length];
    File::open(path)?.read_exact(&mut data)?;
    Ok(data)
}

// Hold the SQLite writer lock from publication through reference insertion.
// A crash after rename but before commit can leave only an orphan, never
// committed metadata pointing at a partially written file.
pub(super) fn publish(root: &Path, hash: &[u8; 32], data: &[u8]) -> Result<()> {
    let path = chunk_path(root, hash, true)?.context("missing file store")?;
    let bucket = path.parent().context("missing parent")?;
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            ensure!(read_file(&path, data.len())? == data, "damaged file chunk");
            // A previous write could have failed between rename and directory sync.
            File::open(bucket)?.sync_all()?;
            return Ok(());
        }
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    let tmp = bucket.join(format!(".upload-{}", Uuid::new_v4()));
    let mut file = File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| -> Result<()> {
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&tmp, &path)?;
        File::open(bucket)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub(super) fn unlink(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(info) => {
            ensure!(info.is_file(), "unexpected chunk type");
            fs::remove_file(path)?;
        }
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

fn unused(db: &Connection, hash: &[u8; 32]) -> Result<bool> {
    Ok(db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM large_chunks WHERE hash=?1)
       AND NOT EXISTS(SELECT 1 FROM large_parts WHERE hash=?1)",
        [hash],
        |row| row.get(0),
    )?)
}

// Post-commit only. A rollback here merely requeues deletions of already
// unreferenced files. A second writer may have retained the same bytes
// since the release trigger ran, so recheck ownership under BEGIN IMMEDIATE.
fn collect(db: &Connection) -> Result<()> {
    if !db.is_autocommit() || !db.table_exists(None, "large_gc")? {
        return Ok(());
    }
    let Some(dir) = root(db)? else {
        return Ok(());
    };
    while db.query_row("SELECT EXISTS(SELECT 1 FROM large_gc)", [], |r| {
        r.get::<_, bool>(0)
    })? {
        let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
        let hashes = tx
            .prepare("SELECT hash FROM large_gc LIMIT 128")?
            .query_map([], |r| r.get::<_, [u8; 32]>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for hash in hashes {
            if unused(&tx, &hash)?
                && let Some(path) = chunk_path(&dir, &hash, false)?
            {
                unlink(&path)?;
            }
            tx.execute("DELETE FROM large_gc WHERE hash=?", [hash])?;
        }
        tx.commit()?;
    }
    Ok(())
}

// Retirement is part of the caller's transaction. File unlinking is deferred
// until maintain() observes the committed delete, just like a message release.
pub(crate) fn retire(db: &Connection) -> Result<()> {
    if db.table_exists(None, "large_batches")? {
        db.execute("DELETE FROM large_batches WHERE published=0", [])?;
    }
    Ok(())
}

// Run on startup and maintenance ticks, outside the caller's transaction.
// Avoid a full directory scan on every tick. The sweep timestamp is local
// to this connection so the first tick after a crash always reconciles.
pub(crate) fn maintain(db: &Connection) -> Result<()> {
    ensure!(
        db.is_autocommit(),
        "file maintenance requires its own transaction"
    );
    if !db.table_exists(None, "large_batches")? {
        return Ok(());
    }
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS large_sweep(last INTEGER)")?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM large_batches WHERE published=0 AND touched < ?)",
        [now() - IDLE_MS],
        |r| r.get::<_, bool>(0),
    )? {
        write(db, |_| Ok(()))?;
    }
    collect(db)?;
    let last: Option<i64> = db
        .query_row("SELECT last FROM temp.large_sweep", [], |r| r.get(0))
        .optional()?;
    if last.is_none_or(|last| now().abs_diff(last) >= IDLE_MS as u64) {
        if let Some(dir) = root(db)? {
            sweep(db, &dir, unused)?;
        }
        db.execute("DELETE FROM temp.large_sweep", [])?;
        db.execute("INSERT INTO temp.large_sweep VALUES(?)", [now()])?;
    }
    Ok(())
}

// On reopen, reconcile files left by interrupted writes. Restrict traversal
// to this store's exact generated names. Never sweep another account's data.
pub(super) fn sweep(
    db: &Connection,
    dir: &Path,
    unused: fn(&Connection, &[u8; 32]) -> Result<bool>,
) -> Result<()> {
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    if directory(dir, false)? {
        for bucket in fs::read_dir(dir)? {
            let bucket = bucket?;
            let prefix = bucket.file_name();
            let Some(prefix) = prefix.to_str() else {
                continue;
            };
            if prefix.len() != 2
                || !prefix.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !directory(&bucket.path(), false)?
            {
                continue;
            }
            for entry in fs::read_dir(bucket.path())? {
                let file = entry?;
                let name = file.file_name();
                let Some(name) = name.to_str() else {
                    continue;
                };
                if let Some(tmp) = name.strip_prefix(".upload-") {
                    if Uuid::parse_str(tmp).is_ok() {
                        unlink(&file.path())?;
                    }
                } else if name.len() == 64
                    && name.starts_with(prefix)
                    && name.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    let mut hash = [0u8; 32];
                    for (i, b) in hash.iter_mut().enumerate() {
                        *b = u8::from_str_radix(&name[i * 2..i * 2 + 2], 16)?;
                    }
                    if unused(&tx, &hash)? {
                        unlink(&file.path())?;
                    }
                }
            }
        }
    }
    tx.commit()?;
    Ok(())
}

fn write<T>(db: &Connection, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    // Commit the recovery tables before writing the first chunk. Federated
    // transfers also use this path in missing() before a batch's first part.
    if !db.table_exists(None, "large_batches")? {
        if db.is_autocommit() {
            let setup = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
            setup.execute_batch(SCHEMA)?;
            setup.commit()?;
        } else {
            db.execute_batch(SCHEMA)?;
        }
    }
    let tx = if db.is_autocommit() {
        Some(Transaction::new_unchecked(
            db,
            TransactionBehavior::Immediate,
        )?)
    } else {
        None
    };
    db.execute(
        "DELETE FROM large_batches WHERE published=0 AND touched < ?",
        [now() - IDLE_MS],
    )?;
    let value = f(db)?;
    if let Some(tx) = tx {
        tx.commit()?;
        if let Err(e) = collect(db) {
            eprintln!("File cleanup deferred: {e}");
        }
    }
    Ok(value)
}

fn check_size(size: u64) -> Result<()> {
    ensure!(
        (4 * CHUNK_BYTES + 1..=MAX_FILE_BYTES).contains(&size),
        Denied::Invalid
    );
    Ok(())
}

pub(super) fn chunk_len(size: u64, offset: u64) -> Result<usize> {
    ensure!(
        offset < size && offset.is_multiple_of(CHUNK_BYTES),
        Denied::Invalid
    );
    Ok((size - offset).min(CHUNK_BYTES) as usize)
}

fn parse(manifest: &[u8]) -> Result<u64> {
    ensure!(
        manifest.len() >= HEADER && manifest.starts_with(MAGIC),
        Denied::Invalid
    );
    let size = u64::from_le_bytes(manifest[4..HEADER].try_into()?);
    check_size(size)?;
    ensure!(
        manifest.len() == HEADER + 32 * size.div_ceil(CHUNK_BYTES) as usize,
        Denied::Invalid
    );
    Ok(size)
}

pub(crate) fn validate(manifest: &[u8], size: u64) -> Result<()> {
    ensure!(parse(manifest)? == size, Denied::Invalid);
    Ok(())
}

// If the upload has been acknowledged but its response was lost, return
// the committed offset, including after the final message was published.
fn progress(db: &Connection, id: &[u8], size: u64) -> Result<Option<u64>> {
    let state: Option<(u64, u64)> = db
        .query_row(
            "SELECT size,received FROM large_batches WHERE id=?",
            [id],
            |r| {
                Ok((
                    crate::sql_numbers::get_unsigned(r, 0)?,
                    crate::sql_numbers::get_unsigned(r, 1)?,
                ))
            },
        )
        .optional()?;
    if let Some((expected, offset)) = state {
        ensure!(size == expected, Denied::Conflict);
        return Ok(Some(offset));
    }
    Ok(None)
}

pub(crate) fn status(db: &Connection, id: Uuid, size: u64) -> Result<u64> {
    check_size(size)?;
    write(db, |db| Ok(progress(db, id.as_bytes(), size)?.unwrap_or(0)))
}

fn begin(db: &Connection, id: &[u8], size: u64) -> Result<()> {
    // Reserve logical size up front. Sparse remote batches must not overbook
    // the account even if their first chunks happen to be identical.
    let (count, bytes): (u64, u64) = db.query_row(
        "SELECT count(*),coalesce(sum(size),0) FROM large_batches WHERE published=0",
        [],
        |r| {
            Ok((
                crate::sql_numbers::get_unsigned(r, 0)?,
                crate::sql_numbers::get_unsigned(r, 1)?,
            ))
        },
    )?;
    ensure!(
        count < MAX_PENDING && bytes + size <= PENDING_BYTES,
        Denied::Capacity
    );
    db.execute(
        "INSERT INTO large_batches(id,size,touched) VALUES(?,?,?)",
        params![id, crate::sql_numbers::SqlUnsigned(size), now()],
    )?;
    Ok(())
}

fn append(db: &Connection, id: &[u8], index: u32, data: &[u8], hash: &[u8; 32]) -> Result<()> {
    let inline = if let Some(root) = root(db)? {
        publish(&root, hash, data)?;
        None
    } else {
        Some(data)
    };
    let inserted = db.execute(
        "INSERT INTO large_chunks(hash,data) VALUES(?,?) ON CONFLICT(hash) DO NOTHING",
        params![hash, inline],
    )?;
    if inserted == 0 && inline.is_some() {
        ensure!(
            db.query_row(
                "SELECT data=? FROM large_chunks WHERE hash=?",
                params![data, hash],
                |r| r.get::<_, bool>(0)
            )?,
            "damaged file chunk"
        );
    }
    db.execute(
        "INSERT INTO large_parts(batch,part,hash) VALUES(?,?,?)",
        params![id, index, hash],
    )?;
    db.execute(
        "UPDATE large_batches SET received=received+?,touched=? WHERE id=?",
        params![crate::sql_numbers::SqlUnsigned(data.len()), now(), id],
    )?;
    Ok(())
}

pub(crate) fn put(db: &Connection, id: Uuid, size: u64, offset: u64, data: &[u8]) -> Result<u64> {
    check_size(size)?;
    ensure!(data.len() == chunk_len(size, offset)?, Denied::Invalid);
    let hash = digest(data);
    let index = (offset / CHUNK_BYTES) as u32;
    write(db, |db| {
        let id = id.as_bytes();
        let state = progress(db, id, size)?;
        let next = state.unwrap_or(0);
        ensure!(offset <= next, Denied::Invalid);
        if offset < next {
            let same = db.query_row(
                "SELECT hash=? FROM large_parts WHERE batch=? AND part=?",
                params![hash, id, index],
                |r| r.get::<_, bool>(0),
            )?;
            ensure!(same, Denied::Conflict);
            return Ok(next);
        }
        if state.is_none() {
            begin(db, id, size)?;
        }
        append(db, id, index, data, &hash)?;
        Ok(offset + data.len() as u64)
    })
}

// Interning an existing manifest will not fire AFTER INSERT. In that case
// attach to its existing lifetime now, still within the writer transaction.
fn seal(db: &Connection, id: &[u8], hash: &[u8; 32]) -> Result<()> {
    let rows = db.execute(
        "UPDATE large_batches SET manifest=?1,published=EXISTS(SELECT 1 FROM media_blobs WHERE hash=?1)
         WHERE id=?2 AND received=size",
        params![hash, id],
    )?;
    ensure!(rows == 1, Denied::UploadRequired);
    Ok(())
}

pub(crate) fn finish(db: &Connection, id: Uuid, size: u64) -> Result<Vec<u8>> {
    check_size(size)?;
    write(db, |db| {
        let id = id.as_bytes();
        ensure!(
            progress(db, id, size)? == Some(size),
            Denied::UploadRequired
        );
        let count = size.div_ceil(CHUNK_BYTES) as usize;
        let mut out = Vec::with_capacity(HEADER + count * 32);
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&size.to_le_bytes());
        let mut stmt =
            db.prepare("SELECT part, hash FROM large_parts WHERE batch=? ORDER BY part")?;
        let mut rows = stmt.query([id])?;
        for index in 0..count {
            let row = rows.next()?.ok_or(Denied::UploadRequired)?;
            ensure!(
                crate::sql_numbers::get_unsigned::<usize>(row, 0)? == index,
                Denied::UploadRequired
            );
            out.extend_from_slice(&row.get::<_, [u8; 32]>(1)?);
        }
        ensure!(rows.next()?.is_none(), Denied::Invalid);
        seal(db, id, &digest(&out))?;
        Ok(out)
    })
}

pub(crate) fn require_complete(db: &Connection, manifest: &[u8]) -> Result<()> {
    parse(manifest)?;
    ensure!(
        db.table_exists(None, "large_batches")? && complete(db, &digest(manifest))?,
        Denied::UploadRequired
    );
    Ok(())
}

fn complete(db: &Connection, hash: &[u8; 32]) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM large_batches WHERE manifest=? AND received=size)",
        [hash],
        |r| r.get(0),
    )?)
}

// The caller must resolve the manifest through the requested message or
// replication event. The device must never choose a manifest/hash directly.
// Stripping a JPEG directory shifts all later offsets. Read only
// overlapping published chunks and retain their normal digest checks.
pub(super) fn read_range(
    db: &Connection,
    manifest: &[u8],
    start: usize,
    count: usize,
) -> Result<Vec<u8>> {
    let total = parse(manifest)?;
    ensure!(
        count <= super::images::MAX_MEDIA
            && (start as u64)
                .checked_add(count as u64)
                .is_some_and(|end| end <= total),
        Denied::Invalid
    );
    let mut result = Vec::with_capacity(count);
    while result.len() < count {
        let at = (start + result.len()) as u64;
        let skip = at % CHUNK_BYTES;
        let chunk = get(db, manifest, at - skip)?;
        let part = chunk
            .get(skip as usize..)
            .filter(|x| !x.is_empty())
            .ok_or(Denied::Invalid)?;
        result.extend_from_slice(&part[..part.len().min(count - result.len())]);
    }
    Ok(result)
}

pub(crate) fn get(db: &Connection, manifest: &[u8], offset: u64) -> Result<Vec<u8>> {
    read_chunk(db, manifest, offset, true)
}

// Only called while committing a visual. A chunked video uses the same
// manifest as an opaque file, but must pass the same codec and dimension
// checks as an inline video before the message makes the bytes visible.
pub(super) fn validate_visual(
    db: &Connection,
    manifest: &[u8],
    size: usize,
    inspect: impl FnOnce(&[u8]) -> Result<()>,
) -> Result<()> {
    ensure!(size <= super::images::MAX_EXTENDED_VIDEO, Denied::Invalid);
    validate(manifest, size as u64)?;
    let mut bytes = Vec::with_capacity(size);
    while bytes.len() < size {
        bytes.extend_from_slice(&read_chunk(db, manifest, bytes.len() as u64, false)?);
    }
    inspect(&bytes)
}

pub(super) fn read_chunk(
    db: &Connection,
    manifest: &[u8],
    offset: u64,
    published_only: bool,
) -> Result<Vec<u8>> {
    let size = parse(manifest)?;
    let length = chunk_len(size, offset)?;
    ensure!(db.table_exists(None, "large_batches")?, Denied::NoImage);
    let index = offset / CHUNK_BYTES;
    let start = HEADER + index as usize * 32;
    let expected = &manifest[start..start + 32];
    let data: Option<Vec<u8>> = db
        .query_row(
            "SELECT c.data FROM large_parts p JOIN large_chunks c ON c.hash=p.hash
         WHERE p.batch=(SELECT id FROM large_batches WHERE manifest=? AND received=size
                        AND (NOT ? OR published=1) LIMIT 1)
         AND p.part=? AND p.hash=?",
            params![
                digest(manifest),
                published_only,
                crate::sql_numbers::SqlUnsigned(index),
                expected
            ],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Denied::NoImage)?;
    let data = match data {
        Some(inline) => inline,
        None => {
            let dir = root(db)?.ok_or(Denied::NoImage)?;
            let path = chunk_path(&dir, expected.try_into()?, false)?.ok_or(Denied::NoImage)?;
            read_file(&path, length)?
        }
    };
    ensure!(
        data.len() == length && digest(&data) == expected,
        "damaged file chunk"
    );
    Ok(data)
}

pub(crate) fn missing(db: &Connection, manifest: &[u8]) -> Result<Vec<u32>> {
    let size = parse(manifest)?;
    let hash = digest(manifest);
    write(db, |db| {
        if complete(db, &hash)? {
            return Ok(Vec::new());
        }
        let mut needed = vec![true; size.div_ceil(CHUNK_BYTES) as usize];
        let mut stmt = db.prepare("SELECT part FROM large_parts WHERE batch=?")?;
        let mut rows = stmt.query([hash])?;
        while let Some(row) = rows.next()? {
            let index = crate::sql_numbers::get_unsigned::<usize>(row, 0)?;
            *needed.get_mut(index).ok_or(Denied::Invalid)? = false;
        }
        Ok(needed
            .into_iter()
            .enumerate()
            .filter_map(|(i, want)| want.then_some(i as u32))
            .collect())
    })
}

// A peer can deliver the tail before the head. Check each part against the
// exact event manifest *before* allocating staging space or advancing it.
pub(crate) fn receive(db: &Connection, manifest: &[u8], index: u32, data: &[u8]) -> Result<()> {
    let size = parse(manifest)?;
    let offset = u64::from(index) * CHUNK_BYTES;
    ensure!(data.len() == chunk_len(size, offset)?, Denied::Invalid);
    let start = HEADER + index as usize * 32;
    let hash = digest(data);
    ensure!(hash == manifest[start..start + 32], Denied::Invalid);
    let id = digest(manifest);
    write(db, |db| {
        if complete(db, &id)? {
            return Ok(());
        }
        let state = progress(db, &id, size)?;
        if state.is_none() {
            begin(db, &id, size)?;
        } else if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM large_parts WHERE batch=? AND part=?)",
            params![id, index],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(());
        }
        append(db, &id, index, data, &hash)?;
        if state.unwrap_or(0) + data.len() as u64 == size {
            seal(db, &id, &id)?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use serde_json::{from_value, json};

    const SIZE: u64 = CHUNK_BYTES * 4 + 1;

    #[test]
    fn resume_publish_and_release_originals() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let home = dir.path().join("alice");
        let first = Uuid::new_v4();
        let part = vec![23; CHUNK_BYTES as usize];
        let store = Store::open(&home, Some("Alice"))?;
        assert!(put(&store.db, first, SIZE, CHUNK_BYTES, &part).is_err());
        assert_eq!(put(&store.db, first, SIZE, 0, &part)?, CHUNK_BYTES);
        drop(store);

        let mut store = Store::open(&home, None)?;
        assert_eq!(status(&store.db, first, SIZE)?, CHUNK_BYTES);
        assert_eq!(put(&store.db, first, SIZE, 0, &part)?, CHUNK_BYTES);
        assert!(put(&store.db, first, SIZE, 0, &vec![99; part.len()]).is_err());
        assert!(finish(&store.db, first, SIZE).is_err());
        let root = root(&store.db)?.unwrap();
        let disk = chunk_path(&root, &digest(&part), false)?.unwrap();
        let mut sent = Vec::new();
        let owner = store.account.id;
        for (id, last) in [(first, 0), (Uuid::new_v4(), 1)] {
            for i in 0..4 {
                put(&store.db, id, SIZE, i * CHUNK_BYTES, &part)?;
            }
            put(&store.db, id, SIZE, SIZE - 1, &[last])?;
            let file = json!({"kind":"file","name":"original.mov","size":SIZE,"uploadId":id});
            let mut send = || {
                store.submit_message(
                    owner,
                    id,
                    String::new(),
                    None,
                    Some(from_value(file.clone())?),
                )
            };
            let message = send()?;
            assert_eq!(send()?.id, message.id);
            let manifest = finish(&store.db, id, SIZE)?;
            assert_eq!(get(&store.db, &manifest, SIZE - 1)?, [last]);
            assert_eq!(get(&store.db, &manifest, 0)?, part);
            sent.push(message.id);
        }
        assert_eq!(
            store.db.query_row(
                "SELECT count(*) FROM large_chunks WHERE data IS NULL",
                [],
                |r| crate::sql_numbers::get_unsigned::<usize>(r, 0)
            )?,
            3
        );
        assert_eq!(fs::read(&disk)?, part);
        // A same-length replacement must never be served under the original hash.
        fs::write(&disk, vec![1; part.len()])?;
        assert!(get(&store.db, &finish(&store.db, first, SIZE)?, 0).is_err());
        fs::write(&disk, &part)?;
        for (i, id) in sent.into_iter().enumerate() {
            store.delete_message(from_value(json!({"sender":owner,"id":id,"scope":"me"}))?)?;
            maintain(&store.db)?;
            assert_eq!(disk.exists(), i == 0);
        }
        Ok(())
    }

    #[test]
    fn receive_out_of_order_and_reject_invalid_manifest_or_bytes() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; CREATE TABLE media_blobs(hash BLOB PRIMARY KEY,bytes BLOB)",
        )?;
        let part = vec![9; CHUNK_BYTES as usize];
        let mut manifest = MAGIC.to_vec();
        manifest.extend_from_slice(&MAX_FILE_BYTES.to_le_bytes());
        manifest.extend(digest(&part).repeat(4096));
        validate(&manifest, MAX_FILE_BYTES)?;
        assert!(validate(&manifest[..manifest.len() - 1], MAX_FILE_BYTES).is_err());
        assert!(status(&db, Uuid::new_v4(), MAX_FILE_BYTES + 1).is_err());
        assert!(status(&db, Uuid::new_v4(), SIZE - 1).is_err());
        manifest.truncate(HEADER + 4 * 32);
        manifest[4..HEADER].copy_from_slice(&SIZE.to_le_bytes());
        manifest.extend_from_slice(&digest(&[7]));
        assert!(receive(&db, &manifest, 4, &[8]).is_err());
        assert!(receive(&db, &manifest, u32::MAX, &part).is_err());
        receive(&db, &manifest, 4, &[7])?;
        receive(&db, &manifest, 4, &[7])?;
        assert!(require_complete(&db, &manifest).is_err());
        assert_eq!(missing(&db, &manifest)?, [0, 1, 2, 3]);
        for i in 0..4 {
            receive(&db, &manifest, i, &part)?;
        }
        require_complete(&db, &manifest)?;
        assert!(get(&db, &manifest, 0).is_err());
        db.execute(
            "INSERT INTO media_blobs VALUES(?,?)",
            params![digest(&manifest), manifest],
        )?;
        assert_eq!(get(&db, &manifest, 0)?, part);
        assert_eq!(get(&db, &manifest, SIZE - 1)?, [7]);
        assert!(get(&db, &manifest, SIZE).is_err());
        Ok(())
    }

    #[test]
    fn rollback_and_retention_survive_deferred_collection() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let home = dir.path().join("alice");
        let mut store = Store::open(&home, Some("Alice"))?;
        let db = &mut store.db;
        let bytes = vec![0; CHUNK_BYTES as usize];
        let id = Uuid::new_v4();
        put(db, id, SIZE, 0, &bytes)?;
        let dir = root(db)?.unwrap();
        let path = chunk_path(&dir, &digest(&bytes), false)?.unwrap();
        let tx = db.transaction()?;
        retire(&tx)?;
        assert!(maintain(&tx).is_err());
        tx.rollback()?;
        maintain(db)?;
        assert_eq!(fs::read(&path)?, bytes);
        let tx = db.transaction()?;
        retire(&tx)?;
        tx.commit()?;
        // A newly queued send can reclaim bytes between commit and GC.
        let tx = db.transaction()?;
        put(&tx, Uuid::new_v4(), SIZE, 0, &bytes)?;
        tx.commit()?;
        maintain(db)?;
        assert!(path.exists());

        let orphan = vec![5; bytes.len()];
        let tx = db.transaction()?;
        put(&tx, Uuid::new_v4(), SIZE, 0, &orphan)?;
        tx.rollback()?;
        let leftover = chunk_path(&dir, &digest(&orphan), false)?.unwrap();
        assert!(leftover.exists());
        db.execute("UPDATE large_batches SET touched=0", [])?;
        drop(store);
        let reopened = Store::open(&home, None)?;
        maintain(&reopened.db)?;
        assert!(!path.exists() && !leftover.exists());
        Ok(())
    }
}
