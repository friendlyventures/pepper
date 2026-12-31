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

fn eligible(view: &Value, id: &str, revision: i64) -> bool {
    view["id"] == id
        && view["revision"].as_i64().is_some_and(|r| r >= revision)
        && view["approved"] == true
        && view["alerts"] == true
        && view["unread"] == true
        && (view["surface"] == "tab" || view["surface"] == "message")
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
        let Some(view) = self.ui_device_views(peer)?.into_iter().find(|v| {
            eligible(v, id, revision) && v["revision"] == revision && v["notify"] == true
        }) else {
            return Ok(());
        };
        // The home already checked the audience. Only this account's inbox
        // subscriptions are eligible, never any of the other group members.
        let title = view["botName"].as_str().unwrap_or("Pepper");
        let body = if view["private"] == true {
            "Private update"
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
                .is_ok_and(|views| views.iter().any(|v| eligible(v, &id, revision)))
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
            if self
                .ui_device_views(&peer)
                .is_ok_and(|views| views.iter().any(|v| eligible(v, &id, revision)))
            {
                return Ok(Some((peer, id)));
            }
        }
        Ok(None)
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
