//! One account's bounded device inbox. Never resolve the audience from an
//! alert request. Only the local account's authorized, unread views qualify.
use super::*;

pub(super) fn initialize(db: &mut Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS bot_ui_alerts(
            entry INTEGER PRIMARY KEY, peer TEXT NOT NULL, id TEXT NOT NULL,
            revision INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT -1, UNIQUE(peer,id)
         ) STRICT;
         CREATE TRIGGER IF NOT EXISTS bot_ui_alert_added AFTER INSERT ON bot_ui_alerts BEGIN
            UPDATE unread_clock SET revision=revision+1;
         END;
         CREATE TRIGGER IF NOT EXISTS bot_ui_alert_removed AFTER DELETE ON bot_ui_alerts BEGIN
            UPDATE unread_clock SET revision=revision+1;
         END;",
    )?;
    if !db.column_exists(None, "push_jobs", "bot_entry")? {
        let tx = db.transaction()?;
        tx.execute_batch(
            "ALTER TABLE push_jobs ADD COLUMN bot_entry INTEGER REFERENCES bot_ui_alerts(entry) ON DELETE CASCADE;
             CREATE INDEX pending_bot_ui_alerts ON push_jobs(bot_entry);",
        )?;
        tx.commit()?;
    }
    Ok(())
}

// Notice IDs identify an audience-specific event. The only destination
// they can open is the same live, approved tab in this account's projection.
fn destination<'a>(views: &'a [Value], view: &'a Value, revision: i64) -> Option<&'a str> {
    if view["approved"] != true
        || view["alerts"] != true
        || view["unread"] != true
        || view["revision"].as_i64()? < revision
    {
        return None;
    }
    let target = if let Some(key) = view.get("noticeFor") {
        // Unlike a quiet tab repaint, replacing a notice invalidates its
        // old text and locator even if the new revision requests no alert.
        if view["surface"] != "message" || view["revision"] != revision {
            return None;
        }
        let id = view["viewId"].as_str()?.strip_prefix("notice:")?;
        views.iter().find(|tab| {
            tab["id"] == id
                && tab["viewId"] == *key
                && tab["botId"] == view["botId"]
                && tab["surface"] == "tab"
                && tab["private"] == false
                && tab["approved"] == true
                && tab["alerts"] == true
        })?
    } else if view["surface"] == "message" || view["surface"] == "tab" {
        view
    } else {
        return None;
    };
    if target["appOnly"] != true && views.iter().any(|v| v["appOnly"] == true) {
        return None;
    }
    target["id"].as_str()
}

fn resolve<'a>(views: &'a [Value], id: &str, revision: i64) -> Option<&'a str> {
    destination(views, views.iter().find(|v| v["id"] == id)?, revision)
}

// iOS treats a leading location marker as a pin instead of a bot
// notification. Never send it to the extension as a location payload.
fn preview_text(raw: &str) -> String {
    let line = raw.replace(
        |c: char| c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'),
        " ",
    );
    let text = line.trim();
    if text.is_empty() || text.len() > 256 {
        "New update".to_owned()
    } else if text.starts_with("📍 Location") {
        "Location".to_owned()
    } else {
        text.to_owned()
    }
}

impl Store {
    pub(crate) fn ui_clear_alert(&self, peer: &str, id: &str) -> Result<()> {
        if self.db.execute(
            "DELETE FROM bot_ui_alerts WHERE peer=? AND id=?",
            [peer, id],
        )? != 0
        {
            refresh_routes(&self.db, now(), false)?;
        }
        Ok(())
    }

    pub(crate) fn ui_alert(&self, peer: &str, id: &str, revision: i64) -> Result<()> {
        let views = self.ui_device_views(peer)?;
        let Some(view) = views.iter().find(|v| {
            v["id"] == id
                && v["revision"] == revision
                && v["notify"] == true
                && destination(&views, v, revision).is_some()
        }) else {
            return Ok(());
        };
        // The home already checked the audience. Only this account's inbox
        // subscriptions are eligible, never any of the other group members.
        let title = view["botName"].as_str().unwrap_or("Pepper");
        let text;
        let body = if view.get("noticeFor").is_some() || view["direct"] == true {
            text = preview_text(view["fallback"].as_str().unwrap_or(""));
            text.as_str()
        } else if view["private"] == true {
            "Private update"
        } else if view["surface"] == "tab" && peer.starts_with("group:") {
            text = preview_text(&format!(
                "{} updated",
                view["title"].as_str().unwrap_or("Tab")
            ));
            text.as_str()
        } else if view["surface"] == "tab" {
            "Updated a tab"
        } else {
            "New update"
        };
        queue(&self.db, peer, id, revision, title, body, now())
    }

