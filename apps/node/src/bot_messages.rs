//! Bots live outside peers. Their queue contains references into this
//! account's archive, never an independent copy of a private conversation.
use super::*;
#[path = "group_bot_typing.rs"]
pub(super) mod group_progress;
use std::{
    sync::{OnceLock, Weak},
    time::Instant,
};

use serde_json::{Value, json};

#[path = "bot_feedback.rs"]
pub(super) mod feedback;

const LIFETIME_MS: i64 = 86_400_000;
const MAX_PENDING: i64 = 256;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS bot_contacts(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, operator TEXT NOT NULL, description TEXT NOT NULL,
 status TEXT NOT NULL, assigned INTEGER NOT NULL, blocked INTEGER NOT NULL DEFAULT 0
) STRICT;
-- An offline device must echo the revision from enqueue time. Rotate it
-- on a change of grant, pause/revoke epoch, or private block state.
CREATE TABLE IF NOT EXISTS bot_access(
 id TEXT PRIMARY KEY REFERENCES bot_contacts(id) ON DELETE CASCADE,
 epoch INTEGER NOT NULL, assignment INTEGER NOT NULL, revision TEXT NOT NULL
) STRICT;
-- Only the owner's archive stores the last authenticated worker capability.
-- A bot may connect before it is assigned to any contact.
CREATE TABLE IF NOT EXISTS bot_photo_inputs(
 bot TEXT PRIMARY KEY, generation INTEGER NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS erase_bot_photo_inputs AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_photo_inputs;
END;
CREATE TABLE IF NOT EXISTS bot_voice_inputs(
 bot TEXT PRIMARY KEY, generation INTEGER NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS erase_bot_voice_inputs AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_voice_inputs;
END;
CREATE TABLE IF NOT EXISTS bot_events(
 event TEXT PRIMARY KEY, bot TEXT NOT NULL, sender TEXT NOT NULL, message TEXT NOT NULL,
 group_id TEXT, grant TEXT, kind TEXT NOT NULL, expires INTEGER NOT NULL,
 epoch INTEGER NOT NULL, assignment INTEGER NOT NULL,
 request TEXT, reply TEXT, reply_digest BLOB,
 CHECK ((group_id IS NULL AND grant IS NULL AND kind='dm') OR
        (group_id IS NOT NULL AND grant IS NOT NULL AND kind IN ('mention','reply')))
) STRICT;
CREATE INDEX IF NOT EXISTS bot_queue ON bot_events(bot,expires);
CREATE INDEX IF NOT EXISTS bot_source ON bot_events(sender,message);
CREATE INDEX IF NOT EXISTS bot_expiry ON bot_events(expires);
CREATE TABLE IF NOT EXISTS bot_acks(bot TEXT PRIMARY KEY, event TEXT NOT NULL) STRICT;
-- Survive deletion of an individual message, but purge alongside the bot
-- contact during account retirement or offline pilot cleanup.
CREATE TABLE IF NOT EXISTS bot_alerts(
 bot TEXT NOT NULL REFERENCES bot_contacts(id) ON DELETE CASCADE,
 request_digest BLOB NOT NULL, body_digest BLOB NOT NULL, message TEXT NOT NULL,
 PRIMARY KEY(bot,request_digest)
) STRICT, WITHOUT ROWID;
-- A cancelled or expired DM leaves the saved state in storage for backwards
-- compatibility. The device feed projects it as failed and advances once.
CREATE TRIGGER IF NOT EXISTS bot_cancel AFTER DELETE ON bot_events
 WHEN OLD.group_id IS NULL BEGIN
 UPDATE messages SET changed=(SELECT max(changed)+1 FROM messages)
 WHERE sender=OLD.sender AND id=OLD.message AND recipient=OLD.bot AND status='saved';
END;
CREATE TRIGGER IF NOT EXISTS bot_dm_erased AFTER INSERT ON dm_deletions BEGIN
 DELETE FROM bot_events WHERE group_id IS NULL AND sender=NEW.sender AND message=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS bot_group_erased AFTER DELETE ON group_messages BEGIN
 DELETE FROM bot_events WHERE group_id=OLD.group_id AND sender=OLD.sender AND message=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS erase_bots AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_events;
 DELETE FROM bot_acks;
 DELETE FROM bot_contacts;
END;";

pub(crate) fn valid_bot_request(request_id: &str, text: &str) -> bool {
    valid_bot_request_id(request_id) && valid_body(text, false)
}

pub(crate) fn valid_bot_request_id(request_id: &str) -> bool {
    (1..=128).contains(&request_id.len())
        && request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

pub(crate) struct BotPhoto {
    thumbnail: images::Thumbnail,
    visual: images::Visual,
    bytes: Vec<u8>,
}

impl BotPhoto {
    pub(crate) fn decode(bytes: Vec<u8>) -> Result<Self> {
        let mut thumbnail = images::Thumbnail::default();
        let visual = images::Visual::decode_bot_photo(&bytes, &mut thumbnail)?;
        Ok(Self {
            visual,
            bytes,
            thumbnail,
        })
    }
}

// Preserve existing text receipts exactly. FF cannot occur in UTF-8,
// and the fixed-length suffix binds the exact bytes, including metadata.
fn receipt_payload(text: &str, photo: Option<&BotPhoto>) -> Vec<u8> {
    let mut payload = text.as_bytes().to_vec();
    if let Some(photo) = photo {
        payload.push(0xff);
        payload.extend_from_slice(&digest(&photo.bytes));
    }
    payload
}

#[derive(Serialize)]
pub struct BotContact {
    operator: String,
    description: String,
    status: String,
    assigned: bool,
    blocked: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pilot: bool,
    #[serde(rename = "accessRevision", skip_serializing_if = "Option::is_none")]
    access_revision: Option<String>,
    #[serde(rename = "ownerPhotos", skip_serializing_if = "std::ops::Not::not")]
    owner_photos: bool,
    #[serde(rename = "ownerVoice", skip_serializing_if = "std::ops::Not::not")]
    owner_voice: bool,
    #[serde(rename = "profileVersion", skip_serializing_if = "Option::is_none")]
    profile_version: Option<i64>,
    #[serde(rename = "groupCreation", skip_serializing_if = "Option::is_none")]
    group_creation: Option<&'static str>,
    #[serde(
        rename = "groupCreationVersion",
        skip_serializing_if = "Option::is_none"
    )]
    group_creation_version: Option<i64>,
    #[serde(rename = "groupApp", skip_serializing_if = "Option::is_none")]
    group_app: Option<serde_json::Value>,
}

impl Store {
    pub(crate) fn owned_bot_registry(&self) -> Result<Option<&crate::bots::Hub>> {
        if let Some(hub) = &self.bots
            && hub.owner() == self.account.id
            && self.has_passkey()?
            && !self.is_deleted()?
        {
            return Ok(Some(hub));
        }
        Ok(None)
    }

    pub(crate) fn set_owner_inputs(
        &self,
        session: &crate::bots::Session,
        photos: bool,
        voice: bool,
    ) -> Result<bool> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        ensure!(
            hub.owner() == self.account.id && !self.is_deleted()?,
            Denied::BotUnavailable
        );
        let tx = self.db.unchecked_transaction()?;
        let bot = session.id.to_string();
        let voice = voice && hub.access(session.id)?.owner_voice;
        if photos {
            tx.execute(
                "INSERT INTO bot_photo_inputs(bot,generation) VALUES(?,?)
                ON CONFLICT(bot) DO UPDATE SET generation=excluded.generation
                WHERE generation<>excluded.generation",
                params![bot, session.generation],
            )?;
        } else if tx.execute("DELETE FROM bot_photo_inputs WHERE bot=?", [&bot])? > 0 {
            // Never deliver even the caption of a queued photo to a worker
            // that opted out. bot_cancel projects unfulfilled DMs as failed.
            tx.execute("DELETE FROM bot_events WHERE bot=? AND kind='dm' AND EXISTS(
                SELECT 1 FROM messages m WHERE m.sender=bot_events.sender AND m.id=bot_events.message
                AND json_extract(CAST(m.wire AS TEXT),'$.image.width') IS NOT NULL)",
                [&bot])?;
        }
        if voice {
            tx.execute(
                "INSERT INTO bot_voice_inputs(bot,generation) VALUES(?,?)
                ON CONFLICT(bot) DO UPDATE SET generation=excluded.generation
                WHERE generation<>excluded.generation",
                params![bot, session.generation],
            )?;
        } else if tx.execute("DELETE FROM bot_voice_inputs WHERE bot=?", [&bot])? > 0 {
            tx.execute("DELETE FROM bot_events WHERE bot=? AND kind='dm' AND EXISTS(
                SELECT 1 FROM messages m WHERE m.sender=bot_events.sender AND m.id=bot_events.message
                AND json_extract(CAST(m.wire AS TEXT),'$.image.kind')='voice')",
                [&bot])?;
        }
        let _lease = hub.worker_grant(session)?;
        tx.commit()?;
        Ok(voice)
    }

    pub(super) fn bot_accepts_owner_photos(&self, bot: EndpointId) -> Result<bool> {
        self.bot_accepts_owner_input(bot, false)
    }

    pub(super) fn bot_accepts_owner_voice(&self, bot: EndpointId) -> Result<bool> {
        self.bot_accepts_owner_input(bot, true)
    }

    fn bot_accepts_owner_input(&self, bot: EndpointId, voice: bool) -> Result<bool> {
        let Some(hub) = &self.bots else {
            return Ok(false);
        };
        if hub.owner() != self.account.id {
            return Ok(false);
        }
        let Some(generation) = self
            .db
            .query_row(
                if voice {
                    "SELECT generation FROM bot_voice_inputs WHERE bot=?"
                } else {
                    "SELECT generation FROM bot_photo_inputs WHERE bot=?"
                },
                [bot.to_string()],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
        else {
            return Ok(false);
        };
        let access = hub.access(bot)?;
        Ok(access.direct_messages
            && (!voice || access.owner_voice)
            && hub.profile(bot)?.is_some_and(|p| {
                p.generation == generation && matches!(p.status.as_str(), "connected" | "offline")
            })
            && self.bot_contact(bot)?)
    }

    pub(super) fn has_bot_contact(&self, id: EndpointId) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_contacts WHERE id=?)",
            [id.to_string()],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn is_bot(&self, id: EndpointId) -> Result<bool> {
        if self.has_bot_contact(id)? {
            return Ok(true);
        }
        Ok(match &self.bots {
            Some(hub) => hub.profile(id)?.is_some(),
            None => false,
        })
    }

    pub(crate) fn bot_contact(&self, id: EndpointId) -> Result<bool> {
        let Some(hub) = &self.bots else {
            return Ok(false);
        };
        let allowed: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_contacts WHERE id=? AND assigned AND NOT blocked)",
            [id.to_string()],
            |r| r.get(0),
        )?;
        Ok(allowed
            && hub.assigned(self.account.id, id)?
            && hub
                .profile(id)?
                .is_some_and(|p| matches!(p.status.as_str(), "connected" | "offline" | "new")))
    }

    fn private_pilot(&self, bot: EndpointId) -> Result<bool> {
        match &self.bots {
            Some(hub) if hub.owner() == self.account.id => hub.is_private_pilot(bot),
            _ => Ok(false),
        }
    }

    pub(super) fn append_bot_contacts(&self, contacts: &mut Vec<Contact>) -> Result<()> {
        let owned = self.owned_bot_registry()?;
        let mut stmt = self.db.prepare(
            "SELECT b.id,name,operator,description,status,assigned,blocked,revision,p.version
             FROM bot_contacts b LEFT JOIN bot_access USING(id) LEFT JOIN portraits p USING(id)
             WHERE assigned OR EXISTS(SELECT 1 FROM messages WHERE sender=?1 AND recipient=b.id)
                OR EXISTS(SELECT 1 FROM messages WHERE sender=b.id AND recipient=?1)
             ORDER BY name,id",
        )?;
        let mut rows = stmt.query([self.account.id.to_string()])?;
        while let Some(row) = rows.next()? {
            let id = row.get::<_, String>(0)?.parse()?;
            let name: String = row.get(1)?;
            let pilot = name.starts_with("Bot pilot ") && self.private_pilot(id)?;
            // Use the revision archived atomically with this name and description.
            // The live registry may already have a newer edit pending sync.
            let profile_version = match owned {
                Some(hub) if hub.is_local_bot(id)? => row.get(8)?,
                _ => None,
            };
            let group_creation = if let Some(hub) = &self.bots
                && row.get::<_, bool>(5)?
                && !row.get::<_, bool>(6)?
                && !matches!(row.get_ref(4)?.as_str()?, "paused" | "removed")
                && !pilot
            {
                hub.access(id)?.group_creation(profile_version.is_some())
            } else {
                None
            };
            contacts.push(Contact {
                id,
                name,
                deleted: false,
                connected_at: None,
                bot: Some(BotContact {
                    operator: row.get(2)?,
                    description: row.get(3)?,
                    status: row.get(4)?,
                    assigned: row.get(5)?,
                    blocked: row.get(6)?,
                    pilot,
                    access_revision: row.get(7)?,
                    owner_photos: self.bot_accepts_owner_photos(id)?,
                    owner_voice: self.bot_accepts_owner_voice(id)?,
                    profile_version,
                    group_creation,
                    group_creation_version: group_creation.and(row.get(8)?),
                    group_app: if profile_version.is_some() && group_creation.is_some() {
                        self.group_app_details(id, None)?
                    } else {
                        None
                    },
                }),
            });
        }
        Ok(())
    }

    pub(crate) fn sync_bots(&mut self) -> Result<()> {
        let Some(hub) = &self.bots else {
            return Ok(());
        };
        if self.is_deleted()? {
            return Ok(());
        }
        let me = self.account.id;
        if me == hub.owner() {
            hub.finish_initial_bots(&self.db)?;
            hub.finish_pending_seats(&self.db)?;
        }
        let profiles = hub.profiles(me)?;
        let tx = self.db.unchecked_transaction()?;
        let mut access_changed = false;
        let current = tx
            .prepare("SELECT id FROM bot_contacts UNION SELECT bot FROM bot_events")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in current {
            let bot = id.parse()?;
            let assigned = profiles
                .iter()
                .any(|p| p.id == bot && p.status != "removed");
            if !assigned {
                super::drafts::clear(&tx, &id)?;
                access_changed |= tx.execute("DELETE FROM bot_access WHERE id=?", [&id])? > 0;
                tx.execute(
                    "UPDATE bot_contacts SET assigned=0,status='removed' WHERE id=? AND assigned",
                    [&id],
                )?;
                tx.execute(
                    "DELETE FROM portraits WHERE id=? AND id IN (SELECT id FROM bot_contacts)",
                    [&id],
                )?;
            }
            // Missed invalidations during a crash cannot revive grants on a
            // subsequent resume or re-assignment.
            if hub
                .profile(bot)?
                .is_some_and(|p| matches!(p.status.as_str(), "connected" | "offline"))
            {
                let (epoch, assignment) = hub.epoch(me, bot)?;
                for queue in ["bot_events", "bot_feedback"] {
                    tx.execute(
                        &format!(
                            "DELETE FROM {queue} WHERE bot=? AND
                         (epoch<>? OR (group_id IS NULL AND (assignment<>? OR NOT ?)))"
                        ),
                        params![id, epoch, assignment, assigned],
                    )?;
                }
            } else {
                tx.execute("DELETE FROM bot_events WHERE bot=?", [&id])?;
                tx.execute("DELETE FROM bot_feedback WHERE bot=?", [&id])?;
            }
        }
        for mut p in profiles.into_iter().filter(|p| p.status != "removed") {
            // Existing clients recognize paused for the private composer.
            // Keep assignment and group seat state independent.
            if !hub.access(p.id)?.direct_messages {
                p.status = "paused".to_owned();
            }
            ensure!(
                p.id != me && !self.trusted(p.id)? && !self.retired(p.id)?,
                Denied::Conflict
            );
            let id = p.id.to_string();
            tx.execute("INSERT INTO bot_contacts(id,name,operator,description,status,assigned)
                VALUES(?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
                operator=excluded.operator,description=excluded.description,status=excluded.status,assigned=1
                WHERE NOT assigned OR name<>excluded.name OR operator<>excluded.operator
                    OR description<>excluded.description OR status<>excluded.status",
                params![id,p.name,p.operator,p.description,p.status])?;
            let (epoch, assignment) = hub.epoch(me, p.id)?;
            access_changed |= tx.execute(
                "INSERT INTO bot_access(id,epoch,assignment,revision) VALUES(?,?,?,?)
                 ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,assignment=excluded.assignment,
                 revision=excluded.revision WHERE epoch<>excluded.epoch OR assignment<>excluded.assignment",
                params![id,epoch,assignment,new_token()?])? > 0;
            tx.execute(
                "INSERT INTO portraits(id,version,photo) VALUES(?,?,?)
                ON CONFLICT(id) DO UPDATE SET version=excluded.version,photo=excluded.photo
                WHERE version<>excluded.version OR photo IS NOT excluded.photo",
                params![id, p.version, p.photo],
            )?;
        }
        tx.commit()?;
        // The registry wake may reach a worker before this account has
        // installed its new assignment. Only wake again for committed changes.
        if access_changed {
            hub.notify_bots();
        }
        self.sync_group_bots()
    }

    pub(crate) fn block_bot(&mut self, id: EndpointId, blocked: bool) -> Result<()> {
        let tx = self.db.transaction()?;
        let changed = tx.execute(
            "UPDATE bot_access SET revision=? WHERE id=? AND EXISTS(
            SELECT 1 FROM bot_contacts c WHERE c.id=bot_access.id AND c.blocked<>?)",
            params![new_token()?, id.to_string(), blocked],
        )? > 0;
        ensure!(
            tx.execute(
                "UPDATE bot_contacts SET blocked=? WHERE id=? AND assigned",
                params![blocked, id.to_string()]
            )? == 1,
            Denied::Unknown
        );
        if blocked {
            super::drafts::clear(&tx, &id.to_string())?;
            tx.execute(
                "DELETE FROM bot_events WHERE bot=? AND group_id IS NULL",
                [id.to_string()],
            )?;
        }
        tx.commit()?;
        if changed && let Some(hub) = &self.bots {
            hub.notify_bots();
        }
        Ok(())
    }

    // Coalesce the wake until after the enclosing send/replication commits.
    // Ordinary messages and duplicate submissions must not wake every bot.
    pub(crate) fn wake_bots(&self) {
        if self.bot_wake_pending.replace(false)
            && let Some(hub) = &self.bots
        {
            hub.notify_bots();
        }
    }

    pub(super) fn expire_bot_events(&self, time: i64) -> Result<()> {
        self.expire_bot_feedback(time)?;
        if self
            .db
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM bot_events WHERE expires<=?)")?
            .query_row([time], |r| r.get::<_, bool>(0))?
        {
            self.db
                .execute("DELETE FROM bot_events WHERE expires<=?", [time])?;
        }
        Ok(())
    }

    fn queue_full(&self, bot: EndpointId) -> Result<bool> {
        self.expire_bot_events(now())?;
        Ok(self.db.query_row(
            "SELECT count(*)>=? FROM bot_events WHERE bot=?",
            params![MAX_PENDING, bot.to_string()],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn bot_access_revision(&self, id: EndpointId) -> Result<String> {
        self.db
            .query_row(
                "SELECT revision FROM bot_access WHERE id=?",
                [id.to_string()],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| Denied::BotUnavailable.into())
    }

    pub(crate) fn check_bot_revision(&self, id: EndpointId, revision: &str) -> Result<()> {
        self.validate_bot_access(id, revision).map(|_| ())
    }

    fn validate_bot_access(&self, id: EndpointId, revision: &str) -> Result<(i64, i64)> {
        ensure!(
            self.bot_access_revision(id)? == revision,
            Denied::BotUnavailable
        );
        self.current_bot_grant(id)
    }

    fn current_bot_grant(&self, id: EndpointId) -> Result<(i64, i64)> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        ensure!(self.bot_contact(id)?, Denied::BotUnavailable);
        let (epoch, assignment) = hub.epoch(self.account.id, id)?;
        ensure!(assignment>0 && self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_access WHERE id=? AND epoch=? AND assignment=?)",
            params![id.to_string(),epoch,assignment],|r|r.get::<_,bool>(0))?,Denied::BotUnavailable);
        Ok((epoch, assignment))
    }

    pub(super) fn enqueue_bot_dm(
        &self,
        bot: EndpointId,
        message: Uuid,
        revision: &str,
    ) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let (epoch, assignment) = self.validate_bot_access(bot, revision)?;
        ensure!(hub.access(bot)?.direct_messages, Denied::BotUnavailable);
        // Only new submissions reach this point. A retry of an accepted
        // message remains idempotent after the bot switches to app mode.
        ensure!(self.app_only_tab(bot)?.is_none(), Denied::BotAppOnly);
        ensure!(
            hub.profile(bot)?
                .is_some_and(|p| matches!(p.status.as_str(), "connected" | "offline")),
            Denied::BotUnavailable
        );
        ensure!(!self.queue_full(bot)?, Denied::Full);
        let event = Uuid::new_v4().to_string();
        self.db.execute(
            "INSERT INTO bot_events(event,bot,sender,message,kind,expires,epoch,assignment)
            VALUES(?,?,?,?,'dm',?,?,?)",
            params![
                event,
                bot.to_string(),
                self.account.id.to_string(),
                message.to_string(),
                now() + LIFETIME_MS,
                epoch,
                assignment
            ],
        )?;
        // Bind eligibility at send time. Enabling personal apps later cannot
        // turn an older queued message into permission for live updates.
        if let Some(target) = hub.personal_target(self.account.id, bot, revision)? {
            self.db.execute(
                "INSERT INTO bot_direct_inputs(event,target) VALUES(?,?)",
                params![event, target],
            )?;
        }
        self.bot_wake_pending.set(true);
        Ok(())
    }
}

