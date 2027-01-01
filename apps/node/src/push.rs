//! Delivery uses opaque capabilities, device-encrypted previews and opt-in counts.
use super::{Denied, Shared, Store, digest, images, now};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, redirect};
use ring::{aead, hmac};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

#[path = "bot_ui_alerts.rs"]
mod bot_ui_alerts;

pub(super) const GATEWAY: &str = "https://push.peppermessenger.com/v1";
const SCHEMA: &str = "
PRAGMA foreign_keys=ON;
CREATE TEMP TABLE IF NOT EXISTS silent_pilot_reply(
    group_id TEXT NOT NULL, bot TEXT NOT NULL, PRIMARY KEY(group_id,bot)
) STRICT;
CREATE TABLE IF NOT EXISTS push_routes (
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    route TEXT NOT NULL, credential TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE IF NOT EXISTS call_ring_routes(
    device TEXT PRIMARY KEY REFERENCES push_routes(device) ON DELETE CASCADE,
    call_route TEXT NOT NULL UNIQUE, trigger TEXT NOT NULL UNIQUE,
    secret BLOB NOT NULL UNIQUE CHECK(length(secret)=32), expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS push_jobs (
    event TEXT PRIMARY KEY,
    device TEXT NOT NULL REFERENCES push_routes(device) ON DELETE CASCADE,
    expires INTEGER NOT NULL, due INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS push_due ON push_jobs(due);
";

// Run under the same transaction as the account edit. Forget only the
// notification, not the unread or the bot's own alert preference. A job
// already handed to the provider cannot be recalled, but deleting its event
// makes late failures harmless and the new inbox retires delivered tags.
pub(super) fn mute_changed(db: &Connection, peer: &str, time: i64) -> Result<()> {
    if super::mutes::is_muted(db, peer, time)? {
        db.execute(
            "UPDATE unread SET quiet=1 WHERE sender=? AND quiet=0",
            [peer],
        )?;
        db.execute(
            "UPDATE group_alerts SET quiet=1 WHERE quiet=0 AND message IN
             (SELECT id FROM group_messages WHERE group_id=? AND unread=1)",
            [peer],
        )?;
        db.execute(
            "DELETE FROM push_jobs WHERE unread_entry IN (SELECT entry FROM unread WHERE sender=?1)
             OR group_entry IN (SELECT a.entry FROM group_alerts a
                 JOIN group_messages m ON m.id=a.message WHERE m.group_id=?1)",
            [peer],
        )?;
        // Foreign keys also cancel retry jobs on generic and preview routes.
        db.execute("DELETE FROM reaction_alerts WHERE peer=?", [peer])?;
        db.execute("DELETE FROM bot_ui_alerts WHERE peer=?", [peer])?;
        if db.execute(
            "UPDATE bot_ui_preferences SET quiet_event=event WHERE peer=? AND event>seen AND quiet_event<>event",
            [peer],
        )? != 0 {
            db.execute("UPDATE bot_ui_clock SET revision=revision+1", [])?;
        }
    }
    db.execute("UPDATE unread_clock SET revision=revision+1", [])?;
    queue_refresh(db, time)
}

// Keep badge-only routes up to date even if no new messages follow a timer.
fn expire_mutes(db: &Connection, time: i64) -> Result<()> {
    if !db
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM chat_mutes WHERE until>0 AND until<=?)")?
        .query_row([time], |r| r.get::<_, bool>(0))?
    {
        return Ok(());
    }
    let tx = db.unchecked_transaction()?;
    tx.execute("DELETE FROM chat_mutes WHERE until>0 AND until<=?", [time])?;
    tx.execute("UPDATE unread_clock SET revision=revision+1", [])?;
    queue_refresh(&tx, time)?;
    tx.commit()?;
    Ok(())
}

pub(super) fn initialize(db: &mut Connection) -> Result<()> {
    db.execute_batch(SCHEMA)?;
    // Existing registrations can wake voice-only workers. Require explicit
    // support on this installation before dispatching video invitations.
    if !db.column_exists(None, "call_ring_routes", "ring_video")? {
        db.execute_batch("ALTER TABLE call_ring_routes ADD COLUMN ring_video INTEGER NOT NULL DEFAULT 0 CHECK(ring_video IN (0,1));")?;
    }
    // Existing clients may have received any position up to the current tip.
    // New pairings start at zero and advance only on authenticated sync.
    if !db.column_exists(None, "devices", "issued_cursor")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE devices ADD COLUMN issued_cursor INTEGER NOT NULL DEFAULT 0;
             UPDATE devices SET issued_cursor=(SELECT COALESCE(MAX(changed),0) FROM messages);",
        )?;
        tx.commit()?;
    }
    // Existing devices keep generic alerts until each one supplies its own key.
    if !db.column_exists(None, "push_routes", "preview_key")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_routes ADD COLUMN preview_key BLOB CHECK(length(preview_key)=32);
             ALTER TABLE push_jobs ADD COLUMN preview TEXT;",
        )?;
        tx.commit()?;
    }
    if !db.column_exists(None, "push_routes", "badge")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_routes ADD COLUMN badge INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE push_jobs ADD COLUMN badge_only INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE push_jobs ADD COLUMN unread_entry INTEGER REFERENCES unread(entry) ON DELETE CASCADE;
             CREATE UNIQUE INDEX pending_badge ON push_jobs(device) WHERE badge_only=1;
             CREATE INDEX pending_alerts ON push_jobs(unread_entry);",
        )?;
        tx.commit()?;
    }
    // Existing subscriptions keep their legacy provider payloads until the
    // individual client confirms it can reconcile delivered notifications.
    if !db.column_exists(None, "push_routes", "inbox_key")? {
        db.execute_batch(
            "ALTER TABLE push_routes ADD COLUMN inbox_key BLOB CHECK(length(inbox_key)=32);",
        )?;
    }
    // Keep the DM foreign key intact. Both unread sets allocate from the same
    // clock, so a device can reconcile all alerts in one opaque inbox window.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS group_alerts(
            entry INTEGER PRIMARY KEY,
            message TEXT NOT NULL UNIQUE REFERENCES group_messages(id) ON DELETE CASCADE
         ) STRICT;
         CREATE TABLE IF NOT EXISTS group_edit_alerts(
            message TEXT PRIMARY KEY REFERENCES group_messages(id) ON DELETE CASCADE,
            entry INTEGER NOT NULL, alerted INTEGER NOT NULL
         ) STRICT;
         CREATE TRIGGER IF NOT EXISTS group_alert_added AFTER INSERT ON group_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS group_alert_removed AFTER DELETE ON group_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS group_message_read AFTER UPDATE OF unread ON group_messages
         WHEN OLD.unread=1 AND NEW.unread=0 BEGIN
           DELETE FROM group_alerts WHERE message=OLD.id;
         END;",
    )?;
    if !db.column_exists(None, "push_jobs", "group_entry")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_jobs ADD COLUMN group_entry INTEGER REFERENCES group_alerts(entry) ON DELETE CASCADE;
             CREATE INDEX pending_group_alerts ON push_jobs(group_entry);",
        )?;
        tx.commit()?;
    }
    // Reactions share the device reconciliation clock but never the unread count.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS reaction_alerts(
           entry INTEGER PRIMARY KEY, peer TEXT NOT NULL, message TEXT NOT NULL,
           sender TEXT NOT NULL, emoji TEXT NOT NULL, UNIQUE(peer,message,sender)
         ) STRICT;
         CREATE TRIGGER IF NOT EXISTS reaction_alert_added AFTER INSERT ON reaction_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS reaction_alert_removed AFTER DELETE ON reaction_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;",
    )?;
    if !db.column_exists(None, "push_jobs", "reaction_entry")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_jobs ADD COLUMN reaction_entry INTEGER REFERENCES reaction_alerts(entry) ON DELETE CASCADE;
             CREATE INDEX pending_reaction_alerts ON push_jobs(reaction_entry);",
        )?;
        tx.commit()?;
    }
    // Only new inbound transitions create entries. Upgrading an archive
    // must never notify the user about existing requests.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS request_alerts(
           entry INTEGER PRIMARY KEY, target TEXT NOT NULL UNIQUE
         ) STRICT;
         CREATE TRIGGER IF NOT EXISTS request_alert_added AFTER INSERT ON request_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS request_alert_removed AFTER DELETE ON request_alerts BEGIN
           UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE VIEW IF NOT EXISTS pending_push_requests(target,sender,body,expires) AS
           SELECT peer,name,'Sent you a contact request',expires FROM contact_invites
             WHERE peer IS NOT NULL AND peer NOT IN (SELECT id FROM peers)
           UNION ALL
           SELECT peer,name,'Sent you a contact request',expires FROM active_group_contacts
             WHERE state='incoming'
           UNION ALL
           SELECT c.id,p.name,'Invited you to '||coalesce(c.title,'a group'),m.expires
             FROM group_chats c JOIN group_members m ON m.group_id=c.id AND m.id=c.creator
             JOIN peers p ON p.id=c.creator WHERE c.state='invited';",
    )?;
    if !db.column_exists(None, "push_jobs", "request_entry")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_jobs ADD COLUMN request_entry INTEGER REFERENCES request_alerts(entry) ON DELETE CASCADE;
             CREATE INDEX pending_request_alerts ON push_jobs(request_entry);",
        )?;
        tx.commit()?;
    }
    bot_ui_alerts::initialize(db)?;
    // A muted delivery stays quiet through unmute, expiry and restarts.
    // Older writers specify their columns and retain ordinary defaults.
    for table in ["unread", "group_alerts"] {
        if !db.column_exists(None, table, "quiet")? {
            let tx = db.transaction()?;
            tx.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
                 CREATE INDEX {table}_by_quiet ON {table}(quiet,entry);"
            ))?;
            tx.commit()?;
        }
    }
    if !db.column_exists(None, "bot_ui_preferences", "quiet_event")? {
        db.execute_batch(
            "ALTER TABLE bot_ui_preferences ADD COLUMN quiet_event INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct ReactionAlert {
    entry: i64,
    peer: String,
    sender: String,
    emoji: String,
}

#[derive(Serialize)]
pub struct Inbox {
    scope: String,
    revision: i64,
    active: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
}

struct InboxTags(hmac::Key);

impl InboxTags {
    fn new(secret: &[u8; 32]) -> Self {
        // The gateway knows the route and trigger, so neither can key these
        // opaque identifiers. Only this archive holds the subscription secret.
        Self(hmac::Key::new(hmac::HMAC_SHA256, secret))
    }

    fn tag(&self, label: &[u8], value: &[u8]) -> String {
        let mut mac = hmac::Context::with_key(&self.0);
        mac.update(label);
        mac.update(value);
        let bytes = mac.sign();
        format!(
            "{:032x}",
            u128::from_be_bytes(bytes.as_ref()[..16].try_into().unwrap())
        )
    }

    fn scope(&self) -> String {
        self.tag(b"pepper-inbox-v1:scope", &[])
    }

    fn message(&self, entry: i64) -> String {
        self.tag(b"pepper-inbox-v1:message:", &entry.to_be_bytes())
    }
}

impl Inbox {
    fn snapshot(db: &Connection, secret: &[u8; 32], alert: Option<i64>) -> Result<Self> {
        // Sync and subscription changes may precede the next dispatch tick.
        if alert.is_none() {
            reconcile_requests(db, now())?;
        }
        let tags = InboxTags::new(secret);
        let revision = db.query_row("SELECT revision FROM unread_clock", [], |r| r.get(0))?;
        let mut stmt = db.prepare(
            // Reserve one slot for the latest request, even in a busy chat.
            // Additional requests share spare slots with reactions.
            "WITH messages AS (
                 SELECT entry FROM unread WHERE quiet=0
                 UNION ALL SELECT entry FROM group_alerts WHERE quiet=0
                 ORDER BY entry DESC LIMIT 16
             ), alerts AS (
                 SELECT entry,0 AS priority FROM messages
                 UNION ALL SELECT entry,1 FROM reaction_alerts
                 UNION ALL SELECT entry,1 FROM bot_ui_alerts
                 UNION ALL SELECT entry,CASE WHEN entry=(SELECT max(entry) FROM request_alerts)
                     THEN -1 ELSE 1 END FROM request_alerts
                 ORDER BY priority,entry DESC LIMIT 16
             ) SELECT entry FROM alerts ORDER BY entry DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut active = Vec::new();
        let mut id = None;
        while let Some(row) = rows.next()? {
            let entry: i64 = row.get(0)?;
            let opaque = tags.message(entry);
            if Some(entry) == alert {
                id = Some(opaque.clone());
            }
            active.push(opaque);
        }
        Ok(Self {
            scope: tags.scope(),
            revision,
            active,
            id,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Ticket {
        claim: String,
    },
    Subscribe {
        route: String,
        trigger: String,
        #[serde(rename = "previewKey")]
        preview_key: Option<String>,
        #[serde(default)]
        badge: bool,
        #[serde(default)]
        inbox: bool,
    },
    Badge {
        enabled: bool,
        #[serde(default)]
        inbox: bool,
    },
    SeenReactions {
        entries: Vec<i64>,
    },
    OpenBot {
        tag: String,
    },
    Disable,
}

pub enum Reply {
    Ticket(TicketRequest),
    Updated(Option<Inbox>),
    BotTarget(Option<(String, String)>),
}

pub(super) fn valid(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(super) fn gateway_client() -> reqwest::Result<Client> {
    let _ = iroh_relay::tls::default_provider()
        .as_ref()
        .clone()
        .install_default();
    Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
}

// Only the opaque claim crosses the account boundary. Never forward device
// credentials or request headers to the enrollment endpoint.
#[derive(Serialize)]
pub struct TicketRequest {
    claim: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    signature: String,
    expires: i64,
}

impl TicketRequest {
    fn request(&self) -> reqwest::Result<reqwest::RequestBuilder> {
        Ok(gateway_client()?
            .post(format!("{GATEWAY}/ticket"))
            .json(self))
    }

    pub async fn fetch(self) -> Result<Value> {
        let response = self.request()?.send().await?;
        Self::read(response).await
    }

    async fn read(mut response: reqwest::Response) -> Result<Value> {
        ensure!(response.status().is_success(), "ticket unavailable");
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(body.len() + chunk.len() <= 512, "oversized ticket");
            body.extend_from_slice(&chunk);
        }
        let ticket: Ticket = serde_json::from_slice(&body)?;
        let time = now();
        ensure!(
            valid(&ticket.signature) && (time + 30_000..time + 90_000).contains(&ticket.expires),
            "invalid ticket"
        );
        Ok(serde_json::to_value(ticket)?)
    }
}

impl Store {
    // Only for authenticated devices. Alert entry order is shared by both
    // feeds. Limit the merge before looking up group IDs in the archive.
    pub(super) fn recent_unread_ids(
        &self,
    ) -> Result<std::collections::HashMap<String, Vec<String>>> {
        let mut stmt = self.db.prepare_cached(
            "WITH recent AS (
                 SELECT entry,sender,id FROM unread
                 UNION ALL SELECT entry,NULL,message FROM group_alerts
                 ORDER BY entry DESC LIMIT 128
             )
             SELECT coalesce(sender,(SELECT group_id FROM group_messages WHERE id=r.id)),r.id
             FROM recent r ORDER BY r.entry DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut ids = std::collections::HashMap::<String, Vec<String>>::new();
        while let Some(row) = rows.next()? {
            ids.entry(row.get(0)?).or_default().push(row.get(1)?);
        }
        Ok(ids)
    }

    pub fn sync_device(&self, token: &str, after: i64) -> Result<super::Page> {
        let (device, issued, secret, forwarding, media_quality, news, pin_layout) = self
            .db
            .query_row(
                "SELECT d.id, d.issued_cursor, p.inbox_key, a.hide_forward_sender, d.forwarding_ack,
                        a.photo_quality, a.video_quality, d.photo_quality_ack, d.video_quality_ack,
                        a.news_subscribed, a.news_read_through, d.news_ack,
                        a.pins_as_rows, d.pin_layout_ack
                 FROM devices d JOIN account a ON a.singleton=1
                 LEFT JOIN push_routes p ON p.device=d.id WHERE d.digest=?",
                [digest(token.as_bytes())],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<[u8; 32]>>(2)?,
                        super::forward::Preference {
                            hide_sender: row.get(3)?,
                            ack: row.get(4)?,
                        },
                        super::media_quality::Snapshot {
                            photo_quality: row.get(5)?,
                            video_quality: row.get(6)?,
                            photo_quality_ack: row.get(7)?,
                            video_quality_ack: row.get(8)?,
                        },
                        super::news::Snapshot {
                            subscribed: row.get(9)?,
                            read_through: row.get(10)?,
                            ack: row.get(11)?,
                        },
                        super::pins::Layout {
                            rows: row.get(12)?,
                            ack: row.get(13)?,
                        },
                    ))
                },
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        // After a restore, even an apparently valid cursor may skip new rows
        // which reused lost change numbers. Rewind to the last position this
        // copy of the archive actually issued to this device. Don't advance
        // until the client retries from there, even if the response is lost.
        let mut page = self.sync(if after > issued { i64::MAX } else { after })?;
        page.pins = Some(self.pin_snapshot(&device)?);
        page.mutes = Some(self.mute_snapshot(&device, now())?);
        // A desktop may have slept through the *entire* mute. It still
        // receives the normal count and IDs for its next arrival baseline.
        page.quiet_peers = self
            .db
            .prepare_cached(
                "SELECT sender FROM unread u WHERE quiet=1 GROUP BY sender
                 HAVING max(entry)=(SELECT max(entry) FROM unread WHERE sender=u.sender)
                 UNION ALL
                 SELECT m.group_id FROM group_alerts a JOIN group_messages m ON m.id=a.message
                 WHERE a.quiet=1 GROUP BY m.group_id
                 HAVING max(a.entry)=(SELECT max(b.entry) FROM group_messages n
                    JOIN group_alerts b ON b.message=n.id WHERE n.group_id=m.group_id AND n.unread=1)",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        page.pin_layout = Some(pin_layout);
        page.forwarding = Some(forwarding);
        page.media_quality = Some(media_quality);
        page.news = Some(news);
        page.draft_revision = Some(super::drafts::revision(&self.db)?);
        page.bot_ui_revision = Some(super::bot_ui_device::revision(&self.db)?);
        page.unread_count += self
            .db
            .query_row("SELECT count(*) FROM group_alerts", [], |row| {
                row.get::<_, i64>(0)
            })?;
        if after > issued {
            page.cursor = issued;
            page.rewind_from = Some(after);
            page.more = true;
            return Ok(page);
        }
        // Windows also needs the authenticated list without a push route.
        page.reaction_alerts = self
            .db
            .prepare_cached("SELECT entry,peer,sender,emoji FROM reaction_alerts ORDER BY entry")?
            .query_map([], |row| {
                Ok(ReactionAlert {
                    entry: row.get(0)?,
                    peer: row.get(1)?,
                    sender: row.get(2)?,
                    emoji: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        if let Some(key) = secret {
            self.reconcile_bot_ui_alerts(now())?;
            page.inbox = Some(Inbox::snapshot(&self.db, &key, None)?);
        }
        if page.cursor > issued {
            self.db.execute(
                "UPDATE devices SET issued_cursor=? WHERE id=?",
                params![page.cursor, device],
            )?;
        }
        Ok(page)
    }

    // Issue a request only after authenticating. The caller performs network
    // I/O after Shared::run has released the account lock.
    pub fn push(&mut self, token: &str, action: Action) -> Result<Reply> {
        if let Action::OpenBot { tag } = action {
            return self.open_bot_alert(token, &tag).map(Reply::BotTarget);
        }
        let tx = self.db.transaction()?;
        let device: String = tx
            .query_row(
                "SELECT id FROM devices WHERE digest=?",
                [digest(token.as_bytes())],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        let snapshot = match action {
            Action::OpenBot { .. } => unreachable!(),
            Action::Ticket { claim } => {
                ensure!(valid(&claim), Denied::Invalid);
                return Ok(Reply::Ticket(TicketRequest { claim }));
            }
            Action::Subscribe {
                route,
                trigger,
                preview_key,
                badge,
                inbox,
            } => {
                ensure!(valid(&route) && valid(&trigger), Denied::Invalid);
                let preview_key = preview_key.as_deref().map(decode_key).transpose()?;
                // A replacement route gets a fresh scope. A preview change
                // cancels pending ciphertext but retains the existing scope.
                tx.execute(
                    "DELETE FROM push_routes WHERE device=? AND
                     (route<>? OR credential<>?)",
                    params![device, route, trigger],
                )?;
                tx.execute(
                    "DELETE FROM push_jobs WHERE badge_only=0 AND device IN
                     (SELECT device FROM push_routes WHERE device=? AND preview_key IS NOT ?)",
                    params![device, preview_key],
                )?;
                tx.execute(
                    "INSERT INTO push_routes(device,route,credential,preview_key)
                     VALUES(?,?,?,?) ON CONFLICT(device) DO UPDATE SET preview_key=excluded.preview_key",
                    params![device, route, trigger, preview_key],
                )?;
                set_options(&tx, &device, badge, inbox)?
            }
            Action::Badge { enabled, inbox } => set_options(&tx, &device, enabled, inbox)?,
            Action::SeenReactions { entries } => {
                ensure!(
                    (1..=16).contains(&entries.len()) && entries.iter().all(|&id| id > 0),
                    Denied::Invalid
                );
                // Exact observed entries only. A newer emoji gets a fresh entry.
                if tx.execute(
                    "DELETE FROM reaction_alerts WHERE entry IN (SELECT value FROM json_each(?))",
                    [serde_json::to_string(&entries)?],
                )? > 0
                {
                    queue_refresh(&tx, now())?;
                }
                None
            }
            Action::Disable => {
                tx.execute("DELETE FROM push_routes WHERE device=?", [device])?;
                None
            }
        };
        tx.commit()?;
        Ok(Reply::Updated(snapshot))
    }
}

fn set_options(db: &Connection, device: &str, enabled: bool, inbox: bool) -> Result<Option<Inbox>> {
    let mut secret: Option<[u8; 32]> = db
        .query_row(
            "UPDATE push_routes SET badge=? WHERE device=? RETURNING inbox_key",
            params![enabled, device],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Denied::Invalid)?;
    if inbox && secret.is_none() {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|_| anyhow::anyhow!("no entropy"))?;
        db.execute(
            "UPDATE push_routes SET inbox_key=? WHERE device=?",
            params![key, device],
        )?;
        secret = Some(key);
    }
    if !enabled && secret.is_none() {
        db.execute(
            "DELETE FROM push_jobs WHERE device=? AND badge_only=1",
            [device],
        )?;
    }
    secret
        .map(|key| Inbox::snapshot(db, &key, None))
        .transpose()
}

fn decode_key(hex: &str) -> Result<[u8; 32]> {
    ensure!(valid(hex), Denied::Invalid);
    let mut bytes = [0u8; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)?;
    }
    Ok(bytes)
}

const PREVIEW_AAD: &[u8] = b"pepper-preview-v1";
const MAX_JSON: usize = 1500;

#[derive(Clone, Copy)]
struct GroupPreview<'a> {
    id: &'a str,
    name: &'a str,
}

fn preview_json(
    sender: &str,
    sender_id: Option<&str>,
    group: Option<GroupPreview<'_>>,
    body: &str,
    reaction: bool,
    mut message: Option<Value>,
) -> Option<Vec<u8>> {
    // Redact before flattening the banner. Otherwise the multiline original
    // also gets copied into the encrypted transcript hint below.
    let body = if body.trim_start().starts_with("📍 Location") {
        // Only authenticated sync should insert a pin, never a text stub.
        message = None;
        "Location"
    } else {
        body
    };
    let mut text = body.trim().replace(char::is_control, " ");
    let encode = |text: &str, message: Option<&Value>| {
        let mut preview = json!({"sender":sender,"body":text});
        if reaction {
            preview["reaction"] = json!(true);
        } else if let Some(message) = message {
            preview["message"] = message.clone();
        }
        if let Some(id) = sender_id {
            preview["senderId"] = json!(id);
        }
        if let Some(group) = group {
            preview["groupId"] = json!(group.id);
            preview["groupName"] = json!(group.name);
        }
        serde_json::to_vec(&preview).ok()
    };
    // The banner remains a single line. Preserve the original transcript
    // text only when it differs and both copies fit in the sealed payload.
    if text != body
        && let Some(hint) = message.as_mut()
    {
        hint["body"] = json!(body);
        let bytes = encode(&text, Some(hint))?;
        if bytes.len() <= MAX_JSON {
            return Some(bytes);
        }
        hint.as_object_mut()?.remove("body");
    }
    let bytes = encode(&text, message.as_ref())?;
    if bytes.len() <= MAX_JSON {
        return Some(bytes);
    }
    // Count encoded bytes, including JSON escapes, without splitting a UTF-8 character.
    let overhead = encode("…", message.as_ref())?.len();
    // Keep the real ID and dimensions if long sender/group names crowd out the JPEG.
    if overhead > MAX_JSON
        && let Some(photo) = message
            .as_mut()
            .and_then(|hint| hint.get_mut("photo"))
            .and_then(Value::as_object_mut)
        && photo.remove("thumbnail").is_some()
    {
        return preview_json(sender, sender_id, group, body, reaction, message);
    }
    if overhead > MAX_JSON && message.is_some() {
        return preview_json(sender, sender_id, group, body, reaction, None);
    }
    let mut budget = MAX_JSON.checked_sub(overhead)?;
    for (index, ch) in text.char_indices() {
        let size = ch.len_utf8() + usize::from(matches!(ch, '"' | '\\'));
        if size > budget {
            text.truncate(index);
            text.push('…');
            break;
        }
        budget -= size;
    }
    encode(&text, message.as_ref())
}

// Use a fresh nonce for every device and message. Retry the same sealed bytes.
fn encrypt(key: &[u8; 32], mut plaintext: Vec<u8>) -> Option<String> {
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, key).ok()?);
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).ok()?;
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(PREVIEW_AAD),
        &mut plaintext,
    )
    .ok()?;
    Some(URL_SAFE_NO_PAD.encode([nonce.as_slice(), &plaintext].concat()))
}

pub(super) struct Preview<'a> {
    body: &'a str,
    image: Option<&'a images::Dimensions>,
    thumbnail: Option<&'a images::Thumbnail>,
}

