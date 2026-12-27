//! Unsent text stays in the home account. The message stream, notifications,
//! peer sync and bot events never carry drafts. Retain only the latest value
//! (or a tombstone) per conversation, including while a device is offline.
use super::*;
use serde_json::{Value, json};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS composer_drafts(
    peer TEXT PRIMARY KEY, revision INTEGER NOT NULL UNIQUE, content TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS device_draft_acks(
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    ack INTEGER NOT NULL
) STRICT;";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    after: i64,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    seq: i64,
    peer: String,
    body: String,
    #[serde(default)]
    mentions: Vec<mentions::Mention>,
    reply: Option<MessageRef>,
}

pub(super) fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT coalesce(max(revision),0) FROM composer_drafts",
        [],
        |r| r.get(0),
    )?)
}

pub(super) fn clear(db: &Connection, peer: &str) -> Result<()> {
    db.execute(
        "UPDATE composer_drafts SET content=NULL,
         revision=(SELECT max(revision)+1 FROM composer_drafts)
         WHERE peer=? AND content IS NOT NULL",
        [peer],
    )?;
    Ok(())
}

fn apply(db: &Connection, me: EndpointId, change: Change) -> Result<()> {
    let Change {
        peer,
        body,
        mentions,
        reply,
        ..
    } = change;
    // Leave headroom for the device envelope and mention ranges even if
    // a draft is temporarily longer than the send limit while editing.
    ensure!(
        body.len() <= 16_000 && serde_json::to_string(&body)?.len() <= 26_000,
        Denied::Invalid
    );
    mentions::validate_ranges(&body, &mentions, |_| true)?;
    if body.is_empty() && reply.is_none() {
        return clear(db, &peer);
    }

    let me = me.to_string();
    // Removed contacts must not resurrect an offline draft or block later
    // edits on this device. Only acknowledge the operation in that case.
    if peer != me
        && !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)
        OR EXISTS(SELECT 1 FROM bot_contacts WHERE id=?1 AND assigned AND NOT blocked)
        OR EXISTS(SELECT 1 FROM group_chats WHERE id=?1 AND state='joined')",
            [&peer],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(());
    }

    let mut content = json!({"peer":peer, "body":body});
    if !mentions.is_empty() {
        content["mentions"] = json!(mentions);
    }
    if let Some(target) = reply {
        // A deletion can race an offline edit. Keep the text even if the
        // referenced message no longer belongs to this conversation.
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages m WHERE m.sender=?1 AND m.id=?2
               AND ((m.sender=?3 AND m.recipient=?4) OR (m.sender=?4 AND m.recipient=?3))
               AND NOT EXISTS(SELECT 1 FROM dm_deletions WHERE sender=?1 AND id=?2))
             OR EXISTS(SELECT 1 FROM group_messages WHERE sender=?1 AND id=?2 AND group_id=?4)",
            params![target.sender.to_string(), target.id.to_string(), me, peer],
            |r| r.get::<_, bool>(0),
        )? {
            content["reply"] = json!(target);
        } else if body.is_empty() {
            return clear(db, &peer);
        }
    }
    db.execute(
        "INSERT INTO composer_drafts(peer,revision,content) VALUES(?, ?, ?)
         ON CONFLICT(peer) DO UPDATE SET revision=excluded.revision, content=excluded.content
         WHERE composer_drafts.content IS NOT excluded.content",
        params![peer, revision(db)? + 1, content.to_string()],
    )?;
    Ok(())
}