// Only the owner calls this in the group append transaction, after
// checking live membership and the signed mention/reply target.
pub(super) fn enqueue_group(
    store: &Store,
    bot: EndpointId,
    group: &str,
    sender: EndpointId,
    message: Uuid,
    kind: &str,
    grant: Uuid,
) -> Result<()> {
    let Some(hub) = &store.bots else {
        return Ok(());
    };
    let (epoch, _) = hub.epoch(store.account.id, bot)?;
    // During a concurrent pause/resume, an older signed post may still
    // match the last group snapshot. Never stamp it with a newer epoch.
    let active: bool = store.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM group_bots WHERE group_id=? AND id=? AND grant=?
            AND active AND epoch=? AND status IN ('offline','connected'))",
        params![group, bot.to_string(), grant.to_string(), epoch],
        |r| r.get(0),
    )?;
    if !active
        || !hub.permits_group(bot, store.account.id, group)?
        || !hub
            .profile(bot)?
            .is_some_and(|p| matches!(p.status.as_str(), "connected" | "offline"))
        || store.is_bot(sender)?
        || store.queue_full(bot)?
    {
        return Ok(());
    }
    store.db.execute("INSERT INTO bot_events(event,bot,sender,message,group_id,grant,kind,expires,epoch,assignment)
        VALUES(?,?,?,?,?,?,?,?,?,0)",params![Uuid::new_v4().to_string(),bot.to_string(),sender.to_string(),message.to_string(),
            group,grant.to_string(),kind,now()+LIFETIME_MS,epoch])?;
    store.bot_wake_pending.set(true);
    Ok(())
}

