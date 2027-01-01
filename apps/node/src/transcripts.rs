//! A voice transcript is an annotation of one immutable recording. A NULL
//! text is an outstanding request made by the author at submission time.
//! Never infer consent from history or a replayed submission.
use super::{Denied, Store, images, now, transcript_peer};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// Keep even a page of fully escaped transcripts comfortably under the
// device reply limit, leaving room for captions, previews and account state.
// Check after each accepted row so a page can always make progress.
pub(super) const PAGE_BYTES: usize = 128 * 1024;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS voice_transcript_sharing(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 enabled INTEGER NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)
) STRICT;
CREATE TABLE IF NOT EXISTS voice_transcripts(
 sender TEXT NOT NULL, id TEXT NOT NULL, recipient TEXT NOT NULL, text TEXT,
 expires INTEGER, CHECK((text IS NULL)<>(expires IS NULL)),
 PRIMARY KEY(sender,id,recipient)
) STRICT;
CREATE INDEX IF NOT EXISTS voice_transcript_recipient ON voice_transcripts(recipient);
CREATE INDEX IF NOT EXISTS voice_transcript_pending ON voice_transcripts(expires) WHERE expires IS NOT NULL;
-- Both physical deletion and a retained delivery placeholder must discard
-- the annotation, including any queued copy for another home.
CREATE TRIGGER IF NOT EXISTS erase_dm_transcript AFTER INSERT ON dm_deletions BEGIN
 DELETE FROM voice_transcripts WHERE sender=NEW.sender AND id=NEW.id
 AND recipient=(SELECT recipient FROM messages WHERE sender=NEW.sender AND id=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS drop_dm_transcript AFTER DELETE ON messages BEGIN
 DELETE FROM voice_transcripts WHERE sender=OLD.sender AND id=OLD.id AND recipient=OLD.recipient;
END;
CREATE TRIGGER IF NOT EXISTS drop_group_transcript AFTER DELETE ON group_messages BEGIN
 DELETE FROM voice_transcripts WHERE sender=OLD.sender AND id=OLD.id AND recipient=OLD.group_id;
END;
CREATE TRIGGER IF NOT EXISTS forget_group_transcripts AFTER UPDATE OF state,grant ON group_chats
 WHEN OLD.state='joined' AND (NEW.state<>'joined' OR NEW.grant<>OLD.grant) BEGIN
 DELETE FROM voice_transcripts WHERE recipient=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS drop_group_transcripts AFTER DELETE ON group_chats BEGIN
 DELETE FROM voice_transcripts WHERE recipient=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_transcripts AFTER INSERT ON retirement BEGIN
 DELETE FROM voice_transcripts;
 DELETE FROM voice_transcript_sharing;
END;";

#[derive(Default, Serialize)]
pub struct Sharing {
    enabled: Option<bool>,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Setting {
    enabled: bool,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    sender: EndpointId,
    id: Uuid,
    recipient: String,
    text: String,
}

pub(super) fn sharing(db: &Connection) -> Result<Sharing> {
    Ok(db
        .query_row(
            "SELECT enabled,revision FROM voice_transcript_sharing WHERE singleton=1",
            [],
            |r| {
                Ok(Sharing {
                    enabled: r.get(0)?,
                    revision: r.get(1)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

pub(super) fn enroll(
    db: &Connection,
    sender: &str,
    id: &str,
    recipient: &str,
    revision: Option<i64>,
) -> Result<()> {
    if let Some(revision) = revision {
        let time = now();
        // Expired requests carry no text. Prune on the next enrollment, and
        // enforce the deadline separately on every read and publication.
        db.execute("DELETE FROM voice_transcripts WHERE expires<=?", [time])?;
        db.execute(
            "INSERT INTO voice_transcripts(sender,id,recipient,expires)
             SELECT ?,?,?,? FROM voice_transcript_sharing WHERE enabled AND revision=?",
            params![sender, id, recipient, time + 86_400_000, revision],
        )?;
    }
    Ok(())
}

pub(super) fn lookup(
    db: &Connection,
    sender: &str,
    id: &str,
    recipient: &str,
) -> Result<Option<Option<String>>> {
    Ok(db
        .prepare_cached(
            "SELECT text FROM voice_transcripts WHERE sender=? AND id=? AND recipient=? AND (expires IS NULL OR expires>?)",
        )?
        .query_row(params![sender, id, recipient, now()], |r| r.get(0))
        .optional()?)
}

// Advance the same cursor as a reaction. No new post, bot action, unread
// activity, delivery event or change to the attached audio.
fn changed(db: &Connection, sender: &str, id: &str, recipient: &str) -> Result<()> {
    let count = if recipient.starts_with("group:") {
        db.execute(
            "UPDATE group_messages SET cursor=(SELECT cursor+1 FROM group_high)
                    WHERE sender=? AND id=? AND group_id=?",
            params![sender, id, recipient],
        )?
    } else {
        db.execute(
            "UPDATE messages SET changed=(SELECT MAX(changed)+1 FROM messages)
                    WHERE sender=? AND id=? AND recipient=?",
            params![sender, id, recipient],
        )?
    };
    ensure!(count == 1, Denied::Invalid);
    Ok(())
}

fn validate(text: &str) -> Result<()> {
    ensure!(
        (1..=8192).contains(&text.len())
            && text.trim() == text
            && !text
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t'),
        Denied::Invalid
    );
    Ok(())
}

// Only the authenticated original author's home may supply a transcript.
// Caller checks peer, original grant and attachment digest in this transaction.
pub(super) fn accept(
    db: &Connection,
    sender: EndpointId,
    id: Uuid,
    recipient: &str,
    text: &str,
) -> Result<String> {
    validate(text)?;
    let sender = sender.to_string();
    let id = id.to_string();
    let key = params![sender, id, recipient];
    let dimensions = if recipient.starts_with("group:") {
        db.query_row(
            "SELECT m.image FROM group_messages m JOIN group_chats c ON c.id=m.group_id
             WHERE m.sender=? AND m.id=? AND m.group_id=? AND m.forwarded_from IS NULL
             AND c.state='joined' AND m.image IS NOT NULL
             AND NOT EXISTS(SELECT 1 FROM group_bot_posts b WHERE b.message=m.id)",
            key,
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .ok_or(Denied::Invalid)?
    } else {
        db.query_row(
            "SELECT json_extract(CAST(wire AS TEXT),'$.image') FROM messages m
             WHERE m.sender=? AND m.id=? AND m.recipient=? AND m.status='received'
             AND NOT EXISTS(SELECT 1 FROM dm_deletions d WHERE d.id=m.id AND d.sender=m.sender)
             AND json_extract(CAST(wire AS TEXT),'$.forwardedFrom') IS NULL
             AND NOT EXISTS(SELECT 1 FROM bot_contacts WHERE id=m.sender)",
            key,
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
        .ok_or(Denied::Invalid)?
    };
    ensure!(
        matches!(
            serde_json::from_str::<images::Dimensions>(&dimensions)?,
            images::Dimensions::Attachment(images::Attachment::Voice { .. })
        ),
        Denied::Invalid
    );
    if let Some(existing) = lookup(db, &sender, &id, recipient)? {
        return existing.ok_or_else(|| Denied::Invalid.into());
    }
    db.execute(
        "INSERT INTO voice_transcripts(sender,id,recipient,text) VALUES(?,?,?,?)",
        params![sender, id, recipient, text],
    )?;
    changed(db, &sender, &id, recipient)?;
    Ok(text.to_owned())
}

impl Store {
    pub(crate) fn set_transcript_sharing(&mut self, change: Setting) -> Result<Sharing> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let old = sharing(&tx)?;
        if old.enabled == Some(change.enabled) {
            return Ok(old);
        }
        ensure!(old.revision == change.revision, Denied::Conflict);
        tx.execute(
            "INSERT INTO voice_transcript_sharing VALUES(1,?,?)
             ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision",
            params![change.enabled,old.revision+1])?;
        if !change.enabled {
            // A paired device may be offline through both disable and re-enable.
            // Reissue each outstanding message without its eligibility marker.
            let mut stmt = tx.prepare(
                "DELETE FROM voice_transcripts WHERE expires IS NOT NULL RETURNING sender,id,recipient",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                changed(
                    &tx,
                    r.get_ref(0)?.as_str()?,
                    r.get_ref(1)?.as_str()?,
                    r.get_ref(2)?.as_str()?,
                )?;
            }
        }
        let state = sharing(&tx)?;
        tx.commit()?;
        Ok(state)
    }

    pub(crate) fn publish_transcript(&mut self, request: Request) -> Result<String> {
        let Request {
            sender,
            id,
            recipient,
            text,
        } = request;
        ensure!(sender == self.account.id, Denied::Owner);
        let text = text.trim();
        validate(text)?;
        if recipient.starts_with("group:") {
            self.joined(&recipient)?;
        } else {
            let peer: EndpointId = recipient.parse().map_err(|_| Denied::Invalid)?;
            ensure!(
                peer == sender || (!self.has_bot_contact(peer)? && self.trusted(peer)?),
                Denied::Unknown
            );
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let author = sender.to_string();
        let key = id.to_string();
        // Only a newly committed, original, opted-in voice submission creates
        // a pending row. The triggers delete it with the message or its grant.
        if let Some(saved) = lookup(&tx, &author, &key, &recipient)?.ok_or(Denied::Invalid)? {
            return Ok(saved);
        }
        ensure!(sharing(&tx)?.enabled == Some(true), Denied::Invalid);
        tx.execute("UPDATE voice_transcripts SET text=?,expires=NULL WHERE sender=? AND id=? AND recipient=? AND text IS NULL",params![text,author,key,recipient])?;
        changed(&tx, &author, &key, &recipient)?;
        if recipient != author {
            transcript_peer::enqueue(&tx, sender, id, &recipient)?;
        }
        tx.commit()?;
        Ok(text.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Message, Outgoing};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::{from_value, json};

    fn memo(store: &mut Store, submission: Uuid, revision: Option<i64>) -> Result<Message> {
        // One millisecond of silent PCM through the ordinary voice validator.
        let mut wav =
            b"RIFFD\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80>\0\0\0}\0\0\x02\0\x10\0data \0\0\0"
                .to_vec();
        wav.resize(76, 0);
        let image = from_value(json!({"kind":"voice","durationMs":1,
            "size":wav.len(),"jpeg":STANDARD.encode(wav)}))?;
        store.submit_direct(
            store.account.id,
            submission,
            Outgoing {
                voice_transcript_revision: revision,
                image: Some(image),
                body: String::new(),
                mentions: vec![],
                reply_to: None,
            },
            None,
        )
    }

    #[test]
    fn consent_is_bound_to_the_original_submission() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut s = Store::open(&root.path().join("author"), Some("Author"))?;
        let me = s.account.id;
        let publish = |s: &mut Store, id, text: &str| {
            s.publish_transcript(Request {
                sender: me,
                recipient: me.to_string(),
                id,
                text: text.to_owned(),
            })
        };
        let stale = Uuid::new_v4();
        assert!(!memo(&mut s, stale, None)?.needs_voice_transcript);
        let set = |s: &mut Store, enabled, revision| {
            s.set_transcript_sharing(Setting { enabled, revision })
        };
        assert_eq!(set(&mut s, true, 0)?.revision, 1);
        assert!(!memo(&mut s, stale, Some(1))?.needs_voice_transcript);
        let submitted = Uuid::new_v4();
        let pending = memo(&mut s, submitted, Some(1))?;
        assert!(pending.needs_voice_transcript);
        let cursor = s.sync(0)?.cursor;
        set(&mut s, false, 1)?;
        assert!(set(&mut s, true, 1).is_err());
        set(&mut s, true, 2)?;
        let page = s.sync(cursor)?;
        assert_eq!(page.messages.len(), 1);
        assert!(!page.messages[0].needs_voice_transcript);
        assert!(!memo(&mut s, submitted, Some(3))?.needs_voice_transcript);
        assert!(publish(&mut s, pending.id, "late").is_err());
        assert!(!memo(&mut s, Uuid::new_v4(), Some(1))?.needs_voice_transcript);

        let id = memo(&mut s, Uuid::new_v4(), Some(3))?.id;
        let cursor = s.sync(0)?.cursor;
        for invalid in ["   ", "one\0two", &"é".repeat(4097)] {
            assert!(publish(&mut s, id, invalid).is_err());
        }
        assert_eq!(publish(&mut s, id, " first ")?, "first");
        let page = s.sync(cursor)?;
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].voice_transcript.as_deref(), Some("first"));
        assert!(!page.messages[0].needs_voice_transcript);
        assert!(page.messages[0].body.is_empty());
        assert_eq!(publish(&mut s, id, "second")?, "first");
        assert!(s.sync(page.cursor)?.messages.is_empty());
        s.delete_message(from_value(json!({"sender":me,"id":id,"scope":"me"}))?)?;
        assert_eq!(s.sync(page.cursor)?.deletions.len(), 1);
        assert!(publish(&mut s, id, "replay").is_err());
        Ok(())
    }

    #[test]
    fn full_length_transcripts_page_without_skipping_a_memo() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut s = Store::open(&root.path().join("author"), Some("Author"))?;
        let me = s.account.id;
        s.set_transcript_sharing(Setting {
            enabled: true,
            revision: 0,
        })?;
        let mut ids = vec![];
        for _ in 0..17 {
            let id = memo(&mut s, Uuid::new_v4(), Some(1))?.id;
            ids.push(id);
            s.publish_transcript(Request {
                sender: me,
                id,
                recipient: me.to_string(),
                text: "\"".repeat(8192),
            })?;
        }
        let first = s.sync(0)?;
        assert!(first.more);
        assert!(serde_json::to_vec(&first)?.len() < images::MAX_MEDIA_REPLY);
        let last = s.sync(first.cursor)?;
        assert!(!last.more);
        assert_eq!(
            first
                .messages
                .iter()
                .chain(&last.messages)
                .map(|m| m.id)
                .collect::<Vec<_>>(),
            ids
        );
        Ok(())
    }
}