impl Store {
    pub(crate) fn sync_drafts(&mut self, token: &str, request: Request) -> Result<Value> {
        let tx = self.db.transaction()?;
        let (device, mut ack): (String, i64) = tx
            .query_row(
                "SELECT d.id, coalesce(a.ack,0) FROM devices d
             LEFT JOIN device_draft_acks a ON d.id=a.device WHERE d.digest=?",
                [digest(token.as_bytes())],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        let Request { after, changes } = request;
        ensure!(
            (0..(1_i64 << 53)).contains(&after) && changes.len() <= 1,
            Denied::Invalid
        );
        let rewind = after > revision(&tx)?;
        if let Some(change) = changes.into_iter().next() {
            ensure!((1..(1_i64 << 53)).contains(&change.seq), Denied::Invalid);
            if change.seq > ack {
                ack = change.seq;
                apply(&tx, self.account.id, change)?;
                tx.execute(
                    "INSERT INTO device_draft_acks(device,ack) VALUES(?,?)
                     ON CONFLICT(device) DO UPDATE SET ack=excluded.ack",
                    params![device, ack],
                )?;
            }
        }
        let latest = revision(&tx)?;
        let mut cursor = if rewind { 0 } else { after };
        let mut changes = Vec::new();
        if !rewind && cursor < latest {
            // Indexed keyset page, bounded even if all drafts are full.
            let mut stmt = tx.prepare(
                "SELECT peer,revision,content FROM composer_drafts
                 WHERE revision>? ORDER BY revision LIMIT 16",
            )?;
            let mut rows = stmt.query([cursor])?;
            while let Some(row) = rows.next()? {
                cursor = row.get(1)?;
                let content = match row.get::<_, Option<String>>(2)? {
                    Some(raw) => serde_json::from_str::<Value>(&raw)?,
                    None => json!({"peer":row.get::<_, String>(0)?, "body":""}),
                };
                changes.push(content);
            }
        }
        tx.commit()?;
        Ok(json!({"revision":cursor, "ack":ack, "changes":changes, "more":cursor < latest}))
    }
}

#[test]
fn drafts_migrate_page_and_clear_removed_contacts() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("home");
    let home = Store::open(&path, Some("Alice"))?;
    let device = home.test_device()?;
    let me = home.account.id;
    home.db
        .execute_batch("DROP TABLE composer_drafts; DROP TABLE device_draft_acks;")?;
    drop(home);
    let mut home = Store::open(&path, None)?;
    let sync = |home: &mut Store, after: i64, changes: Value| {
        home.sync_drafts(
            &device,
            serde_json::from_value(json!({"after":after,"changes":changes}))?,
        )
    };
    let write = |home: &mut Store, seq: i64, peer: String, body: &str| {
        sync(home, seq - 1, json!([{"peer":peer,"body":body,"seq":seq}]))
    };

    assert_eq!(home.sync_device(&device, 0)?.draft_revision, Some(0));
    assert!(write(&mut home, 1, me.to_string(), &"a".repeat(16001)).is_err());
    assert!(write(&mut home, 1, me.to_string(), &"\0".repeat(5000)).is_err());
    assert_eq!(
        write(&mut home, 1, me.to_string(), &"a".repeat(16000))?["ack"],
        1
    );
    let group = home.create_group(Some("Test"), &[])?;
    home.send_group(&group, Uuid::new_v4(), "Original", None, None)?;
    let id: String = home
        .db
        .query_row("SELECT id FROM group_messages", [], |r| r.get(0))?;
    let reply = json!({"sender":me,"id":id});
    let result = sync(
        &mut home,
        1,
        json!([{"peer":group,"body":"","seq":2,"reply":reply}]),
    )?;
    assert_eq!(result["changes"][0]["reply"], reply);

    let bot = SecretKey::generate().public();
    home.db.execute(
        "INSERT INTO bot_contacts VALUES(?,'Bot','Owner','','connected',1,0)",
        [bot.to_string()],
    )?;
    assert_eq!(
        write(&mut home, 3, bot.to_string(), "hello")?["revision"],
        3
    );
    let peer = SecretKey::generate().public();
    home.peer(peer, "Bob")?;
    write(&mut home, 4, peer.to_string(), "private")?;
    home.retire_peer(peer)?;
    let stale = write(&mut home, 6, peer.to_string(), "offline")?;
    assert_eq!(stale["ack"], 6);
    assert_eq!(stale["revision"], 5);
    assert_eq!(
        sync(&mut home, 4, json!([]))?["changes"],
        json!([{"peer":peer,"body":""}])
    );
    for seq in 7..=20 {
        let other = SecretKey::generate().public();
        home.peer(other, "Friend")?;
        write(&mut home, seq, other.to_string(), "hi")?;
    }
    drop(home);
    let mut home = Store::open(&path, None)?;
    let first = sync(&mut home, 0, json!([]))?;
    assert_eq!(first["more"], true);
    let next = sync(&mut home, first["revision"].as_i64().unwrap(), json!([]))?;
    assert_eq!(next["ack"], 20);
    assert_eq!(next["more"], false);
    assert_eq!(
        first["changes"].as_array().unwrap().len() + next["changes"].as_array().unwrap().len(),
        18
    );
    assert_eq!(
        sync(&mut home, 99, json!([]))?,
        json!({"changes":[],"more":true,"revision":0,"ack":20})
    );
    Ok(())
}