// Each in-flight message has its own lifetime, even when a worker reconnects
// to the same event. Dropping the transport wakes clients immediately,
// without leaving a disconnect task that could cancel the next lease.
#[derive(Default)]
pub(crate) struct ActivityLease(OnceLock<tokio::sync::watch::Sender<u64>>);

impl Drop for ActivityLease {
    fn drop(&mut self) {
        self.wake();
    }
}
impl ActivityLease {
    pub(crate) fn wake(&self) {
        if let Some(wake) = self.0.get() {
            wake.send_modify(|rev| *rev = rev.wrapping_add(1));
        }
    }
}

pub(super) struct BotTyping {
    event: Uuid,
    lease: Weak<ActivityLease>,
    until: Instant,
}

impl Store {
    pub(super) fn append_bot_typing(
        &self,
        typing: &mut std::collections::BTreeMap<EndpointId, u64>,
        time: i64,
    ) -> Result<()> {
        let instant = Instant::now();
        for (&bot, entry) in &self.bot_typing {
            let Some(ms) = typing::remaining_ms(entry.until, instant) else {
                continue;
            };
            if entry.lease.strong_count() == 0 {
                continue;
            }
            // A block, revoked assignment, deleted message, expiry or
            // committed reply invalidates typing before its lease runs out.
            let expiry: Option<i64> = self
                .db
                .query_row(
                    "SELECT expires FROM bot_events WHERE event=? AND reply IS NULL AND expires>?",
                    params![entry.event.to_string(), time],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(expiry) = expiry {
                typing.insert(bot, ms.min((expiry - time) as u64));
            }
        }
        Ok(())
    }

    // A delivery receipt advances the ordinary message cursor but leaves
    // the work item at the head of the queue, including across restarts.
    pub(crate) fn bot_progress(
        &mut self,
        bot: EndpointId,
        event: Uuid,
        generation: i64,
        active: Option<bool>,
        lease: &Arc<ActivityLease>,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let pending = self
            .pending_bot(bot, Some(generation))?
            .filter(|p| p.event == event && p.group.is_none())
            .ok_or(Denied::Invalid)?;
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _grant = hub.event_grant(bot, pending.epoch)?;
        match active {
            None => pending.mark_delivered(&tx, bot)?,
            Some(true) => {
                let delivered = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM bot_events b JOIN messages m
                        ON b.sender=m.sender AND b.message=m.id
                        WHERE b.event=? AND b.reply IS NULL AND m.status='delivered')",
                    [event.to_string()],
                    |r| r.get::<_, bool>(0),
                )?;
                ensure!(delivered, Denied::Invalid);
            }
            Some(false) => {}
        }
        tx.commit()?;
        if let Some(active) = active {
            if active {
                let now = Instant::now();
                self.bot_typing
                    .retain(|_, t| t.until > now && t.lease.strong_count() != 0);
                lease.0.get_or_init(|| self.wake.clone());
                self.bot_typing.insert(
                    bot,
                    BotTyping {
                        event,
                        lease: Arc::downgrade(lease),
                        until: now + typing::TTL,
                    },
                );
                self.notify_devices();
            } else if self
                .bot_typing
                .get(&bot)
                .is_some_and(|t| t.lease.ptr_eq(&Arc::downgrade(lease)))
            {
                self.bot_typing.remove(&bot);
                self.notify_devices();
            }
        }
        Ok(())
    }
}

struct Pending {
    event: Uuid,
    sender: EndpointId,
    message: Uuid,
    group: Option<(String, Uuid)>,
    kind: String,
    text: String,
    photo: Option<images::Visual>,
    voice: Option<(usize, usize)>,
    created_ms: i64,
    epoch: i64,
    assignment: i64,
}

