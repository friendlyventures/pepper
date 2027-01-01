//! UI is point-to-point and never forwarded. Only the creator can publish a
//! projection. Only the authenticated member can act on it. Each direction
//! uses the same signed roster head as history and the member's current grant.
use super::*;
use crate::store::bot_ui::{Invoke, valid_ui_action, valid_ui_view};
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
    },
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
        if !self.ui_approved(g, id)? {
            self.db.execute(
                "DELETE FROM group_ui_notifications WHERE group_id=? AND id=?",
                params![g, id],
            )?;
        } else if notify {
            // Keep the last alert across subsequent silent refreshes. A new
            // membership does not inherit past notification requests.
            self.db.execute(
                "DELETE FROM group_ui_notifications WHERE group_id=?1 AND
                 (member NOT IN(SELECT grant FROM group_members WHERE group_id=?1)
                  OR id NOT IN(SELECT id FROM bot_ui_views WHERE peer=?1))",
                [g],
            )?;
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
            .ui_replicas(g)?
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
        tx.execute("DELETE FROM group_ui_actions WHERE expires<=?", [now()])?;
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
                params![g, request, grant.to_string(), body, now() + 60_000],
            )?;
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
            if stamp(&views)? != base {
                return Ok(Some(Page::Snapshot {
                    member,
                    base,
                    version,
                    views,
                }));
            }
        } else if creator == peer {
            self.db.execute(
                "DELETE FROM group_ui_actions WHERE group_id=? AND expires<=?",
                params![g, now()],
            )?;
            if let Some(body) = self
                .db
                .query_row(
                    "SELECT body FROM group_ui_actions WHERE group_id=? ORDER BY rowid LIMIT 1",
                    [g],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                return Ok(Some(Page::Action {
                    member: self.ui_member(g, self.account.id)?,
                    invoke: serde_json::from_str(&body)?,
                }));
            }
        }
        Ok(None)
    }

    pub(crate) fn ui_delivered(&self, g: &str, request: Uuid) -> Result<()> {
        self.db.execute(
            "DELETE FROM group_ui_actions WHERE group_id=? AND request=?",
            params![g, request.to_string()],
        )?;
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
    ) -> Result<()> {
        self.owner(g)?;
        ensure!(
            self.ui_member(g, peer)? == grant && serde_json::to_vec(&action)?.len() <= 64 * 1024
        );
        if let Some(view) = self
            .ui_views(g, peer)?
            .iter()
            .find(|v| v["id"] == action.id && v["revision"] == action.revision)
            && self.view_allowed(g, view)?
            && valid_ui_action(view, &action)
            && let Err(err) = self.ui_invoke(g, peer, action)
            && err.downcast_ref::<Denied>().is_none()
        {
            return Err(err);
        }
        Ok(())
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
                    && (view.get("feedback").is_none() || view["private"] == true)
                    && view["private"].is_boolean()
                    && (view["private"] == false || view["surface"] != "tab")
                    && view["open"].is_boolean()
                    && (view["open"] == false
                        || (view["surface"] == "keyboard" && view["private"] == true))
                    && (1..=9007199254740991).contains(&revision)
                    && (0..=revision).contains(&item.alert)
                    && view["notify"] == (item.alert == revision)
                    && valid_ui_view(&body)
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
        for (id, item) in old {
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
