//! Device-visible state belongs to the authenticated account. Bot publication,
//! personal preferences and conversation read cursors have separate lifetimes.
use super::*;
use serde_json::{Value, json};

pub(super) const SCHEMA: &str = include_str!("bot_ui_device.sql");

#[derive(Deserialize)]
pub(crate) struct Request {
    peer: String,
    #[serde(flatten)]
    command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Sync {},
    Pack {
        id: String,
        revision: i64,
        pack: String,
        offset: usize,
    },
    Select {
        // A missing ID must never silently reset another device to Chat.
        #[serde(deserialize_with = "Option::deserialize")]
        id: Option<String>,
        seq: i64,
    },
    Alerts {
        id: String,
        enabled: bool,
        seq: i64,
    },
    Seen {
        id: String,
        revision: i64,
    },
    Approve {
        id: String,
        enabled: bool,
    },
    AppOnly {
        id: String,
        enabled: bool,
    },
    ActivateApp {
        id: String,
        revision: i64,
    },
    Invoke(bot_ui::Invoke),
}

pub(super) fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row("SELECT revision FROM bot_ui_clock", [], |r| r.get(0))?)
}

fn advance(db: &Connection) -> Result<()> {
    db.execute("UPDATE bot_ui_clock SET revision=revision+1", [])?;
    Ok(())
}

fn find<'a>(views: &'a [Value], id: &str) -> Result<&'a Value> {
    views
        .iter()
        .find(|view| view["id"] == id)
        .ok_or(Denied::BotUnavailable.into())
}

fn approved(view: &Value) -> bool {
    view["approved"] == true
}

fn tab(view: &Value) -> bool {
    view["surface"] == "tab"
}

fn active_app(views: &[Value]) -> Option<&str> {
    views
        .iter()
        .find(|v| v["appOnly"] == true)?
        .get("id")?
        .as_str()
}

fn device_view_revision(view: &Value) -> Result<i64> {
    view["revision"]
        .as_i64()
        .context("Missing bot view revision")
}

// A notice can arrive before its tab in a snapshot. Resolve it only against
// this audience's final, approved placements. Worker keys alone are reusable.
fn link_notices(views: &mut Vec<Value>) {
    if !views.iter().any(|view| view.get("noticeFor").is_some()) {
        return;
    }
    let active = active_app(views);
    let tabs: std::collections::BTreeMap<_, _> = views
        .iter()
        .filter(|v| tab(v) && approved(v) && v["private"] == false)
        .filter_map(|v| {
            let id = v["id"].as_str()?;
            if active.is_some_and(|app| app != id) {
                return None;
            }
            Some((
                format!("notice:{id}"),
                (v["botId"].clone(), v["viewId"].clone(), v["alerts"].clone()),
            ))
        })
        .collect();
    views.retain_mut(|view| {
        let Some(target) = view.get("noticeFor") else {
            return true;
        };
        let Some((bot, key, alerts)) = view["viewId"].as_str().and_then(|id| tabs.get(id)) else {
            return false;
        };
        if view["surface"] != "message" || view["botId"] != *bot || target != key {
            return false;
        }
        view["alerts"] = alerts.clone();
        true
    });
}