impl Store {
    // Require the current head for every action. Only the transport may
    // associate a delivered event with the authenticated consumer.
    fn pending_bot(&self, bot: EndpointId, generation: Option<i64>) -> Result<Option<Pending>> {
        let Some(hub) = self.bots.as_ref() else {
            return Ok(None);
        };
        let id = bot.to_string();
        loop {
            let row = self
                .db
                .query_row(
                    "SELECT event,sender,message,group_id,grant,kind,epoch,assignment,expires
                 FROM bot_events WHERE bot=? ORDER BY expires,rowid LIMIT 1",
                    [&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, i64>(6)?,
                            r.get::<_, i64>(7)?,
                            r.get::<_, i64>(8)?,
                        ))
                    },
                )
                .optional()?;
            let Some((event, sender, message, group, grant, kind, epoch, assignment, expires)) =
                row
            else {
                return Ok(None);
            };
            let mut pending = Pending {
                event: event.parse()?,
                sender: sender.parse()?,
                message: message.parse()?,
                group: match (group, grant) {
                    (Some(g), Some(v)) => Some((g, v.parse()?)),
                    (None, None) => None,
                    _ => anyhow::bail!("invalid bot queue entry"),
                },
                kind,
                epoch,
                assignment,
                text: String::new(),
                photo: None,
                voice: None,
                created_ms: 0,
            };
            if expires > now()
                && let Some(text) = pending.authorized_text(self, bot)?
            {
                let profile = hub.profile(bot)?.ok_or(Denied::BotUnavailable)?;
                ensure!(
                    generation.is_none_or(|g| g == profile.generation),
                    Denied::BotUnavailable
                );
                if profile.status != "connected" {
                    return Ok(None);
                }
                pending.text = text;
                return Ok(Some(pending));
            }
            self.db
                .execute("DELETE FROM bot_events WHERE event=?", [event])?;
        }
    }

    // Federation uses the base frame. Only a local worker can receive the
    // hosting owner's DM marker or an explicitly granted posting destination.
    pub(crate) fn next_bot_event(&self, bot: EndpointId) -> Result<Option<Value>> {
        self.bot_event(bot, false)
    }

    pub(crate) fn next_worker_event(&self, bot: EndpointId) -> Result<Option<Value>> {
        let owner = self
            .bots
            .as_ref()
            .is_some_and(|hub| self.account.id == hub.owner());
        self.bot_event(bot, owner)
    }

    pub(super) fn bot_references(
        &self,
        bot: EndpointId,
        sender: EndpointId,
        group: Option<&str>,
    ) -> (String, String) {
        // Keep Iroh addresses and raw group IDs out of every worker frame.
        let opaque = |domain: &str, value: &str| {
            let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &self.key.to_bytes());
            let tag = ring::hmac::sign(&key, format!("bot/1/{bot}/{domain}/{value}").as_bytes());
            URL_SAFE_NO_PAD.encode(tag.as_ref())
        };
        let chat = match group {
            None => opaque("dm", &sender.to_string()),
            Some(group) => opaque("group", group),
        };
        (chat, opaque("sender", &sender.to_string()))
    }

    fn bot_event(&self, bot: EndpointId, owner_stream: bool) -> Result<Option<Value>> {
        let Some(p) = self.pending_bot(bot, None)? else {
            return Ok(None);
        };
        if (p.photo.is_some() || p.voice.is_some()) && !owner_stream {
            return Ok(None);
        }
        let (chat, sender) =
            self.bot_references(bot, p.sender, p.group.as_ref().map(|(s, _)| s.as_str()));
        let mut frame = json!({"type":"event","eventId":p.event,"kind":p.kind,
            "chatId":chat,"senderId":sender,
            "messageId":p.message,"text":p.text});
        if owner_stream {
            if let Some((group, grant)) = &p.group {
                // Match the original destination on every delivery, including retries.
                let destination: Option<String> = self
                    .db
                    .query_row(
                        "SELECT d.destination FROM group_bot_triggers t
                     JOIN group_bot_destinations d USING(group_id,grant,destination)
                     JOIN group_bots b USING(group_id,grant)
                     WHERE t.event=? AND t.group_id=? AND t.grant=? AND b.id=? AND b.active",
                        params![
                            p.event.to_string(),
                            group,
                            grant.to_string(),
                            bot.to_string()
                        ],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(id) = destination {
                    frame["destinationId"] = json!(id);
                }
            } else {
                frame["owner"] = json!(true);
                frame["createdMs"] = json!(p.created_ms);
                if let Some((size, duration)) = p.voice {
                    frame["voice"] = json!({"size":size, "durationMs":duration});
                }
                if let Some(visual) = p.photo {
                    // The transport supplies the size and digest of its JPEG rendition.
                    frame["photo"] = json!(visual);
                }
            }
        }
        Ok(Some(frame))
    }

    // Resolve the source only through the live queue. No worker-supplied
    // sender, media digest or message ID can grant access to the archive.
    pub(crate) fn authorize_bot_voice(
        &self,
        session: &crate::bots::Session,
        event: Uuid,
    ) -> Result<MessageRef> {
        let p = self
            .pending_bot(session.id, Some(session.generation))?
            .filter(|p| p.event == event && p.group.is_none() && p.voice.is_some())
            .ok_or(Denied::Invalid)?;
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _lease = hub.worker_grant(session)?;
        Ok(MessageRef {
            sender: p.sender,
            id: p.message,
        })
    }

    pub(crate) fn read_bot_voice(
        &self,
        session: &crate::bots::Session,
        event: Uuid,
    ) -> Result<Vec<u8>> {
        let target = self.authorize_bot_voice(session, event)?;
        let (metadata, bytes) = self.direct_media(target)?;
        metadata.validate(&bytes)?;
        Ok(bytes)
    }

    pub(crate) fn authorize_bot_photo(
        &self,
        session: &crate::bots::Session,
        event: Uuid,
    ) -> Result<MessageRef> {
        let p = self
            .pending_bot(session.id, Some(session.generation))?
            .filter(|p| p.event == event && p.group.is_none() && p.photo.is_some())
            .ok_or(Denied::Invalid)?;
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _lease = hub.worker_grant(session)?;
        Ok(MessageRef {
            sender: p.sender,
            id: p.message,
        })
    }

    pub(crate) fn read_bot_photo(
        &self,
        session: &crate::bots::Session,
        event: Uuid,
    ) -> Result<Vec<u8>> {
        let target = self.authorize_bot_photo(session, event)?;
        let (_, bytes) = self.direct_media(target)?;
        ensure!(
            (1..=images::MAX_JPEG).contains(&bytes.len()),
            Denied::Invalid
        );
        Ok(bytes)
    }

    pub(crate) fn ack_bot_event(
        &mut self,
        bot: EndpointId,
        event: Uuid,
        generation: i64,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let id = bot.to_string();
        let key = event.to_string();
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_acks WHERE bot=? AND event=?)",
            params![id, key],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(());
        }
        let epoch = if let Some(epoch) = self.ack_feedback(bot, event, generation)? {
            epoch
        } else {
            let pending = self
                .pending_bot(bot, Some(generation))?
                .filter(|p| p.event == event)
                .ok_or(Denied::Invalid)?;
            pending.mark_delivered(&tx, bot)?;
            pending.epoch
        };
        tx.execute("INSERT INTO bot_acks(bot,event) VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET event=excluded.event",params![id,key])?;
        tx.execute(
            "DELETE FROM bot_events WHERE bot=? AND event=?",
            params![id, key],
        )?;
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _grant = hub.event_grant(bot, epoch)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn reply_bot_event(
        &mut self,
        bot: EndpointId,
        event: Uuid,
        request_id: &str,
        text: &str,
        generation: i64,
    ) -> Result<Uuid> {
        self.reply_bot_message(bot, event, request_id, text, generation, None)
    }

    pub(crate) fn reply_bot_message(
        &mut self,
        bot: EndpointId,
        event: Uuid,
        request_id: &str,
        text: &str,
        generation: i64,
        photo: Option<BotPhoto>,
    ) -> Result<Uuid> {
        ensure!(
            valid_bot_request_id(request_id) && valid_body(text, photo.is_some()),
            Denied::Invalid
        );
        let tx = self.db.unchecked_transaction()?;
        let pending = self
            .pending_bot(bot, Some(generation))?
            .filter(|p| p.event == event)
            .ok_or(Denied::Invalid)?;
        if photo.is_some() {
            let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
            ensure!(
                pending.group.is_none()
                    && self.account.id == hub.owner()
                    && pending.sender == self.account.id,
                Denied::Invalid
            );
        }
        let hash = digest(&receipt_payload(text, photo.as_ref()));
        let prior = tx
            .query_row(
                "SELECT request,reply,reply_digest FROM bot_events
             WHERE event=? AND reply IS NOT NULL",
                [event.to_string()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, [u8; 32]>(2)?,
                    ))
                },
            )
            .optional()?;
        if let Some((request, reply, expected)) = prior {
            ensure!(request == request_id && expected == hash, Denied::Conflict);
            return Ok(reply.parse()?);
        }
        let reply = match pending.group.as_ref() {
            Some((group, grant)) => {
                let pilot = self.private_pilot(bot)?
                    && tx.query_row(
                        "SELECT EXISTS (SELECT 1 FROM group_chats g JOIN bot_contacts b ON b.id=?1
                       WHERE g.id=?2 AND g.creator=?3 AND g.title=b.name
                         AND NOT EXISTS (SELECT 1 FROM group_members WHERE group_id=g.id AND id<>?3)
                         AND NOT EXISTS (SELECT 1 FROM group_bots WHERE group_id=g.id AND id<>?1))",
                        params![bot.to_string(), group, self.account.id.to_string()],
                        |row| row.get::<_, bool>(0),
                    )?;
                // Silence just this reply before queue limits can evict any
                // existing push. The transaction also scopes the temporary row.
                if pilot {
                    tx.execute(
                        "INSERT INTO silent_pilot_reply VALUES(?,?)",
                        params![group, bot.to_string()],
                    )?;
                }
                let reply = groups::reply_bot(self, bot, group, pending.message, text, *grant)?;
                if pilot {
                    tx.execute("DELETE FROM silent_pilot_reply", [])?;
                }
                reply
            }
            None => self.insert_bot_dm(bot, Some(pending.message), text, photo.as_ref())?,
        };
        self.remember_bot_request(bot, reply, generation, request_id)?;
        pending.mark_delivered(&tx, bot)?;
        ensure!(tx.execute("UPDATE bot_events SET request=?,reply=?,reply_digest=? WHERE event=? AND reply IS NULL",
            params![request_id,reply.to_string(),hash,event.to_string()])?==1,Denied::Conflict);
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _grant = hub.event_grant(bot, pending.epoch)?;
        tx.commit()?;
        Ok(reply)
    }

    #[cfg(test)]
    pub(crate) fn notify_bot_owner(
        &mut self,
        session: &crate::bots::Session,
        request_id: &str,
        text: &str,
    ) -> Result<Uuid> {
        self.notify_bot_message(session, request_id, text, None)
    }

    pub(crate) fn notify_bot_message(
        &mut self,
        session: &crate::bots::Session,
        request_id: &str,
        text: &str,
        photo: Option<BotPhoto>,
    ) -> Result<Uuid> {
        let bot = session.id;
        ensure!(
            valid_bot_request_id(request_id) && valid_body(text, photo.is_some()),
            Denied::Invalid
        );
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let tx = self.db.unchecked_transaction()?;
        ensure!(
            self.account.id == hub.owner() && !self.is_deleted()? && self.bot_contact(bot)?,
            Denied::BotUnavailable
        );

        // Bind the receipt to this account, bot and exact payload without
        // retaining a second copy of the text. Feedback correlation lasts
        // only as long as the message, independent of this retry receipt.
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &self.key.to_bytes());
        let request = ring::hmac::sign(&key, format!("bot/1/{bot}/notify/{request_id}").as_bytes());
        let mut body = ring::hmac::Context::with_key(&key);
        body.update(format!("bot/1/{bot}/notify/{request_id}/").as_bytes());
        body.update(&receipt_payload(text, photo.as_ref()));
        let body = body.sign();
        let prior = tx
            .query_row(
                "SELECT message,body_digest FROM bot_alerts WHERE bot=? AND request_digest=?",
                params![bot.to_string(), request.as_ref()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, [u8; 32]>(1)?)),
            )
            .optional()?;
        let message = match prior {
            Some((id, expected)) => {
                ensure!(expected == body.as_ref(), Denied::Conflict);
                id.parse()?
            }
            None => {
                let id = self.insert_bot_dm(bot, None, text, photo.as_ref())?;
                self.remember_bot_request(bot, id, session.generation, request_id)?;
                tx.execute(
                    "INSERT INTO bot_alerts(bot,request_digest,body_digest,message)
                     VALUES(?,?,?,?)",
                    params![
                        bot.to_string(),
                        request.as_ref(),
                        body.as_ref(),
                        id.to_string()
                    ],
                )?;
                id
            }
        };
        let _grant = hub.owner_alert_grant(session)?;
        tx.commit()?;
        Ok(message)
    }

    pub(super) fn insert_bot_dm(
        &self,
        bot: EndpointId,
        source: Option<Uuid>,
        text: &str,
        photo: Option<&BotPhoto>,
    ) -> Result<Uuid> {
        let sender = bot.to_string();
        let recipient = self.account.id.to_string();
        let id = Uuid::new_v4();
        let mut created_at = now();
        if let Some(source) = source {
            let created: i64 = self.db.query_row(
                "SELECT json_extract(CAST(wire AS TEXT),'$.createdAt')
                 FROM messages WHERE sender=? AND id=?",
                params![recipient, source.to_string()],
                |r| r.get(0),
            )?;
            created_at = created_at.max(created + 1);
        }
        let event = Event {
            id,
            version: 1,
            sender: bot,
            recipient: self.account.id,
            sequence: next_sequence(&self.db, &sender, &recipient)?,
            body: text.to_owned(),
            image: photo.map(|p| images::Dimensions::Visual(p.visual)),
            forwarded_from: None,
            reply_to: source.map(|id| MessageRef {
                sender: self.account.id,
                id,
            }),
            created_at,
        };
        self.db.execute(
            "INSERT INTO messages VALUES(?,?,?,?,?,NULL,'received',
            (SELECT COALESCE(MAX(changed),0)+1 FROM messages))",
            params![
                id.to_string(),
                sender,
                recipient,
                event.sequence,
                serde_json::to_vec(&event)?
            ],
        )?;
        if let Some(photo) = photo {
            images::insert(&self.db, &sender, &id.to_string(), &photo.bytes)?;
        }
        self.db.execute(
            "INSERT INTO unread(entry,sender,id) SELECT revision+1,?,? FROM unread_clock",
            params![sender, id.to_string()],
        )?;
        let entry = self.db.last_insert_rowid();
        if !self.private_pilot(bot)? {
            push::queue(
                &self.db,
                now(),
                &sender,
                push::Preview::new(text, event.image.as_ref(), photo.map(|p| &p.thumbnail)),
                entry,
            )?;
        } else if mutes::is_muted(&self.db, &sender, now())? {
            // Pilot replies bypass the provider queue, but a desktop
            // reconnecting after expiry still needs the quiet baseline.
            self.db
                .execute("UPDATE unread SET quiet=1 WHERE entry=?", [entry])?;
        }
        Ok(id)
    }

    // Offline pilot cleanup only. The caller verifies creation proof and
    // all assignment history and owns the dry-run / commit transaction.
    pub(crate) fn purge_bot(&self, bot: EndpointId) -> Result<()> {
        ensure!(
            !self.db.is_autocommit()
                && self.bots.is_none()
                && bot != self.account.id
                && !self.trusted(bot)?
                && !self.retired(bot)?,
            Denied::Invalid
        );
        let id = bot.to_string();
        let me = self.account.id.to_string();
        ensure!(
            !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE (sender=?1 AND recipient<>?2)
             OR (recipient=?1 AND sender<>?2))
             OR EXISTS(SELECT 1 FROM bot_contacts WHERE id=?1 AND assigned)
             OR EXISTS(SELECT 1 FROM bot_events WHERE bot=?1 AND group_id IS NOT NULL)
             OR EXISTS(SELECT 1 FROM group_members WHERE id=?1)",
                params![id, me],
                |r| r.get::<_, bool>(0)
            )?,
            Denied::Conflict
        );
        self.db
            .execute("DELETE FROM bot_events WHERE bot=?", [&id])?;
        self.db.execute("DELETE FROM bot_acks WHERE bot=?", [&id])?;
        self.db
            .execute("DELETE FROM bot_photo_inputs WHERE bot=?", [&id])?;
        self.db
            .execute("DELETE FROM bot_voice_inputs WHERE bot=?", [&id])?;
        self.db.execute(
            "DELETE FROM receipts WHERE sender=?1 OR (sender=?2 AND id IN
            (SELECT id FROM messages WHERE sender=?2 AND recipient=?1))",
            params![id, me],
        )?;
        self.db.execute(
            "DELETE FROM messages WHERE sender=?1 OR recipient=?1",
            [&id],
        )?;
        self.db
            .execute("DELETE FROM chat_pins WHERE peer=?", [&id])?;
        super::drafts::clear(&self.db, &id)?;
        self.db.execute("DELETE FROM portraits WHERE id=?", [&id])?;
        self.db
            .execute("DELETE FROM bot_contacts WHERE id=?", [&id])?;
        Ok(())
    }
}