impl<'a> Preview<'a> {
    pub(super) fn new(
        body: &'a str,
        image: Option<&'a images::Dimensions>,
        thumbnail: Option<&'a images::Thumbnail>,
    ) -> Self {
        Self {
            body,
            image,
            thumbnail,
        }
    }

    fn photo(&self) -> Option<Value> {
        let images::Dimensions::Visual(v) = self.image? else {
            return None;
        };
        if !v.is_still() {
            return None;
        }
        let mut photo = json!({"width":v.width, "height":v.height});
        if !self.body.trim().is_empty() {
            photo["captioned"] = json!(true);
        }
        if let Some(jpeg) = self.thumbnail.and_then(images::Thumbnail::encode) {
            photo["thumbnail"] = json!(jpeg);
        }
        Some(photo)
    }
}

impl<'a> From<&'a str> for Preview<'a> {
    fn from(body: &'a str) -> Self {
        Self::new(body, None, None)
    }
}

// Called only for the first successful receive, within its transaction. Bound
// the backlog even when providers are offline. Message IDs stay encrypted.
pub(super) fn queue<'a>(
    db: &Connection,
    time: i64,
    sender: &str,
    body: impl Into<Preview<'a>>,
    entry: i64,
) -> Result<()> {
    if super::mutes::is_muted(db, sender, time)? {
        db.execute("UPDATE unread SET quiet=1 WHERE entry=?", [entry])?;
        return Ok(());
    }
    queue_alert(db, time, sender, None, body.into(), Alert::Direct(entry))
}