impl Store {
    // Check placement on the authoritative store before replication or invoking
    // a callback. Authorization to see this exact view must be checked separately.
    pub(crate) fn ui_approved(&self, peer: &str, id: &str) -> Result<bool> {
        Ok(self
            .db
            .query_row(
                "SELECT v.surface<>'tab'
                 OR (?3 AND v.destination='owner' AND v.actor='' AND json_extract(v.body,'$.appOnly') IS 1)
                 OR EXISTS(SELECT 1 FROM bot_ui_group_app WHERE peer=?1 AND id=?2)
                 OR coalesce(p.approved, ?3)
             FROM bot_ui_views v LEFT JOIN bot_ui_preferences p USING(peer,id)
             WHERE v.peer=?1 AND v.id=?2",
                params![peer, id, !peer.starts_with("group:")],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(false))
    }

    // The creator owns this setting. Both the local snapshot and the
    // per-member projections check placement and live access independently.
    pub(crate) fn ui_group_app_only(&self, peer: &str, id: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_ui_group_app WHERE peer=? AND id=?)",
            [peer, id],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn ui_app_only(&self, peer: &str) -> Result<bool> {
        // Keep ordinary group sends independent of bot and replica lookups.
        if peer.starts_with("group:")
            && !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_ui_group_app WHERE peer=?1)
             OR EXISTS(SELECT 1 FROM group_ui_views WHERE group_id=?1)",
                [peer],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Ok(false);
        }
        Ok(active_app(&self.ui_device_views(peer)?).is_some())
    }

    // A pending tab gets no permanent placement. The app row itself grants
    // access until Restore chat, including for member actions and replication.
    fn activate_group_app(&self, peer: &str, id: &str, revision: i64) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        ensure!(
            peer.starts_with("group:") && self.ui_authority(peer)? == Some(true),
            Denied::Owner
        );
        self.owner(peer)?;
        let views = self.ui_device_views(peer)?;
        let view = find(&views, id)?;
        ensure!(
            view["directAppOnly"] == true && device_view_revision(view)? == revision,
            Denied::BotUnavailable
        );
        ensure!(
            tx.execute(
                "INSERT INTO bot_ui_group_app(peer,id) VALUES(?,?) ON CONFLICT(peer) DO NOTHING",
                [peer, id],
            )? == 1,
            Denied::BotUnavailable
        );
        self.ui_hide_other_notices(peer, id)?;
        self.ui_publish_group(peer, None, id, revision, false)?;
        advance(&tx)?;
        tx.commit()?;
        Ok(())
    }

    fn set_group_app(&self, peer: &str, id: &str, view: &Value, enabled: bool) -> Result<()> {
        self.owner(peer)?;
        ensure!(
            approved(view) && view["canApprove"] == true && view["supportsAppOnly"] == true,
            Denied::BotUnavailable
        );
        let tx = self.db.unchecked_transaction()?;
        let prior: Option<String> = tx
            .query_row(
                "SELECT id FROM bot_ui_group_app WHERE peer=?",
                [peer],
                |r| r.get(0),
            )
            .optional()?;
        let changed = if enabled {
            tx.execute(
                "INSERT INTO bot_ui_group_app(peer,id) VALUES(?,?)
                 ON CONFLICT(peer) DO UPDATE SET id=excluded.id WHERE id<>excluded.id",
                [peer, id],
            )?
        } else {
            tx.execute(
                "DELETE FROM bot_ui_group_app WHERE peer=? AND id=?",
                [peer, id],
            )?
        };
        if changed != 0 {
            // Either Restore chat or switching to a previously added tab
            // can retire a temporary placement. Never replay its old event.
            if let Some(old) = prior
                && !self.ui_approved(peer, &old)?
            {
                tx.execute(
                    "UPDATE bot_ui_preferences SET event=0 WHERE peer=? AND id=?",
                    [peer, &old],
                )?;
                self.ui_retire_tab(peer, &old)?;
                if old != id {
                    self.ui_publish_group(peer, None, &old, 0, false)?;
                }
            }
            if enabled {
                self.ui_hide_other_notices(peer, id)?;
            }
            self.ui_publish_group(peer, None, id, device_view_revision(view)?, false)?;
            advance(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }

    // Runs within the publisher's transaction. A private response for a
    // different participant must never reach this account's event clock.
    pub(crate) fn ui_published(
        &self,
        peer: &str,
        actor: Option<EndpointId>,
        id: &str,
        revision: i64,
        notify: bool,
    ) -> Result<()> {
        let event = notify && self.ui_approved(peer, id)?;
        if peer.starts_with("group:") {
            self.ui_publish_group(peer, actor, id, revision, event)?;
        } else if self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_ui_views WHERE peer=? AND id=? AND surface='tab'
             AND destination='owner' AND json_extract(body,'$.appOnly') IS 1)",
            [peer, id],
            |r| r.get::<_, bool>(0),
        )? {
            self.ui_hide_other_notices(peer, id)?;
        }
        if actor.is_none_or(|member| member == self.account.id) {
            self.ui_received(peer, id, revision, event)?;
        }
        Ok(())
    }

    // Called for this participant's updates only, after storing the view.
    // A quiet repaint advances the snapshot but preserves any unresolved event.
    pub(crate) fn ui_received(
        &self,
        peer: &str,
        id: &str,
        revision: i64,
        notify: bool,
    ) -> Result<()> {
        advance(&self.db)?;
        if notify {
            let received = now();
            let muted = mutes::is_muted(&self.db, peer, received)?;
            let changed = self.db.execute(
                "INSERT INTO bot_ui_preferences(peer,id,event,quiet_event) VALUES(?,?,?,?)
                 ON CONFLICT(peer,id) DO UPDATE SET event=excluded.event,quiet_event=excluded.quiet_event
                 WHERE event<excluded.event AND seen<excluded.event",
                params![peer, id, revision, if muted { revision } else { 0 }],
            )?;
            if changed > 0 {
                // The home node dates a new event once for all paired devices.
                // Reading, muting, replaying and quiet repaints never re-date it.
                self.db.execute(
                    "INSERT INTO bot_ui_activity(peer,id,event,received_ms) VALUES(?,?,?,?)
                     ON CONFLICT(peer,id) DO UPDATE SET event=excluded.event,received_ms=excluded.received_ms",
                    params![peer, id, revision, received],
                )?;
            }
            if changed > 0 && !muted {
                // The inbox rechecks authorization, alerts and unread state
                // against the same device snapshot before enqueueing.
                self.ui_alert(peer, id, revision)?;
            }
        } else if peer.starts_with("group:")
            && !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_ui_views WHERE group_id=?1 AND id=?2)
             OR EXISTS(SELECT 1 FROM bot_ui_views WHERE peer=?1 AND id=?2)",
                params![peer, id],
                |row| row.get::<_, bool>(0),
            )?
        {
            // A replica is replaced wholesale. Test the final projection
            // here to avoid losing selection on every partial update.
            self.db.execute(
                "DELETE FROM bot_ui_selected WHERE peer=? AND id=?",
                [peer, id],
            )?;
            self.db.execute(
                "DELETE FROM bot_ui_preferences WHERE peer=? AND id=?",
                [peer, id],
            )?;
            self.ui_clear_alert(peer, id)?;
        }
        Ok(())
    }

    // A participant's devices never query a remote bot's store directly.
    // The replica has already passed group and author checks, including
    // placement by the creator. Personal preferences never replicate out.
    fn ui_authority(&self, peer: &str) -> Result<Option<bool>> {
        if peer.starts_with("group:") {
            return Ok(self
                .db
                .query_row(
                    "SELECT creator=? FROM group_chats WHERE id=? AND state='joined'",
                    params![self.account.id.to_string(), peer],
                    |r| r.get(0),
                )
                .optional()?);
        }
        let bot: EndpointId = peer.parse().map_err(|_| Denied::Invalid)?;
        ensure!(bot.to_string() == peer, Denied::Invalid);
        Ok(self.bot_contact(bot)?.then_some(true))
    }

    pub(crate) fn ui_device_views(&self, peer: &str) -> Result<Vec<Value>> {
        let Some(authority) = self.ui_authority(peer)? else {
            return Ok(vec![]);
        };
        let mut views = if authority {
            self.ui_views(peer, self.account.id)?
        } else {
            self.ui_replicas(peer)?
        };
        // Blocking a bot is a personal preference. Keep the group's shared
        // surfaces (and their admin controls) intact, but suppress private
        // responses on every device, including alert and action lookups.
        if peer.starts_with("group:") && views.iter().any(|v| v["private"] == true) {
            let blocked = self
                .db
                .prepare_cached("SELECT id FROM bot_contacts WHERE blocked")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<std::collections::BTreeSet<_>>>()?;
            views.retain(|v| {
                v["private"] != true
                    || v["botId"]
                        .as_str()
                        .is_some_and(|bot| !blocked.contains(bot))
            });
        }
        let mut stmt = self.db.prepare_cached(
            "SELECT p.approved,p.alerts,p.event,p.seen,p.event=p.quiet_event,a.received_ms,i.interacted_ms
             FROM bot_ui_preferences p
             LEFT JOIN bot_ui_activity a ON a.peer=p.peer AND a.id=p.id AND a.event=p.event
             LEFT JOIN bot_ui_interactions i ON i.peer=p.peer AND i.id=p.id
             WHERE p.peer=? AND p.id=?",
        )?;
        for view in &mut views {
            let id = view["id"].as_str().context("Missing bot view identifier")?;
            let (placement, alerts, event, seen, quiet, activity, interacted): (
                Option<bool>,
                Option<bool>,
                i64,
                i64,
                bool,
                Option<i64>,
                Option<i64>,
            ) = stmt
                .query_row(params![peer, id], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                })
                .optional()?
                .unwrap_or_default();
            let group = peer.starts_with("group:");
            let supports = tab(view) && view["private"] == false && view["supportsAppOnly"] == true;
            let mut shared_revision = None;
            let mut can_approve = authority && tab(view) && (group || !supports);
            if group && can_approve && let Some((bot,grant))=self.db.query_row(
                "SELECT a.bot,a.grant FROM bot_ui_views v JOIN group_app_routes a USING(destination)
                 WHERE v.peer=? AND v.id=?",params![peer,id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?
                && let Some(app)=self.group_app_details(bot.parse()?,Some(grant.parse()?))? {
                shared_revision=Some(app["revision"].clone());
                can_approve=false;
            }
            // A declaration is never sufficient to change a group. Members
            // get the effective flag only from the creator's projection.
            let active = supports
                && if !group {
                    true
                } else if authority {
                    self.ui_group_app_only(peer, id)?
                } else {
                    view["appOnly"] == true
                };
            let visible = active || !can_approve || placement.unwrap_or(!group);
            if tab(view)
                && view["private"] == false
                && let Some(cursor) = view["cursor"].as_i64()
            {
                let bot = view["botId"].as_str().context("Missing tab author")?;
                let seen = self.ui_seen_cursor(peer, id, bot)?;
                view["seenCursor"] = json!(seen.min(cursor));
            }
            if let Some(shared) = shared_revision {
                view["groupAppRevision"] = shared;
            }
            if supports && !visible {
                view["directAppOnly"] = json!(true);
            }
            if active {
                view["appOnly"] = json!(true);
            } else if let Some(map) = view.as_object_mut() {
                map.remove("appOnly");
            }
            view["canApprove"] = json!(can_approve);
            view["approved"] = json!(visible);
            // Archived cards use the ordinary DM's unread state and alert.
            let interactive = visible && view["archive"] != true;
            view["alerts"] = json!(
                view["archive"] != true && alerts.unwrap_or(active || view["surface"] == "message")
            );
            if interactive && let Some(ms) = activity {
                view["alertAt"] = json!(ms);
            }
            if visible && let Some(ms) = interacted {
                view["interactedAt"] = json!(ms);
            }
            view["unread"] = json!(interactive && event > seen);
            view["notify"] = json!(interactive && !quiet && event == device_view_revision(view)?);
        }
        link_notices(&mut views);
        Ok(views)
    }

    // Called within the accepting transaction on the actor's home only.
    // No alert, unread state, history entry or worker publication is involved.
    pub(crate) fn ui_interacted(&self, peer: &str, id: &str, at: i64) -> Result<()> {
        self.db.execute(
            "INSERT OR IGNORE INTO bot_ui_preferences(peer,id) VALUES(?,?)",
            params![peer, id],
        )?;
        if self.db.execute(
            "INSERT INTO bot_ui_interactions(peer,id,interacted_ms) VALUES(?,?,?)
             ON CONFLICT(peer,id) DO UPDATE SET interacted_ms=excluded.interacted_ms
             WHERE interacted_ms<excluded.interacted_ms",
            params![peer, id, at],
        )? > 0
        {
            advance(&self.db)?;
        }
        Ok(())
    }

    fn ui_seen_cursor(&self, peer: &str, id: &str, bot: &str) -> Result<i64> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT cursor FROM bot_ui_seen_cursors WHERE peer=? AND id=? AND bot=?",
            )?
            .query_row([peer, id, bot], |r| r.get(0))
            .optional()?
            .unwrap_or_default())
    }

    // Revocation clears the baseline too. Simply hiding another tab in App
    // only mode keeps its baseline but retires any transient notices.
    fn ui_retire_tab(&self, peer: &str, id: &str) -> Result<()> {
        self.ui_clear_alert(peer, id)?;
        self.db.execute(
            "DELETE FROM bot_ui_interactions WHERE peer=? AND id=?",
            [peer, id],
        )?;
        self.db.execute(
            "DELETE FROM bot_ui_seen_cursors WHERE peer=? AND id=?",
            [peer, id],
        )?;
        self.ui_retire_notices(peer, id)
    }

    fn ui_hide_other_notices(&self, peer: &str, active: &str) -> Result<()> {
        let tabs = self
            .db
            .prepare_cached(
                "SELECT DISTINCT substr(view_id,8) FROM bot_ui_views
             WHERE peer=? AND surface='message' AND view_id GLOB 'notice:*'
             AND view_id<>('notice:'||?) AND json_type(body,'$.noticeFor')='text'",
            )?
            .query_map([peer, active], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in tabs {
            self.ui_retire_notices(peer, &id)?;
        }
        Ok(())
    }

    // Clear pending alerts before removing their notice rows.
    fn ui_retire_notices(&self, peer: &str, id: &str) -> Result<()> {
        let notices = self
            .db
            .prepare_cached(
                "SELECT id FROM bot_ui_views WHERE peer=? AND view_id=? AND surface='message'
             AND json_type(body,'$.noticeFor')='text'",
            )?
            .query_map(params![peer, format!("notice:{id}")], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for notice in notices {
            self.ui_clear_alert(peer, &notice)?;
        }
        self.ui_clear_notices(peer, id)
    }

    fn ui_placement(&self, peer: &str, id: &str, view: &Value, enabled: bool) -> Result<()> {
        ensure!(
            view["appOnly"] != true || peer.starts_with("group:"),
            Denied::BotUnavailable
        );
        ensure!(view["canApprove"] == true, Denied::Owner);
        if approved(view) == enabled {
            return Ok(());
        }
        let tx = self.db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO bot_ui_preferences(peer,id,approved) VALUES(?,?,?)
             ON CONFLICT(peer,id) DO UPDATE SET approved=excluded.approved,event=0",
            params![peer, id, enabled],
        )?;
        if !enabled {
            tx.execute(
                "DELETE FROM bot_ui_group_app WHERE peer=? AND id=?",
                [peer, id],
            )?;
            self.ui_retire_tab(peer, id)?;
            tx.execute(
                "DELETE FROM bot_ui_selected WHERE peer=? AND id=?",
                [peer, id],
            )?;
        }
        if peer.starts_with("group:") {
            self.owner(peer)?;
            self.ui_publish_group(peer, None, id, device_view_revision(view)?, false)?;
        }
        advance(&tx)?;
        tx.commit()?;
        Ok(())
    }

    fn ui_seen(&self, peer: &str, id: &str, revision: i64, view: &Value) -> Result<()> {
        ensure!(
            approved(view) && (1..=device_view_revision(view)?).contains(&revision),
            Denied::BotUnavailable
        );
        let tx = self.db.unchecked_transaction()?;
        // A delayed acknowledgement must not clear a newer badge or alert.
        let cleared = tx.execute(
            "UPDATE bot_ui_preferences SET seen=?3 WHERE peer=?1 AND id=?2
             AND event>seen AND event<=?3",
            params![peer, id, revision],
        )? > 0;
        if cleared {
            self.ui_clear_alert(peer, id)?;
        }
        // The device acknowledges the exact revision it displayed. Derive
        // the cursor here, never from an input field or a later repaint.
        let mut moved = false;
        let mut queued = false;
        if tab(view)
            && view["private"] == false
            && revision == device_view_revision(view)?
            && let Some(cursor) = view["cursor"].as_i64()
            && view["seenCursor"]
                .as_i64()
                .is_some_and(|seen| seen < cursor)
        {
            let bot = view["botId"].as_str().context("Missing tab author")?;
            tx.execute(
                "INSERT OR IGNORE INTO bot_ui_preferences(peer,id) VALUES(?,?)",
                [peer, id],
            )?;
            moved = tx.execute(
                "INSERT INTO bot_ui_seen_cursors(peer,id,bot,cursor) VALUES(?,?,?,?)
                 ON CONFLICT(peer,id) DO UPDATE SET bot=excluded.bot,cursor=excluded.cursor
                 WHERE bot<>excluded.bot OR cursor<excluded.cursor",
                params![peer, id, bot, cursor],
            )? > 0;
            // Group progress stays local. Only an explicit action carries
            // the participant's position back to a group worker.
            if moved && peer.starts_with("group:") {
                // A member who already saw this exact tab revision during a
                // change window should never be alerted about it afterward.
                tx.execute(
                    "UPDATE bot_ui_preferences SET seen=max(seen,?3) WHERE peer=?1 AND id=?2",
                    params![peer, id, revision],
                )?;
            } else if moved {
                self.ui_queue_seen(peer, id, revision, cursor)?;
                queued = true;
            }
        }
        if cleared || moved {
            advance(&tx)?;
        }
        tx.commit()?;
        if queued {
            self.wake_bots();
        }
        Ok(())
    }

    pub(crate) fn bot_ui_request(&self, token: &str, request: Request) -> Result<Value> {
        let Request { peer, command } = request;
        let (device, mut ack): (String, i64) = self
            .db
            .query_row(
                "SELECT d.id,coalesce(a.ack,0) FROM devices d LEFT JOIN bot_ui_acks a
             ON a.device=d.id AND a.peer=? WHERE d.digest=?",
                params![peer, digest(token.as_bytes())],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        ensure!(!peer.is_empty() && peer.len() <= 128, Denied::Invalid);
        // Activation checks the live snapshot inside its write transaction.
        // Only read the post-commit snapshot for the response in that case.
        if let Command::ActivateApp { id, revision } = &command {
            self.activate_group_app(&peer, id, *revision)?;
        }
        let mut views = self.ui_device_views(&peer)?;
        match command {
            Command::Sync {} | Command::ActivateApp { .. } => (),
            Command::Pack {
                id,
                revision,
                pack,
                offset,
            } => {
                let view = find(&views, &id)?;
                ensure!(
                    approved(view)
                        && view["revision"] == revision
                        && bot_ui::app_pack_hash(view) == Some(pack.as_str()),
                    Denied::BotUnavailable
                );
                let replica = (!self.ui_authority(&peer)?.ok_or(Denied::BotUnavailable)?)
                    .then_some(peer.as_str());
                return Ok(serde_json::to_value(
                    self.read_app_pack(view, replica, offset)?,
                )?);
            }
            Command::Invoke(action) => {
                let view = find(&views, &action.id)?;
                ensure!(approved(view), Denied::BotUnavailable);
                if self.ui_authority(&peer)? == Some(true) {
                    self.ui_invoke_seen(
                        &peer,
                        self.account.id,
                        action,
                        view["seenCursor"].as_i64(),
                    )?;
                    // Return the post-commit views with the new device revision.
                    views = self.ui_device_views(&peer)?;
                } else {
                    self.ui_remote_invoke(&peer, action)?;
                }
            }
            Command::Approve { id, enabled } => {
                ensure!(self.ui_authority(&peer)? == Some(true), Denied::Owner);
                self.ui_placement(&peer, &id, find(&views, &id)?, enabled)?;
                views = self.ui_device_views(&peer)?;
            }
            Command::AppOnly { id, enabled } => {
                ensure!(
                    peer.starts_with("group:") && self.ui_authority(&peer)? == Some(true),
                    Denied::Owner
                );
                self.set_group_app(&peer, &id, find(&views, &id)?, enabled)?;
                views = self.ui_device_views(&peer)?;
            }
            Command::Seen { id, revision } => {
                let view = find(&views, &id)?;
                ensure!(
                    !tab(view) || active_app(&views).is_none_or(|app| app == id),
                    Denied::BotUnavailable
                );
                self.ui_seen(&peer, &id, revision, view)?;
                views = self.ui_device_views(&peer)?;
            }
            Command::Select { seq, .. } | Command::Alerts { seq, .. } => {
                ensure!((1..(1_i64 << 53)).contains(&seq), Denied::Invalid);
                // A lost response must not let an old retry undo another
                // paired device's subsequent explicit choice.
                if seq > ack {
                    let tx = self.db.unchecked_transaction()?;
                    let changed = match command {
                        // Consume a delayed selection from an older/offline
                        // device without replacing the pre-app preference.
                        Command::Select { .. } if active_app(&views).is_some() => 0,
                        Command::Select { id: Some(id), .. } => {
                            let view = find(&views, &id)?;
                            ensure!(tab(view) && approved(view), Denied::BotUnavailable);
                            tx.execute(
                                "INSERT INTO bot_ui_selected(peer,id) VALUES(?,?)
                                 ON CONFLICT(peer) DO UPDATE SET id=excluded.id WHERE id<>excluded.id",
                                params![peer,id],
                            )?
                        }
                        Command::Select { id: None, .. } => {
                            ensure!(self.ui_authority(&peer)?.is_some(), Denied::BotUnavailable);
                            tx.execute("DELETE FROM bot_ui_selected WHERE peer=?", [&peer])?
                        }
                        Command::Alerts { id, enabled, .. } => {
                            let view = find(&views, &id)?;
                            ensure!(
                                approved(view)
                                    && view["archive"] != true
                                    && view.get("noticeFor").is_none(),
                                Denied::BotUnavailable
                            );
                            if !enabled {
                                self.ui_clear_alert(&peer, &id)?;
                                if tab(view) {
                                    let key = format!("notice:{id}");
                                    for notice in views.iter().filter(|v| {
                                        v.get("noticeFor").is_some() && v["viewId"] == key
                                    }) {
                                        self.ui_clear_alert(
                                            &peer,
                                            notice["id"].as_str().context("Missing notice id")?,
                                        )?;
                                    }
                                }
                            }
                            tx.execute(
                                "INSERT INTO bot_ui_preferences(peer,id,alerts) VALUES(?,?,?)
                                 ON CONFLICT(peer,id) DO UPDATE SET alerts=excluded.alerts
                                 WHERE alerts IS NOT excluded.alerts",
                                params![peer, id, enabled],
                            )?
                        }
                        _ => unreachable!(),
                    };
                    if changed > 0 {
                        advance(&tx)?;
                    }
                    tx.execute(
                        "INSERT INTO bot_ui_acks(device,peer,ack) VALUES(?,?,?)
                         ON CONFLICT(device,peer) DO UPDATE SET ack=excluded.ack",
                        params![device, peer, seq],
                    )?;
                    tx.commit()?;
                    ack = seq;
                    views = self.ui_device_views(&peer)?;
                }
            }
        }
        let selected: Option<String> = self
            .db
            .query_row(
                "SELECT id FROM bot_ui_selected WHERE peer=?",
                [&peer],
                |r| r.get(0),
            )
            .optional()?
            .filter(|id: &String| {
                views
                    .iter()
                    .any(|v| v["id"] == id.as_str() && tab(v) && approved(v))
            });
        let selected = active_app(&views).or(selected.as_deref());
        Ok(
            json!({"ok":true, "revision":revision(&self.db)?, "selected":selected, "ack":ack, "views":views}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dashboard() -> Value {
        json!({"id":"dashboard","surface":"tab","title":"Sales","fallback":"View sales",
               "blocks":[{"type":"text","text":"Today"}]})
    }

    #[test]
    fn own_app_interaction_is_immediate_paired_and_never_an_alert() -> Result<()> {
        let (root, store, hub, session) = bot_messages::tests::fixture()?;
        let peer = session.id.to_string();
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let mut view = json!({"id":"list","surface":"tab","title":"Groceries","fallback":"List",
            "blocks":[{"type":"button","actionId":"add","label":"Add"}]});
        store.publish_ui(&session, &"a".repeat(64), "owner", &view, false)?;
        let id = store.ui_device_views(&peer)?[0]["id"].clone();
        let select = json!({"action":"select","peer":peer,"id":id,"seq":1});
        let open = store.bot_ui_request(&phone, serde_json::from_value(select)?)?;
        assert!(open["views"][0].get("interactedAt").is_none());
        let before = store.sync_device(&laptop, 0)?;
        let tap = json!({"action":"invoke","peer":peer,"id":id,"revision":1,"actionId":"add",
            "requestId":Uuid::new_v4(),"fields":{}});
        let mut invalid = tap.clone();
        invalid["actionId"] = json!("unknown");
        assert!(
            store
                .bot_ui_request(&phone, serde_json::from_value(invalid)?)
                .is_err()
        );
        assert!(
            store.ui_device_views(&peer)?[0]
                .get("interactedAt")
                .is_none()
        );
        let start = now();
        let result = store.bot_ui_request(&phone, serde_json::from_value(tap.clone())?)?;
        let at = result["views"][0]["interactedAt"].as_i64().unwrap();
        assert!((start..=now()).contains(&at));
        assert_eq!(result["views"][0]["unread"], false);
        assert_eq!(result["views"][0]["notify"], false);
        assert!(result["views"][0].get("alertAt").is_none());
        let after = store.sync_device(&laptop, 0)?;
        assert_eq!(before.cursor, after.cursor);
        assert_ne!(before.bot_ui_revision, after.bot_ui_revision);
        assert_eq!(json!(after.bot_ui_revision), result["revision"]);
        let sync = json!({"action":"sync","peer":peer});
        let second = store.bot_ui_request(&laptop, serde_json::from_value(sync.clone())?)?;
        assert_eq!(second["views"], result["views"]);
        assert_eq!(second["revision"], result["revision"]);
        let replay = store.bot_ui_request(&phone, serde_json::from_value(tap.clone())?)?;
        assert_eq!(replay, result);
        view["title"] = json!("Updated");
        store.publish_ui(&session, &"b".repeat(64), "owner", &view, false)?;
        let seen = json!({"action":"seen","peer":peer,"id":id,"revision":2});
        store.bot_ui_request(&laptop, serde_json::from_value(seen)?)?;
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub);
        let cold = store.bot_ui_request(&laptop, serde_json::from_value(sync)?)?;
        assert_eq!(cold["views"][0]["interactedAt"], at);
        assert_eq!(cold["views"][0]["unread"], false);
        assert_eq!(
            store.bot_ui_request(&phone, serde_json::from_value(tap.clone())?)?["revision"],
            cold["revision"]
        );
        let mut next = tap;
        next["requestId"] = json!(Uuid::new_v4());
        assert!(
            store
                .bot_ui_request(&phone, serde_json::from_value(next.clone())?)
                .is_err()
        );
        next["revision"] = json!(2);
        let again = store.bot_ui_request(&phone, serde_json::from_value(next)?)?;
        assert!(again["views"][0]["interactedAt"].as_i64().unwrap() > at);
        store.withdraw_ui(&session, &"c".repeat(64), "owner", "tab", "list")?;
        store.publish_ui(&session, &"d".repeat(64), "owner", &view, false)?;
        assert!(
            store.ui_device_views(&peer)?[0]
                .get("interactedAt")
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn bot_ui_device_seen_uses_live_content_and_survives_a_quiet_upgrade() -> Result<()> {
        let (root, store, hub, session) = bot_messages::tests::fixture()?;
        let bot = session.id;
        let peer = bot.to_string();
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let mut view = dashboard();
        store.publish_ui(&session, &"a".repeat(64), "owner", &view, false)?;
        let id = store.ui_device_views(&peer)?[0]["id"].clone();
        let select = json!({"action":"select","peer":peer,"id":id,"seq":1});
        store.bot_ui_request(&laptop, serde_json::from_value(select)?)?;
        // Simulate a previous archive with an existing placement but no
        // content progress. Installing the schema must preserve that choice.
        store.db.execute_batch(
            "DROP TRIGGER bot_ui_forget_cursor_seat; DROP TABLE bot_ui_seen_cursors;",
        )?;
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub);
        view["cursor"] = json!(12);
        let first = store.publish_ui(&session, &"b".repeat(64), "owner", &view, false)?;
        view["cursor"] = json!(17);
        let current = store.publish_ui(&session, &"c".repeat(64), "owner", &view, false)?;
        let seen = |revision| {
            serde_json::from_value(json!({"action":"seen","peer":peer,"id":id,"revision":revision}))
        };
        let forged =
            json!({"action":"seen","peer":peer,"id":id,"revision":current,"seenCursor":90});
        assert!(serde_json::from_value::<Request>(forged).is_err());
        let before = store.sync_device(&laptop, 0)?;
        let stale = store.bot_ui_request(&phone, seen(first)?)?;
        assert_eq!(stale["views"][0]["seenCursor"], 0);
        assert_eq!(stale["views"][0]["unread"], false);
        assert!(store.next_ui_seen(bot)?.is_none());
        let marked = store.bot_ui_request(&phone, seen(current)?)?;
        let after = store.sync_device(&laptop, 0)?;
        assert_ne!(before.bot_ui_revision, after.bot_ui_revision);
        assert_eq!(before.cursor, after.cursor);
        let retry = store.bot_ui_request(&laptop, seen(current)?)?;
        assert_eq!(retry["selected"], id);
        assert_eq!(retry["views"][0]["seenCursor"], 17);
        assert_eq!(retry["revision"], marked["revision"]);
        assert_eq!(store.next_ui_seen(bot)?.unwrap()["seenCursor"], 17);
        store.withdraw_ui(&session, &"d".repeat(64), "owner", "tab", "dashboard")?;
        store.publish_ui(&session, &"e".repeat(64), "owner", &view, false)?;
        assert!(store.bot_ui_request(&phone, seen(current)?).is_err());
        assert!(store.next_ui_seen(bot)?.is_none());
        assert_eq!(store.ui_device_views(&peer)?[0]["seenCursor"], 0);
        Ok(())
    }

    #[test]
    fn bot_ui_device_notices_follow_tab_mute_and_expire_with_placement() -> Result<()> {
        let (root, store, hub, session) = bot_messages::tests::fixture()?;
        let peer = session.id.to_string();
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let mut view = dashboard();
        store.publish_ui(&session, &"1".repeat(64), "owner", &view, false)?;
        let tab_id = store.ui_device_views(&peer)?[0]["id"].clone();
        let mute = |enabled, seq: i64| {
            serde_json::from_value(
                json!({"action":"alerts","peer":peer,"id":tab_id,"enabled":enabled,"seq":seq}),
            )
        };
        store.bot_ui_request(&phone, mute(true, 1)?)?;
        let payload = json!({"noticeFor":"dashboard","text":"Sales updated"});
        store.publish_app_notice(&session, &"2".repeat(64), "owner", &payload, true)?;
        let views = store.ui_device_views(&peer)?;
        let notice = views
            .iter()
            .find(|v| v["noticeFor"] == "dashboard")
            .unwrap();
        assert!(notice["alerts"] == true && notice["unread"] == true);
        let id = notice["id"].as_str().unwrap();
        let first = notice["alertAt"].as_i64().unwrap();
        assert!(first >= notice["created"].as_i64().unwrap() * 1000);
        std::thread::sleep(std::time::Duration::from_millis(3));
        store.publish_app_notice(&session, &"2".repeat(64), "owner", &payload, true)?;
        assert_eq!(find(&store.ui_device_views(&peer)?, id)?["alertAt"], first);

        // Same notice, new event. The paired device sees activity without a message.
        let before = store.sync_device(&laptop, 0)?;
        let rev = store.publish_app_notice(&session, &"6".repeat(64), "owner", &payload, true)?;
        let after = store.sync_device(&laptop, 0)?;
        assert_eq!(before.cursor, after.cursor);
        assert_ne!(before.bot_ui_revision, after.bot_ui_revision);
        let event = find(&store.ui_device_views(&peer)?, id)?.clone();
        assert!(event["alertAt"].as_i64().unwrap() > first);
        assert_eq!(event["created"], notice["created"]);
        let seen = json!({"action":"seen","peer":peer,"id":id,"revision":rev});
        store.bot_ui_request(&phone, serde_json::from_value(seen)?)?;
        let get = json!({"action":"sync","peer":peer});
        let page = store.bot_ui_request(&laptop, serde_json::from_value(get)?)?;
        let read = find(page["views"].as_array().unwrap(), id)?;
        assert_eq!(read["unread"], false);
        assert_eq!(read["alertAt"], event["alertAt"]);

        // An older archive has a publication clock but no activity table.
        let published: i64 =
            store
                .db
                .query_row("SELECT updated FROM bot_ui_views WHERE id=?", [id], |r| {
                    r.get(0)
                })?;
        store.db.execute_batch("DROP TABLE bot_ui_activity;")?;
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub);
        assert_eq!(
            find(&store.ui_device_views(&peer)?, id)?["alertAt"],
            published
        );
        view["title"] = json!("Quiet revision");
        store.publish_ui(&session, &"7".repeat(64), "owner", &view, false)?;
        assert_eq!(
            find(&store.ui_device_views(&peer)?, id)?["alertAt"],
            published
        );
        store.bot_ui_request(&phone, mute(false, 2)?)?;
        let refreshed = store.ui_device_views(&peer)?;
        assert_eq!(
            find(&refreshed, notice["id"].as_str().unwrap())?["alerts"],
            false
        );
        let hiding = json!({"action":"approve","peer":peer,"id":tab_id,"enabled":false});
        store.bot_ui_request(&laptop, serde_json::from_value(hiding)?)?;
        assert_eq!(store.ui_device_views(&peer)?.len(), 1);
        let restore = json!({"action":"approve","peer":peer,"id":tab_id,"enabled":true});
        store.bot_ui_request(&laptop, serde_json::from_value(restore)?)?;
        assert_eq!(store.ui_device_views(&peer)?.len(), 1);
        store.publish_app_notice(&session, &"3".repeat(64), "owner", &payload, true)?;
        view["id"] = json!("other");
        view["appOnly"] = json!(true);
        store.publish_ui(&session, &"4".repeat(64), "owner", &view, false)?;
        store.withdraw_ui(&session, &"5".repeat(64), "owner", "tab", "other")?;
        assert_eq!(store.ui_device_views(&peer)?.len(), 1);
        Ok(())
    }

    #[test]
    fn bot_ui_device_direct_app_overrides_old_placement_but_preserves_mute() -> Result<()> {
        let (root, store, hub, session) = bot_messages::tests::fixture()?;
        let bot = session.id;
        let peer = bot.to_string();
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let mut view = dashboard();
        store.publish_ui(&session, &"a".repeat(64), "owner", &view, false)?;
        let id = store.ui_device_views(&peer)?[0]["id"].clone();
        let remove = json!({"action":"approve","peer":peer,"id":id,"enabled":false});
        store.bot_ui_request(&phone, serde_json::from_value(remove.clone())?)?;
        view["appOnly"] = json!(true);
        let before = store.sync_device(&phone, 0)?;
        store.publish_ui(&session, &"b".repeat(64), "owner", &view, true)?;
        let after = store.sync_device(&laptop, 0)?;
        assert_ne!(before.bot_ui_revision, after.bot_ui_revision);
        assert_eq!(before.cursor, after.cursor);
        let delayed = json!({"action":"select","peer":peer,"id":null,"seq":2});
        let result = store.bot_ui_request(&phone, serde_json::from_value(delayed)?)?;
        assert_eq!(result["ack"], 2);
        assert_eq!(result["selected"], id);
        let tab = &result["views"][0];
        assert_eq!(tab["canApprove"], false);
        assert_eq!(tab["approved"], true);
        assert_eq!(tab["alerts"], true);
        assert_eq!(tab["unread"], true);
        let alert_at = tab["alertAt"].as_i64().unwrap();
        view["title"] = json!("Quiet revision");
        store.publish_ui(&session, &"e".repeat(64), "owner", &view, false)?;
        assert_eq!(store.ui_device_views(&peer)?[0]["alertAt"], alert_at);
        assert!(
            store
                .bot_ui_request(&phone, serde_json::from_value(remove)?)
                .is_err()
        );
        let mute = json!({"action":"alerts","peer":peer,"id":id,"enabled":false,"seq":3});
        store.bot_ui_request(&phone, serde_json::from_value(mute)?)?;
        drop(store);
        let mut store = Store::open(&root.path().join("archive"), None)?;
        store.bots = Some(hub);
        store.publish_ui(&session, &"c".repeat(64), "owner", &view, true)?;
        let get = json!({"action":"sync","peer":peer});
        let page = store.bot_ui_request(&laptop, serde_json::from_value(get)?)?;
        assert_eq!(page["selected"], id);
        assert_eq!(page["views"][0]["alerts"], false);
        assert_eq!(page["views"][0]["unread"], true);
        store.block_bot(bot, true)?;
        assert!(store.ui_device_views(&peer)?.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn bot_ui_device_group_app_requires_distinct_approval_and_activation() -> Result<()> {
        let (root, mut store, hub, session) = bot_messages::tests::fixture()?;
        let bot = session.id;
        let phone = store.test_device()?;
        let laptop = store.test_device()?;
        let group = store.create_bot_group(bot, "Sales", Uuid::new_v4())?;
        let db = Shared::new(Store::open(&root.path().join("archive"), None)?);
        hub.attach(&db).await?;
        db.admin_add_group_bot(bot, group.clone(), Uuid::new_v4())
            .await?;
        let grant = store.posting_seat(&group, bot)?.unwrap().0;
        let dest = store
            .set_group_posting(&group, bot, grant, true, None)?
            .unwrap();
        let mut app = dashboard();
        app["appOnly"] = json!(true);
        store.publish_ui(&session, &"a".repeat(64), &dest, &app, false)?;
        let id = store.ui_device_views(&group)?[0]["id"].clone();
        let toggle = |action: &str, enabled: bool| {
            serde_json::from_value(json!({"action":action,"peer":group,"id":id,"enabled":enabled}))
        };
        assert!(
            store
                .bot_ui_request(&phone, toggle("appOnly", true)?)
                .is_err()
        );
        store.bot_ui_request(&phone, toggle("approve", true)?)?;
        assert!(!store.ui_app_only(&group)?);
        let page = store.bot_ui_request(&phone, toggle("appOnly", true)?)?;
        assert_eq!(page["selected"], id);
        assert_eq!(page["views"][0]["canApprove"], true);
        assert!(store.ui_app_only(&group)?);
        let delayed = json!({"action":"select","peer":group,"id":id,"seq":7});
        let result = store.bot_ui_request(&laptop, serde_json::from_value(delayed)?)?;
        assert_eq!(result["ack"], 7);
        let restored = store.bot_ui_request(&phone, toggle("appOnly", false)?)?;
        assert!(restored["selected"].is_null());
        assert_eq!(restored["views"][0]["approved"], true);
        store.bot_ui_request(&phone, toggle("appOnly", true)?)?;
        store.bot_ui_request(&phone, toggle("approve", false)?)?;
        store.bot_ui_request(&phone, toggle("approve", true)?)?;
        assert!(!store.ui_app_only(&group)?);
        store.bot_ui_request(&phone, toggle("appOnly", true)?)?;
        store.withdraw_ui(&session, &"b".repeat(64), &dest, "tab", "dashboard")?;
        assert!(!store.ui_group_app_only(&group, id.as_str().unwrap())?);
        Ok(())
    }

    #[tokio::test]
    async fn bot_ui_device_block_suppresses_private_group_responses_only() -> Result<()> {
        let (root, mut store, hub, session) = bot_messages::tests::fixture()?;
        let bot = session.id;
        let device = store.test_device()?;
        let group = store.create_bot_group(bot, "Poll", Uuid::new_v4())?;
        let db = Shared::new(Store::open(&root.path().join("archive"), None)?);
        hub.attach(&db).await?;
        db.admin_add_group_bot(bot, group.clone(), Uuid::new_v4())
            .await?;
        let grant = store.posting_seat(&group, bot)?.unwrap().0;
        let destination = store
            .set_group_posting(&group, bot, grant, true, None)?
            .unwrap();
        let card = json!({"id":"ballot","surface":"message","title":"Poll","fallback":"Choose",
            "blocks":[{"type":"button","label":"Vote","actionId":"vote"}]});
        store.publish_ui(&session, &"1".repeat(64), &destination, &card, false)?;
        let id = store.ui_device_views(&group)?[0]["id"].clone();
        let vote = |id: &Value| {
            serde_json::from_value(json!({"action":"invoke","peer":group,
            "id":id,"revision":1,"requestId":Uuid::new_v4(),"actionId":"vote","fields":{}}))
        };
        store.bot_ui_request(&device, vote(&id)?)?;
        let event = store.next_ui_action(bot)?.unwrap();
        let actor = event["actorGrant"].as_str().unwrap();
        store.publish_ui(&session, &"2".repeat(64), actor, &card, true)?;
        let views = store.ui_device_views(&group)?;
        assert_eq!(views.len(), 2);
        let private = &views.iter().find(|v| v["private"] == true).unwrap()["id"];
        assert!(
            views
                .iter()
                .any(|v| v["id"] == *private && v["unread"] == true)
        );
        let before = revision(&store.db)?;
        store.block_bot(bot, true)?;
        assert!(revision(&store.db)? > before);
        let remaining = store.ui_device_views(&group)?;
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["id"], id);
        assert!(store.bot_ui_request(&device, vote(private)?).is_err());
        store.publish_ui(&session, &"3".repeat(64), actor, &card, true)?;
        store.block_bot(bot, false)?;
        assert!(
            store
                .ui_device_views(&group)?
                .iter()
                .all(|v| v["unread"] == false)
        );
        Ok(())
    }
}
