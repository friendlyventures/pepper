//! UI is point-to-point and never forwarded. Only the creator can publish a
//! projection. Only the authenticated member can act on it. Each direction
//! uses the same signed roster head as history and the member's current grant.
use super::*;
#[path = "group_app_packs.rs"]
mod app_packs;
use crate::store::bot_ui::{Invoke, valid_ui_action, valid_ui_notice, valid_ui_view};
pub(super) use app_packs::Request as PackRequest;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Projection {
    grant: Uuid,
    alert: i64,
    view: Value,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Page {
    Pack {
        member: Uuid,
        base: Hash,
        id: String,
        chunk: crate::store::bot_ui::packs::Chunk,
    },
    Snapshot {
        member: Uuid,
        base: Hash,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<Uuid>,
        views: Vec<Projection>,
    },
    Action {
        member: Uuid,
        invoke: Invoke,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seen_cursor: Option<i64>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        receipt: bool,
    },
}

// Preserve the default period and its label for homes with no local switcher.
// A section has the same depth and read-only field restrictions as an option.
fn legacy_blocks(parent: &mut Value, activity: bool) {
    if let Some(blocks) = parent.get_mut("blocks").and_then(Value::as_array_mut) {
        for block in blocks {
            if !activity && block["type"] == "segments" {
                let first = block["options"][0].take();
                *block = json!({"type":"section","label":first["label"],"blocks":first["blocks"]});
            }
            if let Some(fields) = block.as_object_mut() {
                if !activity {
                    fields.remove("newSince");
                }
                fields.remove("browse");
                fields.remove("tile");
            }
            legacy_blocks(block, activity);
        }
    }
}

// Preserve tap actions and tile artwork on peers that predate edit prompts.
fn legacy_tab_controls(parent: &mut Value) {
    if let Some(blocks) = parent.get_mut("blocks").and_then(Value::as_array_mut) {
        for b in blocks {
            if let Some(fields) = b.as_object_mut() {
                fields.remove("submitActionId");
                if let Some(tile) = fields.get_mut("tile").and_then(Value::as_object_mut) {
                    tile.remove("edit");
                }
            }
            legacy_tab_controls(b);
        }
    }
}

// Never detach an alert from its authorized tab. Worker-local names alone
// cannot bind a notice to a bot, a new placement, or an exclusive app.
fn notice_visible(notice: &Value, views: &[Projection]) -> bool {
    let Some(key) = notice.get("noticeFor") else {
        return true;
    };
    let Some(id) = notice["viewId"]
        .as_str()
        .and_then(|v| v.strip_prefix("notice:"))
    else {
        return false;
    };
    views
        .iter()
        .all(|p| p.view["appOnly"] != true || p.view["id"] == id)
        && views.iter().any(|p| {
            let v = &p.view;
            v["id"] == id
                && v["botId"] == notice["botId"]
                && v["surface"] == "tab"
                && v["private"] == false
                && v["viewId"] == *key
        })
}

fn view_id(view: &Value) -> Result<&str> {
    view["id"].as_str().ok_or(Denied::Invalid.into())
}

fn stamp(views: &[Projection]) -> Result<Hash> {
    Ok(digest(&serde_json::to_vec(views)?))
}

impl Store {
    fn ui_member(&self, g: &str, actor: EndpointId) -> Result<Uuid> {
        let grant: String = self.db.query_row(
            "SELECT grant FROM group_members WHERE group_id=? AND id=? AND NOT pending",
            params![g, actor.to_string()],
            |r| r.get(0),
        )?;
        Ok(grant.parse()?)
    }

    fn ui_bot_grant(&self, g: &str, view: &Value) -> Result<Uuid> {
        let grant: String = self.db.query_row(
            "SELECT grant FROM group_bots WHERE group_id=? AND id=? AND active
             AND status IN ('connected','offline')",
            params![g, view["botId"].as_str().ok_or(Denied::Invalid)?],
            |r| r.get(0),
        )?;
        Ok(grant.parse()?)
    }

    pub(crate) fn ui_publish_group(
        &self,
        g: &str,
        actor: Option<EndpointId>,
        id: &str,
        revision: i64,
        notify: bool,
    ) -> Result<()> {
        self.owner(g)?;
        let me = self.account.id.to_string();
        let recipient = actor.map(|p| p.to_string());
        // Removing a placement can also remove several audience-specific
        // notices. Retire all their pending requests in the same transaction.
        self.db.execute(
            "DELETE FROM group_ui_notifications WHERE group_id=?1 AND
             (member NOT IN(SELECT grant FROM group_members WHERE group_id=?1)
              OR id NOT IN(SELECT id FROM bot_ui_views WHERE peer=?1))",
            [g],
        )?;
        if !self.ui_approved(g, id)? {
            self.db.execute(
                "DELETE FROM group_ui_notifications WHERE group_id=? AND id=?",
                params![g, id],
            )?;
        } else if notify {
            // Keep the last alert across subsequent silent refreshes. A new
            // membership does not inherit past notification requests.
            self.db.execute(
                "INSERT INTO group_ui_notifications(group_id,member,id,revision)
                 SELECT group_id,grant,?4,?5 FROM group_members
                 WHERE group_id=?1 AND NOT pending AND id<>?2 AND (?3 IS NULL OR id=?3)
                 ON CONFLICT(group_id,member,id) DO UPDATE SET revision=excluded.revision",
                params![g, me, recipient, id, revision],
            )?;
        }
        self.db.execute(
            "UPDATE group_work SET due=0,failures=0,generation=generation+1
             WHERE group_id=?1 AND signal IS NULL AND peer<>?2 AND (?3 IS NULL OR peer=?3)",
            params![g, me, recipient],
        )?;
        Ok(())
    }

    fn ui_cached(&self, g: &str) -> Result<Vec<Projection>> {
        let mut s = self.db.prepare_cached(
            "SELECT projection FROM group_ui_views WHERE group_id=? ORDER BY rowid",
        )?;
        s.query_map([g], |r| r.get::<_, String>(0))?
            .map(|raw| Ok(serde_json::from_str(&raw?)?))
            .collect()
    }

    pub(crate) fn ui_replicas(&self, g: &str) -> Result<Vec<Value>> {
        if !g.starts_with("group:") {
            return Ok(vec![]);
        }
        let creator = key_creator(g)?;
        if creator == self.account.id
            || self.is_deleted()?
            || self.retired(creator)?
            || !member(&self.db, g, self.account.id)?
            || !member(&self.db, g, creator)?
        {
            return Ok(vec![]);
        }
        self.joined(g)?;
        Ok(self.ui_cached(g)?.into_iter().map(|v| v.view).collect())
    }

    pub(crate) fn ui_remote_invoke(&self, g: &str, action: Invoke) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let view = self
            .ui_device_views(g)?
            .into_iter()
            .find(|v| v["id"] == action.id && v["revision"] == action.revision)
            .ok_or(Denied::BotUnavailable)?;
        let grant = self.ui_bot_grant(g, &view)?;
        let body = serde_json::to_string(&action)?;
        ensure!(
            valid_ui_action(&view, &action) && body.len() <= 64 * 1024,
            Denied::Invalid
        );
        let request = action.request_id.to_string();
        let at = now();
        let payload = digest(body.as_bytes());
        tx.execute(
            "DELETE FROM group_ui_submissions WHERE created<=?",
            [at - 86_400_000],
        )?;
        if let Some(prior) = tx
            .query_row(
                "SELECT payload FROM group_ui_submissions WHERE group_id=? AND request=?",
                params![g, request],
                |r| r.get::<_, Hash>(0),
            )
            .optional()?
        {
            ensure!(prior == payload, Denied::Conflict);
            return Ok(());
        }
        tx.execute("DELETE FROM group_ui_actions WHERE expires<=?", [at])?;
        if let Some(old) = tx
            .query_row(
                "SELECT body FROM group_ui_actions WHERE group_id=? AND request=?",
                params![g, request],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            ensure!(old == body, Denied::Conflict);
        } else {
            ensure!(
                tx.query_row("SELECT count(*) FROM group_ui_actions", [], |r| r
                    .get::<_, i64>(0))?
                    < 64,
                Denied::Capacity
            );
            tx.execute(
                "INSERT INTO group_ui_actions VALUES(?,?,?,?,?)",
                params![g, request, grant.to_string(), body, at + 60_000],
            )?;
            tx.execute(
                "INSERT INTO group_ui_submissions(group_id,request,grant,id,payload,created)
                 VALUES(?,?,?,?,?,?)",
                params![g, request, grant.to_string(), action.id, payload, at],
            )?;
            if let Some(cursor) = view["cursor"].as_i64() {
                let seen = view["seenCursor"].as_i64().ok_or(Denied::BotUnavailable)?;
                ensure!((0..=cursor).contains(&seen), Denied::BotUnavailable);
                tx.execute(
                    "INSERT INTO group_ui_action_cursors VALUES(?,?,?)",
                    params![g, request, seen],
                )?;
            }
            ensure!(
                tx.execute(
                    "UPDATE group_work SET due=0,failures=0,generation=generation+1
                 WHERE group_id=? AND signal IS NULL AND peer=?",
                    params![g, key_creator(g)?.to_string()]
                )? == 1,
                Denied::BotUnavailable
            );
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn ui_progress(&self, g: &str, peer: EndpointId) -> Result<Option<Hash>> {
        let creator = key_creator(g)?;
        // A third member must not even see a digest of another's private UI.
        if peer == creator {
            Ok(Some(stamp(&self.ui_cached(g)?)?))
        } else if creator == self.account.id {
            Ok(Some([0; 32]))
        } else {
            Ok(None)
        }
    }

    fn view_allowed(&self, g: &str, v: &Value) -> Result<bool> {
        Ok(v["surface"] != "tab" || self.ui_approved(g, view_id(v)?)?)
    }

    pub(super) fn ui_version(&self, g: &str) -> Result<Uuid> {
        let version: Option<String> = self
            .db
            .query_row(
                "SELECT version FROM group_ui_versions WHERE group_id=?",
                [g],
                |r| r.get(0),
            )
            .optional()?;
        Ok(version
            .map(|v| Uuid::parse_str(&v))
            .transpose()?
            .unwrap_or_default())
    }

    pub(super) fn ui_page(
        &self,
        g: &str,
        peer: EndpointId,
        base: Hash,
        version: Option<Uuid>,
        apps: bool,
        activity: bool,
        tiles: bool,
        instances: bool,
        receipt: bool,
        packs: bool,
        pack: Option<PackRequest>,
    ) -> Result<Option<Page>> {
        let creator = key_creator(g)?;
        if creator == self.account.id {
            let member = self.ui_member(g, peer)?;
            let mut views = Vec::new();
            let mut alerts=self.db.prepare_cached(
                "SELECT revision FROM group_ui_notifications WHERE group_id=? AND member=? AND id=?")?;
            for mut view in self.ui_views(g, peer)? {
                if !self.view_allowed(g, &view)? {
                    continue;
                }
                if !packs && crate::store::bot_ui::requires_controls(&view) {
                    view["blocks"] = json!([{"type":"text","text":view["fallback"]}]);
                    view.as_object_mut().ok_or(Denied::Invalid)?.remove("menu");
                }
                let activity = activity && version.is_some();
                if !activity {
                    if view.get("noticeFor").is_some() {
                        continue;
                    }
                    view.as_object_mut()
                        .ok_or(Denied::Invalid)?
                        .remove("cursor");
                }
                if !instances {
                    if view["feedbackOnly"] == true {
                        continue;
                    }
                    // Older recipients can still open and use each ordinary
                    // tab independently. Do not send them new schema fields.
                    view.as_object_mut()
                        .ok_or(Denied::Invalid)?
                        .remove("instanceOf");
                    if let Some(feedback) = view.get_mut("feedback").and_then(Value::as_object_mut)
                    {
                        feedback.remove("selectViewId");
                    }
                    legacy_tab_controls(&mut view);
                    if let Some(menu) = view.get_mut("menu").and_then(Value::as_array_mut) {
                        for item in menu {
                            if let Some(prompt) =
                                item.get_mut("prompt").and_then(Value::as_object_mut)
                            {
                                prompt.remove("allowEmpty");
                            }
                        }
                    }
                    if view["blocks"][0]["type"] == "quickAdd" {
                        view["blocks"][0] = json!({"type":"text","text":view["fallback"]});
                    }
                }
                if !activity || !tiles {
                    legacy_blocks(&mut view, activity);
                    if let Some(menu) = view.get_mut("menu").and_then(Value::as_array_mut) {
                        for item in menu {
                            legacy_blocks(item, activity);
                        }
                    }
                }
                if !apps {
                    // A legacy home validates the entire page atomically.
                    // Preserve established buttons unless media needs a fallback.
                    let fields = view.as_object_mut().ok_or(Denied::Invalid)?;
                    fields.remove("menu");
                    fields.remove("feedback");
                    if crate::store::bot_ui::requires_apps(&view) {
                        view["blocks"] = json!([{"type":"text","text":view["fallback"]}]);
                    }
                }
                // Only creator preferences can activate an approved tab.
                // Old homes reject unknown view keys, so give them a regular tab.
                let fields = view.as_object_mut().ok_or(Denied::Invalid)?;
                fields.remove("appOnly");
                if version.is_none() {
                    fields.remove("supportsAppOnly");
                } else if view["supportsAppOnly"] == true
                    && self.ui_group_app_only(g, view_id(&view)?)?
                {
                    view["appOnly"] = json!(true);
                }
                let grant = self.ui_bot_grant(g, &view)?;
                let alert = alerts
                    .query_row(params![g, member.to_string(), view_id(&view)?], |r| {
                        r.get::<_, i64>(0)
                    })
                    .optional()?
                    .unwrap_or(0);
                view["notify"] = json!(alert > 0 && view["revision"] == alert);
                views.push(Projection { grant, view, alert });
            }
            // Messages may precede their tab in the roster. Apply the check
            // after filtering out every unapproved or removed tab.
            let hidden = views
                .iter()
                .filter(|p| !notice_visible(&p.view, &views))
                .map(|p| view_id(&p.view).map(str::to_owned))
                .collect::<Result<Vec<_>>>()?;
            views.retain(|p| !hidden.iter().any(|id| p.view["id"] == *id));
            if stamp(&views)? != base {
                return Ok(Some(Page::Snapshot {
                    member,
                    base,
                    version,
                    views,
                }));
            }
            if packs && let Some(request) = pack {
                return self.ui_pack_page(&views, member, base, request).map(Some);
            }
        } else if creator == peer {
            self.db.execute(
                "DELETE FROM group_ui_actions WHERE group_id=? AND expires<=?",
                params![g, now()],
            )?;
            if let Some((body, seen)) = self
                .db
                .query_row(
                    "SELECT a.body,c.cursor FROM group_ui_actions a
                     LEFT JOIN group_ui_action_cursors c USING(group_id,request)
                     WHERE a.group_id=? ORDER BY a.rowid LIMIT 1",
                    [g],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
                )
                .optional()?
            {
                return Ok(Some(Page::Action {
                    member: self.ui_member(g, self.account.id)?,
                    invoke: serde_json::from_str(&body)?,
                    seen_cursor: if activity { seen } else { None },
                    receipt,
                }));
            }
        }
        Ok(None)
    }

    pub(crate) fn ui_delivered(&self, g: &str, request: Uuid, accepted: bool) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let request = request.to_string();
        // A repaint can retire the old revision's callback before the reply
        // arrives. Require the same live view and grant, not the same revision.
        if accepted {
            let saved = tx
                .query_row(
                    "SELECT s.id,s.created FROM group_ui_submissions s
                 JOIN group_ui_views v USING(group_id,grant,id)
                 WHERE s.group_id=? AND s.request=? AND NOT s.settled AND s.created>?",
                    params![g, request, now() - 60_000],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?;
            if let Some((id, at)) = saved
                && self
                    .ui_device_views(g)?
                    .iter()
                    .any(|v| v["id"] == id && v["approved"] == true)
            {
                self.ui_interacted(g, &id, at)?;
            }
        }
        tx.execute(
            "UPDATE group_ui_submissions SET settled=1 WHERE group_id=? AND request=? AND NOT settled",
            params![g, request],
        )?;
        tx.execute(
            "DELETE FROM group_ui_actions WHERE group_id=? AND request=?",
            params![g, request],
        )?;
        tx.commit()?;
        Ok(())
    }

    // ui_invoke owns its own transaction. Terminal refusals retire a stale
    // request so it cannot stall the rest of the replication stream.
    pub(super) fn ui_accept_action(
        &self,
        g: &str,
        peer: EndpointId,
        grant: Uuid,
        action: Invoke,
        seen_cursor: Option<i64>,
    ) -> Result<bool> {
        self.owner(g)?;
        ensure!(
            self.ui_member(g, peer)? == grant && serde_json::to_vec(&action)?.len() <= 64 * 1024
        );
        if let Some(view) = self
            .ui_views(g, peer)?
            .iter()
            .find(|v| v["id"] == action.id)
            && self.view_allowed(g, view)?
        {
            // An accepted tap can republish the view before the reply arrives.
            // Only an exact receipt can acknowledge an older revision.
            if view["revision"] != action.revision {
                return Ok(self.ui_accepted_payload(peer, action.request_id)?
                    == Some(digest(&serde_json::to_vec(&(g, &action))?)));
            }
            if !(valid_ui_action(view, &action)
                && seen_cursor.is_none_or(|seen| {
                    view["surface"] == "tab"
                        && view["private"] == false
                        && view["cursor"]
                            .as_i64()
                            .is_some_and(|c| (0..=c).contains(&seen))
                }))
            {
                return Ok(false);
            }
            return match self.ui_invoke_seen(g, peer, action, seen_cursor) {
                Ok(()) => Ok(true),
                Err(err) if err.is::<Denied>() => Ok(false),
                Err(err) => Err(err),
            };
        }
        Ok(false)
    }

    // The surrounding transaction checks the exact roster head before this
    // compare-and-swap. Concurrent old pages cannot overwrite a newer view.
    pub(super) fn ui_accept_snapshot(
        &self,
        g: &str,
        peer: EndpointId,
        grant: Uuid,
        base: Hash,
        version: Option<Uuid>,
        views: Vec<Projection>,
    ) -> Result<()> {
        ensure!(
            peer == key_creator(g)?
                && peer != self.account.id
                && self.ui_member(g, self.account.id)? == grant
        );
        ensure!(views.len() <= 128 && serde_json::to_vec(&views)?.len() <= 600 * 1024);
        let prior = self.ui_cached(g)?;
        if stamp(&prior)? != base || (version.is_some() && version != Some(self.ui_version(g)?)) {
            return Ok(());
        }
        let mut old = BTreeMap::new();
        for item in &prior {
            old.insert(view_id(&item.view)?, item);
        }
        self.db
            .execute("DELETE FROM group_ui_views WHERE group_id=?", [g])?;
        let mut changes = vec![];
        let mut active = false;
        for item in &views {
            let view = &item.view;
            let id = view_id(view)?;
            let revision = view["revision"].as_i64().ok_or(Denied::Invalid)?;
            // Validate an allowlist of node-owned metadata. The rest must be
            // exactly a legal bot publication, including the size/depth limits.
            let mut body = view.clone();
            let fields = body.as_object_mut().ok_or(Denied::Invalid)?;
            for key in [
                "botId", "botName", "revision", "created", "private", "notify",
            ] {
                fields.remove(key);
            }
            // Reconstruct the declaration for schema validation. Activation
            // is distinct, belongs to the creator, and is unique per group.
            if let Some(flag) = fields.remove("appOnly") {
                ensure!(flag == true && !active && view["supportsAppOnly"] == true);
                active = true;
            }
            if let Some(support) = fields.remove("supportsAppOnly") {
                ensure!(
                    support == true
                        && version.is_some()
                        && view["surface"] == "tab"
                        && view["private"] == false
                );
                fields.insert("appOnly".into(), support);
            }
            if view["open"] == true {
                let request = fields.remove("openRequestId").ok_or(Denied::Invalid)?;
                Uuid::parse_str(request.as_str().ok_or(Denied::Invalid)?)?;
            } else {
                fields.remove("open");
            }
            let key = fields.remove("viewId").ok_or(Denied::Invalid)?;
            fields.insert("id".to_owned(), key);
            ensure!(
                Uuid::parse_str(id)?.to_string() == id
                    && self.ui_bot_grant(g, view)? == item.grant
                    && view["botName"].as_str().is_some_and(valid_name)
                    && view["created"].as_i64().is_some_and(|n| n > 0)
                    && view.get("archive").is_none()
                    && (version.is_some() || !crate::store::bot_ui::requires_activity(view))
                    && (view.get("feedback").is_none() || view["private"] == true)
                    && view["private"].is_boolean()
                    && (view["private"] == false || view["surface"] != "tab")
                    && view["open"].is_boolean()
                    && (view["open"] == false
                        || (view["surface"] == "keyboard" && view["private"] == true))
                    && (1..=9007199254740991).contains(&revision)
                    && (0..=revision).contains(&item.alert)
                    && view["notify"] == (item.alert == revision)
                    && if view.get("noticeFor").is_some() {
                        valid_ui_notice(&body) && notice_visible(view, &views)
                    } else {
                        valid_ui_view(&body)
                    }
            );
            self.db.execute(
                "INSERT INTO group_ui_views VALUES(?,?,?,?)",
                params![g, item.grant.to_string(), id, serde_json::to_string(item)?],
            )?;
            let before = old.remove(id);
            if before.is_none_or(|v| v.view != *view || v.alert != item.alert) {
                let notify = item.alert > before.map_or(0, |v| v.alert);
                changes.push((id, if notify { item.alert } else { revision }, notify));
            }
        }
        // A remote creator is untrusted. Apply the same per-bot bound
        // to all distinct pins before scheduling any downloads.
        ensure!(!self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_ui_views WHERE group_id=? GROUP BY grant
             HAVING count(DISTINCT json_extract(projection,'$.view.blocks[0].collection.pack'))>?)",
            params![g, crate::store::bot_ui::packs::PER_BOT],
            |r| r.get::<_, bool>(0)
        )?);
        self.db.execute(
            "DELETE FROM group_app_packs AS p WHERE group_id=? AND NOT EXISTS(
             SELECT 1 FROM group_ui_views v WHERE v.group_id=p.group_id AND v.grant=p.grant
              AND json_extract(v.projection,'$.view.blocks[0].collection.pack')=p.pack)",
            [g],
        )?;
        // Drop obsolete callbacks (and their captured cursor) before a
        // reapproval can make a revoked placement look current again.
        self.db.execute(
            "DELETE FROM group_ui_actions AS a WHERE group_id=? AND NOT EXISTS(
             SELECT 1 FROM group_ui_views v WHERE v.group_id=a.group_id AND v.grant=a.grant
              AND v.id=json_extract(a.body,'$.id')
              AND json_extract(v.projection,'$.view.revision')=json_extract(a.body,'$.revision'))",
            [g],
        )?;
        for (id, item) in old {
            self.db.execute(
                "DELETE FROM bot_ui_interactions WHERE peer=? AND id=?",
                [g, id],
            )?;
            self.db.execute(
                "DELETE FROM group_ui_submissions WHERE group_id=? AND id=?",
                [g, id],
            )?;
            changes.push((
                id,
                item.view["revision"].as_i64().ok_or(Denied::Invalid)?,
                false,
            ));
        }
        self.db.execute(
            "INSERT INTO group_ui_versions VALUES(?,?)
             ON CONFLICT(group_id) DO UPDATE SET version=excluded.version",
            params![g, Uuid::new_v4().to_string()],
        )?;
        // Publish only after the whole snapshot is visible to alert routing.
        for (id, revision, notify) in changes {
            self.ui_received(g, id, revision, notify)?;
        }
        Ok(())
    }
}