impl Pending {
    fn authorized_text(&mut self, store: &Store, bot: EndpointId) -> Result<Option<String>> {
        let hub = store.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let (epoch, assignment) = hub.epoch(store.account.id, bot)?;
        if epoch != self.epoch {
            return Ok(None);
        }
        let text = if let Some((group, grant)) = &self.group {
            if !hub.permits_group(bot, store.account.id, group)?
                || !groups::bot_allowed(&store.db, bot, group, self.message, *grant)?
            {
                return Ok(None);
            }
            store
                .db
                .query_row(
                    "SELECT body FROM group_messages WHERE group_id=? AND sender=? AND id=?",
                    params![group, self.sender.to_string(), self.message.to_string()],
                    |r| r.get(0),
                )
                .optional()?
        } else {
            if self.sender != store.account.id
                || assignment != self.assignment
                || !hub.access(bot)?.direct_messages
                || !store.bot_contact(bot)?
            {
                return Ok(None);
            }
            let wire: Option<Vec<u8>> = store
                .db
                .query_row(
                    "SELECT wire FROM messages m
                WHERE sender=? AND id=? AND recipient=? AND NOT EXISTS(
                    SELECT 1 FROM dm_deletions d WHERE d.sender=m.sender AND d.id=m.id)",
                    params![
                        self.sender.to_string(),
                        self.message.to_string(),
                        bot.to_string()
                    ],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(wire) = wire else { return Ok(None) };
            let event: Event = serde_json::from_slice(&wire)?;
            self.created_ms = event.created_at;
            match event.image {
                Some(images::Dimensions::Attachment(images::Attachment::Voice {
                    size,
                    duration_ms,
                })) if event.body.is_empty() && store.bot_accepts_owner_voice(bot)? => {
                    self.voice = Some((size, duration_ms));
                }
                Some(image @ images::Dimensions::Visual(visual))
                    if !image.is_clip()
                        && !image.is_extended()
                        && store.bot_accepts_owner_photos(bot)? =>
                {
                    self.photo = Some(visual);
                }
                Some(_) => return Ok(None),
                None => (),
            }
            Some(event.body)
        };
        Ok(text.filter(|s: &String| valid_body(s, self.photo.is_some() || self.voice.is_some())))
    }

    fn mark_delivered(&self, db: &Connection, bot: EndpointId) -> Result<()> {
        if self.group.is_none() {
            db.execute("UPDATE messages SET status='delivered',changed=(SELECT max(changed)+1 FROM messages)
                WHERE sender=? AND id=? AND recipient=? AND status='saved'",
                params![self.sender.to_string(),self.message.to_string(),bot.to_string()])?;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::bots::Hub;

    // The registry runs in a different database. Drive it independently to
    // exercise permission changes even if no refresh reached this archive.
    pub(crate) fn connect(hub: &Hub, bot: EndpointId) -> Result<crate::bots::Session> {
        let detail = hub.admin("detail", json!({"id":bot}), &[hub.owner()])?;
        Ok(hub
            .authenticate(detail["token"].as_str().unwrap(), "direct")
            .unwrap())
    }

    fn assign(hub: &Hub, bot: EndpointId, assigned: bool) -> Result<()> {
        hub.admin(
            "assign",
            json!({"id":bot,"people":[hub.owner()],"assigned":assigned}),
            &[hub.owner()],
        )?;
        Ok(())
    }

    pub(crate) fn fixture() -> Result<(tempfile::TempDir, Store, Hub, crate::bots::Session)> {
        let root = tempfile::tempdir()?;
        let data = root.path().join("archive");
        let mut store = Store::open(&data, Some("Ada"))?;
        let me = store.account.id;
        let registry = Hub::open(&data, me, "Operator", vec![])?;
        let created = registry.admin(
            "create",
            json!({"name":"Scout","description":"Trail guide","requestId":Uuid::new_v4()}),
            &[me],
        )?;
        let bot = serde_json::from_value(created["id"].clone())?;
        store.bots = Some(registry.clone());
        assign(&registry, bot, true)?;
        store.sync_bots()?;
        assert!(
            store
                .submit(bot, Uuid::new_v4(), "Too soon".into(), None)
                .is_err()
        );
        let session = connect(&registry, bot)?;
        store.sync_bots()?;
        Ok((root, store, registry, session))
    }

    #[test]
    fn bot_progress_is_scoped_to_the_current_unanswered_dm() -> Result<()> {
        let (_root, mut store, _hub, session) = fixture()?;
        let bot = session.id;
        let generation = session.generation;
        let message = store.submit(bot, Uuid::new_v4(), "Trail?".into(), None)?;
        let event =
            serde_json::from_value(store.next_worker_event(bot)?.unwrap()["eventId"].clone())?;
        let lease = Arc::default();
        let progress =
            |s: &mut Store, active| s.bot_progress(bot, event, generation, active, &lease);
        assert!(progress(&mut store, Some(true)).is_err());
        assert!(
            store
                .bot_progress(bot, Uuid::new_v4(), generation, None, &lease)
                .is_err()
        );
        assert_eq!(store.sync(0)?.messages[0].status, "saved");
        progress(&mut store, None)?;
        let delivered = store.sync(0)?;
        assert_eq!(delivered.messages[0].status, "delivered");
        assert_eq!(delivered.messages[0].id, message.id);
        assert!(delivered.messages[0].read_at.is_none());
        progress(&mut store, None)?;
        assert!(store.sync(delivered.cursor)?.messages.is_empty());
        progress(&mut store, Some(true))?;
        let page = store.sync(delivered.cursor)?;
        assert!(page.messages.is_empty());
        assert!(page.online.is_empty());
        assert!((1..=6000).contains(&page.typing_remaining_ms[&bot]));
        store.bot_typing.get_mut(&bot).unwrap().until = Instant::now();
        assert!(store.sync(0)?.typing.is_empty());
        progress(&mut store, Some(true))?;
        let before = store.sync(0)?.wake_revision;
        drop(lease);
        let page = store.sync(0)?;
        assert!(page.typing.is_empty());
        assert!(page.wake_revision > before);
        let next = Arc::default();
        store.bot_progress(bot, event, generation, Some(true), &next)?;
        store.reply_bot_event(bot, event, "reply", "Pine Loop", generation)?;
        assert!(store.sync(0)?.typing.is_empty());
        assert!(
            store
                .bot_progress(bot, event, generation, Some(true), &next)
                .is_err()
        );
        store.ack_bot_event(bot, event, generation)?;
        assert!(
            store
                .bot_progress(bot, event, generation, None, &next)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn owner_voice_requires_both_grants_and_a_live_dm() -> Result<()> {
        use base64::engine::general_purpose::STANDARD;
        let (root, mut store, hub, session) = fixture()?;
        let bot = session.id;
        let mut wav = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\0\0\0\0".to_vec();
        wav[4..8].copy_from_slice(&64036u32.to_le_bytes());
        wav[40..44].copy_from_slice(&64000u32.to_le_bytes());
        wav.resize(64044, 0);
        let send = |s: &mut Store, id, text: &str| {
            let upload = images::Upload::Inline {
                dimensions: images::Dimensions::Attachment(images::Attachment::Voice {
                    size: wav.len(),
                    duration_ms: 2000,
                }),
                jpeg: STANDARD.encode(&wav),
            };
            s.submit_message(bot, id, text.into(), None, Some(upload))
        };
        assert!(!store.set_owner_inputs(&session, true, true)?);
        assert!(send(&mut store, Uuid::new_v4(), "").is_err());

        let mut policy = hub.access(bot)?;
        policy.owner_voice = true;
        let mut policy = hub.set_access(bot, policy)?;
        drop(session);
        let session = connect(&hub, bot)?;
        store.sync_bots()?;
        assert!(send(&mut store, Uuid::new_v4(), "").is_err());
        assert!(store.set_owner_inputs(&session, true, true)?);
        assert!(send(&mut store, Uuid::new_v4(), "caption").is_err());

        let mut guest = Store::open(&root.path().join("guest"), Some("Guest"))?;
        hub.admin(
            "assign",
            json!({"id":bot,"people":[guest.account.id],"assigned":true}),
            &[hub.owner(), guest.account.id],
        )?;
        guest.bots = Some(hub.clone());
        guest.sync_bots()?;
        assert!(!guest.bot_accepts_owner_voice(bot)?);
        assert!(send(&mut guest, Uuid::new_v4(), "").is_err());

        let id = Uuid::new_v4();
        let first = send(&mut store, id, "")?;
        assert_eq!(send(&mut store, id, "")?.id, first.id);
        assert!(store.next_bot_event(bot)?.is_none());
        let frame = store.next_worker_event(bot)?.unwrap();
        assert_eq!(frame["createdMs"], first.created_at);
        assert_eq!(frame["voice"], json!({"size":64044,"durationMs":2000}));
        let event = serde_json::from_value(frame["eventId"].clone())?;
        assert!(store.read_bot_photo(&session, event).is_err());
        assert!(store.read_bot_voice(&session, Uuid::new_v4()).is_err());
        assert_eq!(store.read_bot_voice(&session, event)?, wav);
        store.ack_bot_event(bot, event, session.generation)?;
        assert!(store.authorize_bot_voice(&session, event).is_err());

        send(&mut store, Uuid::new_v4(), "")?;
        drop(session);
        let session = connect(&hub, bot)?;
        assert!(!store.set_owner_inputs(&session, true, false)?);
        assert!(store.bot_accepts_owner_photos(bot)?);
        assert!(store.set_owner_inputs(&session, false, true)?);
        assert!(store.next_worker_event(bot)?.is_none());

        send(&mut store, Uuid::new_v4(), "")?;
        let frame = store.next_worker_event(bot)?.unwrap();
        let event = serde_json::from_value(frame["eventId"].clone())?;
        let revision = store.bot_access_revision(bot)?;
        policy.owner_voice = false;
        hub.set_access(bot, policy)?;
        assert!(store.authorize_bot_voice(&session, event).is_err());
        store.sync_bots()?;
        assert_ne!(revision, store.bot_access_revision(bot)?);
        assert!(store.next_worker_event(bot)?.is_none());
        Ok(())
    }

    #[test]
    fn owner_photo_opt_in_survives_offline_and_reads_only_the_current_dm() -> Result<()> {
        use base64::engine::general_purpose::STANDARD;
        let (root, mut store, hub, session) = fixture()?;
        let bot = session.id;
        let owner = hub.owner();
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        let mut bytes = vec![];
        jpeg_encoder::Encoder::new(&mut bytes, 80).encode(
            &[50; 18],
            3,
            2,
            jpeg_encoder::ColorType::Rgb,
        )?;
        let send = |s: &mut Store, id, caption: &str| {
            let upload = images::Upload::Inline {
                dimensions: images::Dimensions::Visual(images::Visual::still(3, 2)),
                jpeg: STANDARD.encode(&bytes),
            };
            s.submit_message(bot, id, caption.into(), None, Some(upload))
        };
        let contact = |s: &Store, token: &str| -> Result<Value> {
            Ok(serde_json::to_value(&s.sync_device(token, 0)?.contacts[0])?["bot"].clone())
        };
        assert!(contact(&store, &phone)?.get("ownerPhotos").is_none());
        assert!(send(&mut store, Uuid::new_v4(), "").is_err());
        store.set_owner_inputs(&session, true, false)?;
        for device in [&phone, &desktop] {
            assert_eq!(contact(&store, device)?["ownerPhotos"], true);
        }
        let mut guest = Store::open(&root.path().join("guest"), Some("Guest"))?;
        let guest_id = guest.account.id;
        hub.admin(
            "assign",
            json!({"id":bot,"people":[guest_id],"assigned":true}),
            &[owner, guest_id],
        )?;
        guest.bots = Some(hub.clone());
        guest.sync_bots()?;
        assert!(
            contact(&guest, &guest.test_device()?)?
                .get("ownerPhotos")
                .is_none()
        );
        assert!(send(&mut guest, Uuid::new_v4(), "private").is_err());
        drop(session);
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub.clone());
        store.sync_bots()?;
        assert_eq!(contact(&store, &phone)?["ownerPhotos"], true);
        let submission = Uuid::new_v4();
        let first = send(&mut store, submission, "")?;
        assert_eq!(send(&mut store, submission, "")?.id, first.id);
        let second = send(&mut store, Uuid::new_v4(), "caption")?;
        let session = connect(&hub, bot)?;
        store.set_owner_inputs(&session, true, false)?;
        assert!(store.next_bot_event(bot)?.is_none()); // Federation sees no caption or media.
        let frame = store.next_worker_event(bot)?.unwrap();
        assert_eq!(frame["messageId"], json!(first.id));
        assert_eq!(frame["text"], "");
        assert_eq!(frame["photo"]["width"], 3);
        let event = serde_json::from_value(frame["eventId"].clone())?;
        assert!(store.read_bot_photo(&session, Uuid::new_v4()).is_err());
        let lease = Arc::default();
        store.bot_progress(bot, event, session.generation, None, &lease)?;
        store.bot_progress(bot, event, session.generation, Some(true), &lease)?;
        assert_eq!(store.read_bot_photo(&session, event)?, bytes);
        store.ack_bot_event(bot, event, session.generation)?;
        assert!(store.authorize_bot_photo(&session, event).is_err());
        assert!(store.sync(0)?.typing.is_empty());
        let frame = store.next_worker_event(bot)?.unwrap();
        assert_eq!(frame["messageId"], json!(second.id));
        assert_eq!(frame["text"], "caption");
        drop(session);
        let plain = store.submit(bot, Uuid::new_v4(), "ordinary".into(), None)?;
        let legacy = connect(&hub, bot)?;
        store.set_owner_inputs(&legacy, false, false)?;
        assert_eq!(
            store.next_worker_event(bot)?.unwrap()["messageId"],
            json!(plain.id)
        );
        assert!(contact(&store, &desktop)?.get("ownerPhotos").is_none());
        assert!(send(&mut store, Uuid::new_v4(), "").is_err());
        assert!(
            store
                .sync(0)?
                .messages
                .iter()
                .any(|m| m.id == second.id && m.status == "failed")
        );
        drop(legacy);
        let current = connect(&hub, bot)?;
        store.set_owner_inputs(&current, true, false)?;
        hub.admin(
            "revoke",
            json!({"id":bot,"requestId":Uuid::new_v4()}),
            &[owner, guest_id],
        )?;
        assert!(store.set_owner_inputs(&current, true, false).is_err());
        assert!(contact(&store, &phone)?.get("ownerPhotos").is_none());
        Ok(())
    }

    #[tokio::test]
    async fn only_verified_pilot_replies_skip_push_while_still_syncing_unread() -> Result<()> {
        let (root, mut store, hub, normal) = fixture()?;
        let me = store.account.id;
        let creation = Uuid::new_v4();
        let created = hub.admin(
            "create",
            json!({"requestId":creation,"name":format!("Bot pilot {creation}"),"description":""}),
            &[me],
        )?;
        let id = serde_json::from_value(created["id"].clone())?;
        assign(&hub, id, true)?;
        let pilot = connect(&hub, id)?;
        store.sync_bots()?;
        let phone = store.test_device()?;
        store.db.execute(
            "INSERT INTO push_routes(device,route,credential) SELECT id,'test','test' FROM devices",
            [],
        )?;
        for session in [&normal, &pilot] {
            let bot = session.id;
            store.submit(bot, Uuid::new_v4(), "hello".into(), None)?;
            let frame = store.next_bot_event(bot)?.unwrap();
            let event = serde_json::from_value(frame["eventId"].clone())?;
            store.reply_bot_event(bot, event, "reply", "hi", session.generation)?;
            store.ack_bot_event(bot, event, session.generation)?;
        }
        let page = store.sync_device(&phone, 0)?;
        assert_eq!(page.unread_count, 2);
        assert_eq!(page.contacts.len(), 2);
        for contact in page.contacts {
            assert_eq!(contact.bot.unwrap().pilot, contact.id == id);
        }
        let senders = store
            .db
            .prepare("SELECT sender FROM push_jobs j JOIN unread u ON u.entry=j.unread_entry")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(senders, [normal.id.to_string()]);

        // With a full route, enqueueing then deleting a pilot alert would
        // evict a real notification. Capture all job IDs before the reply.
        let group = store.create_group(Some(&format!("Bot pilot {creation}")), &[])?;
        let peer = Shared::new(Store::open(&root.path().join("archive"), None)?);
        hub.attach(&peer).await?;
        peer.add_group_bot(
            phone.clone(),
            id,
            group.clone(),
            Uuid::new_v4(),
            store.bot_access_revision(id)?,
        )
        .await?;
        store.submit_content(
            &group,
            Uuid::new_v4(),
            Outgoing {
                voice_transcript_revision: None,
                body: "Pilot hello".to_string(),
                mentions: vec![serde_json::from_value(
                    json!({"id":id,"start":0,"length":5}),
                )?],
                reply_to: None,
                image: None,
            },
            groups::changes::Kind::Message,
        )?;
        for i in 1..8 {
            store.db.execute(
                "INSERT INTO push_jobs(event,device,expires,due) SELECT ?,device,?,? FROM push_routes",
                params![i.to_string(),now()+60_000,now()],
            )?;
        }
        let jobs = |store: &Store| -> rusqlite::Result<Vec<String>> {
            store
                .db
                .prepare("SELECT event FROM push_jobs ORDER BY event")?
                .query_map([], |row| row.get(0))?
                .collect()
        };
        let before = jobs(&store)?;
        store.notify_bot_owner(&pilot, "pilot", "private alert")?;
        let frame = store.next_bot_event(id)?.unwrap();
        let event = serde_json::from_value(frame["eventId"].clone())?;
        store.reply_bot_event(id, event, "group", "hi", pilot.generation)?;
        assert_eq!(store.sync_device(&phone, 0)?.unread_count, 4);
        assert_eq!(jobs(&store)?, before);
        Ok(())
    }

    #[test]
    fn bot_photo_push_preserves_captionless_png() -> Result<()> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let (_root, mut store, _hub, session) = fixture()?;
        push::tests::subscribe_photos(&mut store)?;
        let png = STANDARD.decode(crate::store::activity::test_png(120, 72)?)?;
        let id = store.notify_bot_message(&session, "pic.1", "", Some(BotPhoto::decode(png)?))?;
        let payload = push::tests::take_photo(&store.db)?;
        assert_eq!(payload["body"], "Photo");
        assert_eq!(payload["message"]["id"], id.to_string());
        let photo = &payload["message"]["photo"];
        assert_eq!(photo["width"], 120);
        assert_eq!(photo["height"], 72);
        assert!(photo.get("captioned").is_none());
        Ok(())
    }

    #[test]
    fn multiple_reactions_emit_private_deltas_without_reply_rights() -> Result<()> {
        let (_root, mut store, _hub, session) = fixture()?;
        let bot = session.id;
        let id = store.notify_bot_message(&session, "delivery.1", "Hello", None)?;
        for (emoji, selected) in [("👍", true), ("🎉", true), ("👍", false)] {
            let request = Uuid::new_v4();
            for _ in 0..2 {
                store.device_activity(
                    "/v1/activity",
                    json!({"peer":bot,"reaction":{
                        "sender":bot,"id":id,"emoji":emoji,"selected":selected,"requestId":request
                    }}),
                )?;
            }
            let (frame, group) = store.next_feedback(bot, true)?.unwrap();
            assert!(!group);
            assert_eq!(frame["requestId"], "delivery.1");
            assert_eq!(frame["emoji"], json!(selected.then_some(emoji)));
            assert_eq!(frame["previousEmoji"], json!((!selected).then_some(emoji)));
            assert!(!frame.to_string().contains(&request.to_string()));
            let event = serde_json::from_value(frame["eventId"].clone())?;
            assert!(
                store
                    .reply_bot_event(bot, event, "bad", "Denied", session.generation)
                    .is_err()
            );
            store.ack_bot_event(bot, event, session.generation)?;
            assert!(store.next_feedback(bot, true)?.is_none());
        }
        Ok(())
    }

    #[test]
    fn bot_feedback_is_private_durable_and_independent_of_dm_delivery() -> Result<()> {
        let (root, mut store, hub, session) = fixture()?;
        let bot = session.id;
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        // Even a captionless picture is a valid feedback target.
        let mut jpeg = vec![];
        jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
            &[128; 18],
            3,
            2,
            jpeg_encoder::ColorType::Rgb,
        )?;
        let alert =
            store.notify_bot_message(&session, "order.1", "", Some(BotPhoto::decode(jpeg)?))?;
        let page = store.sync_device(&desktop, 0)?;
        assert!(page.can_react_to_bots);
        drop(session);
        let react = |s: &mut Store, emoji: Option<&str>| {
            s.authorized_activity(
                &phone,
                "/v1/activity",
                json!({"peer":bot,"typing":true,"receipts":[{"id":alert,"read":true}],
                "reaction":{"sender":bot,"id":alert,"emoji":emoji}}),
            )
        };
        react(&mut store, Some("👍"))?;
        react(&mut store, Some("👍"))?;
        let changed = store.sync_device(&desktop, page.cursor)?;
        assert_eq!(changed.messages.len(), 1);
        assert_eq!(json!(&changed.messages[0])["reactions"]["mine"], "👍");
        assert_eq!(changed.unread_count, 0);
        assert!(!store.waiting_activity()?.contains(&bot));
        react(&mut store, Some("🔥"))?;
        react(&mut store, None)?;
        assert!(
            store.sync_device(&desktop, changed.cursor)?.messages[0]
                .reactions
                .is_none()
        );
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub.clone());
        let session = connect(&hub, bot)?;
        store.sync_bots()?;
        let dm = store.submit(bot, Uuid::new_v4(), "Question".into(), None)?;
        assert!(
            store
                .device_activity(
                    "/v1/activity",
                    json!({"peer":bot,
            "reaction":{"sender":store.account.id,"id":dm.id,"emoji":"👍"}})
                )
                .is_err()
        );
        let ordinary = store.next_worker_event(bot)?.unwrap();
        assert_eq!(ordinary["kind"], "dm");
        for (previous, current) in [
            (None, Some("👍")),
            (Some("👍"), Some("🔥")),
            (Some("🔥"), None),
        ] {
            let (frame, group) = store.next_feedback(bot, true)?.unwrap();
            assert!(!group);
            assert_eq!(
                frame,
                json!({"type":"event","kind":"reaction","eventId":frame["eventId"],
                "owner":true,"messageId":alert,"chatId":ordinary["chatId"],"senderId":ordinary["senderId"],
                "emoji":current,"previousEmoji":previous,"requestId":"order.1"})
            );
            let event = serde_json::from_value(frame["eventId"].clone())?;
            assert!(
                store
                    .reply_bot_event(bot, event, "bad", "No grant", session.generation)
                    .is_err()
            );
            assert_eq!(store.next_feedback(bot, true)?.unwrap().0, frame);
            store.ack_bot_event(bot, event, session.generation)?;
        }
        assert!(store.next_feedback(bot, true)?.is_none());
        assert_eq!(store.next_worker_event(bot)?.unwrap(), ordinary);
        react(&mut store, Some("🔥"))?;
        store.block_bot(bot, true)?;
        assert!(react(&mut store, Some("👍")).is_err());
        store.block_bot(bot, false)?;
        assert!(store.next_feedback(bot, true)?.is_none());
        Ok(())
    }

    #[test]
    fn owner_alert_retries_survive_restart_and_deletion_without_redelivery() -> Result<()> {
        let (root, mut store, hub, session) = fixture()?;
        let me = store.account.id;
        let bot = session.id;
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        store.db.execute(
            "INSERT INTO push_routes(device,route,credential) SELECT id,'test','test' FROM devices LIMIT 1",
            [],
        )?;
        let cursor = store.sync_device(&desktop, 0)?.cursor;
        let alert = store.notify_bot_owner(&session, "sale.1", "New sale")?;
        let page = store.sync_device(&phone, 0)?;
        assert_eq!(page.unread_count, 1);
        assert_eq!(page.messages[0].id, alert);
        drop((session, hub, store));

        let data = root.path().join("archive");
        let mut store = Store::open(&data, None)?;
        let hub = Hub::open(&data, me, "Operator", vec![])?;
        let session = connect(&hub, bot)?;
        store.bots = Some(hub.clone());
        store.sync_bots()?;
        assert_eq!(
            store.notify_bot_owner(&session, "sale.1", "New sale")?,
            alert
        );
        assert!(
            store
                .notify_bot_owner(&session, "sale.1", "Different")
                .is_err()
        );
        let page = store.sync_device(&desktop, cursor)?;
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.unread_count, 1);
        let message = &page.messages[0];
        assert_eq!(
            (message.id, message.sender, message.recipient),
            (alert, bot, me)
        );
        assert_eq!(message.body, "New sale");
        assert!(message.reply_to.is_none());
        assert!(store.next_bot_event(bot)?.is_none());
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM push_jobs", [], |r| r.get::<_, i64>(0))?,
            1
        );

