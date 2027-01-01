//! Phone delivery and read acknowledgements survive restarts. Typing never does.
use super::{
    Denied, MessageRef, Store, deletions, digest, edits, link_previews, now, push, reactions,
    typing,
};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS receipts(
 sender TEXT NOT NULL, id TEXT NOT NULL, seen INTEGER NOT NULL, pending INTEGER NOT NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id)
) STRICT;
CREATE INDEX IF NOT EXISTS pending_receipts ON receipts(sender) WHERE pending=1;
-- Old nodes insert into receipts positionally. Keep that schema rollback-safe.
CREATE TABLE IF NOT EXISTS receipt_times(
 sender TEXT NOT NULL, id TEXT NOT NULL, read_at INTEGER NOT NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES receipts(sender,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS portraits(
 id TEXT PRIMARY KEY, version INTEGER NOT NULL, photo TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS shared_portraits(
 peer TEXT PRIMARY KEY, version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS name_versions(
 id TEXT PRIMARY KEY, version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS member_names(
 id TEXT PRIMARY KEY, version INTEGER NOT NULL, name TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bios(
 id TEXT PRIMARY KEY, version INTEGER NOT NULL, bio TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS shared_bios(
 peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE, version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS shared_names(
 peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE, version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS deletion_outbox(
 peer TEXT PRIMARY KEY
) STRICT;
CREATE TABLE IF NOT EXISTS retirement(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), deleted_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS retired_peers(
 id TEXT PRIMARY KEY, was_contact INTEGER NOT NULL
) STRICT;";

pub(super) fn initialize(db: &mut Connection) -> Result<()> {
    db.execute_batch(SCHEMA)?;
    // Index just the unread set so polling sync never scans years of history.
    // The local row number also lets a read cancel undelivered alert jobs.
    if !db.table_exists(None, "unread")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "CREATE TABLE unread(
                entry INTEGER PRIMARY KEY, sender TEXT NOT NULL, id TEXT NOT NULL,
                UNIQUE(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
             ) STRICT;
             INSERT INTO unread(sender,id)
                SELECT m.sender,m.id FROM messages m JOIN peers p ON p.id=m.sender
                LEFT JOIN receipts r ON r.sender=m.sender AND r.id=m.id
                LEFT JOIN dm_deletions d ON d.sender=m.sender AND d.id=m.id
                WHERE m.status='received' AND r.seen IS NOT 1 AND d.id IS NULL;",
        )?;
        tx.commit()?;
    }
    // Preserve existing entries and queued jobs. Unlike a normal rowid,
    // the revision never resets when every message has been read.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS unread_clock(
           singleton INTEGER PRIMARY KEY CHECK(singleton=1),
           revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991)
         ) STRICT;
         INSERT OR IGNORE INTO unread_clock SELECT 1,COALESCE(MAX(entry),0) FROM unread;
         CREATE TRIGGER IF NOT EXISTS unread_added AFTER INSERT ON unread BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS unread_removed AFTER DELETE ON unread BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;",
    )?;
    Ok(())
}

// The committed destination copy is enough for delivery. A device receipt
// can arrive before the outbox worker records the storage acknowledgement.
pub(super) const MESSAGES: &str = "
SELECT m.wire, CASE WHEN r.seen=1 THEN 'read' WHEN r.seen=0 THEN 'delivered'
 WHEN m.status='saved' AND m.recipient IN (SELECT id FROM retired_peers) THEN 'failed'
 WHEN m.status='saved' AND m.recipient IN (SELECT id FROM bot_contacts)
 AND NOT EXISTS(SELECT 1 FROM bot_events b WHERE b.bot=m.recipient AND b.message=m.id AND b.group_id IS NULL)
 THEN 'failed' ELSE m.status END, m.submission_id, m.changed, a.mine, a.theirs,
 l.href, l.title, l.description, l.id IS NOT NULL AND l.href IS NULL,
 e.body, e.edited_at, d.id, d.sender,l.thumbnail,t.read_at,c.mine,c.theirs, CASE WHEN e.id IS NULL THEN mm.spans ELSE e.mentions END,
 v.text, v.expires, a.mine_all, a.theirs_all, c.mine_all, c.theirs_all
 FROM messages m LEFT JOIN voice_transcripts v ON v.sender=m.sender AND v.id=m.id AND v.recipient=m.recipient
 LEFT JOIN message_mentions mm ON mm.sender=m.sender AND mm.id=m.id LEFT JOIN receipts r ON r.sender=m.sender AND r.id=m.id AND m.status<>'received'
 LEFT JOIN receipt_times t ON t.sender=r.sender AND t.id=r.id AND r.seen=1
 LEFT JOIN caption_reactions c ON c.sender=m.sender AND c.id=m.id
 LEFT JOIN reactions a ON a.sender=m.sender AND a.id=m.id
 LEFT JOIN link_previews l ON l.sender=m.sender AND l.id=m.id
 LEFT JOIN message_edits e ON e.sender=m.sender AND e.id=m.id
 LEFT JOIN dm_deletions d ON d.sender=m.sender AND d.id=m.id";

#[derive(Default)]
pub(super) struct Activity {
    pub(super) incoming: HashMap<EndpointId, Instant>,
    devices: HashMap<EndpointId, typing::Devices>,
    outgoing: HashMap<EndpointId, (bool, Instant)>,
    // Allow crossed notices for the short grace period after our own ACK.
    // Never repopulate an erased account's archive with contact IDs.
    notified: HashMap<[u8; 32], Instant>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Receipt {
    id: Uuid,
    read: bool,
    #[serde(rename = "readAt", skip_serializing_if = "Option::is_none")]
    read_at: Option<i64>,
}

// Exclude implausible clocks (including Unix seconds mistaken for milliseconds).
// Only the reader's node may supply a missing time. Delivery to the author's
// node can be arbitrarily later, so a legacy peer's time must remain unknown.
pub(super) fn read_time(at: Option<i64>, current: i64) -> Option<i64> {
    at.filter(|&ms| ms >= 946_684_800_000 && ms <= current + 300_000)
        .map(|ms| ms.min(current))
}

fn record_read_time(db: &Connection, sender: &str, id: &str, at: i64) -> Result<()> {
    db.prepare_cached("INSERT INTO receipt_times(sender,id,read_at) VALUES(?,?,?)")?
        .execute(params![sender, id, at])?;
    Ok(())
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Portrait {
    version: i64,
    photo: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    version: i64,
    name: String,
}

#[path = "human_profiles.rs"]
pub(in crate::store) mod human_profiles;
use human_profiles::Bio;

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    #[serde(skip_serializing_if = "Option::is_none")]
    deleted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delete: Option<MessageRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presence: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    typing: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    receipts: Vec<Receipt>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reactions: Vec<reactions::Change>,
    #[serde(
        default,
        rename = "linkPreviews",
        skip_serializing_if = "Vec::is_empty"
    )]
    link_previews: Vec<link_previews::Change>,
    // One edit per frame. A 4,000-byte body can consume 24 KiB after escaping.
    #[serde(skip_serializing_if = "Option::is_none")]
    edit: Option<edits::Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    portrait: Option<Portrait>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rename: Option<Rename>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bio: Option<Bio>,
}

impl Update {
    pub(crate) fn strip_reaction_sets(&mut self) {
        for change in &mut self.reactions {
            change.all.clear();
        }
    }

    pub(crate) fn strip_mentions(&mut self) {
        if let Some(edit) = &mut self.edit {
            edit.mentions.clear();
        }
    }

    pub(crate) fn strip_read_times(&mut self) {
        for receipt in &mut self.receipts {
            receipt.read_at = None;
        }
    }

    pub(super) fn presence(seconds: u8) -> Self {
        Self {
            presence: Some(seconds),
            ..Self::default()
        }
    }

    pub(super) fn delete(target: MessageRef) -> Self {
        Self {
            delete: Some(target),
            ..Self::default()
        }
    }

    pub(super) fn edit(edit: edits::Change) -> Self {
        Self {
            edit: Some(edit),
            ..Self::default()
        }
    }

    pub(crate) fn compatible_preview_wire(
        &self,
        level: super::LegacyPreview,
    ) -> Result<Option<Vec<u8>>> {
        let changes: Vec<_> = self
            .link_previews
            .iter()
            .filter_map(|change| change.compatible(level))
            .collect();
        if changes.is_empty() {
            return Ok(None);
        }
        Ok(Some(serde_json::to_vec(&Self::previews(changes))?))
    }

    pub(super) fn previews(link_previews: Vec<link_previews::Change>) -> Self {
        Self {
            link_previews,
            ..Self::default()
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeviceUpdate {
    peer: EndpointId,
    typing: Option<bool>,
    #[serde(default)]
    receipts: Vec<Receipt>,
    reaction: Option<reactions::Reaction>,
    #[serde(rename = "linkPreview")]
    link_preview: Option<link_previews::Change>,
}

// PNG and JPEG share the unchanged base64 field. The prefix selects the
// decoder. Only the full decode establishes that this is a valid portrait.
pub(crate) fn is_png(photo: &Option<String>) -> bool {
    photo
        .as_deref()
        .is_some_and(|p| p.starts_with("iVBORw0KGgo"))
}

fn validate_png(data: &[u8]) -> Result<()> {
    let mut decoder = png::Decoder::new_with_limits(
        std::io::Cursor::new(data),
        png::Limits { bytes: 512 * 1024 },
    );
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let mut reader = decoder.read_info()?;
    let info = reader.info();
    ensure!(info.width == info.height && (48..=160).contains(&info.width));
    ensure!(info.animation_control.is_none() && info.frame_control.is_none());
    ensure!(
        matches!(
            info.color_type,
            png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
        ) || info.trns.is_some()
    );
    let mut pixels = vec![0; reader.output_buffer_size().ok_or(Denied::Invalid)?];
    reader.next_frame(&mut pixels)?;
    reader.finish()?;
    Ok(())
}

pub(super) fn validate_photo(photo: &Option<String>) -> Result<()> {
    if let Some(text) = photo {
        ensure!(text.len() <= 24576, Denied::Invalid);
        let data = STANDARD.decode(text).map_err(|_| Denied::Invalid)?;
        if is_png(photo) {
            return validate_png(&data).map_err(|_| Denied::Invalid.into());
        }
        let mut decoder = jpeg_decoder::Decoder::new(data.as_slice());
        decoder.set_max_decoding_buffer_size(160 * 160 * 4);
        decoder.read_info().map_err(|_| Denied::Invalid)?;
        let info = decoder.info().ok_or(Denied::Invalid)?;
        ensure!(info.width == 160 && info.height == 160, Denied::Invalid);
        decoder.decode().map_err(|_| Denied::Invalid)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_png(width: u32, height: u32) -> Result<String> {
    let mut data = Vec::new();
    let mut encoder = png::Encoder::new(&mut data, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder
        .write_header()?
        .write_image_data(&[20, 90, 30, 127].repeat((width * height) as usize))?;
    Ok(STANDARD.encode(data))
}

#[test]
fn png_portraits_require_a_complete_small_square() -> Result<()> {
    let valid = test_png(64, 64)?;
    validate_photo(&Some(valid.clone()))?;
    for invalid in [
        test_png(161, 161)?,
        test_png(48, 47)?,
        test_png(47, 47)?,
        valid[..valid.len() - 16].to_owned(),
        valid.repeat(200),
    ] {
        assert!(validate_photo(&Some(invalid)).is_err());
    }
    Ok(())
}

fn portrait(db: &Connection, id: EndpointId) -> Result<Option<Portrait>> {
    Ok(db
        .query_row(
            "SELECT version,photo FROM portraits WHERE id=?",
            [id.to_string()],
            |r| {
                Ok(Portrait {
                    version: r.get(0)?,
                    photo: r.get(1)?,
                })
            },
        )
        .optional()?)
}

impl Store {
    pub(super) fn retired(&self, id: EndpointId) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM retired_peers WHERE id=?)",
            [id.to_string()],
            |r| r.get(0),
        )?)
    }

    // Pending contacts may withdraw and a lost ACK can be retried. The wider
    // allowlist applies only to deletion, never to photos, typing or receipts.
    pub fn knows_peer(&self, peer: EndpointId) -> Result<bool> {
        if self
            .activity
            .notified
            .contains_key(&digest(peer.as_bytes()))
        {
            return Ok(true);
        }
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)
                OR EXISTS(SELECT 1 FROM retired_peers WHERE id=?1)
                OR EXISTS(SELECT 1 FROM deletion_outbox WHERE peer=?1)
                OR EXISTS(SELECT 1 FROM contact_requests WHERE peer=?1 AND expires>?2)
                OR EXISTS(SELECT 1 FROM group_contact_requests WHERE peer=?1 AND expires>?2 AND state!='declined')
                OR EXISTS(SELECT 1 FROM contact_invites WHERE peer=?1 AND expires>?2)",
            params![peer.to_string(), now()],
            |r| r.get(0),
        )?)
    }

    // The peer ID comes solely from Iroh, never from a field in the notice.
    // Keep this account's history and a permanent block against resurrection.
    pub(super) fn retire_peer(&mut self, peer: EndpointId) -> Result<()> {
        if self.retired(peer)? {
            return Ok(());
        }
        ensure!(self.knows_peer(peer)?, Denied::Unknown);
        if self.is_deleted()? {
            return Ok(());
        }
        let id = peer.to_string();
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO retired_peers VALUES(?1, EXISTS(SELECT 1 FROM peers WHERE id=?1))",
            [&id],
        )?;
        // A retired conversation cannot receive any further device activity.
        let removed = tx.execute("DELETE FROM reaction_alerts WHERE peer=?", [&id])?;
        if tx.execute("DELETE FROM unread WHERE sender=?", [&id])? > 0 || removed > 0 {
            push::queue_refresh(&tx, now())?;
        }
        tx.execute("DELETE FROM peers WHERE id=?", [&id])?;
        tx.execute("DELETE FROM chat_pins WHERE peer=?", [&id])?;
        super::drafts::clear(&tx, &id)?;
        tx.execute("DELETE FROM contact_requests WHERE peer=?", [&id])?;
        tx.execute("DELETE FROM group_contact_requests WHERE peer=?", [&id])?;
        tx.execute("DELETE FROM contact_invites WHERE peer=?", [&id])?;
        tx.execute("DELETE FROM pending_owner_contact WHERE owner=?", [&id])?;
        tx.execute("DELETE FROM portraits WHERE id=?", [&id])?;
        tx.execute("DELETE FROM shared_portraits WHERE peer=?", [&id])?;
        tx.execute("DELETE FROM bios WHERE id=?", [&id])?;
        tx.execute("DELETE FROM member_names WHERE id=?", [&id])?;
        tx.execute("DELETE FROM name_versions WHERE id=?", [&id])?;
        tx.execute("UPDATE receipts SET pending=0 WHERE sender=?", [&id])?;
        tx.execute(
            "UPDATE dm_deletions SET delivery=NULL WHERE delivery IS NOT NULL AND (sender,id) IN
            (SELECT sender,id FROM messages WHERE recipient=? AND status='saved')",
            [&id],
        )?;
        // Re-emit queued messages as failed to clients that have already synced.
        // Materialize the IDs before changing the unique feed positions.
        tx.execute(
            "WITH failed AS MATERIALIZED (
               SELECT rowid, (SELECT MAX(changed) FROM messages) + ROW_NUMBER() OVER (ORDER BY seq) AS pos
               FROM messages WHERE status='saved' AND recipient=?
             ) UPDATE messages SET changed=failed.pos FROM failed WHERE messages.rowid=failed.rowid",
            [&id],
        )?;
        tx.commit()?;
        self.activity.incoming.remove(&peer);
        self.activity.devices.remove(&peer);
        self.activity.outgoing.remove(&peer);
        self.presence.forget(peer);
        Ok(())
    }

    pub(super) fn typing(&self) -> std::collections::BTreeMap<EndpointId, u64> {
        let now = Instant::now();
        self.activity
            .incoming
            .iter()
            .filter_map(|(&id, &until)| Some((id, typing::remaining_ms(until, now)?)))
            .collect()
    }
    pub fn photos(&self) -> Result<HashMap<String, i64>> {
        let mut stmt = self.db.prepare(
            "SELECT id,version FROM portraits WHERE id=? OR id IN (SELECT id FROM peers)
             OR id IN (SELECT id FROM bot_contacts WHERE assigned)
             OR id IN (SELECT peer FROM group_routes EXCEPT SELECT id FROM retired_peers)",
        )?;
        let mut photos = stmt
            .query_map([self.account.id.to_string()], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        self.group_bot_photos(&mut photos)?;
        Ok(photos)
    }
    pub fn authorized_activity(&mut self, token: &str, path: &str, body: Value) -> Result<Value> {
        let device = digest(token.as_bytes());
        ensure!(Self::authorized_digest(&self.db, &device)?, Denied::Auth);
        self.apply_activity(device, path, body)
    }

    #[cfg(test)]
    pub fn device_activity(&mut self, path: &str, body: Value) -> Result<Value> {
        self.apply_activity([0; 32], path, body)
    }

    fn apply_activity(&mut self, device: [u8; 32], path: &str, body: Value) -> Result<Value> {
        match path {
            "/v1/profile" if body.get("bio").is_some() => {
                ensure!(
                    body.as_object().is_some_and(|o| o.len() == 1),
                    Denied::Invalid
                );
                let bio = body["bio"].as_str().ok_or(Denied::Invalid)?.trim();
                self.set_bio(bio)?;
                return Ok(json!({"ok":true, "bio":bio}));
            }
            "/v1/profile" => {
                let initial = match body.get("initial") {
                    None => false,
                    Some(value) => value.as_bool().ok_or(Denied::Invalid)?,
                };
                let photo: Option<String> =
                    serde_json::from_value(body.get("photo").ok_or(Denied::Invalid)?.clone())
                        .map_err(|_| Denied::Invalid)?;
                validate_photo(&photo)?;
                // A removal keeps a row, so late signup retries cannot resurrect the photo.
                let tx = self.db.transaction()?;
                if tx.execute(
                    "INSERT INTO portraits(id,version,photo) VALUES(?,1,?)
                     ON CONFLICT(id) DO UPDATE SET photo=excluded.photo,version=version+1
                     WHERE NOT ?",
                    params![self.account.id.to_string(), photo, initial],
                )? != 0
                {
                    human_profiles::schedule(&tx)?;
                }
                tx.commit()?;
            }
            "/v1/photo" => {
                let id: EndpointId =
                    serde_json::from_value(body["id"].clone()).map_err(|_| Denied::Invalid)?;
                if id == self.account.id || self.trusted(id)? || self.shares_group(id)? {
                    return Ok(json!(portrait(&self.db, id)?.ok_or(Denied::Invalid)?));
                }
                if self.has_bot_contact(id)?
                    && let Some(value) = portrait(&self.db, id)?
                {
                    return Ok(json!(value));
                }
                let (version, photo) = self.group_bot_photo(id)?.ok_or(Denied::Unknown)?;
                return Ok(json!({ "version": version, "photo": photo }));
            }
            "/v1/activity" => {
                let DeviceUpdate {
                    peer,
                    typing,
                    receipts,
                    reaction,
                    link_preview,
                } = serde_json::from_value(body).map_err(|_| Denied::Invalid)?;
                let mut response = json!({"ok":true});
                if self.has_bot_contact(peer)? {
                    ensure!(receipts.len() <= 100, Denied::Invalid);
                    // Reading a bot reply affects local inbox state only. Never
                    // publish human typing, read times or previews to a bot.
                    let tx = self.db.unchecked_transaction()?;
                    if let Some(reaction) = reaction {
                        reaction.apply(
                            &tx,
                            self.account.id,
                            peer,
                            reactions::Origin::BotChat(self),
                        )?;
                        reaction.echo(&tx, &mut response)?;
                    }
                    let mut changed = false;
                    for receipt in receipts.into_iter().filter(|r| r.read) {
                        changed |= tx.execute(
                            "DELETE FROM unread WHERE sender=? AND id=?",
                            params![peer.to_string(), receipt.id.to_string()],
                        )? > 0;
                    }
                    if changed {
                        push::queue_refresh(&tx, now())?;
                    }
                    tx.commit()?;
                    self.wake_bots();
                    return Ok(response);
                }
                if peer == self.account.id {
                    // Saved Messages updates are local to this account.
                    ensure!(
                        (reaction.is_some() || link_preview.is_some())
                            && typing.is_none()
                            && receipts.is_empty(),
                        Denied::Invalid
                    );
                } else {
                    ensure!(self.trusted(peer)?, Denied::Unknown);
                }
                ensure!(receipts.len() <= 100, Denied::Invalid);
                if !receipts.is_empty() || reaction.is_some() || link_preview.is_some() {
                    let tx = self.db.transaction()?;
                    if let Some(change) = link_preview {
                        change.apply(&tx, self.account.id, peer, true)?;
                    }
                    if let Some(reaction) = reaction {
                        reaction.apply(&tx, self.account.id, peer, reactions::Origin::Device)?;
                        reaction.echo(&tx, &mut response)?;
                    }
                    let mut changed = false;
                    let current = now();
                    for receipt in receipts {
                        let args = params![
                            peer.to_string(),
                            receipt.id.to_string(),
                            self.account.id.to_string()
                        ];
                        ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE sender=? AND id=? AND recipient=?)",args,|r|r.get::<_,bool>(0))?,Denied::Invalid);
                        if deletions::hidden(&tx, peer, receipt.id)? {
                            continue;
                        }
                        let advanced = tx.execute(
                            "INSERT INTO receipts VALUES(?,?,?,1) ON CONFLICT(sender,id)
                             DO UPDATE SET seen=1,pending=1 WHERE excluded.seen>receipts.seen",
                            params![peer.to_string(), receipt.id.to_string(), receipt.read],
                        )?;
                        if receipt.read {
                            if advanced == 1 {
                                record_read_time(
                                    &tx,
                                    &peer.to_string(),
                                    &receipt.id.to_string(),
                                    read_time(receipt.read_at, current).unwrap_or(current),
                                )?;
                            }
                            changed |= tx.execute(
                                "DELETE FROM unread WHERE sender=? AND id=?",
                                params![peer.to_string(), receipt.id.to_string()],
                            )? > 0;
                        }
                    }
                    if changed {
                        push::queue_refresh(&tx, now())?;
                    }
                    tx.commit()?;
                }
                if let Some(value) = typing {
                    let now = Instant::now();
                    if self
                        .activity
                        .devices
                        .entry(peer)
                        .or_default()
                        .publish(device, value, now)
                    {
                        self.activity.outgoing.insert(peer, (value, now));
                    }
                }
                return Ok(response);
            }
            _ => return Err(Denied::Invalid.into()),
        }
        Ok(json!({"ok":true}))
    }
    // Only an explicit rename starts replication. A new contact may have
    // joined from an old invitation, so it also needs the current revision.
    pub fn waiting_names(&self) -> Result<HashSet<EndpointId>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT p.id FROM name_versions mine JOIN peers p ON mine.id=?
             LEFT JOIN shared_names s ON p.id=s.peer WHERE mine.version>coalesce(s.version,0)",
        )?;
        let ids = stmt.query_map([self.account.id.to_string()], |r| r.get::<_, String>(0))?;
        ids.map(|id| Ok(id?.parse()?)).collect()
    }

    pub fn next_name(&self, peer: EndpointId) -> Result<Option<Update>> {
        ensure!(self.trusted(peer)?, Denied::Unknown);
        let version: Option<i64> = self
            .db
            .query_row(
                "SELECT version FROM name_versions WHERE id=? AND version>
              coalesce((SELECT version FROM shared_names WHERE peer=?),0)",
                params![self.account.id.to_string(), peer.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(version.map(|version| Update {
            rename: Some(Rename {
                version,
                name: self.account.name.clone(),
            }),
            ..Update::default()
        }))
    }

    pub fn waiting_activity(&mut self) -> Result<HashSet<EndpointId>> {
        let now = Instant::now();
        self.activity.incoming.retain(|_, until| *until > now);
        self.activity.devices.retain(|_, devices| devices.live(now));
        self.activity
            .outgoing
            .retain(|_, (_, at)| at.elapsed() < typing::QUEUE_TTL);
        self.activity
            .notified
            .retain(|_, at| at.elapsed() < Duration::from_secs(600));
        let mut peers: HashSet<_> = self.activity.outgoing.keys().copied().collect();
        let mut stmt = self.db.prepare(
            "SELECT peer FROM deletion_outbox
        UNION SELECT sender FROM receipts WHERE pending=1
        UNION SELECT pending_peer FROM reactions JOIN messages USING(sender,id)
              WHERE pending_peer IS NOT NULL AND status<>'saved'
        UNION SELECT p.id FROM peers p JOIN portraits mine ON mine.id=?
        LEFT JOIN shared_portraits s ON p.id=s.peer WHERE mine.version>abs(coalesce(s.version,0))",
        )?;
        for id in stmt.query_map([self.account.id.to_string()], |r| r.get::<_, String>(0))? {
            peers.insert(id?.parse()?);
        }
        Ok(peers)
    }
    pub fn waiting_caption_reactions(&self) -> Result<HashSet<EndpointId>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT DISTINCT pending_peer FROM caption_reactions JOIN messages USING(sender,id)
             WHERE pending_peer IS NOT NULL AND status<>'saved'",
        )?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .map(|peer| Ok(peer?.parse()?))
            .collect()
    }

    pub fn next_caption_reactions(&self, peer: EndpointId) -> Result<Option<Update>> {
        let reactions = reactions::Target::Caption.pending(&self.db, peer)?;
        Ok((!reactions.is_empty()).then(|| Update {
            reactions,
            ..Update::default()
        }))
    }

    #[cfg(test)]
    pub fn next_activity(&mut self, peer: EndpointId) -> Result<Option<Update>> {
        self.next_activity_for(peer, true)
    }

    pub fn next_activity_for(&mut self, peer: EndpointId, png: bool) -> Result<Option<Update>> {
        if self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM deletion_outbox WHERE peer=?)",
            [peer.to_string()],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(Some(Update {
                deleted: Some(true),
                ..Update::default()
            }));
        }
        ensure!(self.trusted(peer)?, Denied::Unknown);
        let typing = self
            .activity
            .outgoing
            .remove(&peer)
            .and_then(|(v, t)| (t.elapsed() < typing::QUEUE_TTL).then_some(v));
        let mut stmt = self
            .db
            .prepare("SELECT r.id,r.seen,t.read_at FROM receipts r LEFT JOIN receipt_times t USING(sender,id)
                      WHERE r.sender=? AND r.pending=1 LIMIT 100")?;
        let mut receipts = stmt
            .query_map([peer.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get(2)?))
            })?
            .map(|item| {
                let (id, read, read_at) = item?;
                Ok(Receipt {
                    id: id.parse()?,
                    read,
                    read_at,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let last: i64 = self.db.query_row(
            "SELECT coalesce((SELECT version FROM shared_portraits WHERE peer=?),0)",
            [peer.to_string()],
            |r| r.get(0),
        )?;
        // A negative watermark defers this version for a JPEG-only peer. Don't
        // spin on it or block receipts. Retry on the next capable connection.
        let mut portrait = portrait(&self.db, self.account.id)?
            .filter(|p| p.version > if png { last } else { last.abs() });
        if !png && let Some(deferred) = portrait.take_if(|p| is_png(&p.photo)) {
            self.db.execute(
                "INSERT OR REPLACE INTO shared_portraits VALUES(?,?)",
                params![peer.to_string(), -deferred.version],
            )?;
        }
        // Leave room for a maximum-size portrait in the 32 KiB activity frame.
        let reactions = if portrait.is_some() {
            // 100 timestamped reads plus a 24 KiB portrait exceed MAX_HEADER.
            receipts.truncate(80);
            Vec::new()
        } else {
            reactions::Target::Message.pending(&self.db, peer)?
        };
        if typing.is_none() && receipts.is_empty() && portrait.is_none() && reactions.is_empty() {
            return Ok(None);
        }
        Ok(Some(Update {
            typing,
            receipts,
            reactions,
            portrait,
            ..Update::default()
        }))
    }
    pub fn activity_sent(&mut self, peer: EndpointId, update: Update) -> Result<()> {
        if let Some(target) = update.delete {
            self.db.execute("UPDATE dm_deletions SET pending_peer=NULL WHERE sender=? AND id=? AND pending_peer=?",
                params![target.sender.to_string(),target.id.to_string(),peer.to_string()])?;
            return Ok(());
        }
        if update.deleted == Some(true) {
            if self.db.execute(
                "DELETE FROM deletion_outbox WHERE peer=?",
                [peer.to_string()],
            )? == 1
            {
                self.activity
                    .notified
                    .insert(digest(peer.as_bytes()), Instant::now());
            }
            return Ok(());
        }
        if let Some(change) = update.bio {
            self.db.execute(
                "INSERT INTO shared_bios SELECT id,? FROM peers WHERE id=?
                ON CONFLICT(peer) DO UPDATE SET version=excluded.version
                WHERE excluded.version>shared_bios.version",
                params![change.version, peer.to_string()],
            )?;
            return Ok(());
        }
        if let Some(change) = update.rename {
            // A delayed ACK must not clear a newer edit or resurrect a retired contact.
            self.db.execute(
                "INSERT INTO shared_names SELECT id,? FROM peers WHERE id=?
                 ON CONFLICT(peer) DO UPDATE SET version=excluded.version
                 WHERE excluded.version>shared_names.version",
                params![change.version, peer.to_string()],
            )?;
            return Ok(());
        }
        if (update.receipts.is_empty()
            && update.portrait.is_none()
            && update.edit.is_none()
            && update.reactions.is_empty()
            && update.link_previews.is_empty())
            || !self.trusted(peer)?
        {
            return Ok(());
        }
        let tx = self.db.transaction()?;
        if let Some(change) = update.edit {
            change.acknowledge(&tx, self.account.id, peer)?;
        }
        for change in update.reactions {
            change.acknowledge(&tx, peer)?;
        }
        for change in update.link_previews {
            change.acknowledge(&tx, self.account.id, peer)?;
        }
        for receipt in update.receipts {
            tx.execute(
                "UPDATE receipts SET pending=0 WHERE sender=? AND id=? AND seen=?",
                params![peer.to_string(), receipt.id.to_string(), receipt.read],
            )?;
        }
        if let Some(photo) = update.portrait {
            tx.execute(
                "INSERT OR REPLACE INTO shared_portraits VALUES(?,?)",
                params![peer.to_string(), photo.version],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn receive_activity(&mut self, peer: EndpointId, update: Update) -> Result<()> {
        if let Some(change) = update.bio {
            ensure!(self.trusted(peer)?, Denied::Unknown);
            ensure!(
                update.rename.is_none()
                    && update.presence.is_none()
                    && update.deleted.is_none()
                    && update.delete.is_none()
                    && update.typing.is_none()
                    && update.receipts.is_empty()
                    && update.reactions.is_empty()
                    && update.edit.is_none()
                    && update.link_previews.is_empty()
                    && update.portrait.is_none(),
                Denied::Invalid
            );
            return change.apply(&self.db, peer);
        }
        if let Some(change) = update.rename {
            ensure!(self.trusted(peer)?, Denied::Unknown);
            ensure!(
                update.presence.is_none()
                    && update.deleted.is_none()
                    && update.delete.is_none()
                    && update.typing.is_none()
                    && update.receipts.is_empty()
                    && update.reactions.is_empty()
                    && update.edit.is_none()
                    && update.link_previews.is_empty()
                    && update.portrait.is_none()
                    && change.version > 0
                    && change.name.trim() == change.name
                    && super::valid_display_name(&change.name),
                Denied::Invalid
            );
            // Identity comes only from the authenticated connection. Duplicate
            // and reordered frames get acknowledged without reverting the name.
            let id = peer.to_string();
            let tx = self.db.transaction()?;
            if tx.execute(
                "INSERT INTO name_versions VALUES(?,?)
                 ON CONFLICT(id) DO UPDATE SET version=excluded.version
                 WHERE excluded.version>name_versions.version",
                params![id, change.version],
            )? != 0
            {
                tx.execute(
                    "UPDATE peers SET name=? WHERE id=?",
                    params![change.name, id],
                )?;
            }
            tx.commit()?;
            return Ok(());
        }
        if let Some(seconds) = update.presence {
            ensure!(
                update.deleted.is_none()
                    && update.delete.is_none()
                    && update.typing.is_none()
                    && update.receipts.is_empty()
                    && update.reactions.is_empty()
                    && update.edit.is_none()
                    && update.link_previews.is_empty()
                    && update.portrait.is_none(),
                Denied::Invalid
            );
            return self.receive_presence(peer, seconds);
        }
        if let Some(deleted) = update.deleted {
            ensure!(
                deleted
                    && update.delete.is_none()
                    && update.typing.is_none()
                    && update.receipts.is_empty()
                    && update.reactions.is_empty()
                    && update.edit.is_none()
                    && update.link_previews.is_empty()
                    && update.portrait.is_none(),
                Denied::Invalid
            );
            return self.retire_peer(peer);
        }
        ensure!(self.trusted(peer)?, Denied::Unknown);
        if let Some(target) = update.delete {
            ensure!(
                update.typing.is_none()
                    && update.receipts.is_empty()
                    && update.reactions.is_empty()
                    && update.edit.is_none()
                    && update.link_previews.is_empty()
                    && update.portrait.is_none(),
                Denied::Invalid
            );
            return self.receive_delete(peer, target);
        }
        ensure!(
            update.receipts.len() <= 100
                && update.reactions.len() <= reactions::LIMIT
                && update.link_previews.len() <= link_previews::LIMIT,
            Denied::Invalid
        );
        let me = self.account.id.to_string();
        let tx = self.db.transaction()?;
        if let Some(change) = update.edit {
            change.receive(&tx, self.account.id, peer)?;
        }
        for change in update.reactions {
            change.receive(&tx, self.account.id, peer)?;
        }
        for change in update.link_previews {
            change.apply(&tx, self.account.id, peer, false)?;
        }
        if let Some(p) = update.portrait {
            p.apply(&tx, peer)?;
        }
        for receipt in update.receipts {
            let id = receipt.id.to_string();
            if deletions::hidden(&tx, self.account.id, receipt.id)? {
                continue;
            }
            // A peer can acknowledge only a message addressed to that same peer.
            let changed=tx.execute("INSERT INTO receipts SELECT sender,id,?,0 FROM messages WHERE sender=? AND id=? AND recipient=?
        ON CONFLICT(sender,id) DO UPDATE SET seen=1 WHERE excluded.seen>receipts.seen",params![receipt.read,me,id,peer.to_string()])?;
            if changed == 1 {
                if receipt.read
                    && let Some(at) = read_time(receipt.read_at, now())
                {
                    record_read_time(&tx, &me, &id, at)?;
                }
                tx.execute("UPDATE messages SET changed=(SELECT MAX(changed)+1 FROM messages) WHERE sender=? AND id=?",params![me,id])?;
            }
        }
        tx.commit()?;
        match update.typing {
            Some(true) => {
                self.activity
                    .incoming
                    .insert(peer, Instant::now() + typing::TTL);
            }
            Some(false) => {
                if self.activity.incoming.remove(&peer).is_none() {
                    return Ok(());
                }
            }
            None => return Ok(()),
        }
        // Typing is intentionally ephemeral and won't trigger a database write.
        self.notify_devices();
        Ok(())
    }
}