// Only a committed change from another account, targeting one of our own
// visible messages, reaches here. Replacing an emoji cancels any older job.
pub(super) fn reaction(
    db: &Connection,
    local: iroh::EndpointId,
    peer: &str,
    sender: &str,
    message: &str,
    emoji: Option<&str>,
) -> Result<()> {
    let time = now();
    let removed = db.execute(
        "DELETE FROM reaction_alerts WHERE peer=? AND message=? AND sender=?",
        params![peer, message, sender],
    )?;
    let Some(emoji) = emoji else {
        if removed > 0 {
            queue_refresh(db, time)?;
        }
        return Ok(());
    };
    if super::mutes::is_muted(db, peer, time)? {
        return Ok(());
    }
    let entry = db.query_row(
        "INSERT INTO reaction_alerts(entry,peer,message,sender,emoji)
         SELECT revision+1,?,?,?,? FROM unread_clock RETURNING entry",
        params![peer, message, sender, emoji],
        |r| r.get(0),
    )?;
    db.execute(
        "DELETE FROM reaction_alerts WHERE entry IN (
            SELECT entry FROM reaction_alerts ORDER BY entry DESC LIMIT -1 OFFSET 16)",
        [],
    )?;
    queue_alert(
        db,
        time,
        sender,
        (peer != sender).then_some((local, peer)),
        format!(
            "Reacted {emoji} to your {}",
            if message.starts_with("caption:") {
                "caption"
            } else {
                "message"
            }
        )
        .as_str()
        .into(),
        Alert::Reaction(entry),
    )
}

// Called inside the receive transaction for new, live group posts only.
// A report keeps its message ID and place in the transcript. Give each
// notifying edit its own reconciliation tag, replacing any earlier alert
// without incrementing the unread count twice. Runs in the edit transaction.
pub(super) fn queue_group_edit(
    db: &Connection,
    local: iroh::EndpointId,
    group: &str,
    sender: &str,
    id: &str,
    body: &str,
) -> Result<()> {
    if db.execute(
        "UPDATE group_messages SET unread=1 WHERE group_id=? AND sender=? AND id=?
          AND EXISTS(SELECT 1 FROM group_chats WHERE id=group_messages.group_id AND state='joined')",
        params![group,sender,id],
    )? == 0 {
        return Ok(());
    }
    db.execute("DELETE FROM group_alerts WHERE message=?", [id])?;
    // Keep this marker after read. Devices may still have a read queued
    // offline for an older revision or the original post.
    db.execute(
        "INSERT INTO group_edit_alerts(message,entry,alerted)
         VALUES(?,(SELECT revision+1 FROM unread_clock),?)
         ON CONFLICT(message) DO UPDATE SET entry=excluded.entry,alerted=excluded.alerted",
        params![id, now()],
    )?;
    queue_group(db, local, group, sender, id, body)
}

pub(super) fn queue_group<'a>(
    db: &Connection,
    local: iroh::EndpointId,
    group: &str,
    sender: &str,
    id: &str,
    body: impl Into<Preview<'a>>,
) -> Result<()> {
    let entry: Option<i64> = db
        .query_row(
            "INSERT INTO group_alerts(entry,message)
             SELECT revision+1,id FROM unread_clock, group_messages
             WHERE id=? AND group_id=? AND sender=? AND unread=1
             ON CONFLICT(message) DO NOTHING RETURNING entry",
            params![id, group, sender],
            |row| row.get(0),
        )
        .optional()?;
    let Some(entry) = entry else {
        return Ok(());
    };
    let time = now();
    if super::mutes::is_muted(db, group, time)? {
        db.execute("UPDATE group_alerts SET quiet=1 WHERE entry=?", [entry])?;
        return Ok(());
    }
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM push_routes)
            AND NOT EXISTS(SELECT 1 FROM silent_pilot_reply WHERE group_id=? AND bot=?)",
        params![group, sender],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    // Compress a delayed batch into one pending alert per chat. All unread
    // messages still count toward the badge. Leave recent live alerts alone.
    db.execute(
        "DELETE FROM push_jobs WHERE group_entry IS NOT NULL
         AND EXISTS(SELECT 1 FROM group_messages WHERE id=?1 AND created<?2)
         AND NOT EXISTS(SELECT 1 FROM group_edit_alerts WHERE message=?1 AND alerted>=?2)
         AND EXISTS(SELECT 1 FROM group_alerts a JOIN group_messages m ON m.id=a.message
                    WHERE a.entry=push_jobs.group_entry AND m.group_id=?3 AND m.created<?2
                    AND NOT EXISTS(SELECT 1 FROM group_edit_alerts WHERE message=m.id AND alerted>=?2))",
        params![id, time - 60_000, group],
    )?;
    queue_alert(
        db,
        time,
        sender,
        Some((local, group)),
        body.into(),
        Alert::Group(entry),
    )
}

enum Alert {
    Direct(i64),
    Group(i64),
    Reaction(i64),
}

// Only sync can commit the message. Its cursor tells clients when to drop
// the temporary preview, even if the first sync already contains a deletion.
struct MessageHint {
    alert: i64,
    id: String,
    created_at: i64,
    cursor: i64,
}

impl Alert {
    fn hint(&self, db: &Connection) -> Option<MessageHint> {
        let (alert, sql) = match self {
            Self::Direct(entry) => (
                *entry,
                "SELECT m.id,json_extract(CAST(m.wire AS TEXT),'$.createdAt'),m.changed
                 FROM unread u JOIN messages m USING(sender,id) WHERE u.entry=?",
            ),
            Self::Group(entry) => (
                *entry,
                "SELECT m.id,m.created,m.cursor FROM group_alerts a
                 JOIN group_messages m ON m.id=a.message WHERE a.entry=?",
            ),
            Self::Reaction(_) => return None,
        };
        // A missing projection must never block delivery of the message.
        db.prepare_cached(sql)
            .ok()?
            .query_row([alert], |row| {
                Ok(MessageHint {
                    alert,
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    cursor: row.get(2)?,
                })
            })
            .ok()
    }
}

impl MessageHint {
    fn bind(&self, secret: &[u8; 32]) -> Value {
        let tags = InboxTags::new(secret);
        json!({
            "scope": tags.scope(), "tag": tags.message(self.alert),
            "id": self.id, "createdAt": self.created_at, "entry": self.cursor,
        })
    }
}

fn queue_alert(
    db: &Connection,
    time: i64,
    sender: &str,
    group: Option<(iroh::EndpointId, &str)>,
    content: Preview<'_>,
    alert: Alert,
) -> Result<()> {
    let (direct, post, reaction) = match alert {
        Alert::Direct(e) => (Some(e), None, None),
        Alert::Group(e) => (None, Some(e), None),
        Alert::Reaction(e) => (None, None, Some(e)),
    };
    let title;
    let (name, group): (Option<String>, _) = if let Some((local, id)) = group {
        let author = db
            .query_row(
                "SELECT coalesce(p.name,m.name) FROM group_members m
                 LEFT JOIN peers p ON p.id=m.id WHERE m.group_id=?1 AND m.id=?2
                 UNION ALL SELECT name FROM group_bots WHERE group_id=?1 AND id=?2 AND active",
                params![id, sender],
                |row| row.get(0),
            )
            .optional()?;
        title = super::group_device::name(db, local, id)?;
        (author, Some(GroupPreview { id, name: &title }))
    } else {
        (
            db.query_row(
                "SELECT name FROM peers WHERE id=?1
                 UNION ALL SELECT name FROM bot_contacts WHERE id=?1",
                [sender],
                |r| r.get(0),
            )
            .optional()?,
            None,
        )
    };
    db.execute("DELETE FROM push_jobs WHERE expires<=?", [time])?;
    // One indexed lookup for all devices, skipped for generic and legacy alerts.
    let body = images::preview(content.body, content.image);
    let hint = std::cell::LazyCell::new(|| alert.hint(db).map(|hint| (hint, content.photo())));
    let mut routes = db.prepare("SELECT device,preview_key,inbox_key FROM push_routes")?;
    let mut insert = db.prepare(
        "INSERT INTO push_jobs(event,device,expires,due,preview,unread_entry,group_entry,reaction_entry)
         VALUES(lower(hex(randomblob(32))),?1,?2+60000,?2,?3,?4,?5,?6)",
    )?;
    let mut rows = routes.query([])?;
    while let Some(row) = rows.next()? {
        let device: String = row.get(0)?;
        let key: Option<[u8; 32]> = row.get(1)?;
        let inbox: Option<[u8; 32]> = row.get(2)?;
        let preview = key.zip(name.as_deref()).and_then(|(key, name)| {
            let sender_id = inbox.map(|_| sender);
            let message = inbox.and_then(|secret| {
                hint.as_ref().map(|(h, photo)| {
                    let mut bound = h.bind(&secret);
                    if let Some(photo) = photo {
                        bound["photo"] = photo.clone();
                    }
                    bound
                })
            });
            encrypt(
                &key,
                preview_json(name, sender_id, group, body, reaction.is_some(), message)?,
            )
        });
        insert.execute(params![device, time, preview, direct, post, reaction])?;
    }
    trim_jobs(db)
}

// The target is a local peer or group key. It never leaves the archive.
// Call only on the first successful claim or invite, inside its transaction.
pub(super) fn request(db: &Connection, target: &str, time: i64) -> Result<()> {
    let pending: Option<(String, String, i64)> = db
        .query_row(
            "SELECT sender,body,min(expires,?2+60000) FROM pending_push_requests
         WHERE target=?1 AND expires>?2
           AND EXISTS(SELECT 1 FROM push_routes WHERE inbox_key IS NOT NULL)",
            params![target, time],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((sender, body, expires)) = pending else {
        return Ok(());
    };
    // A new grant can replace one revoked between dispatches.
    db.execute("DELETE FROM request_alerts WHERE target=?", [target])?;
    let entry: i64 = db.query_row(
        "INSERT INTO request_alerts SELECT revision+1,? FROM unread_clock RETURNING entry",
        [target],
        |r| r.get(0),
    )?;
    db.execute(
        "DELETE FROM request_alerts WHERE entry IN (
            SELECT entry FROM request_alerts ORDER BY entry DESC LIMIT -1 OFFSET 16)",
        [],
    )?;
    let mut routes =
        db.prepare("SELECT device,preview_key FROM push_routes WHERE inbox_key IS NOT NULL")?;
    let mut insert = db.prepare(
        "INSERT INTO push_jobs(event,device,expires,due,preview,request_entry)
         VALUES(lower(hex(randomblob(32))),?,?,?,?,?)",
    )?;
    let mut rows = routes.query([])?;
    while let Some(row) = rows.next()? {
        let device: String = row.get(0)?;
        let key: Option<[u8; 32]> = row.get(1)?;
        let preview = key
            .and_then(|key| encrypt(&key, preview_json(&sender, None, None, &body, false, None)?));
        insert.execute(params![device, expires, time, preview, entry])?;
    }
    db.execute("DELETE FROM push_jobs WHERE expires<=?", [time])?;
    trim_jobs(db)
}

// The same bounded set is checked at sync and before sending/retrying.
// This catches expiry, withdrawal and loss of group membership as well as
// an explicit answer from any device. Cascades cancel all remaining jobs.
fn reconcile_requests(db: &Connection, time: i64) -> Result<()> {
    // Stay read-only on idle ticks. No new timer or scan of chat history.
    let stale = db
        .prepare_cached(
            "SELECT entry FROM request_alerts AS a WHERE NOT EXISTS(
            SELECT 1 FROM pending_push_requests p WHERE p.target=a.target AND p.expires>?)",
        )?
        .query_map([time], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if stale.is_empty() {
        return Ok(());
    }
    // Sync may already be inside the subscription transaction.
    let tx = db
        .is_autocommit()
        .then(|| db.unchecked_transaction())
        .transpose()?;
    db.execute(
        "DELETE FROM request_alerts WHERE entry IN (SELECT value FROM json_each(?))",
        [serde_json::to_string(&stale)?],
    )?;
    refresh_routes(db, time, false)?;
    if let Some(tx) = tx {
        tx.commit()?;
    }
    Ok(())
}

fn trim_jobs(db: &Connection) -> Result<()> {
    // Match the inbox priorities. Legacy routes never get request jobs.
    db.execute(
        "DELETE FROM push_jobs WHERE rowid IN (
           SELECT job FROM (SELECT j.rowid AS job,
             CASE WHEN inbox_key IS NULL THEN 8 ELSE 16 END AS capacity,
             row_number() OVER (PARTITION BY device ORDER BY
               CASE WHEN request_entry=(SELECT max(entry) FROM request_alerts) THEN -1
                    WHEN reaction_entry IS NOT NULL OR request_entry IS NOT NULL OR bot_entry IS NOT NULL THEN 1 ELSE 0 END,
               j.rowid DESC) AS rank
             FROM push_jobs j JOIN push_routes USING(device) WHERE badge_only=0) WHERE rank>capacity)",
        [],
    )?;
    Ok(())
}

// A batch of reads needs only one silent refresh per subscribed device.
pub(super) fn queue_refresh(db: &Connection, time: i64) -> Result<()> {
    refresh_routes(db, time, true)
}

fn refresh_routes(db: &Connection, time: i64, badge_changed: bool) -> Result<()> {
    // Give a new snapshot its own event so a lost reply cannot hide it.
    // Repeated reads must not restart the provider's retry timer.
    db.execute(
        "INSERT INTO push_jobs(event,device,expires,due,badge_only)
         SELECT lower(hex(randomblob(32))),device,?1+60000,?1,1 FROM push_routes
         WHERE (badge=1 AND ?2) OR inbox_key IS NOT NULL
         ON CONFLICT(device) WHERE badge_only=1 DO UPDATE SET
           event=excluded.event, expires=excluded.expires,
           due=CASE WHEN push_jobs.expires<=?1 THEN ?1 ELSE max(push_jobs.due,?1) END,
           attempt=CASE WHEN push_jobs.expires<=?1 THEN 0 ELSE push_jobs.attempt END",
        params![time, badge_changed],
    )?;
    Ok(())
}

struct Job {
    device: String,
    event: String,
    route: String,
    credential: String,
    expires: i64,
    attempt: u32,
    preview: Option<String>,
    badge: Option<i64>,
    badge_only: bool,
    request: bool,
    inbox: Option<Inbox>,
}

#[cfg(test)]
fn next(db: &Connection, time: i64) -> Result<Option<Job>> {
    next_available(db, time, &[])
}