    // Recheck on every attempt and when view/access state changes after
    // delivery. A silent repaint doesn't consume a prior notification.
    pub(super) fn reconcile_bot_ui_alerts(&self, time: i64) -> Result<()> {
        let pending = self.db.prepare_cached(
            "SELECT a.entry,a.peer,a.id,a.revision,c.revision FROM bot_ui_alerts a CROSS JOIN bot_ui_clock c
             WHERE a.checked<>c.revision OR EXISTS(
               SELECT 1 FROM push_jobs j WHERE j.bot_entry=a.entry AND j.due<=?)"
        )?.query_map([time], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,
            r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if pending.is_empty() {
            return Ok(());
        }
        let tx = self
            .db
            .is_autocommit()
            .then(|| self.db.unchecked_transaction())
            .transpose()?;
        for (entry, peer, id, revision, clock) in pending {
            if self
                .ui_device_views(&peer)
                .is_ok_and(|views| resolve(&views, &id, revision).is_some())
            {
                self.db.execute(
                    "UPDATE bot_ui_alerts SET checked=? WHERE entry=? AND checked<>?",
                    params![clock, entry, clock],
                )?;
            } else {
                self.ui_clear_alert(&peer, &id)?;
            }
        }
        if let Some(tx) = tx {
            tx.commit()?;
        }
        Ok(())
    }

    // A tag is a locator, never an authorization. Bind it to the exact live
    // subscription and re-evaluate the grant before returning even a peer ID.
    pub(super) fn open_bot_alert(
        &self,
        token: &str,
        tag: &str,
    ) -> Result<Option<(String, String)>> {
        ensure!(valid(tag), Denied::Invalid);
        let secret = self.db.query_row(
            "SELECT inbox_key FROM devices d LEFT JOIN push_routes p ON d.id=p.device AND p.preview_key IS NOT NULL
             WHERE d.digest=?", [digest(token.as_bytes())], |r|r.get::<_,Option<[u8;32]>>(0))
            .optional()?.ok_or(Denied::Auth)?;
        let Some(secret) = secret else {
            return Ok(None);
        };
        let tags = InboxTags::new(&secret);
        if !tag.starts_with(&tags.scope()) {
            return Ok(None);
        }
        let mut query = self
            .db
            .prepare("SELECT entry,peer,id,revision FROM bot_ui_alerts")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            if tags.message(row.get(0)?) != tag[32..] {
                continue;
            }
            let (peer, id, revision) = (
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get(3)?,
            );
            let views = self.ui_device_views(&peer)?;
            return Ok(resolve(&views, &id, revision).map(|tab| (peer, tab.to_owned())));
        }
        // Ordinary sales posts still alert in app mode. Only resolve a
        // current inbox entry, and only to the active authorized tab.
        let inbox = Inbox::snapshot(&self.db, &secret, None)?;
        if inbox.active.iter().any(|id| id == &tag[32..]) {
            let mut recent = self.db.prepare(
                "SELECT entry,sender FROM unread WHERE quiet=0 UNION ALL
                 SELECT a.entry,m.group_id FROM group_alerts a JOIN group_messages m ON m.id=a.message WHERE a.quiet=0
                 UNION ALL SELECT entry,peer FROM reaction_alerts ORDER BY entry DESC LIMIT 16")?;
            let mut rows = recent.query([])?;
            while let Some(row) = rows.next()? {
                if tags.message(row.get(0)?) == tag[32..] {
                    let peer: String = row.get(1)?;
                    if self.ui_app_only(&peer)? {
                        let views = self.ui_device_views(&peer)?;
                        if let Some(id) = views
                            .iter()
                            .find(|v| v["appOnly"] == true && v["alerts"] == true)
                            .and_then(|v| v["id"].as_str())
                        {
                            return Ok(Some((peer, id.to_owned())));
                        }
                    }
                }
            }
        }
        Ok(None)
    }

    // Re-evaluate at dispatch, including retries of alerts originally
    // queued in chat mode. Never mark the archived transcript as read.
    pub(super) fn next_app_push(&self, time: i64, busy: &[String]) -> Result<Option<Job>> {
        let Some(mut job) = next_available(&self.db, time, busy)? else {
            return Ok(None);
        };
        let mut candidates = self.db.prepare_cached(
            "SELECT peer FROM bot_ui_group_app
             UNION SELECT group_id FROM group_ui_views WHERE json_extract(projection,'$.view.appOnly') IS 1
             UNION SELECT peer FROM bot_ui_views WHERE destination='owner' AND actor='' AND surface='tab'
                 AND json_extract(body,'$.appOnly') IS 1")?;
        let mut hidden = std::collections::HashMap::new();
        for peer in candidates.query_map([], |r| r.get::<_, String>(0))? {
            let peer = peer?;
            if let Some(view) = self
                .ui_device_views(&peer)?
                .into_iter()
                .find(|v| v["appOnly"] == true)
            {
                hidden.insert(
                    peer,
                    (
                        view["alerts"] == true,
                        view["botName"].as_str().unwrap_or("Pepper").to_owned(),
                    ),
                );
            }
        }
        // A conversation mute supersedes a tab's preference. Count each
        // hidden transcript once even when app-only and muted overlap.
        let muted = self
            .db
            .prepare_cached("SELECT peer FROM chat_mutes WHERE until=-1 OR until>?")?
            .query_map([time], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
        if hidden.is_empty() && muted.is_empty() {
            return Ok(Some(job));
        }
        let peers = serde_json::to_string(&hidden.keys().chain(&muted).collect::<Vec<_>>())?;
        if let Some(count) = &mut job.badge {
            *count -= self.db.query_row(
                "SELECT (SELECT count(*) FROM unread WHERE sender IN (SELECT value FROM json_each(?1)))
                     + (SELECT count(*) FROM group_alerts a JOIN group_messages m ON m.id=a.message
                     WHERE m.group_id IN (SELECT value FROM json_each(?1)))",
                [&peers], |r| r.get::<_,i64>(0))?;
        }
        if !job.badge_only {
            let key = self.db.query_row(
                "SELECT p.preview_key,coalesce(u.sender,m.group_id,r.peer,b.peer) FROM push_jobs j JOIN push_routes p USING(device)
                 LEFT JOIN unread u ON u.entry=j.unread_entry
                 LEFT JOIN group_alerts a ON a.entry=j.group_entry
                 LEFT JOIN group_messages m ON m.id=a.message
                 LEFT JOIN reaction_alerts r ON r.entry=j.reaction_entry
                 LEFT JOIN bot_ui_alerts b ON b.entry=j.bot_entry
                 WHERE j.event=? AND (coalesce(u.sender,m.group_id,r.peer) IN (SELECT value FROM json_each(?))
                     OR b.peer IN (SELECT peer FROM chat_mutes WHERE until=-1 OR until>?))",
                params![job.event,peers,time], |r| Ok((r.get::<_,Option<[u8;32]>>(0)?,r.get::<_,String>(1)?))).optional()?;
            if let Some((key, peer)) = key {
                let Some((true, title)) = hidden.get(&peer).filter(|_| !muted.contains(&peer))
                else {
                    self.db
                        .execute("DELETE FROM push_jobs WHERE event=?", [&job.event])?;
                    return Ok(None);
                };
                job.preview = key.and_then(|key| {
                    let inbox = job.inbox.as_ref()?;
                    let payload = json!({"sender":title,"body":"New update",
                        "botTag":inbox.scope.clone()+inbox.id.as_ref()?});
                    encrypt(&key, serde_json::to_vec(&payload).ok()?)
                });
            }
        }
        Ok(Some(job))
    }
}

fn queue(
    db: &Connection,
    peer: &str,
    id: &str,
    revision: i64,
    title: &str,
    body: &str,
    time: i64,
) -> Result<()> {
    db.execute(
        "DELETE FROM bot_ui_alerts WHERE peer=? AND id=? AND revision<?",
        params![peer, id, revision],
    )?;
    let Some(entry) = db.query_row(
        "INSERT OR IGNORE INTO bot_ui_alerts(entry,peer,id,revision)
         SELECT revision+1,?1,?2,?3 FROM unread_clock WHERE EXISTS(SELECT 1 FROM push_routes WHERE inbox_key IS NOT NULL)
         RETURNING entry", params![peer,id,revision], |r|r.get::<_,i64>(0)
    ).optional()? else {return Ok(())};
    db.execute("DELETE FROM bot_ui_alerts WHERE entry IN (SELECT entry FROM bot_ui_alerts ORDER BY entry DESC LIMIT -1 OFFSET 16)",[])?;
    let mut routes = db.prepare(
        "SELECT device,preview_key,inbox_key FROM push_routes WHERE inbox_key IS NOT NULL",
    )?;
    let mut rows = routes.query([])?;
    while let Some(route) = rows.next()? {
        let device: String = route.get(0)?;
        let key: Option<[u8; 32]> = route.get(1)?;
        let tags = InboxTags::new(&route.get(2)?);
        // No senderId, groupId or transcript hint. Even legacy extensions
        // cannot attach public quick replies or cache this as a chat message.
        let preview = key.and_then(|key| {
            let payload =
                json!({"sender":title,"body":body,"botTag":tags.scope()+&tags.message(entry)});
            let bytes = serde_json::to_vec(&payload).ok()?;
            (bytes.len() <= MAX_JSON).then(|| encrypt(&key, bytes))?
        });
        db.execute(
            "INSERT INTO push_jobs(event,device,expires,due,preview,bot_entry)
             VALUES(lower(hex(randomblob(32))),?1,?2+60000,?2,?3,?4)",
            params![device, time, preview, entry],
        )?;
    }
    trim_jobs(db)
}
