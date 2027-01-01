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
                self.ui_clear_alert(peer, &old)?;
                if old != id {
                    self.ui_publish_group(peer, None, &old, 0, false)?;
                }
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
            let changed = self.db.execute(
                "INSERT INTO bot_ui_preferences(peer,id,event) VALUES(?,?,?)
                 ON CONFLICT(peer,id) DO UPDATE SET event=excluded.event
                 WHERE event<excluded.event",
                params![peer, id, revision],
            )?;
            if changed > 0 {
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
            "SELECT approved,alerts,event,seen FROM bot_ui_preferences WHERE peer=? AND id=?",
        )?;
        for view in &mut views {
            let id = view["id"].as_str().context("Missing bot view identifier")?;
            let (placement, alerts, event, seen): (Option<bool>, Option<bool>, i64, i64) = stmt
                .query_row(params![peer, id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?
                .unwrap_or_default();
            let group = peer.starts_with("group:");
            let supports = tab(view) && view["private"] == false && view["supportsAppOnly"] == true;
            let can_approve = authority && tab(view) && (group || !supports);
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
            view["unread"] = json!(interactive && event > seen);
            view["notify"] = json!(interactive && event == device_view_revision(view)?);
        }
        Ok(views)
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
            self.ui_clear_alert(peer, id)?;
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
        if tx.execute(
            "UPDATE bot_ui_preferences SET seen=?3 WHERE peer=?1 AND id=?2
             AND event>seen AND event<=?3",
            params![peer, id, revision],
        )? > 0
        {
            self.ui_clear_alert(peer, id)?;
            advance(&tx)?;
        }
        tx.commit()?;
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
            Command::Invoke(action) => {
                let view = find(&views, &action.id)?;
                ensure!(approved(view), Denied::BotUnavailable);
                if self.ui_authority(&peer)? == Some(true) {
                    self.ui_invoke(&peer, self.account.id, action)?;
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
                self.ui_seen(&peer, &id, revision, find(&views, &id)?)?;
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
                                approved(view) && view["archive"] != true,
                                Denied::BotUnavailable
                            );
                            if !enabled {
                                self.ui_clear_alert(&peer, &id)?;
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