fn next_available(db: &Connection, time: i64, busy: &[String]) -> Result<Option<Job>> {
    expire_mutes(db, time)?;
    reconcile_requests(db, time)?;
    db.execute("DELETE FROM push_jobs WHERE expires<=?", [time])?;
    // Look up the total at dispatch, including retries, so an older job cannot
    // restore the count from before a read or another incoming message. Keep
    // previews in receive order even if the provider throttles an earlier one.
    // A refresh wins ties only. Otherwise repeated reads in another chat can
    // keep replacing the silent update ahead of a visible alert until expiry.
    let mut select = db.prepare_cached(
            "SELECT event,route,credential,expires,attempt,preview,
                    CASE WHEN badge=1 THEN (SELECT count(*) FROM unread)+(SELECT count(*) FROM group_alerts) END,badge_only,
                    inbox_key,COALESCE(unread_entry,group_entry,reaction_entry,request_entry,bot_entry),
                    request_entry IS NOT NULL,j.device
             FROM push_jobs j JOIN push_routes USING(device)
             WHERE due<=? AND j.device NOT IN (SELECT value FROM json_each(?))
             AND (badge_only=1 OR NOT EXISTS (
               SELECT 1 FROM push_jobs prev WHERE prev.device=j.device
               AND prev.badge_only=0 AND prev.rowid<j.rowid
             )) ORDER BY due,badge_only DESC,j.rowid LIMIT 1")?;
    let busy = serde_json::to_string(busy)?;
    // Drain up to one inbox of stale jobs without sleeping between them.
    // Yield the store after that even if many devices have stale backlogs.
    for _ in 0..16 {
        let row = select
            .query_row(params![time, busy], |r| {
                Ok((
                    Job {
                        device: r.get(11)?,
                        event: r.get(0)?,
                        route: r.get(1)?,
                        credential: r.get(2)?,
                        expires: r.get(3)?,
                        attempt: r.get(4)?,
                        preview: r.get(5)?,
                        badge: r.get(6)?,
                        badge_only: r.get(7)?,
                        request: r.get(10)?,
                        inbox: None,
                    },
                    r.get::<_, Option<[u8; 32]>>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                ))
            })
            .optional()?;
        let Some((mut job, key, entry)) = row else {
            return Ok(None);
        };
        if let Some(key) = key {
            let inbox = Inbox::snapshot(db, &key, entry)?;
            // Never deliver an old alert after a read or eviction. A pre-upgrade
            // queue may also contain an alert without a matching unread entry.
            if !job.badge_only && inbox.id.is_none() {
                db.execute("DELETE FROM push_jobs WHERE event=?", [job.event])?;
                continue;
            }
            job.inbox = Some(inbox);
        }
        return Ok(Some(job));
    }
    Ok(None)
}

fn finish(db: &Connection, job: Job, status: u16, time: i64) -> Result<()> {
    match status {
        410 => {
            db.execute(
                "DELETE FROM push_routes WHERE credential=? AND route=?
                 AND EXISTS (SELECT 1 FROM push_jobs WHERE event=? AND device=push_routes.device)",
                params![job.credential, job.route, job.event],
            )?;
        }
        0 | 408 | 429 | 500..=599 => {
            let delay = (1000 << job.attempt.min(4)) + i64::from(job.event.as_bytes()[0]) * 5;
            let delay = if status == 429 {
                delay.max(3000)
            } else {
                delay
            };
            let updated = db.execute(
                "UPDATE push_jobs SET attempt=attempt+1,due=? WHERE event=?",
                params![time + delay, job.event],
            )?;
            // A read can replace the refresh while the provider is replying.
            // Carry only backoff across that replacement, never success or
            // revocation. A new subscription has its own independent budget.
            if updated == 0 && job.badge_only {
                db.execute(
                    "UPDATE push_jobs SET attempt=attempt+1,due=max(due,?1)
                     WHERE badge_only=1 AND device=?2 AND EXISTS (
                       SELECT 1 FROM push_routes WHERE device=?2 AND route=?3 AND credential=?4
                     )",
                    params![time + delay, job.device, job.route, job.credential],
                )?;
            }
        }
        _ => {
            db.execute("DELETE FROM push_jobs WHERE event=?", [job.event])?;
            // The gateway allows one visible alert per three seconds. Avoid
            // spending another round trip and rate-limit slot on a known
            // rejection. Leave silent refreshes and other credentials alone.
            if status == 204 && !job.badge_only {
                db.execute(
                    "UPDATE push_jobs SET due=max(due,?1)
                     WHERE badge_only=0 AND device=?2 AND EXISTS (
                       SELECT 1 FROM push_routes WHERE device=?2 AND route=?3 AND credential=?4
                     )",
                    params![time + 3000, job.device, job.route, job.credential],
                )?;
            }
        }
    }
    Ok(())
}

impl Job {
    fn body(&self) -> Value {
        let mut body = json!({"route":self.route,"event":self.event,"expires":self.expires});
        if let Some(preview) = &self.preview {
            body["preview"] = json!(preview);
        }
        if let Some(badge) = self.badge {
            body["badge"] = json!(badge);
        }
        if self.request {
            body["kind"] = json!("request");
        }
        if self.badge_only {
            body["badgeOnly"] = json!(true);
        }
        if let Some(inbox) = &self.inbox {
            body["inbox"] = json!(inbox);
        }
        body
    }
}

// One bounded worker per account, and no network I/O inside Shared::run.
pub async fn dispatch(db: Shared) -> ! {
    let client = loop {
        if let Ok(client) = gateway_client() {
            break client;
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    };
    dispatch_with(db, |job| async {
        let status = client
            .post(format!("{GATEWAY}/send"))
            .bearer_auth(&job.credential)
            .json(&job.body())
            .send()
            .await
            .map(|r| r.status().as_u16())
            .unwrap_or(0);
        (job, status)
    })
    .await
}

async fn dispatch_with<F: Future<Output = (Job, u16)>>(db: Shared, send: impl Fn(Job) -> F) -> ! {
    use tokio_stream::{StreamExt, StreamMap};
    // Independent installations must not wait on another provider's timeout.
    // Keep a single request per device even if the pending job is replaced
    // during flight. Dropping the account worker drops all pending sends.
    const MAX_IN_FLIGHT: usize = 4;
    let mut pending = StreamMap::new();
    let mut poll_at = tokio::time::Instant::now();
    loop {
        tokio::select! {
            // Start each send before querying another device's queue.
            biased;
            Some((device, (job, status))) = pending.next(), if !pending.is_empty() => {
                pending.remove(&device);
                let _ = db.run(move |s| finish(&s.db, job, status, now())).await;
                poll_at = tokio::time::Instant::now();
            }
            _ = tokio::time::sleep_until(poll_at), if pending.len() < MAX_IN_FLIGHT => {
                let busy = pending.keys().cloned().collect::<Vec<String>>();
                if let Ok(Some(job)) = db.run(move |s| {
                    let time = now();
                    s.reconcile_bot_ui_alerts(time)?;
                    s.next_app_push(time, &busy)
                }).await {
                    pending.insert(job.device.clone(), Box::pin(tokio_stream::once(job).then(&send)));
                } else {
                    poll_at = tokio::time::Instant::now() + Duration::from_millis(500);
                }
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use uuid::Uuid;

    pub(in crate::store) fn subscribe_photos(store: &mut Store) -> Result<()> {
        let token = store.test_device()?;
        store.push(
            &token,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: false,
                inbox: true,
            },
        )?;
        Ok(())
    }

    pub(in crate::store) fn take_photo(db: &Connection) -> Result<Value> {
        // Advance the fixture clock through the gateway budget for albums.
        let time = db.query_row("SELECT min(due) FROM push_jobs", [], |r| r.get(0))?;
        let job = next(db, time)?.unwrap();
        let request = job.body();
        assert_private_metadata(&request, &["photo", "thumbnail", "captioned"]);
        let preview = open_preview(&request)?;
        let message = &preview["message"];
        assert_eq!(message["tag"], request["inbox"]["id"]);
        let jpeg = message["photo"]["thumbnail"].as_str().unwrap();
        assert!(jpeg.len() <= 1024);
        let raw = base64::engine::general_purpose::STANDARD.decode(jpeg)?;
        let image = image::load_from_memory_with_format(&raw, image::ImageFormat::Jpeg)?;
        assert!(image.width().max(image.height()) <= 96);
        finish(db, job, 204, time)?;
        Ok(preview)
    }

    fn open_preview(request: &Value) -> Result<Value> {
        let mut sealed = URL_SAFE_NO_PAD.decode(request["preview"].as_str().unwrap())?;
        let key =
            aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &[0x3c; 32]).unwrap());
        let bytes = key
            .open_in_place(
                aead::Nonce::try_assume_unique_for_key(&sealed[..12]).unwrap(),
                aead::Aad::from(PREVIEW_AAD),
                &mut sealed[12..],
            )
            .unwrap();
        assert!(bytes.len() <= 1500);
        Ok(serde_json::from_slice(bytes)?)
    }

    // Random base64url ciphertext can contain short names like "Bob". Check
    // the visible fields separately and authenticate the actual wire preview
    // in the caller before checking its contents.
    fn assert_private_metadata(request: &Value, private: &[&str]) {
        let mut visible = request.clone();
        visible.as_object_mut().unwrap().remove("preview");
        let metadata = visible.to_string();
        for value in private {
            assert!(!metadata.contains(value), "private value in push metadata");
        }
    }

    #[test]
    fn mute_retires_retries_while_preserving_unreads_and_the_same_senders_other_chat() -> Result<()>
    {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bob");
        let mut bob = Store::open(&path, Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let phone = bob.test_device()?;
        let desktop = bob.test_device()?;
        bob.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        let mut send = |store: &mut Store| -> Result<()> {
            alice.submit(b, Uuid::new_v4(), "still unread".into(), None)?;
            let id = store.receive(a, &alice.pending(b)?.unwrap())?;
            alice.delivered(id)?;
            Ok(())
        };
        send(&mut bob)?;
        let first = bob.next_app_push(now(), &[])?.unwrap();
        assert_eq!(first.badge, Some(1));
        let until = now() + 30_000;
        bob.update_mutes(
            &desktop,
            serde_json::from_value(json!({
                "changes":[{"peer":a,"seq":1,"until":until}]
            }))?,
        )?;
        finish(&bob.db, first, 503, now())?;
        send(&mut bob)?;
        let sender = a.to_string();
        reaction(&bob.db, b, &sender, &sender, "id", Some("🔥"))?;
        let update = bob.next_app_push(now(), &[])?.unwrap();
        assert!(update.badge_only && update.inbox.as_ref().unwrap().active.is_empty());
        assert_eq!(update.badge, Some(0));
        finish(&bob.db, update, 204, now())?;
        assert!(bob.next_app_push(now() + 10_000, &[])?.is_none());
        let group = bob.create_group(Some("Trip"), &[])?;
        bob.db.execute(
            "INSERT INTO group_members(group_id,id,name,pending,position,grant) VALUES(?,?,'Alice',0,1,?)",
            params![group,sender,Uuid::new_v4().to_string()],
        )?;
        let post = Uuid::new_v4().to_string();
        bob.db.execute(
            "INSERT INTO group_messages(group_id,sender,id,operation,body,created,unread)
             VALUES(?1,?2,?3,?3,'Trip',?4,1)",
            params![group, sender, post, now()],
        )?;
        queue_group(&bob.db, b, &group, &sender, &post, "Trip")?;
        let visible = bob.next_app_push(now(), &[])?.unwrap();
        assert_eq!(visible.badge, Some(1));
        assert_eq!(open_preview(&visible.body())?["groupId"], group);
        finish(&bob.db, visible, 429, now())?;
        bob.update_mutes(
            &desktop,
            serde_json::from_value(json!({
                "changes":[{"peer":group,"seq":2,"until":-1}]
            }))?,
        )?;
        queue_group_edit(&bob.db, b, &group, &sender, &post, "Updated")?;
        drop(bob);
        let mut bob = Store::open(&path, None)?;
        let page = bob.sync_device(&phone, 0)?;
        assert_eq!(page.unread_count, 3);
        assert_eq!(page.quiet_peers, [sender, group.clone()]);
        assert!(page.reaction_alerts.is_empty());
        assert!(page.inbox.unwrap().active.is_empty());
        let expiry = bob.next_app_push(until, &[])?.unwrap();
        assert!(expiry.badge_only);
        assert_eq!(expiry.badge, Some(2));
        finish(&bob.db, expiry, 204, until)?;
        assert!(bob.next_app_push(until, &[])?.is_none());
        assert_eq!(bob.sync_device(&phone, 0)?.quiet_peers.len(), 2);
        send(&mut bob)?;
        let fresh = bob.next_app_push(until, &[])?.unwrap();
        assert_eq!(fresh.badge, Some(3));
        assert_eq!(fresh.inbox.unwrap().active.len(), 1);
        assert_eq!(bob.sync_device(&desktop, 0)?.quiet_peers, [group]);
        Ok(())
    }

    #[test]
    fn direct_cards_preview_only_on_opted_in_devices_and_respect_chat_mute() -> Result<()> {
        let (_root, mut store, _hub, mut session) = crate::store::bot_messages::tests::fixture()?;
        session.direct_cards = true;
        let bot = session.id;
        let peer = bot.to_string();
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let (_, target) = store.personal_ui_account(bot)?.unwrap();
        store.submit(bot, Uuid::new_v4(), "Track demo".into(), None)?;
        let mut dm = store.next_worker_event(bot)?.unwrap();
        store.route_direct_card(bot, &mut dm)?;
        for (device, route, trigger, preview_key) in [
            (&phone, "a", "b", Some("3c".repeat(32))),
            (&laptop, "c", "d", None),
        ] {
            store.push(
                device,
                Action::Subscribe {
                    route: route.repeat(64),
                    trigger: trigger.repeat(64),
                    preview_key,
                    badge: false,
                    inbox: true,
                },
            )?;
        }
        let card = json!({"id":"box","surface":"message","title":"Box","fallback":"Arriving today",
            "blocks":[{"type":"text","text":"Private address"}]});
        store.publish_ui(&session, &"a".repeat(64), &target, &card, true)?;
        let time = now() + 100;
        let mut count = 0;
        while let Some(job) = store.next_app_push(time, &[])? {
            if !job.badge_only {
                count += 1;
                let body = job.body();
                assert!(!body.to_string().contains("Arriving"));
                if job.route == "a".repeat(64) {
                    assert_eq!(open_preview(&body)?["body"], "Arriving today");
                } else {
                    assert!(body.get("preview").is_none());
                }
            }
            finish(&store.db, job, 204, time)?;
        }
        assert_eq!(count, 2);
        store.update_mutes(
            &phone,
            serde_json::from_value(json!({
                "changes":[{"peer":peer,"seq":1,"until":now()+30000}]
            }))?,
        )?;
        store.publish_ui(&session, &"b".repeat(64), &target, &card, true)?;
        let view = store.ui_device_views(&peer)?.remove(0);
        assert_eq!(view["notify"], false);
        assert_eq!(view["unread"], true);
        while let Some(job) = store.next_app_push(time, &[])? {
            assert!(job.badge_only);
            finish(&store.db, job, 204, time)?;
        }
        Ok(())
    }

    #[test]
    fn muted_app_notices_stay_unread_and_quiet_until_a_new_event_after_expiry() -> Result<()> {
        let (_root, mut store, _hub, session) = crate::store::bot_messages::tests::fixture()?;
        let phone = store.test_device()?;
        let peer = session.id.to_string();
        store.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        let tab = json!({"id":"feeds","title":"Feeds","surface":"tab","appOnly":true,
            "fallback":"Feeds","blocks":[{"type":"text","text":"Today"}]});
        store.publish_ui(&session, &"a".repeat(64), "owner", &tab, false)?;
        let publish = |store: &Store, key: &str| {
            store.publish_app_notice(
                &session,
                &key.repeat(64),
                "owner",
                &json!({"noticeFor":"feeds","text":format!("Story {key}")}),
                true,
            )
        };
        publish(&store, "b")?;
        let until = now() + 30_000;
        store.update_mutes(
            &phone,
            serde_json::from_value(json!({
                "changes":[{"peer":peer,"seq":1,"until":until}]
            }))?,
        )?;
        let check_quiet = |store: &Store| -> Result<()> {
            let views = store.ui_device_views(&peer)?;
            let notice = views.iter().find(|v| v["noticeFor"] == "feeds").unwrap();
            assert!(
                notice["alerts"] == true && notice["unread"] == true && notice["notify"] == false
            );
            Ok(())
        };
        check_quiet(&store)?;
        publish(&store, "c")?;
        store.notify_bot_owner(&session, "sale.1", "New sale")?;
        let refresh = store.next_app_push(now(), &[])?.unwrap();
        assert!(refresh.badge_only);
        assert_eq!(refresh.badge, Some(0));
        finish(&store.db, refresh, 204, now())?;
        assert!(store.next_app_push(now(), &[])?.is_none());
        let expiry = store.next_app_push(until, &[])?.unwrap();
        assert!(expiry.badge_only);
        assert_eq!(expiry.badge, Some(0));
        finish(&store.db, expiry, 204, until)?;
        check_quiet(&store)?;
        assert!(store.next_app_push(until, &[])?.is_none());
        publish(&store, "d")?;
        let fresh = store.next_app_push(until, &[])?.unwrap();
        assert_eq!(open_preview(&fresh.body())?["body"], "Story d");
        assert_eq!(fresh.inbox.unwrap().active.len(), 1);
        Ok(())
    }

    #[test]
    fn app_only_reroutes_queued_posts_without_reply_or_badge() -> Result<()> {
        let (_root, mut store, _hub, session) = crate::store::bot_messages::tests::fixture()?;
        let phone = store.test_device()?;
        store.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        store.notify_bot_owner(&session, "sale.1", "New sale")?;
        let app = json!({"id":"sales","title":"Sales","surface":"tab","appOnly":true,
            "fallback":"Sales","blocks":[{"type":"text","text":"Summary"}]});
        store.publish_ui(&session, &"c".repeat(64), "owner", &app, false)?;
        let time = now() + 100;
        let mut job = store.next_app_push(time, &[])?.unwrap();
        if job.badge_only {
            finish(&store.db, job, 204, time)?;
            job = store.next_app_push(time, &[])?.unwrap();
        }
        let body = job.body();
        assert_eq!(body["badge"], 0);
        let preview = open_preview(&body)?;
        assert!(preview.get("senderId").is_none() && preview.get("groupId").is_none());
        let tag = preview["botTag"].as_str().unwrap();
        let peer = session.id.to_string();
        let tab = store
            .ui_device_views(&peer)?
            .into_iter()
            .find(|v| v["appOnly"] == true)
            .unwrap();
        assert_eq!(
            store.open_bot_alert(&phone, tag)?,
            Some((peer, tab["id"].as_str().unwrap().to_owned()))
        );
        assert_eq!(store.sync_device(&phone, 0)?.unread_count, 1);
        store.block_bot(session.id, true)?;
        assert!(store.open_bot_alert(&phone, tag)?.is_none());
        Ok(())
    }

    #[test]
    fn app_notice_opens_its_tab_until_seen_or_muted_on_a_paired_device() -> Result<()> {
        let (_root, mut store, _hub, session) = crate::store::bot_messages::tests::fixture()?;
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        let peer = session.id.to_string();
        store.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        let tab = json!({"id":"feeds","title":"Feeds","surface":"tab","appOnly":true,
            "fallback":"Feeds","blocks":[{"type":"text","text":"Today"}]});
        store.publish_ui(&session, &"a".repeat(64), "owner", &tab, false)?;
        let before = store.sync_device(&desktop, 0)?;
        let tab_id = store.ui_device_views(&peer)?[0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let publish = |key: &str| {
            store.publish_app_notice(
                &session,
                &key.repeat(64),
                "owner",
                &json!({"noticeFor":"feeds","text":format!("Story {key}")}),
                true,
            )
        };
        let receive = |key: &str| -> Result<String> {
            let time = now() + 100;
            store.reconcile_bot_ui_alerts(time)?;
            let mut job = store.next_app_push(time, &[])?.unwrap();
            if job.badge_only {
                finish(&store.db, job, 204, time)?;
                job = store.next_app_push(time, &[])?.unwrap();
            }
            let request = job.body();
            assert_eq!(request["badge"], 0);
            assert_private_metadata(&request, &["Story", &tab_id, &peer, "botTag"]);
            let preview = open_preview(&request)?;
            assert_eq!(preview["body"], format!("Story {key}"));
            assert!(
                preview.get("senderId").is_none()
                    && preview.get("groupId").is_none()
                    && preview.get("message").is_none()
            );
            let tag = preview["botTag"].as_str().unwrap().to_owned();
            finish(&store.db, job, 204, time)?;
            assert_eq!(
                store.open_bot_alert(&phone, &tag)?,
                Some((peer.clone(), tab_id.clone()))
            );
            assert!(store.open_bot_alert(&desktop, &tag)?.is_none());
            Ok(tag)
        };
        assert_eq!(publish("b")?, publish("b")?);
        let first = receive("b")?;
        let second_rev = publish("c")?;
        let second = receive("c")?;
        assert!(store.open_bot_alert(&phone, &first)?.is_none());
        let views = store.ui_device_views(&peer)?;
        let notice = views.iter().find(|v| v["noticeFor"] == "feeds").unwrap();
        assert_eq!(views.len(), 2);
        let seen = |revision| {
            store.bot_ui_request(
                &desktop,
                serde_json::from_value(json!({
                    "action":"seen","peer":peer,"id":notice["id"],"revision":revision
                }))?,
            )
        };
        seen(second_rev - 1)?;
        assert!(store.open_bot_alert(&phone, &second)?.is_some());
        seen(second_rev)?;
        assert!(store.open_bot_alert(&phone, &second)?.is_none());
        publish("d")?;
        let third = receive("d")?;
        store.bot_ui_request(
            &desktop,
            serde_json::from_value(json!({
                "action":"alerts","peer":peer,"id":tab_id,"enabled":false,"seq":1
            }))?,
        )?;
        assert!(store.open_bot_alert(&phone, &third)?.is_none());
        publish("e")?;
        assert_eq!(
            store.db.query_row(
                "SELECT count(*) FROM push_jobs WHERE bot_entry IS NOT NULL",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        let after = store.sync_device(&phone, 0)?;
        assert_eq!(before.cursor, after.cursor);
        assert_eq!(before.unread_count, after.unread_count);
        assert!(
            store
                .ui_device_views(&peer)?
                .iter()
                .any(|v| v["id"] == tab_id && v["revision"] == 1)
        );
        Ok(())
    }

    #[test]
    fn personal_app_push_and_paired_state_are_bound_to_one_live_account() -> Result<()> {
        use crate::store::bot_messages::tests::{connect, fixture};
        let (root, mut owner, hub, first) = fixture()?;
        let bot = first.id;
        let peer = bot.to_string();
        drop(first);
        let mut guest = Store::open(&root.path().join("reader"), Some("Reader"))?;
        guest.bots = Some(hub.clone());
        let mut access = hub.access(bot)?;
        access.personal_apps = true;
        hub.set_access(bot, access)?;
        let session = connect(&hub, bot)?;
        owner.sync_bots()?;
        assert!(guest.personal_ui_account(bot)?.is_none());
        hub.admin(
            "assign",
            json!({"id":bot,"people":[guest.account.id],"assigned":true}),
            &[hub.owner(), guest.account.id],
        )?;
        let mut wake = hub.subscribe();
        guest.sync_bots()?;
        assert!(wake.has_changed()?);
        wake.borrow_and_update();
        guest.sync_bots()?;
        assert!(!wake.has_changed()?);
        let (_, host_target) = owner.personal_ui_account(bot)?.unwrap();
        let (sender, target) = guest.personal_ui_account(bot)?.unwrap();
        let phone = guest.test_device()?;
        let laptop = guest.test_device()?;
        guest.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: false,
                inbox: true,
            },
        )?;
        // Reusing worker view and request keys must never join two readers.
        let mut tab = json!({"id":"feeds","title":"Feeds","surface":"tab","appOnly":true,
            "cursor":12,"fallback":"Feeds","blocks":[{"type":"text","text":"Host"}]});
        let publish = &"a".repeat(64);
        owner.publish_ui(&session, publish, &host_target, &tab, false)?;
        tab["blocks"][0]["text"] = json!("Reader");
        let rev = guest.publish_ui(&session, publish, &target, &tab, false)?;
        let guest_id = guest.ui_device_views(&peer)?[0]["id"].clone();
        let seen = || {
            serde_json::from_value(json!({"action":"seen","peer":peer,
            "id":guest_id,"revision":rev}))
        };
        assert!(
            owner
                .bot_ui_request(&owner.test_device()?, seen()?)
                .is_err()
        );
        assert!(
            guest
                .submit(bot, Uuid::new_v4(), "Hidden".into(), None)
                .is_err()
        );
        guest.bot_ui_request(&phone, seen()?)?;
        let page = guest.bot_ui_request(
            &laptop,
            serde_json::from_value(json!({"action":"sync","peer":peer}))?,
        )?;
        assert_eq!(page["selected"], guest_id);
        assert_eq!(page["views"][0]["seenCursor"], 12);
        assert_eq!(page["views"][0]["blocks"][0]["text"], "Reader");
        assert_eq!(guest.next_personal_seen(bot)?.unwrap()["target"], target);
        let host = owner.ui_device_views(&peer)?;
        assert_eq!(host[0]["seenCursor"], 0);
        assert_eq!(host[0]["blocks"][0]["text"], "Host");

        guest.publish_app_notice(
            &session,
            &"b".repeat(64),
            &target,
            &json!({"noticeFor":"feeds","text":"Fresh story"}),
            true,
        )?;
        let time = now() + 100;
        guest.reconcile_bot_ui_alerts(time)?;
        let mut job = guest.next_app_push(time, &[])?.unwrap();
        if job.badge_only {
            finish(&guest.db, job, 204, time)?;
            job = guest.next_app_push(time, &[])?.unwrap();
        }
        let preview = open_preview(&job.body())?;
        assert_eq!(preview["body"], "Fresh story");
        let tag = preview["botTag"].as_str().unwrap();
        assert_eq!(guest.open_bot_alert(&phone, tag)?.unwrap().1, guest_id);
        finish(&guest.db, job, 503, time)?;
        // Even a rapid unblock before the failed delivery retries must
        // invalidate the old grant, push locator and offline acknowledgements.
        wake.borrow_and_update();
        guest.block_bot(bot, true)?;
        assert!(wake.has_changed()?);
        assert!(guest.personal_ui_account(bot)?.is_none());
        guest.block_bot(bot, false)?;
        let (current_sender, current) = guest.personal_ui_account(bot)?.unwrap();
        assert_eq!(sender, current_sender);
        assert_ne!(target, current);
        assert!(
            guest
                .publish_ui(&session, publish, &target, &tab, false)
                .is_err()
        );
        guest.publish_ui(&session, &"c".repeat(64), &current, &tab, false)?;
        assert!(guest.bot_ui_request(&laptop, seen()?).is_err());
        assert!(guest.next_personal_seen(bot)?.is_none());
        assert!(guest.open_bot_alert(&phone, tag)?.is_none());
        guest.reconcile_bot_ui_alerts(time + 10_000)?;
        assert!(
            guest
                .next_app_push(time + 10_000, &[])?
                .is_none_or(|j| j.badge_only)
        );
        assert_eq!(owner.ui_device_views(&peer)?, host);
        Ok(())
    }

    #[test]
    fn bot_ui_only_opens_for_the_subscribed_device_while_access_is_live() -> Result<()> {
        let (_root, mut store, _hub, session) = crate::store::bot_messages::tests::fixture()?;
        let phone = store.test_device()?;
        let other = store.test_device()?;
        store.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        let card = json!({"id":"vote","title":"Ballot","surface":"message","fallback":"Voted",
            "blocks":[{"type":"text","text":"Yes"}]});
        for _ in 0..2 {
            store.publish_ui(&session, &"c".repeat(64), "owner", &card, true)?;
        }
        let count = |store: &Store| {
            store.db.query_row(
                "SELECT count(*) FROM push_jobs WHERE bot_entry IS NOT NULL",
                [],
                |r| r.get::<_, i64>(0),
            )
        };
        assert_eq!(count(&store)?, 1);
        let now = now();
        store.reconcile_bot_ui_alerts(now)?;
        let mut job = next(&store.db, now)?.unwrap();
        if job.badge_only {
            finish(&store.db, job, 204, now)?;
            job = next(&store.db, now)?.unwrap();
        }
        let body = job.body();
        assert_private_metadata(&body, &["vote", "Scout", "Ballot", "botTag"]);
        assert_eq!(body["badge"], 0);
        let preview = open_preview(&body)?;
        assert!(
            preview.get("senderId").is_none()
                && preview.get("groupId").is_none()
                && preview.get("message").is_none()
        );
        let tag = preview["botTag"].as_str().unwrap();
        assert_eq!(
            tag,
            format!(
                "{}{}",
                body["inbox"]["scope"].as_str().unwrap(),
                body["inbox"]["id"].as_str().unwrap()
            )
        );
        assert!(store.open_bot_alert(&other, tag)?.is_none());
        assert_eq!(
            store.open_bot_alert(&phone, tag)?.unwrap().0,
            session.id.to_string()
        );
        finish(&store.db, job, 503, now)?;
        store.block_bot(session.id, true)?;
        assert!(store.open_bot_alert(&phone, tag)?.is_none());
        store.reconcile_bot_ui_alerts(now + 10_000)?;
        assert_eq!(count(&store)?, 0);
        Ok(())
    }

    #[test]
    fn restored_device_resumes_before_reused_change_numbers() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("alice");
        let mut alice = Store::open(&path, Some("Alice"))?;
        let bob = Store::open(&root.path().join("bob"), Some("Bob"))?
            .account
            .id;
        alice.peer(bob, "Bob")?;
        let phone = alice.test_device()?;
        let laptop = alice.test_device()?;
        alice.submit(bob, Uuid::new_v4(), "first".into(), None)?;
        let checkpoint = alice.sync_device(&phone, 0)?.cursor;
        let backup = root.path().join("backup");
        alice
            .db
            .execute("VACUUM INTO ?", [backup.to_str().unwrap()])?;
        alice.submit(bob, Uuid::new_v4(), "before restore".into(), None)?;
        let stale = alice.sync_device(&phone, checkpoint)?.cursor;
        drop(alice);
        std::fs::rename(backup, path.join("node.sqlite"))?;
        let mut alice = Store::open(&path, None)?;
        let new = alice.submit(bob, Uuid::new_v4(), "after restore".into(), None)?;
        // Another device has already observed the reused cursor.
        assert_eq!(alice.sync_device(&laptop, 0)?.cursor, stale);
        for _ in 0..2 {
            let rewind = alice.sync_device(&phone, stale)?;
            assert_eq!(rewind.rewind_from, Some(stale));
            assert_eq!(rewind.cursor, checkpoint);
            assert!(rewind.more && rewind.messages.is_empty());
        }
        let recovered = alice.sync_device(&phone, checkpoint)?;
        assert_eq!(recovered.messages.len(), 1);
        assert_eq!(recovered.messages[0].id, new.id);
        let before = alice.db.total_changes();
        let idle = alice.sync_device(&phone, recovered.cursor)?;
        assert!(!idle.more && idle.messages.is_empty() && idle.rewind_from.is_none());
        assert_eq!(alice.db.total_changes(), before);
        Ok(())
    }

    #[tokio::test]
    async fn enrollment_forwards_only_authenticated_claims_and_bounds_tickets() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut bob = Store::open(&dir.path().join("bob"), Some("Bob"))?;
        let token = bob.test_device()?;
        let claim = "ab".repeat(32);
        let ticket = |claim: &str| Action::Ticket {
            claim: claim.to_owned(),
        };
        assert!(bob.push("bad token", ticket(&claim)).is_err());
        assert!(bob.push(&token, ticket(&claim.to_uppercase())).is_err());
        assert!(bob.push(&token, ticket(&claim[1..])).is_err());
        let Reply::Ticket(ticket) = bob.push(&token, ticket(&claim))? else {
            panic!()
        };
        let request = ticket.request()?.build()?;
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(
            request.url().as_str(),
            "https://push.peppermessenger.com/v1/ticket"
        );
        assert!(!request.headers().contains_key("authorization"));
        assert_eq!(
            serde_json::from_slice::<Value>(request.body().unwrap().as_bytes().unwrap())?,
            json!({"claim":claim})
        );
        let read = |code, body: String| {
            let response = axum::http::Response::builder()
                .status(code)
                .body(body)
                .unwrap();
            TicketRequest::read(response.into())
        };
        let good = json!({"signature":"c".repeat(64),"expires":now()+60_000});
        assert_eq!(read(200, good.to_string()).await?, good);
        assert!(read(307, good.to_string()).await.is_err());
        assert!(
            read(200, format!("{}{}", good, " ".repeat(512)))
                .await
                .is_err()
        );
        for bad in [
            json!({"signature":"C".repeat(64),"expires":now()+60_000}),
            json!({"signature":"c".repeat(64),"expires":now()}),
            json!({"signature":"c".repeat(64),"expires":now()+600_000}),
            json!({"signature":"c".repeat(64),"expires":now()+60_000,"extra":true}),
        ] {
            assert!(read(200, bad.to_string()).await.is_err());
        }
        assert!(next(&bob.db, now())?.is_none());
        Ok(())
    }

    #[test]
    fn upgrading_and_reading_on_two_devices_with_badges_off() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bob");
        let mut bob = Store::open(&path, Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let phone = bob.test_device()?;
        let mac = bob.test_device()?;
        let off = bob.test_device()?;
        let subscribe = |key: &str, inbox| Action::Subscribe {
            route: key.repeat(64),
            trigger: key.repeat(64),
            preview_key: None,
            badge: false,
            inbox,
        };
        let mut send = |s: &mut Store| -> Result<Uuid> {
            alice.submit(b, Uuid::new_v4(), "message".into(), None)?;
            let id = s.receive(a, &alice.pending(b)?.unwrap())?;
            alice.delivered(id)?;
            Ok(id)
        };
        let read = |s: &mut Store, ids: &[Uuid]| {
            s.device_activity("/v1/activity",json!({
            "peer":a,"receipts":ids.iter().map(|id|json!({"id":id,"read":true})).collect::<Vec<_>>()
        }))
        };
        bob.push(&phone, subscribe("a", false))?;
        let first = send(&mut bob)?;
        // Start from a pre-inbox archive with an active route, a pending
        // contact request and a queued message. Only the message may alert.
        let old_link = bob.contact_invite()?;
        let mut visitor = Store::open(&dir.path().join("visitor"), Some("Visitor"))?;
        visitor.request_contact(b, &old_link.code, "Bob")?;
        let claim = visitor.contact_request(b)?.unwrap();
        bob.claim_contact(visitor.account.id, claim.proof, &claim.name, None)?;
        bob.db.execute_batch(
            "DROP TRIGGER unread_added; DROP TRIGGER unread_removed;
            DROP TRIGGER group_alert_added; DROP TRIGGER group_alert_removed;
            DROP TRIGGER reaction_alert_added; DROP TRIGGER reaction_alert_removed;
            DROP INDEX pending_bot_ui_alerts; ALTER TABLE push_jobs DROP COLUMN bot_entry;
            DROP TABLE bot_ui_alerts;
            DROP INDEX pending_request_alerts; ALTER TABLE push_jobs DROP COLUMN request_entry;
            DROP TABLE request_alerts; DROP VIEW pending_push_requests;
            DROP TABLE unread_clock; ALTER TABLE push_routes DROP COLUMN inbox_key;",
        )?;
        drop(bob);
        let mut bob = Store::open(&path, None)?;
        assert!(bob.sync_device(&phone, 0)?.inbox.is_none());
        assert!(next(&bob.db, now())?.unwrap().inbox.is_none());
        let Reply::Updated(Some(start)) = bob.push(
            &phone,
            Action::Badge {
                enabled: false,
                inbox: true,
            },
        )?
        else {
            panic!()
        };
        assert_eq!(bob.sync(0)?.incoming.len(), 1);
        assert_eq!(start.revision, 1);
        assert_eq!(start.active.len(), 1);
        let job = next(&bob.db, now())?.unwrap();
        assert_eq!(job.body()["inbox"]["id"], start.active[0]);
        finish(&bob.db, job, 204, now())?;
        let Reply::Updated(Some(other)) = bob.push(&mac, subscribe("b", true))? else {
            panic!()
        };
        assert_ne!(start.scope, other.scope);
        assert_ne!(start.active, other.active);
        let second = send(&mut bob)?;
        assert!(bob.sync_device(&off, 0)?.inbox.is_none());
        let mut alerts = Vec::new();
        for _ in 0..2 {
            let alert = next(&bob.db, now())?.unwrap();
            let token = if alert.route == "a".repeat(64) {
                &phone
            } else {
                &mac
            };
            let sync = bob.sync_device(token, 0)?.inbox.unwrap();
            let body = alert.body();
            assert_eq!(body["inbox"]["scope"], sync.scope);
            assert_eq!(body["inbox"]["revision"], 2);
            assert_eq!(body["inbox"]["active"], json!(sync.active));
            assert_eq!(body["inbox"]["id"], sync.active[0]);
            assert!(body.get("preview").is_none() && body.get("badge").is_none());
            assert!(!body.to_string().contains(&a.to_string()));
            alerts.push(sync.active[0].clone());
            finish(&bob.db, alert, 204, now())?;
        }
        assert_ne!(alerts[0], alerts[1]);
        assert!(next(&bob.db, now())?.is_none());
        read(&mut bob, &[first])?;
        let stale = next(&bob.db, now())?.unwrap();
        assert_eq!(stale.inbox.as_ref().unwrap().active.len(), 1);
        read(&mut bob, &[second])?;
        finish(&bob.db, stale, 204, now())?;
        for _ in 0..2 {
            let clear = next(&bob.db, now())?.unwrap();
            let body = clear.body();
            assert_eq!(body["badgeOnly"], true);
            assert!(body.get("badge").is_none() && body["inbox"].get("id").is_none());
            assert_eq!(body["inbox"]["revision"], 4);
            assert_eq!(body["inbox"]["active"], json!([]));
            finish(&bob.db, clear, 204, now())?;
        }
        read(&mut bob, &[first, second])?;
        assert!(next(&bob.db, now())?.is_none());
        drop(bob);
        let mut bob = Store::open(&path, None)?;
        send(&mut bob)?;
        let after = bob.sync_device(&phone, 0)?.inbox.unwrap();
        assert_eq!(after.scope, start.scope);
        assert_eq!(after.revision, 5);
        assert_ne!(after.active, start.active);
        for _ in 0..16 {
            send(&mut bob)?;
        }
        let window = bob.sync_device(&phone, 0)?.inbox.unwrap();
        assert_eq!(window.active.len(), 16);
        assert!(!window.active.contains(&after.active[0]));
        let oldest = next(&bob.db, now())?.unwrap();
        assert_eq!(oldest.body()["inbox"]["revision"], 21);
        assert_eq!(
            oldest.body()["inbox"]["id"],
            oldest.body()["inbox"]["active"][15]
        );
        bob.push(&phone, Action::Disable)?;
        assert!(bob.sync_device(&phone, 0)?.inbox.is_none());
        bob.push(&phone, subscribe("a", true))?;
        assert_ne!(
            bob.sync_device(&phone, 0)?.inbox.unwrap().scope,
            start.scope
        );
        Ok(())
    }

    #[test]
    fn counts_follow_local_reads_and_only_opted_in_devices_get_silent_updates() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bob");
        let mut bob = Store::open(&path, Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let mut carol = Store::open(&dir.path().join("carol"), Some("Carol"))?;
        let (a, b, c) = (alice.account.id, bob.account.id, carol.account.id);
        let phone = bob.test_device()?;
        let tablet = bob.test_device()?;
        bob.push(
            &phone,
            serde_json::from_value(json!({
                "action":"subscribe","route":"a".repeat(64),"trigger":"b".repeat(64),
                "previewKey":"c".repeat(64),"badge":true
            }))?,
        )?;
        let toggle = |s: &mut Store, token: &str, enabled| {
            s.push(
                token,
                Action::Badge {
                    enabled,
                    inbox: false,
                },
            )
        };
        assert!(toggle(&mut bob, &tablet, false).is_err());
        assert!(toggle(&mut bob, "bad token", false).is_err());
        let send = |sender: &mut Store, bob: &mut Store| -> Result<Uuid> {
            let peer = sender.account.id;
            sender.peer(b, "Bob")?;
            bob.peer(peer, "Contact")?;
            sender.submit(b, Uuid::new_v4(), "private".into(), None)?;
            let wire = sender.pending(b)?.unwrap();
            let id = bob.receive(peer, &wire)?;
            bob.receive(peer, &wire)?;
            Ok(id)
        };
        let first = send(&mut alice, &mut bob)?;
        let job = next(&bob.db, now())?.unwrap();
        assert_eq!(job.body()["badge"], 1);
        finish(&bob.db, job, 204, now())?;
        let second = send(&mut carol, &mut bob)?;
        let cursor = bob.sync(0)?.cursor;
        let receipt = |s: &mut Store, peer: iroh::EndpointId, id: Uuid, read: bool| {
            s.device_activity(
                "/v1/activity",
                json!({"peer":peer,"receipts":[{"id":id,"read":read}]}),
            )
        };
        receipt(&mut bob, a, first, false)?;
        let page = bob.sync(cursor)?;
        assert!(page.messages.is_empty());
        assert_eq!(page.unread_count, 2);
        assert_eq!(page.unread_by_peer[&a.to_string()], 1);
        assert_eq!(page.unread_by_peer[&c.to_string()], 1);
        let alert = next(&bob.db, now())?.unwrap();
        assert_eq!(alert.badge, Some(2));
        finish(&bob.db, alert, 429, now())?;
        receipt(&mut bob, a, first, true)?;
        let update = next(&bob.db, now())?.unwrap();
        assert_eq!(
            update.body(),
            json!({"route":update.route,"event":update.event,
            "expires":update.expires,"badge":1,"badgeOnly":true})
        );
        toggle(&mut bob, &phone, false)?;
        assert!(next(&bob.db, now())?.is_none());
        let retry = next(&bob.db, now() + 5000)?.unwrap();
        assert_eq!(retry.badge, None);
        toggle(&mut bob, &phone, true)?;
        let enabled = next(&bob.db, now() + 5000)?.unwrap();
        assert_eq!(enabled.badge, Some(1));
        assert!(enabled.preview.is_some() && enabled.preview == retry.preview);
        // Reading the preview's message cancels even a throttled delivery.
        receipt(&mut bob, c, second, true)?;
        let clear = next(&bob.db, now())?.unwrap();
        assert!(clear.badge_only && clear.badge == Some(0));
        finish(&bob.db, clear, 204, now())?;
        receipt(&mut bob, c, second, true)?;
        receipt(&mut bob, c, second, false)?;
        assert!(next(&bob.db, now() + 5000)?.is_none());
        assert_eq!(bob.sync(cursor)?.unread_count, 0);

        // Simulate upgrading an existing archive with mixed receipt states.
        carol.delivered(second)?;
        let third = send(&mut carol, &mut bob)?;
        receipt(&mut bob, c, third, false)?;
        bob.db
            .execute_batch("DROP TABLE push_jobs; DROP TABLE push_routes; DROP TABLE unread;")?;
        drop(bob);
        let bob = Store::open(&path, None)?;
        let page = bob.sync(cursor)?;
        assert_eq!(page.unread_count, 1);
        assert_eq!(page.unread_by_peer[&c.to_string()], 1);
        Ok(())
    }

    #[test]
    fn crowded_photo_push_preserves_dimensions_before_dropping_the_message() -> Result<()> {
        let hint = json!({"id":"id", "photo":{"width":1200,"height":900,"thumbnail":"A".repeat(1024),"captioned":true}});
        let name = format!("A{}", "\\".repeat(99));
        let group = GroupPreview {
            id: &"b".repeat(107),
            name: &name,
        };
        let body = "📷".repeat(1000);
        let bytes = preview_json(
            &name,
            Some(&"c".repeat(64)),
            Some(group),
            &body,
            false,
            Some(hint),
        )
        .unwrap();
        assert!(bytes.len() <= MAX_JSON);
        let preview: Value = serde_json::from_slice(&bytes)?;
        assert_eq!(
            preview["message"],
            json!({"id":"id","photo":{"width":1200,"height":900,"captioned":true}})
        );
        assert!(preview["body"].as_str().unwrap().ends_with('…'));
        Ok(())
    }

    #[test]
    fn location_notifications_never_include_coordinates_in_the_banner_or_inbox_hint() -> Result<()>
    {
        let pin = "📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000";
        for body in [pin.to_owned(), format!("{pin}\nLive until: 1798144700000")] {
            let bytes = preview_json(
                "Alice",
                Some("alice"),
                None,
                &body,
                false,
                Some(json!({"id":"m"})),
            )
            .unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes)?,
                json!({"sender":"Alice","senderId":"alice","body":"Location"})
            );
        }
        Ok(())
    }

    #[test]
    fn previews_are_device_scoped_and_switching_back_cancels_pending_ciphertext() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut bob = Store::open(&dir.path().join("bob"), Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (from, to) = (alice.account.id, bob.account.id);
        alice.peer(to, "Bob")?;
        bob.peer(from, "Alice")?;
        let phone = bob.test_device()?;
        let subscribe = |s: &mut Store, preview: Option<String>| {
            let mut action = json!({"action":"subscribe","route":"a".repeat(64),"trigger":"b".repeat(64),"inbox":true});
            if let Some(key) = preview {
                action["previewKey"] = json!(key);
            }
            s.push(&phone, serde_json::from_value(action)?)
        };
        assert!(subscribe(&mut bob, Some("AB".repeat(32))).is_err());
        let key = "3c".repeat(32);
        subscribe(&mut bob, Some(key.clone()))?;
        // Advance the sync cursor independently of the unread counter.
        bob.submit(from, Uuid::new_v4(), "hello".into(), None)?;
        let before = bob.sync_device(&phone, 0)?.cursor;
        let text = format!("private canary {}", "🍏\"\\".repeat(600));
        alice.submit(to, Uuid::new_v4(), text.clone(), None)?;
        let id = bob.receive(from, &alice.pending(to)?.unwrap())?;
        let page = bob.sync_device(&phone, before)?;
        let job = next(&bob.db, now())?.unwrap();
        let request = job.body();
        assert_private_metadata(
            &request,
            &[
                &key,
                "Alice",
                "private canary",
                &from.to_string(),
                &id.to_string(),
            ],
        );
        let sealed = URL_SAFE_NO_PAD.decode(request["preview"].as_str().unwrap())?;
        let open = |key: [u8; 32]| {
            let key =
                aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &key).unwrap());
            let mut payload = sealed[12..].to_vec();
            key.open_in_place(
                aead::Nonce::try_assume_unique_for_key(&sealed[..12]).unwrap(),
                aead::Aad::from(b"pepper-preview-v1"),
                &mut payload,
            )
            .map(|json| json.to_vec())
        };
        assert!(open([0; 32]).is_err());
        let bytes = open([0x3c; 32]).unwrap();
        assert!(bytes.len() <= 1500);
        let preview: Value = serde_json::from_slice(&bytes)?;
        assert_eq!(preview["sender"], "Alice");
        assert_eq!(preview["senderId"], from.to_string());
        assert_eq!(
            preview["message"],
            json!({
                "scope": request["inbox"]["scope"], "tag": request["inbox"]["id"],
                "id": id, "createdAt": page.messages[0].created_at, "entry": page.cursor,
            })
        );
        let truncated = preview["body"].as_str().unwrap().strip_suffix('…').unwrap();
        assert!(truncated.starts_with("private canary") && text.starts_with(truncated));

        subscribe(&mut bob, Some(key))?;
        assert_eq!(next(&bob.db, now())?.unwrap().body(), request);
        subscribe(&mut bob, None)?;
        assert!(next(&bob.db, now())?.is_none());
        // A stale provider response cannot retire the replacement subscription.
        finish(&bob.db, job, 410, now())?;
        let entry = bob
            .db
            .query_row("SELECT entry FROM unread", [], |row| row.get(0))?;
        queue(&bob.db, now(), &from.to_string(), "private again", entry)?;
        assert!(
            next(&bob.db, now())?
                .unwrap()
                .body()
                .get("preview")
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn group_alerts_share_the_badge_and_clear_without_losing_a_direct_alert() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut bob = Store::open(&dir.path().join("bob"), Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let phone = bob.test_device()?;
        let mac = bob.test_device()?;
        for (token, route, preview_key) in [(&phone, "a", Some("3c".repeat(32))), (&mac, "b", None)]
        {
            bob.push(
                token,
                Action::Subscribe {
                    route: route.repeat(64),
                    trigger: route.repeat(64),
                    preview_key,
                    badge: true,
                    inbox: true,
                },
            )?;
        }
        alice.submit(b, Uuid::new_v4(), "direct".into(), None)?;
        bob.receive(a, &alice.pending(b)?.unwrap())?;
        let direct = bob.sync_device(&phone, 0)?.inbox.unwrap();
        for _ in 0..2 {
            let job = next(&bob.db, now())?.unwrap();
            finish(&bob.db, job, 204, now())?;
        }

        // Model the receive projection for an author without a DM relationship.
        let group = bob.create_group(Some("Trip ideas"), &[])?;
        let author = iroh::SecretKey::generate().public().to_string();
        bob.db.execute(
            "INSERT INTO group_members(group_id,id,name,pending,position,grant) VALUES(?,?,'Jo',0,1,?)",
            params![group,author,Uuid::new_v4().to_string()],
        )?;
        // A pre-join message stays quiet. Two delayed messages count twice
        // but create just one alert per device, even when replayed.
        let (older, latest) = (Uuid::new_v4(), Uuid::new_v4());
        let tx = bob.db.transaction()?;
        let created = now() - 90_000;
        let mut cursor = 0;
        for (id, body, unread) in [
            (Uuid::new_v4(), "history", false),
            (older, "earlier", true),
            (latest, "camping\ntrip", true),
        ] {
            tx.execute(
                "INSERT INTO group_messages(group_id,sender,id,operation,body,created,unread)
                 VALUES(?1,?2,?3,?3,?4,?5,?6)",
                params![group, author, id.to_string(), body, created, unread],
            )?;
            cursor = tx.last_insert_rowid();
            queue_group(&tx, b, &group, &author, &id.to_string(), body)?;
        }
        queue_group(&tx, b, &group, &author, &older.to_string(), "earlier")?;
        tx.commit()?;
        let page = bob.sync_device(&phone, 0)?;
        assert_eq!(page.unread_count, 3);
        assert_eq!(page.unread_by_peer.len(), 1);
        assert_eq!(page.inbox.unwrap().active.len(), 3);
        for _ in 0..2 {
            let job = next(&bob.db, now())?.unwrap();
            assert_eq!(job.badge, Some(3));
            let wire = job.body();
            assert_private_metadata(
                &wire,
                &[
                    &group,
                    &author,
                    "Trip ideas",
                    "camping",
                    &latest.to_string(),
                ],
            );
            if job.route == "a".repeat(64) {
                let mut sealed = URL_SAFE_NO_PAD.decode(wire["preview"].as_str().unwrap())?;
                let key = aead::LessSafeKey::new(
                    aead::UnboundKey::new(&aead::AES_256_GCM, &[0x3c; 32]).unwrap(),
                );
                let plaintext = key
                    .open_in_place(
                        aead::Nonce::try_assume_unique_for_key(&sealed[..12]).unwrap(),
                        aead::Aad::from(PREVIEW_AAD),
                        &mut sealed[12..],
                    )
                    .unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(plaintext)?,
                    json!({
                        "sender":"Jo","senderId":author,"groupId":group,"groupName":"Trip ideas","body":"camping trip",
                        "message":{
                            "scope": wire["inbox"]["scope"], "tag": wire["inbox"]["id"],
                            "id":latest,"createdAt":created,"entry":cursor,"body":"camping\ntrip"
                        }
                    })
                );
            } else {
                assert!(wire.get("preview").is_none());
            }
            // Leave both alerts queued for retry. Reading should cancel them.
            finish(&bob.db, job, 503, now())?;
        }
        bob.group_receipts(
            &group,
            &[older, latest],
            true,
            Default::default(),
            Default::default(),
        )?;
        for _ in 0..2 {
            let refresh = next(&bob.db, now())?.unwrap();
            assert!(refresh.badge_only);
            assert_eq!(refresh.badge, Some(1));
            assert_eq!(refresh.inbox.as_ref().unwrap().active.len(), 1);
            finish(&bob.db, refresh, 204, now())?;
        }
        let cleared = bob.sync_device(&phone, 0)?.inbox.unwrap();
        assert!(cleared.revision > direct.revision);
        assert_eq!(cleared.active, direct.active);
        assert!(next(&bob.db, now() + 10_000)?.is_none());
        Ok(())
    }

    #[test]
    fn reactions_replace_and_clear_across_devices_without_marking_messages_read() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let mut bob = Store::open(&dir.path().join("bob"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let phone = alice.test_device()?;
        let windows = alice.test_device()?;
        alice.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: Some("3c".repeat(32)),
                badge: true,
                inbox: true,
            },
        )?;
        let id = alice
            .submit(b, Uuid::new_v4(), "private text".into(), None)?
            .id;
        bob.receive(a, &alice.pending(b)?.unwrap())?;
        alice.delivered(id)?;
        bob.submit(a, Uuid::new_v4(), "still unread".into(), None)?;
        alice.receive(b, &bob.pending(a)?.unwrap())?;
        let original = next(&alice.db, now())?.unwrap();
        let unread = original.inbox.as_ref().unwrap().active.clone();
        finish(&alice.db, original, 204, now())?;

        let react = |alice: &mut Store, revision: i64, emoji: Option<&str>| {
            alice.receive_activity(
                b,
                serde_json::from_value(json!({"reactions":[{
                    "revision": revision, "reaction":{"sender":a,"id":id,"emoji":emoji}
                }]}))?,
            )
        };
        react(&mut alice, 1, Some("❤️"))?;
        let alert = next(&alice.db, now())?.unwrap();
        let active = alert.inbox.as_ref().unwrap();
        assert_eq!(active.id.as_ref(), active.active.first());
        assert_eq!(active.active[1..], unread);
        assert_eq!(alert.badge, Some(1));
        let body = alert.body();
        assert_private_metadata(
            &body,
            &["Bob", "❤️", "reaction", "private text", &b.to_string()],
        );
        let mut sealed = URL_SAFE_NO_PAD.decode(body["preview"].as_str().unwrap())?;
        let key =
            aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &[0x3c; 32]).unwrap());
        let nonce = aead::Nonce::try_assume_unique_for_key(&sealed[..12]).unwrap();
        let preview = key
            .open_in_place(
                nonce,
                aead::Aad::from(b"pepper-preview-v1"),
                &mut sealed[12..],
            )
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(preview)?,
            json!({
                "sender":"Bob","senderId":b,"body":"Reacted ❤️ to your message","reaction":true
            })
        );
        let first = alice.sync_device(&windows, 0)?.reaction_alerts[0].entry;
        react(&mut alice, 1, Some("❤️"))?;
        react(&mut alice, 2, Some("❤️"))?;
        assert_eq!(next(&alice.db, now())?.unwrap().event, alert.event);
        react(&mut alice, 3, Some("🔥"))?;
        let seen = |s: &mut Store, entry: i64| {
            s.push(
                &windows,
                serde_json::from_value(json!({"action":"seenReactions","entries":[entry]}))?,
            )
        };
        seen(&mut alice, first)?;
        let page = alice.sync_device(&phone, 0)?;
        assert_eq!(page.reaction_alerts.len(), 1);
        let last = page.reaction_alerts[0].entry;
        assert!(last > first);
        assert_eq!(
            json!(page)["reactionAlerts"],
            json!([{"peer":b,"sender":b,"entry":last,"emoji":"🔥"}])
        );
        seen(&mut alice, last)?;
        let refresh = next(&alice.db, now())?.unwrap();
        assert!(refresh.badge_only);
        assert_eq!(refresh.badge, Some(1));
        assert_eq!(refresh.inbox.as_ref().unwrap().active, unread);
        finish(&alice.db, refresh, 204, now())?;
        assert!(next(&alice.db, now())?.is_none());
        react(&mut alice, 4, Some("👍"))?;
        react(&mut alice, 5, None)?;
        react(&mut alice, 4, Some("👍"))?;
        assert!(alice.sync_device(&windows, 0)?.reaction_alerts.is_empty());
        react(&mut alice, 6, Some("👍"))?;
        alice.delete_message(serde_json::from_value(
            json!({"sender":a,"id":id,"scope":"me"}),
        )?)?;
        assert!(alice.sync_device(&phone, 0)?.reaction_alerts.is_empty());
        Ok(())
    }

    #[test]
    fn incoming_requests_alert_once_per_scoped_device_and_clear_on_resolution() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bob");
        let mut bob = Store::open(&path, Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        let preview = bob.test_device()?;
        let generic = bob.test_device()?;
        let legacy = bob.test_device()?;
        for (device, route, inbox) in [
            (&preview, "a", true),
            (&generic, "b", true),
            (&legacy, "c", false),
        ] {
            bob.push(
                device,
                Action::Subscribe {
                    route: route.repeat(64),
                    trigger: route.repeat(64),
                    preview_key: (device == &preview).then(|| "3c".repeat(32)),
                    badge: true,
                    inbox,
                },
            )?;
        }
        let link = bob.protected_contact_invite()?;
        alice.request_protected_contact(b, &link.code, "Bob", link.pin.as_ref().unwrap())?;
        let claim = alice.contact_request(b)?.unwrap();
        assert!(next(&bob.db, now())?.is_none());
        for _ in 0..2 {
            bob.claim_contact(a, claim.proof, &claim.name, claim.lookup)?;
        }
        drop(bob);
        let mut bob = Store::open(&path, None)?;
        let mut scopes = std::collections::HashSet::new();
        let mut previews = 0;
        for _ in 0..2 {
            let job = next(&bob.db, now())?.unwrap();
            let body = job.body();
            let scope = job.inbox.as_ref().unwrap();
            assert!(scopes.insert(scope.scope.clone()));
            assert_eq!(scope.active, [scope.id.clone().unwrap()]);
            assert_private_metadata(&body, &["Alice", &a.to_string(), &link.code]);
            let mut expected = json!({"route":job.route, "event":job.event, "expires":job.expires,
                "badge":0,"kind":"request","inbox":scope});
            if job.route == "a".repeat(64) {
                assert_eq!(
                    open_preview(&body)?,
                    json!({"sender":"Alice","body":"Sent you a contact request"})
                );
                expected["preview"] = body["preview"].clone();
                previews += 1;
            }
            assert_eq!(body, expected);
            finish(&bob.db, job, 204, now())?;
        }
        assert_eq!(previews, 1);
        assert!(next(&bob.db, now())?.is_none());
        bob.revoke_contact_invite(link.id.as_ref().unwrap())?;
        assert!(
            bob.sync_device(&generic, 0)?
                .inbox
                .unwrap()
                .active
                .is_empty()
        );
        for _ in 0..2 {
            let job = next(&bob.db, now())?.unwrap();
            assert!(job.badge_only);
            let inbox = job.inbox.as_ref().unwrap();
            assert!(scopes.remove(&inbox.scope));
            assert!(inbox.active.is_empty());
            finish(&bob.db, job, 204, now())?;
        }
        assert!(scopes.is_empty());
        assert!(next(&bob.db, now())?.is_none());

        // A signed invitation may be retried after losing an acknowledgement.
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let group = alice.create_group(Some("Weekend"), &[b])?;
        let hello = alice
            .group_jobs()?
            .into_iter()
            .find(|j| j.hello.is_signal())
            .unwrap()
            .hello;
        bob.group_summary(a, &hello)?;
        bob.group_summary(a, &hello)?;
        let page = bob.sync_device(&preview, 0)?;
        assert_eq!(page.unread_count, 0);
        assert_eq!(page.inbox.unwrap().active.len(), 1);
        for _ in 0..2 {
            let job = next(&bob.db, now())?.unwrap();
            assert!(job.request);
            assert_private_metadata(&job.body(), &["Alice", "Weekend", &group]);
            if job.preview.is_some() {
                assert_eq!(
                    open_preview(&job.body())?,
                    json!({"sender":"Alice","body":"Invited you to Weekend"})
                );
            }
            finish(&bob.db, job, 503, now())?;
        }
        bob.respond_group(&group, true)?;
        while let Some(job) = next(&bob.db, now() + 5000)? {
            assert!(job.badge_only);
            finish(&bob.db, job, 204, now())?;
        }
        assert!(
            bob.sync_device(&preview, 0)?
                .inbox
                .unwrap()
                .active
                .is_empty()
        );
        Ok(())
    }

    #[test]
    fn reactions_never_evict_unread_messages_from_full_inboxes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut alice = Store::open(&dir.path().join("a"), Some("Alice"))?;
        let mut bob = Store::open(&dir.path().join("b"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        bob.peer(a, "Alice")?;
        alice.peer(b, "Bob")?;
        let phone = bob.test_device()?;
        bob.push(
            &phone,
            Action::Subscribe {
                route: "a".repeat(64),
                trigger: "b".repeat(64),
                preview_key: None,
                badge: true,
                inbox: true,
            },
        )?;
        for _ in 0..16 {
            let id = alice.submit(b, Uuid::new_v4(), "unread".into(), None)?.id;
            bob.receive(a, &alice.pending(b)?.unwrap())?;
            alice.delivered(id)?;
        }
        let before = bob.sync_device(&phone, 0)?.inbox.unwrap().active;
        let peer = a.to_string();
        for _ in 0..17 {
            reaction(
                &bob.db,
                b,
                &peer,
                &peer,
                &Uuid::new_v4().to_string(),
                Some("❤️"),
            )?;
        }
        let page = bob.sync_device(&phone, 0)?;
        assert_eq!(page.reaction_alerts.len(), 16);
        assert_eq!(page.inbox.unwrap().active, before);
        let start = now();
        for tick in 0..16 {
            let time = start + tick * 3000;
            let job = next(&bob.db, time)?.unwrap();
            assert_eq!(job.badge, Some(16));
            assert!(job.preview.is_none());
            finish(&bob.db, job, 204, time)?;
            assert!(next(&bob.db, time + 2999)?.is_none());
        }
        assert!(next(&bob.db, now())?.is_none());
        // The unread inbox remains full even after dispatch. Later reaction
        // jobs outside its window must not delay a deliverable invitation.
        for _ in 0..15 {
            reaction(
                &bob.db,
                b,
                &peer,
                &peer,
                &Uuid::new_v4().to_string(),
                Some("❤️"),
            )?;
        }
        let mut visitor = Store::open(&dir.path().join("visitor"), Some("Visitor"))?;
        let invite = bob.contact_invite()?;
        visitor.request_contact(b, &invite.code, "Bob")?;
        let claim = visitor.contact_request(b)?.unwrap();
        bob.claim_contact(visitor.account.id, claim.proof, &claim.name, None)?;
        let request = next(&bob.db, now())?.unwrap();
        assert!(request.request);
        assert_eq!(request.badge, Some(16));
        let tags = request.inbox.unwrap().active;
        assert_eq!(&tags[1..], &before[..15]);
        Ok(())
    }

    fn pending_messages(root: &std::path::Path, devices: usize) -> Result<Store> {
        let mut bob = Store::open(&root.join("bob"), Some("Bob"))?;
        let mut alice = Store::open(&root.join("alice"), Some("Alice"))?;
        alice.peer(bob.account.id, "Bob")?;
        bob.peer(alice.account.id, "Alice")?;
        for n in 1..=devices {
            let token = bob.test_device()?;
            bob.push(
                &token,
                Action::Subscribe {
                    route: format!("{n:064x}"),
                    trigger: format!("{:064x}", n + devices),
                    preview_key: None,
                    badge: false,
                    inbox: true,
                },
            )?;
        }
        for _ in 0..2 {
            alice.submit(bob.account.id, Uuid::new_v4(), "message".into(), None)?;
            let wire = alice.pending(bob.account.id)?.unwrap();
            let id = bob.receive(alice.account.id, &wire)?;
            alice.delivered(id)?;
        }
        Ok(bob)
    }

    #[test]
    fn unrelated_refreshes_cannot_starve_unread_messages() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = pending_messages(root.path(), 1)?;
        let start = now();
        let mut alerts = 0;
        // A paired reader keeps advancing the unread state in another chat
        // while a previous request is outstanding. There is ample capacity.
        for tick in 1..=15 {
            let time = start + tick * 4000;
            queue_refresh(&store.db, time)?;
            let job = next(&store.db, time)?.unwrap();
            if !job.badge_only {
                alerts += 1;
            }
            finish(&store.db, job, 204, time)?;
        }
        assert_eq!(alerts, 2);
        Ok(())
    }

    #[tokio::test]
    async fn stalled_device_does_not_block_its_sibling_or_overlap_its_own_requests() -> Result<()> {
        let root = tempfile::tempdir()?;
        let db = Shared::new(pending_messages(root.path(), 2)?);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let worker = dispatch_with(db.clone(), |job| {
            let (release, done) = tokio::sync::oneshot::channel();
            tx.send((
                job.route.clone(),
                job.event.clone(),
                job.badge_only,
                release,
            ))
            .unwrap();
            async move { (job, done.await.unwrap()) }
        });
        let check = async {
            let (slow, _, _, _hold) = rx.recv().await.unwrap();
            let (fast, first, _, release) = rx.recv().await.unwrap();
            assert_ne!(slow, fast);
            db.run(|s| queue_refresh(&s.db, now())).await.unwrap();
            release.send(204).unwrap();
            // A refresh can use its own budget while alerts are cooling down.
            let (route, _, refresh, release) = rx.recv().await.unwrap();
            assert_eq!(route, fast);
            assert!(refresh);
            release.send(204).unwrap();
            let (route, second, refresh, _hold_second) = rx.recv().await.unwrap();
            assert!(!refresh);
            assert_eq!(route, fast);
            assert_ne!(first, second);
        };
        tokio::select! {
            _ = worker => unreachable!(),
            result = tokio::time::timeout(Duration::from_secs(10), check) => result?,
        }
        Ok(())
    }

    #[test]
    fn new_reads_keep_silent_backoff_without_delaying_alerts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = pending_messages(root.path(), 1)?;
        let db = &store.db;
        let start: i64 = db.query_row("SELECT min(due) FROM push_jobs", [], |row| row.get(0))?;
        queue_refresh(db, start)?;
        let update = next(db, start)?.unwrap();
        assert!(update.badge_only);
        let stale_event = update.event.clone();
        // One read replaces the update in flight, another follows the 429.
        queue_refresh(db, start + 50)?;
        finish(db, update, 429, start + 100)?;
        queue_refresh(db, start + 1000)?;
        let alert = next(db, start + 1000)?.unwrap();
        assert!(!alert.badge_only);
        finish(db, alert, 429, start + 1100)?;
        assert!(next(db, start + 3000)?.is_none());
        let latest = next(db, start + 3100)?.unwrap();
        assert!(latest.badge_only);
        assert_ne!(latest.event, stale_event);
        assert_eq!(latest.attempt, 1);
        let event = latest.event.clone();
        queue_refresh(db, start + 3200)?;
        finish(db, latest, 204, start + 3300)?;
        assert_ne!(next(db, start + 3400)?.unwrap().event, event);
        Ok(())
    }

    #[test]
    fn replay_retry_rotation_and_revocation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("bob");
        let mut bob = Store::open(&path, Some("Bob"))?;
        let mut alice = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let (from, to) = (alice.account.id, bob.account.id);
        alice.peer(to, "Bob")?;
        bob.peer(from, "Alice")?;
        let a = bob.test_device()?;
        let b = bob.test_device()?;
        let _off = bob.test_device()?;
        let page = bob.sync(0)?;
        assert!(page.can_enable_push && page.can_preview_push);
        let sub = |s: &mut Store, token: &str, key: &str| {
            s.push(
                token,
                Action::Subscribe {
                    route: "f".repeat(64),
                    trigger: key.repeat(64),
                    preview_key: None,
                    badge: false,
                    inbox: false,
                },
            )
        };
        assert!(sub(&mut bob, "wrong", "a").is_err());
        sub(&mut bob, &a, "a")?;
        sub(&mut bob, &b, "b")?;
        alice.submit(to, Uuid::new_v4(), "private canary".into(), None)?;
        let wire = alice.pending(to)?.unwrap();
        bob.receive(from, &wire)?;
        drop(bob);
        let mut bob = Store::open(&path, None)?;
        bob.receive(from, &wire)?;
        let count = |s: &Store| {
            s.db.query_row("SELECT count(*) FROM push_jobs", [], |r| r.get::<_, i64>(0))
        };
        assert_eq!(count(&bob)?, 2);
        let id = bob.sync(0)?.messages[0].id;
        alice.delivered(id)?;
        alice.edit_message(serde_json::from_value(json!({
            "id":id,"body":"corrected","expectedEditedAt":0
        }))?)?;
        bob.receive_activity(from, alice.next_edit(to)?.unwrap())?;
        assert_eq!(count(&bob)?, 2);
        bob.logout(&b)?;
        assert_eq!(count(&bob)?, 1);
        let job = next(&bob.db, now())?.unwrap();
        assert_eq!(job.credential, "a".repeat(64));
        assert_eq!(
            job.body(),
            json!({"route":"f".repeat(64),"event":job.event,"expires":job.expires})
        );
        let id = job.event.clone();
        finish(&bob.db, job, 503, now())?;
        assert!(next(&bob.db, now())?.is_none());
        let retry = next(&bob.db, now() + 5000)?.unwrap();
        assert_eq!(retry.event, id);
        sub(&mut bob, &a, "c")?;
        finish(&bob.db, retry, 410, now())?;
        assert_eq!(count(&bob)?, 0);
        let entry = bob
            .db
            .query_row("SELECT entry FROM unread", [], |row| row.get(0))?;
        queue(&bob.db, now(), &from.to_string(), "another message", entry)?;
        assert_eq!(count(&bob)?, 1);
        for _ in 0..20 {
            queue(&bob.db, now(), &from.to_string(), "another message", entry)?;
        }
        assert_eq!(count(&bob)?, 8);
        let oldest = next(&bob.db, now())?.unwrap();
        let expected = oldest.event.clone();
        finish(&bob.db, oldest, 429, now())?;
        assert!(next(&bob.db, now())?.is_none());
        assert_eq!(next(&bob.db, now() + 5000)?.unwrap().event, expected);
        queue(
            &bob.db,
            now() + 61000,
            &from.to_string(),
            "another message",
            entry,
        )?;
        assert_eq!(count(&bob)?, 1);
        bob.push(&a, Action::Disable)?;
        assert_eq!(count(&bob)?, 0);
        Ok(())
    }
}