        store.delete_message(serde_json::from_value(
            json!({"sender":bot,"id":alert,"scope":"me"}),
        )?)?;
        assert_eq!(
            store.notify_bot_owner(&session, "sale.1", "New sale")?,
            alert
        );
        let page = store.sync_device(&desktop, page.cursor)?;
        assert_eq!(page.deletions[0].id, alert);
        assert!(page.messages.is_empty());
        assert_eq!(page.unread_count, 0);
        Ok(())
    }

    #[test]
    fn owner_alert_requires_live_access_even_when_the_archive_has_not_refreshed() -> Result<()> {
        let (_root, mut store, hub, session) = fixture()?;
        let bot = session.id;
        for paused in [true, false] {
            hub.admin("pause", json!({"id":bot,"paused":paused}), &[hub.owner()])?;
        }
        let current = connect(&hub, bot)?;
        assert_eq!(current.generation, session.generation);
        assert!(store.notify_bot_owner(&session, "alert", "Hello").is_err());
        let send = |store: &mut Store| store.notify_bot_owner(&current, "alert", "Hello");
        store.block_bot(bot, true)?;
        assert!(send(&mut store).is_err());
        store.block_bot(bot, false)?;
        assert!(store.sync(0)?.messages.is_empty());
        send(&mut store)?;
        assign(&hub, bot, false)?;
        assert!(send(&mut store).is_err());
        store.sync_bots()?;
        let page = store.sync(0)?;
        assert_eq!(page.messages.len(), 1);
        assert!(!page.contacts[0].bot.as_ref().unwrap().assigned);

        store.bots = None;
        let tx = store.db.unchecked_transaction()?;
        store.purge_bot(bot)?;
        tx.commit()?;
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM bot_alerts", [], |r| r
                    .get::<_, i64>(0))?,
            0
        );
        Ok(())
    }

    #[test]
    fn restart_after_lost_confirmation_preserves_event_reply_and_private_reads() -> Result<()> {
        let (root, mut store, registry, session) = fixture()?;
        let bot = session.id;
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        let me = store.account.id;
        assert!(!store.trusted(bot)?);
        assert!(store.sync_device(&desktop, 0)?.messages.is_empty());
        let submission = Uuid::new_v4();
        let mut wake = store.bots.as_ref().unwrap().subscribe();
        let dm = store.submit(bot, submission, "Which hike?".into(), None)?;
        assert!(wake.has_changed()?);
        wake.borrow_and_update();
        assert!(store.waiting()?.is_empty());
        assert!(store.pending(bot)?.is_none());
        let frame = store.next_bot_event(bot)?.unwrap();
        assert_eq!(frame["text"], "Which hike?");
        assert_eq!(frame.as_object().unwrap().len(), 7);
        assert!(!frame.to_string().contains(&me.to_string()));
        let event = frame["eventId"].as_str().unwrap().parse()?;
        assert!(
            store
                .reply_bot_event(bot, event, "r", "wrong generation", 2)
                .is_err()
        );
        let reply = store.reply_bot_event(bot, event, "r", "Pine Loop", 1)?;
        drop(session);
        drop(registry);
        drop(store);
        let data = root.path().join("archive");
        let mut store = Store::open(&data, None)?;
        let registry = Hub::open(&data, me, "Operator", vec![])?;
        let _session = connect(&registry, bot)?;
        store.bots = Some(registry.clone());
        store.sync_bots()?;
        assert_eq!(store.next_bot_event(bot)?, Some(frame));
        assert_eq!(
            store.reply_bot_event(bot, event, "r", "Pine Loop", 1)?,
            reply
        );
        assert!(
            store
                .reply_bot_event(bot, event, "r", "Different", 1)
                .is_err()
        );
        assert!(
            store
                .reply_bot_event(bot, event, "r2", "Pine Loop", 1)
                .is_err()
        );
        store.ack_bot_event(bot, event, 1)?;
        store.ack_bot_event(bot, event, 1)?;
        assert_eq!(
            store
                .submit(bot, submission, "Which hike?".into(), None)?
                .id,
            dm.id
        );
        assert!(store.next_bot_event(bot)?.is_none());
        let page = store.sync_device(&desktop, 0)?;
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.unread_count, 1);
        assert_eq!(
            page.messages.iter().find(|m| m.id == dm.id).unwrap().status,
            "delivered"
        );
        assert_eq!(
            page.messages
                .iter()
                .find(|m| m.id == reply)
                .unwrap()
                .reply_to,
            Some(MessageRef {
                sender: me,
                id: dm.id
            })
        );
        store.authorized_activity(
            &phone,
            "/v1/activity",
            json!({"peer":bot,"typing":true,"receipts":[{"id":reply,"read":true}]}),
        )?;
        assert_eq!(store.sync_device(&desktop, page.cursor)?.unread_count, 0);
        assert!(!store.waiting_activity()?.contains(&bot));
        // Unassignment keeps history. Only explicit offline cleanup expunges it.
        assign(&registry, bot, false)?;
        store.sync_bots()?;
        let page = store.sync_device(&phone, 0)?;
        assert_eq!(page.messages.len(), 2);
        assert!(!page.contacts[0].bot.as_ref().unwrap().assigned);
        let note = store.submit(me, Uuid::new_v4(), "Keep".into(), None)?;
        store.bots = None;
        let tx = store.db.unchecked_transaction()?;
        store.purge_bot(bot)?;
        tx.commit()?;
        let page = store.sync(0)?;
        assert!(page.contacts.is_empty());
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].id, note.id);
        Ok(())
    }

    #[test]
    fn mute_edits_do_not_cross_bot_assignments() -> Result<()> {
        let (_root, mut store, registry, session) = fixture()?;
        let bot = session.id;
        let device = store.test_device()?;
        let mute = |seq, scope: Option<String>| {
            serde_json::from_value(json!({"changes":[
                {"peer":bot,"seq":seq,"until":-1,"scope":scope}
            ]}))
        };
        let mut scope = None;
        for (seq, sync_removal) in [(1, true), (3, false)] {
            store.update_mutes(&device, mute(seq, scope.clone())?)?;
            assert_eq!(store.sync_device(&device, 0)?.mutes.unwrap().peers.len(), 1);
            assign(&registry, bot, false)?;
            if sync_removal {
                store.sync_bots()?;
                let removed = store.sync_device(&device, 0)?.mutes.unwrap();
                assert!(removed.peers.is_empty() && removed.scopes.is_empty());
            }
            assign(&registry, bot, true)?;
            store.sync_bots()?;
            store.update_mutes(&device, mute(seq + 1, scope)?)?;
            let active = store.sync_device(&device, 0)?.mutes.unwrap();
            assert!(active.peers.is_empty());
            scope = Some(active.scopes[&bot.to_string()].clone());
        }
        Ok(())
    }

    #[test]
    fn revocation_expiry_and_private_block_cut_off_pending_rights() -> Result<()> {
        let (_root, mut store, registry, session) = fixture()?;
        let bot = session.id;
        let second = store.test_device()?;
        let me = store.account.id;
        let send = |s: &mut Store| s.submit(bot, Uuid::new_v4(), "Hello".into(), None);
        let offline = |s: &mut Store, revision: Option<&str>| {
            s.submit_direct(
                bot,
                Uuid::new_v4(),
                Outgoing {
                    voice_transcript_revision: None,
                    body: "Stale".into(),
                    image: None,
                    mentions: vec![],
                    reply_to: None,
                },
                revision,
            )
        };
        assert!(offline(&mut store, None).is_err());
        let original = store.bot_access_revision(bot)?;
        send(&mut store)?;
        let event = store.next_bot_event(bot)?.unwrap()["eventId"]
            .as_str()
            .unwrap()
            .parse()?;
        store.block_bot(bot, true)?;
        assign(&registry, bot, false)?;
        assign(&registry, bot, true)?;
        store.sync_bots()?;
        let page = store.sync_device(&second, 0)?;
        assert!(page.contacts[0].bot.as_ref().unwrap().blocked);
        assert_eq!(page.messages[0].status, "failed");
        assert!(send(&mut store).is_err());
        store.block_bot(bot, false)?;
        assert!(offline(&mut store, Some(&original)).is_err());
        let before_pause = store.bot_access_revision(bot)?;
        assert!(store.reply_bot_event(bot, event, "r", "Late", 1).is_err());
        send(&mut store)?;
        registry.admin("pause", json!({"id":bot,"paused":true}), &[me])?;
        registry.admin("pause", json!({"id":bot,"paused":false}), &[me])?;
        let session = connect(&registry, bot)?;
        assert!(store.next_bot_event(bot)?.is_none());
        assert!(offline(&mut store, Some(&before_pause)).is_err());
        store.sync_bots()?;
        assert!(offline(&mut store, Some(&before_pause)).is_err());
        let before_reassignment = store.bot_access_revision(bot)?;
        send(&mut store)?;
        assign(&registry, bot, false)?;
        assign(&registry, bot, true)?;
        assert!(store.next_bot_event(bot)?.is_none());
        assert!(offline(&mut store, Some(&before_reassignment)).is_err());
        store.sync_bots()?;
        assert!(offline(&mut store, Some(&before_reassignment)).is_err());
        drop(session);
        send(&mut store)?;
        assert!(store.next_bot_event(bot)?.is_none());
        store.expire_bot_events(now() + LIFETIME_MS)?;
        let _session = connect(&registry, bot)?;
        assert!(store.next_bot_event(bot)?.is_none());
        let deleted = send(&mut store)?;
        store.delete_message(serde_json::from_value(
            json!({"sender":me,"id":deleted.id,"scope":"me"}),
        )?)?;
        assert!(store.next_bot_event(bot)?.is_none());
        assert!(store.sync(0)?.messages.iter().all(|m| m.status == "failed"));
        Ok(())
    }
}
