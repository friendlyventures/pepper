//! Mentions use UTF-16 offsets into the original, unformatted body. The
//! spelling is a snapshot, not a directory lookup: names can change while a
//! device is offline. Only a participant ID can be a profile destination.
use super::{Denied, valid_display_name};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mention {
    pub(super) id: EndpointId,
    start: u16,
    length: u16,
}

pub(super) fn validate(
    body: &str,
    spans: &[Mention],
    allowed: impl Fn(EndpointId) -> bool,
) -> Result<()> {
    ensure!(spans.is_empty() || body.len() <= 4000, Denied::Invalid);
    validate_ranges(body, spans, allowed)
}

pub(super) fn validate_ranges(
    body: &str,
    spans: &[Mention],
    allowed: impl Fn(EndpointId) -> bool,
) -> Result<()> {
    if spans.is_empty() {
        return Ok(());
    }
    ensure!(spans.len() <= 32, Denied::Invalid);
    let units: Vec<u16> = body.encode_utf16().collect();
    let mut end = 0;
    for span in spans {
        let start = usize::from(span.start);
        ensure!(start >= end && allowed(span.id), Denied::Invalid);
        end = start + usize::from(span.length);
        let label = String::from_utf16(units.get(start..end).ok_or(Denied::Invalid)?)
            .map_err(|_| Denied::Invalid)?;
        ensure!(
            valid_display_name(&label)
                && !label.contains(char::is_whitespace)
                && !label.contains(['@', '/', '\\', ':', '<', '>', '`'])
                && !label.contains("**")
                && !label.contains("__")
                && !label.contains("~~")
                && !label.to_ascii_lowercase().contains("www."),
            Denied::Invalid
        );
    }
    Ok(())
}

pub(super) fn decode(raw: Option<String>) -> rusqlite::Result<Vec<Mention>> {
    raw.map(|json| {
        serde_json::from_str(&json).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, err.into())
        })
    })
    .transpose()
    .map(Option::unwrap_or_default)
}

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS message_mentions(
 sender TEXT NOT NULL, id TEXT NOT NULL, spans TEXT NOT NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS release_delivery_mentions AFTER UPDATE OF delivery ON dm_deletions
WHEN NEW.delivery IS NULL AND OLD.delivery IS NOT NULL BEGIN
 DELETE FROM message_mentions WHERE sender=NEW.sender AND id=NEW.id;
END;
CREATE TABLE IF NOT EXISTS group_mentions(
 group_id TEXT NOT NULL, author TEXT NOT NULL, operation TEXT NOT NULL, signed TEXT NOT NULL,
 PRIMARY KEY(group_id,author,operation),
 FOREIGN KEY(group_id,author,operation) REFERENCES group_posts(group_id,author,operation) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;";

pub(super) fn save(
    db: &rusqlite::Connection,
    sender: &str,
    id: &str,
    spans: &[Mention],
) -> Result<()> {
    if !spans.is_empty() {
        db.execute(
            "INSERT INTO message_mentions VALUES(?,?,?)",
            rusqlite::params![sender, id, serde_json::to_string(spans)?],
        )?;
    }
    Ok(())
}

#[test]
fn upgrade_keeps_edits_and_limits_mentions_to_valid_utf16_recipient_ranges() -> Result<()> {
    use super::Store;
    use serde_json::{from_value, json};
    use uuid::Uuid;
    let root = tempfile::tempdir()?;
    let path = root.path().join("sender");
    let mut author = Store::open(&path, Some("Alice"))?;
    let peer = iroh::SecretKey::generate().public();
    author.peer(peer, "Eric")?;
    let id = author
        .submit(peer, Uuid::new_v4(), "Original".into(), None)?
        .id;
    author.edit_message(from_value(
        json!({"id":id,"body":"Edited","expectedEditedAt":0}),
    )?)?;
    // Recreate the pre-mentions schema on an account with queued messages.
    author.db.execute_batch("DROP TRIGGER release_delivery_mentions; DROP TABLE message_mentions; DROP TABLE group_mentions; ALTER TABLE message_edits DROP COLUMN mentions;")?;
    drop(author);
    let mut author = Store::open(&path, None)?;
    let sync = author.sync(0)?;
    assert!(sync.supports_mentions && sync.messages[0].mentions.is_empty());
    assert_eq!(sync.messages[0].body, "Edited");
    let span = Mention {
        id: peer,
        start: 3,
        length: 4,
    };
    let user = author.account.id;
    let operation = Uuid::new_v4();
    let mut send = |recipient, body: &str, spans| {
        author.submit_with_mentions(recipient, operation, body.to_owned(), None, None, spans)
    };
    for invalid in [
        vec![Mention {
            id: user,
            ..span.clone()
        }],
        vec![Mention {
            start: 1,
            ..span.clone()
        }],
        vec![Mention {
            length: u16::MAX,
            ..span.clone()
        }],
        vec![span.clone(); 2],
    ] {
        assert!(send(peer, "👋 Eric", invalid).is_err());
    }
    assert!(send(user, "👋 Eric", vec![span.clone()]).is_err());
    assert!(send(peer, "👋 @gif", vec![span.clone()]).is_err());
    let sent = send(peer, "👋 Eric", vec![span.clone()])?;
    assert!(send(peer, "👋 Eric", vec![]).is_err());
    assert_eq!(send(peer, "👋 Eric", vec![span.clone()])?.id, sent.id);
    drop(author);
    let mut author = Store::open(&path, None)?;
    assert_eq!(author.sync(0)?.messages[1].mentions, [span]);
    let plain = author.edit_message(from_value(
        json!({"id":sent.id,"body":"👋 Eric","expectedEditedAt":0}),
    )?)?;
    assert!(plain.mentions.is_empty() && plain.edited_at.is_some());
    Ok(())
}
