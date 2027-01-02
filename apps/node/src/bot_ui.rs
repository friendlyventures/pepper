//! UI published by the authenticated local worker. The group creator's archive
//! is authoritative. No worker-supplied account ID can address a participant.
use super::*;
use crate::bots::Session;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[path = "group_app_changes.rs"]
mod group_app_changes;
#[path = "group_apps.rs"]
pub(super) mod group_apps;
#[path = "bot_app_packs.rs"]
pub(crate) mod packs;
#[path = "bot_ui_schema.rs"]
mod schema;
pub(crate) use schema::{
    app_pack_hash, requires_activity, requires_apps, requires_controls, requires_instances,
    requires_tiles, valid_app_pack, valid_ui_notice, valid_ui_view,
};

enum Publication {
    Publish(bool),
    Withdraw,
    GroupChange(Uuid),
}

const DAY: i64 = 86_400_000;
const OPEN_WINDOW: i64 = 300_000;
const SNAPSHOT_BYTES: usize = 512 * 1024;
pub(super) const SCHEMA:&str="
CREATE TABLE IF NOT EXISTS bot_app_packs(
 bot TEXT NOT NULL,pack TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(bot,pack)
) STRICT;
CREATE TRIGGER IF NOT EXISTS erase_app_packs AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_app_packs;
END;
CREATE TABLE IF NOT EXISTS bot_ui_views(
 id TEXT PRIMARY KEY,bot TEXT NOT NULL,peer TEXT NOT NULL,actor TEXT NOT NULL,
 surface TEXT NOT NULL,view_id TEXT NOT NULL,body TEXT NOT NULL,revision INTEGER NOT NULL,
 created INTEGER NOT NULL,scope TEXT NOT NULL,member TEXT NOT NULL,destination TEXT NOT NULL,
 notify INTEGER NOT NULL,updated INTEGER NOT NULL,
 UNIQUE(peer,actor,bot,surface,view_id,scope,member)
);
-- A DM queued under an earlier policy can never open a new direct-card grant.
CREATE TABLE IF NOT EXISTS bot_direct_inputs(
 event TEXT PRIMARY KEY REFERENCES bot_events(event) ON DELETE CASCADE,target TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bot_direct_grants(
 bot TEXT PRIMARY KEY REFERENCES bot_access(id) ON DELETE CASCADE,target TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bot_direct_cards(
 id TEXT PRIMARY KEY REFERENCES bot_ui_views(id) ON DELETE CASCADE,created_ms INTEGER NOT NULL
) STRICT;
-- Coalesce advances separately from action grants. No group reads enter this queue.
CREATE TABLE IF NOT EXISTS bot_ui_seen_events(
 id TEXT PRIMARY KEY REFERENCES bot_ui_views(id) ON DELETE CASCADE,
 event TEXT NOT NULL UNIQUE,revision INTEGER NOT NULL,cursor INTEGER NOT NULL,created INTEGER NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS bot_ui_drop_notices AFTER DELETE ON bot_ui_views
 WHEN OLD.surface='tab' BEGIN
 DELETE FROM bot_ui_views WHERE peer=OLD.peer AND bot=OLD.bot AND surface='message'
 AND view_id='notice:'||OLD.id AND json_extract(body,'$.noticeFor') IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_drop_group_events AFTER DELETE ON bot_ui_views
 WHEN OLD.peer LIKE 'group:%' BEGIN
 DELETE FROM group_ui_notifications WHERE group_id=OLD.peer AND id=OLD.id;
END;
-- A compact receipt follows the immutable DM (including its deletion marker).
-- Never duplicate the story if its UI has rolled out of the recent-card window.
CREATE TABLE IF NOT EXISTS bot_ui_archive(
 bot TEXT NOT NULL,key_digest BLOB NOT NULL,message TEXT NOT NULL,
 PRIMARY KEY(bot,key_digest), FOREIGN KEY(bot,message) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS bot_ui_message ON bot_ui_archive(bot,message);
CREATE TRIGGER IF NOT EXISTS erase_bot_ui_message AFTER INSERT ON dm_deletions BEGIN
 DELETE FROM bot_ui_views WHERE id=NEW.id AND bot=NEW.sender AND peer=NEW.sender;
END;
CREATE TABLE IF NOT EXISTS bot_ui_keyboard_requests(
 id TEXT PRIMARY KEY REFERENCES bot_ui_views(id) ON DELETE CASCADE,request TEXT NOT NULL,created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bot_ui_requests(
 bot TEXT NOT NULL,request TEXT NOT NULL,payload BLOB NOT NULL,revision INTEGER NOT NULL,
 PRIMARY KEY(bot,request)
);
CREATE TABLE IF NOT EXISTS bot_ui_actions(
 event TEXT PRIMARY KEY,bot TEXT NOT NULL,peer TEXT NOT NULL,actor TEXT NOT NULL,request TEXT NOT NULL,
 payload BLOB NOT NULL,scope TEXT NOT NULL,member TEXT NOT NULL,destination TEXT NOT NULL,
 created INTEGER NOT NULL,grant_digest BLOB NOT NULL UNIQUE,frame TEXT,UNIQUE(actor,request)
);
CREATE TABLE IF NOT EXISTS bot_ui_feedback(
 event TEXT PRIMARY KEY REFERENCES bot_ui_actions(event) ON DELETE CASCADE,
 view TEXT NOT NULL,revision INTEGER NOT NULL,expires INTEGER NOT NULL,UNIQUE(view,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS bot_ui_live_feedback(
 id TEXT PRIMARY KEY REFERENCES bot_ui_views(id) ON DELETE CASCADE,
 event TEXT NOT NULL REFERENCES bot_ui_feedback(event) ON DELETE CASCADE,body TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS erase_bot_ui AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_ui_actions;
 DELETE FROM bot_ui_archive;
 DELETE FROM bot_ui_requests;
 DELETE FROM bot_ui_views;
END;
CREATE TRIGGER IF NOT EXISTS erase_bot_ui_destination AFTER DELETE ON group_bot_destinations BEGIN
 DELETE FROM bot_ui_actions WHERE destination=OLD.destination;
 DELETE FROM bot_ui_views WHERE destination=OLD.destination;
END;
CREATE TRIGGER IF NOT EXISTS erase_bot_ui_contact AFTER DELETE ON bot_access BEGIN
 DELETE FROM bot_ui_actions WHERE peer=OLD.id;
 DELETE FROM bot_ui_views WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS erase_bot_ui_revision AFTER UPDATE OF revision ON bot_access WHEN OLD.revision<>NEW.revision BEGIN
 DELETE FROM bot_ui_actions WHERE peer=OLD.id;
 DELETE FROM bot_ui_views WHERE peer=OLD.id;
END;
CREATE INDEX IF NOT EXISTS bot_ui_actor_time ON bot_ui_actions(bot,created);
CREATE INDEX IF NOT EXISTS bot_ui_pending ON bot_ui_actions(bot,created) WHERE frame IS NOT NULL;
";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Invoke {
    pub id: String,
    pub revision: i64,
    pub request_id: Uuid,
    pub action_id: String,
    pub fields: BTreeMap<String, String>,
}

pub(crate) fn valid_ui_action(view: &Value, action: &Invoke) -> bool {
    serde_json::to_vec(&action.fields).is_ok_and(|b| b.len() <= 32 * 1024)
        && schema::allowed(view, action)
}

struct Destination {
    peer: String,
    name: String,
    scope: String,
    member: String,
    personal: Option<Personal>,
}

struct Personal {
    target: String,
    revision: String,
    owner: bool,
}

impl Store {
    pub(crate) fn personal_ui_account(&self, bot: EndpointId) -> Result<Option<(String, String)>> {
        match self.ui_destination(bot, "owner", None) {
            Ok(dest) => Ok(dest
                .personal
                .map(|p| (self.bot_references(bot, self.account.id, None).1, p.target))),
            Err(err) if err.is::<Denied>() => Ok(None),
            Err(err) => Err(err),
        }
    }

    // Only a recipient-initiated DM delivered on a negotiated channel opens
    // the grant. The same opaque target must be live when the worker replies.
    pub(crate) fn route_direct_card(&self, bot: EndpointId, frame: &mut Value) -> Result<()> {
        let Some((sender, target)) = self.personal_ui_account(bot)? else {
            return Ok(());
        };
        if frame["kind"] != "dm" || frame["senderId"] != sender || self.app_only_tab(bot)?.is_some()
        {
            return Ok(());
        }
        let changed = self.db.execute(
            "INSERT INTO bot_direct_grants(bot,target)
             SELECT bot,target FROM bot_direct_inputs JOIN bot_events USING(event)
             WHERE bot=? AND event=? AND target=? AND kind='dm'
             ON CONFLICT(bot) DO UPDATE SET target=excluded.target",
            params![
                bot.to_string(),
                frame["eventId"].as_str().ok_or(Denied::Invalid)?,
                target
            ],
        )?;
        if changed != 0 {
            frame["target"] = json!(target);
            frame["owner"] =
                json!(self.bots.as_ref().ok_or(Denied::BotUnavailable)?.owner() == self.account.id);
        }
        Ok(())
    }

    fn retire_direct_cards(&self, peer: &str) -> Result<()> {
        self.db.execute("DELETE FROM bot_direct_inputs WHERE event IN (SELECT event FROM bot_events WHERE bot=?)",[peer])?;
        self.db
            .execute("DELETE FROM bot_direct_grants WHERE bot=?", [peer])?;
        self.db.execute(
            "DELETE FROM bot_ui_actions WHERE peer=?1 AND destination='owner'
             AND json_extract(frame,'$.target') IS NOT NULL",
            [peer],
        )?;
        self.db.execute(
            "DELETE FROM bot_ui_views WHERE peer=? AND id IN (SELECT id FROM bot_direct_cards)",
            [peer],
        )?;
        Ok(())
    }

    // The bot registry and group seats have independent revocation epochs.
    // Include the specific posting destination as it can be rotated in place.
    fn ui_destination(
        &self,
        bot: EndpointId,
        dest: &str,
        actor: Option<EndpointId>,
    ) -> Result<Destination> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        if dest != "owner" {
            self.require_hosted_bot(bot)?;
        }
        let profile = hub
            .profile(bot)?
            .filter(|p| matches!(p.status.as_str(), "connected" | "offline"))
            .ok_or(Denied::BotUnavailable)?;
        let (epoch, assignment) = hub.epoch(self.account.id, bot)?;
        // "owner" on disk denotes the direct lane in *this* account's archive.
        // Keep the existing owner's view identities, receipts and read cursors.
        // Only ui_target accepts a worker-supplied destination.
        if dest == "owner" {
            ensure!(
                !self.is_deleted()? && actor.is_none_or(|a| a == self.account.id),
                Denied::BotUnavailable
            );
            let revision = self.bot_access_revision(bot)?;
            let target = hub
                .personal_target(self.account.id, bot, &revision)?
                .ok_or(Denied::BotUnavailable)?;
            // A registry change between deriving a target and validating this
            // archive must not pair the new grant with the previous scope.
            self.check_bot_revision(bot, &revision)?;
            return Ok(Destination {
                peer: bot.to_string(),
                name: profile.name,
                scope: format!("{epoch}:{assignment}:{revision}"),
                member: String::new(),
                personal: Some(Personal {
                    target,
                    revision,
                    owner: self.account.id == hub.owner(),
                }),
            });
        }
        let tab_route = dest.starts_with("cga_");
        let (peer,grant):(String,String)=if tab_route {
            self.check_bot_revision(bot,&self.bot_access_revision(bot)?)?;
            self.db.query_row(
             "SELECT d.group_id,d.grant FROM group_app_routes d JOIN group_bots b USING(group_id,grant)
             JOIN group_app_declarations a ON a.bot=d.bot
             WHERE d.destination=? AND b.id=? AND b.active AND d.bot=b.id AND a.generation=? AND b.epoch=?",
             params![dest,bot.to_string(),profile.generation,epoch],|r|Ok((r.get(0)?,r.get(1)?)))
        } else {
            self.db.query_row(
            "SELECT d.group_id,d.grant FROM group_bot_destinations d JOIN group_bots b USING(group_id,grant)
             WHERE d.destination=? AND b.id=? AND b.active",params![dest,bot.to_string()],|r|Ok((r.get(0)?,r.get(1)?)))
        }.optional()?.ok_or(Denied::BotUnavailable)?;
        self.owner(&peer)?;
        self.require_bot_group_access(bot, &peer)?;
        let member = match actor {
            Some(person) => self
                .db
                .query_row(
                    "SELECT grant FROM group_members WHERE group_id=? AND id=? AND pending=0",
                    params![peer, person.to_string()],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or(Denied::BotUnavailable)?,
            None => String::new(),
        };
        Ok(Destination {
            peer,
            name: profile.name,
            scope: format!("{epoch}:{grant}:{dest}"),
            member,
            personal: None,
        })
    }

    fn ui_grant(&self, event: &str) -> String {
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &self.key.to_bytes());
        let tag = ring::hmac::sign(&key, format!("bot/ui/actor/{event}").as_bytes());
        format!("cua_{}", URL_SAFE_NO_PAD.encode(tag.as_ref()))
    }

    fn ui_target(
        &self,
        bot: EndpointId,
        target: &str,
        open: bool,
    ) -> Result<(String, Option<EndpointId>, Destination)> {
        if target.starts_with("cnp_") {
            ensure!(!open, Denied::Invalid);
            let live = self.ui_destination(bot, "owner", None)?;
            ensure!(
                live.personal.as_ref().is_some_and(|p| p.target == target),
                Denied::BotUnavailable
            );
            return Ok(("owner".into(), None, live));
        }
        // The owner alias and transient actor grants belong to the host only.
        self.require_hosted_bot(bot)?;
        if target == "owner" || target.starts_with("cng_") || target.starts_with("cga_") {
            ensure!(!open, Denied::Invalid);
            return Ok((
                target.to_owned(),
                None,
                self.ui_destination(bot, target, None)?,
            ));
        }
        ensure!(
            target.starts_with("cua_") && target.len() == 47,
            Denied::Invalid
        );
        let (dest, actor, scope, member): (String, String, String, String) = self
            .db
            .query_row(
                "SELECT destination,actor,scope,member FROM bot_ui_actions
              WHERE bot=? AND grant_digest=? AND created>?",
                params![
                    bot.to_string(),
                    digest(target.as_bytes()),
                    now() - if open { OPEN_WINDOW } else { DAY }
                ],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(Denied::BotUnavailable)?;
        let actor = Some(actor.parse()?);
        let live = self.ui_destination(bot, &dest, actor)?;
        ensure!(
            live.scope == scope && live.member == member,
            Denied::BotUnavailable
        );
        Ok((dest, actor, live))
    }

    fn declared_app_tab(&self, bot: EndpointId, live: &Destination) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT id FROM bot_ui_views WHERE peer=? AND actor='' AND bot=? AND scope=?
             AND surface='tab' AND json_extract(body,'$.appOnly')=1",
                params![live.peer, bot.to_string(), live.scope],
                |r| r.get(0),
            )
            .optional()?)
    }

    // A group declaration advertises capability only. The creator's choice
    // governs that group independently of each account's direct conversation.
    pub(crate) fn app_only_tab(&self, bot: EndpointId) -> Result<Option<String>> {
        match self.ui_destination(bot, "owner", None) {
            Ok(live) => self.declared_app_tab(bot, &live),
            Err(err) if err.is::<Denied>() => Ok(None),
            Err(err) => Err(err),
        }
    }

    pub(crate) fn publish_ui(
        &self,
        session: &Session,
        request: &str,
        target: &str,
        view: &Value,
        notify: bool,
    ) -> Result<i64> {
        ensure!(valid_ui_view(view), Denied::Invalid);
        self.write_ui(session, request, target, view, Publication::Publish(notify))
    }

    // Only the negotiated appNotice operation can synthesize the reserved
    // message key. Resolve the live tab inside the publication transaction.
    pub(crate) fn publish_app_notice(
        &self,
        session: &Session,
        request: &str,
        target: &str,
        body: &Value,
        notify: bool,
    ) -> Result<i64> {
        ensure!(
            schema::view_key(&body["noticeFor"]) && (notify || body.get("feedback").is_some()),
            Denied::Invalid
        );
        self.write_ui(session, request, target, body, Publication::Publish(notify))
    }

    pub(crate) fn ui_clear_notices(&self, peer: &str, tab_id: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM bot_ui_views WHERE peer=? AND surface='message' AND view_id='notice:'||?
             AND json_extract(body,'$.noticeFor') IS NOT NULL",
            params![peer, tab_id],
        )?;
        self.db.execute("DELETE FROM bot_ui_seen_events WHERE id=? AND id IN (SELECT id FROM bot_ui_views WHERE peer=?)",params![tab_id,peer])?;
        Ok(())
    }

    pub(crate) fn withdraw_ui(
        &self,
        session: &Session,
        request: &str,
        target: &str,
        surface: &str,
        key: &str,
    ) -> Result<i64> {
        ensure!(
            matches!(surface, "tab" | "keyboard" | "message") && schema::view_key(&json!(key)),
            Denied::Invalid
        );
        self.write_ui(
            session,
            request,
            target,
            &json!({"surface":surface,"id":key}),
            Publication::Withdraw,
        )
    }

    fn write_ui(
        &self,
        session: &Session,
        request: &str,
        target: &str,
        view: &Value,
        publication: Publication,
    ) -> Result<i64> {
        let notify = matches!(publication, Publication::Publish(true));
        let withdraw = matches!(publication, Publication::Withdraw);
        ensure!(
            request.len() == 64
                && request
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
            Denied::Invalid
        );
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        drop(hub.worker_grant(session)?);
        let bot = session.id;
        let tx = self.db.unchecked_transaction()?;
        if let Some(pack) = app_pack_hash(view) {
            ensure!(self.app_pack_size(bot, pack)?.is_some(), Denied::Invalid);
        }
        let archive = view["archive"] == true;
        ensure!(!archive || target == "owner", Denied::Invalid);
        let open = view["open"] == true;
        let (dest, actor, live) = self.ui_target(bot, target, open)?;
        let shared = dest.starts_with("cga_");
        ensure!(
            view.get("feedbackOnly").is_none() || (shared && actor.is_some()),
            Denied::Invalid
        );
        let mut retire = false;
        if shared {
            ensure!(
                !notify && view.get("noticeFor").is_none() && view.get("appOnly").is_none(),
                Denied::Invalid
            );
            if actor.is_some() {
                ensure!(view["surface"] == "keyboard", Denied::Invalid);
            } else {
                let (key, title, instances): (String, String, bool) = tx.query_row(
                    "SELECT view_id,name,instances FROM group_app_declarations WHERE bot=?",
                    [bot.to_string()],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                ensure!(view["surface"] == "tab", Denied::Invalid);
                if instances {
                    ensure!(
                        withdraw
                            || view["instanceOf"] == key
                            || (view["id"] == key && view.get("instanceOf").is_none()),
                        Denied::Invalid
                    );
                    // A posting destination may already host other independently
                    // approved tabs. Their identities cannot be taken by a sibling.
                    ensure!(withdraw || !tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM bot_ui_views WHERE peer=? AND bot=? AND actor=''
                        AND surface='tab' AND view_id=? AND destination<>?)",
                        params![live.peer,bot.to_string(),view["id"].as_str(),dest],|r|r.get::<_,bool>(0))?,
                        Denied::Conflict);
                } else {
                    ensure!(
                        view["id"] == key
                            && view.get("instanceOf").is_none()
                            && (withdraw || view["title"] == title),
                        Denied::Invalid
                    );
                    retire = withdraw;
                }
            }
        } else if dest.starts_with("cng_") && view["surface"] == "tab" && !withdraw {
            ensure!(view.get("instanceOf").is_none(), Denied::Invalid);
            let occupied=tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_app_routes r JOIN group_app_declarations a USING(bot)
                    WHERE r.group_id=?1 AND r.bot=?2 AND r.destination IS NOT NULL AND
                    (a.view_id=?3 OR EXISTS(SELECT 1 FROM bot_ui_views v WHERE
                    v.destination=r.destination AND v.surface='tab' AND v.view_id=?3)))",
                params![live.peer,bot.to_string(),view["id"].as_str()], |r|r.get::<_,bool>(0))?;
            ensure!(!occupied, Denied::Conflict);
        }
        let direct = target.starts_with("cnp_") && view["surface"] == "message";
        if direct {
            ensure!(
                session.direct_cards
                    && self.declared_app_tab(bot, &live)?.is_none()
                    && tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM bot_direct_grants WHERE bot=? AND target=?)",
                        params![live.peer, target],
                        |row| row.get::<_, bool>(0)
                    )?,
                Denied::BotUnavailable
            );
        } else if target.starts_with("cnp_") {
            ensure!(
                view["surface"] == "tab" || view.get("noticeFor").is_some(),
                Denied::Invalid
            );
        }
        ensure!(actor.is_none() || view["surface"] != "tab", Denied::Invalid);
        let who = actor.map(|a| a.to_string()).unwrap_or_default();
        let payload = digest(&serde_json::to_vec(&(
            target,
            view,
            notify,
            &live.scope,
            &live.member,
        ))?);
        // Keep the digest for all pre-existing request types stable across upgrades.
        let payload = match publication {
            Publication::GroupChange(event) => digest(&serde_json::to_vec(&(payload, event))?),
            _ => payload,
        };
        let prior = tx
            .query_row(
                "SELECT payload,revision FROM bot_ui_requests WHERE bot=? AND request=?",
                params![bot.to_string(), request],
                |r| Ok((r.get::<_, [u8; 32]>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        if let Some((expected, rev)) = prior {
            if let Some(p) = &live.personal {
                drop(hub.personal_grant(session, self.account.id, &p.target, &p.revision)?);
            }
            ensure!(expected == payload, Denied::Conflict);
            return Ok(rev);
        }
        let notice;
        let view = if let Some(key) = view.get("noticeFor") {
            let (tab,title):(String,String) = tx.query_row(
                "SELECT id,json_extract(body,'$.title') FROM bot_ui_views WHERE bot=? AND peer=?
                 AND scope=? AND actor='' AND surface='tab' AND view_id=?",
                params![bot.to_string(),live.peer,live.scope,key.as_str().ok_or(Denied::Invalid)?],
                |row|Ok((row.get(0)?,row.get(1)?))).optional()?.ok_or(Denied::BotUnavailable)?;
            let visible = if dest == "owner" {
                self.declared_app_tab(bot, &live)?
                    .is_none_or(|id| id == tab)
            } else {
                !self.ui_app_only(&live.peer)? || self.ui_group_app_only(&live.peer, &tab)?
            };
            ensure!(
                visible && self.ui_approved(&live.peer, &tab)?,
                Denied::BotUnavailable
            );
            let text = &view["text"];
            let mut card = json!({"id":format!("notice:{tab}"),"noticeFor":key,"surface":"message",
                "title":title,"fallback":text,"blocks":[{"type":"text","text":text}]});
            if let Some(feedback) = view.get("feedback") {
                card["feedback"] = feedback.clone();
            }
            ensure!(valid_ui_notice(&card), Denied::Invalid);
            notice = card;
            &notice
        } else {
            view
        };
        let body = if view.get("feedback").is_some() {
            let mut durable = view.clone();
            durable
                .as_object_mut()
                .ok_or(Denied::Invalid)?
                .remove("feedback");
            serde_json::to_string(&durable)?
        } else {
            serde_json::to_string(view)?
        };
        let surface = view["surface"].as_str().ok_or(Denied::Invalid)?;
        let key = view["id"].as_str().ok_or(Denied::Invalid)?;
        let existing=tx.query_row(
            "SELECT id,revision,body FROM bot_ui_views
             WHERE peer=? AND actor=? AND bot=? AND surface=? AND view_id=? AND scope=? AND member=?",
            params![live.peer,who,bot.to_string(),surface,key,live.scope,live.member],
            |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?))).optional()?;
        let (mut id, mut revision, old) =
            existing.unwrap_or_else(|| (Uuid::new_v4().to_string(), 0, String::new()));
        // The host alias and a personal target can resolve to the same
        // conversation, but cannot replace or withdraw each other's cards.
        if revision > 0 && dest == "owner" && surface == "message" {
            ensure!(
                direct
                    == tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM bot_direct_cards WHERE id=?)",
                        [&id],
                        |row| row.get::<_, bool>(0)
                    )?,
                Denied::Invalid
            );
        }
        if revision > 0 && view.get("noticeFor").is_some() {
            ensure!(
                serde_json::from_str::<Value>(&old)?["noticeFor"] == view["noticeFor"],
                Denied::Conflict
            );
        }
        if !withdraw && surface == "tab" {
            if revision > 0
                && let Some(cursor) = serde_json::from_str::<Value>(&old)?["cursor"].as_i64()
            {
                ensure!(
                    view["cursor"].as_i64().is_some_and(|next| next >= cursor),
                    Denied::Conflict
                );
            }
            let current = self.declared_app_tab(bot, &live)?;
            if view["appOnly"] == true {
                if dest == "owner" && current.is_none() {
                    self.retire_direct_cards(&live.peer)?;
                }
                ensure!(current.is_none_or(|tab| tab == id), Denied::Conflict);
            } else {
                // Replacing a page must not silently drop an active mode.
                // Withdraw and republish to change the destination.
                ensure!(current.as_ref() != Some(&id), Denied::Conflict);
            }
        }
        if !withdraw && (target == "owner" || direct) && surface == "message" {
            if revision > 0 {
                let old_view: Value = serde_json::from_str(&old)?;
                ensure!((old_view["archive"] == true) == archive, Denied::Invalid);
            } else {
                // Reject stale republishing after withdrawal, eviction or deletion, even if the
                // worker changes request IDs. Do not retain a second copy of the message body.
                let key_digest = digest(key.as_bytes());
                ensure!(
                    !tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM bot_ui_archive WHERE bot=? AND key_digest=?)",
                        params![bot.to_string(), key_digest],
                        |r| r.get::<_, bool>(0)
                    )?,
                    Denied::BotUnavailable
                );
                if archive {
                    ensure!(notify, Denied::Invalid);
                    let fallback = view["fallback"].as_str().ok_or(Denied::Invalid)?;
                    let message = self.insert_bot_dm(bot, None, fallback, None)?;
                    self.remember_bot_request(bot, message, session.generation, request)?;
                    id = message.to_string();
                    tx.execute(
                        "INSERT INTO bot_ui_archive VALUES(?,?,?)",
                        params![bot.to_string(), key_digest, id],
                    )?;
                }
            }
        }
        // The archived DM owns its only alert, unread entry and push.
        let notify = notify && !archive;
        if withdraw {
            ensure!(revision > 0, Denied::BotUnavailable);
            revision += 1;
            if retire {
                self.retire_shared_app(&dest)?;
            }
            tx.execute("DELETE FROM bot_ui_views WHERE id=?", [&id])?;
            self.ui_published(&live.peer, actor, &id, revision, false)?;
        } else if body != old || open || notify || view.get("feedback").is_some() {
            revision += 1;
            let stamp = now();
            tx.execute("INSERT INTO bot_ui_views(id,bot,peer,actor,surface,view_id,body,revision,created,scope,member,destination,notify,updated)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
               body=excluded.body,revision=excluded.revision,notify=excluded.notify,updated=excluded.updated",
               params![id,bot.to_string(),live.peer,who,surface,key,body,revision,stamp/1000,live.scope,live.member,dest,notify,stamp])?;
            if shared && actor.is_none() {
                self.approve_shared_tab(&live.peer, &id)?;
            }
            if direct && revision == 1 {
                tx.execute(
                    "INSERT INTO bot_direct_cards(id,created_ms) VALUES (?,?)",
                    params![id, stamp],
                )?;
            }
            if let Some(feedback) = view.get("feedback") {
                // The opaque actor grant and the echoed request must identify the
                // same action. A direct target is already bound to one actor.
                ensure!(actor.is_some() || live.personal.is_some(), Denied::Invalid);
                if let Some(key) = feedback.get("selectViewId") {
                    let target_id = tx
                        .query_row(
                            "SELECT id FROM bot_ui_views WHERE peer=? AND bot=? AND actor=''
                         AND destination=? AND scope=? AND surface='tab' AND view_id=?",
                            params![live.peer, bot.to_string(), dest, live.scope, key.as_str()],
                            |r| r.get::<_, String>(0),
                        )
                        .optional()?
                        .ok_or(Denied::BotUnavailable)?;
                    ensure!(
                        self.ui_approved(&live.peer, &target_id)?,
                        Denied::BotUnavailable
                    );
                }
                let consumed = tx.execute(
                    "INSERT OR IGNORE INTO bot_ui_feedback
                 SELECT event,?,?,created+60000 FROM bot_ui_actions WHERE actor=? AND request=?
                 AND bot=? AND peer=? AND destination=? AND scope=? AND member=?
                 AND created>? AND created<=? AND (? OR grant_digest=?)",
                    params![
                        id,
                        revision,
                        actor.unwrap_or(self.account.id).to_string(),
                        feedback["requestId"].as_str().ok_or(Denied::Invalid)?,
                        bot.to_string(),
                        live.peer,
                        dest,
                        live.scope,
                        live.member,
                        stamp - 60_000,
                        stamp,
                        actor.is_none(),
                        digest(target.as_bytes())
                    ],
                )?;
                ensure!(consumed == 1, Denied::BotUnavailable);
                // A refresh may overtake the confirmation before a paired client
                // reads this page. Preserve just the latest until its original
                // deadline. Withdrawal cascades without reopening the action.
                let attached = tx.execute(
                    "INSERT OR REPLACE INTO bot_ui_live_feedback
                     SELECT view,event,? FROM bot_ui_feedback WHERE view=? AND revision=?",
                    params![serde_json::to_string(feedback)?, id, revision],
                )?;
                ensure!(attached == 1, Denied::BotUnavailable);
            }
            if surface == "keyboard" {
                tx.execute("DELETE FROM bot_ui_keyboard_requests WHERE id=?", [&id])?;
                if open {
                    // The initiating request is never chosen by the worker and
                    // cannot cause another paired device's keyboard to change.
                    tx.execute("INSERT INTO bot_ui_keyboard_requests SELECT ?,request,created FROM bot_ui_actions
                       WHERE bot=? AND grant_digest=? AND created>?",
                       params![id,bot.to_string(),digest(target.as_bytes()),stamp-OPEN_WINDOW])?;
                }
            }
            // Limit retained cards independently per audience. Avoid evicting unrelated tabs.
            if surface == "message" {
                tx.execute("DELETE FROM bot_ui_views WHERE rowid IN (SELECT rowid FROM bot_ui_views
                    WHERE peer=? AND actor=? AND surface='message' AND json_extract(body,'$.noticeFor') IS NULL ORDER BY rowid DESC LIMIT -1 OFFSET 128)",params![live.peer,who])?;
            } else {
                self.clear_stale_controls(&live.peer, actor)?;
                let (count,size):(i64,i64)=tx.query_row(
                    "SELECT count(*),sum(length(CAST(body AS BLOB))) FROM bot_ui_views WHERE peer=? AND actor=? AND surface!='message'",
                    params![live.peer,who],|r|Ok((r.get(0)?,r.get(1)?)))?;
                ensure!(count <= 8 && size <= 150 * 1024, Denied::Capacity);
            }
            self.ui_published(&live.peer, actor, &id, revision, notify)?;
        }
        if let Publication::GroupChange(event) = publication {
            self.record_group_change(&id, event, body != old)?;
        }
        tx.execute(
            "INSERT INTO bot_ui_requests VALUES(?,?,?,?)",
            params![bot.to_string(), request, payload, revision],
        )?;
        tx.execute("DELETE FROM bot_ui_requests WHERE rowid IN (SELECT rowid FROM bot_ui_requests WHERE bot=? ORDER BY rowid DESC LIMIT -1 OFFSET 16384)",[bot.to_string()])?;
        // Lock only at commit, after every operation that can consult the registry.
        if let Some(p) = live.personal {
            let _grant = hub.personal_grant(session, self.account.id, &p.target, &p.revision)?;
            tx.commit()?;
        } else {
            let _grant = hub.worker_grant(session)?;
            tx.commit()?;
        }
        if retire {
            hub.notify_bots();
        }
        Ok(revision)
    }

    fn clear_stale_controls(&self, peer: &str, actor: Option<EndpointId>) -> Result<()> {
        self.db.execute(
            "DELETE FROM bot_ui_views WHERE peer=?1 AND actor=?2 AND surface='keyboard'
            AND json_extract(body,'$.feedbackOnly')=1 AND NOT EXISTS(
            SELECT 1 FROM bot_ui_live_feedback f JOIN bot_ui_feedback r USING(event)
            WHERE f.id=bot_ui_views.id AND r.expires>?3)",
            params![
                peer,
                actor.map(|a| a.to_string()).unwrap_or_default(),
                now()
            ],
        )?;
        let mut stmt=self.db.prepare(
            "SELECT id,bot,destination,scope,member FROM bot_ui_views WHERE peer=? AND actor=? AND surface!='message'")?;
        let mut rows = stmt.query(params![
            peer,
            actor.map(|a| a.to_string()).unwrap_or_default()
        ])?;
        let mut stale = Vec::new();
        while let Some(row) = rows.next()? {
            let bot = row.get::<_, String>(1)?.parse()?;
            match self.ui_destination(bot, &row.get::<_, String>(2)?, actor) {
                Ok(live)
                    if live.scope == row.get::<_, String>(3)?
                        && live.member == row.get::<_, String>(4)? =>
                {
                    continue;
                }
                Err(e) if !e.is::<Denied>() => return Err(e),
                _ => stale.push(row.get::<_, String>(0)?),
            }
        }
        for id in stale {
            self.db
                .execute("DELETE FROM bot_ui_views WHERE id=?", [id])?;
        }
        Ok(())
    }

    pub(crate) fn ui_views(&self, peer: &str, actor: EndpointId) -> Result<Vec<Value>> {
        let mut query = self.db.prepare(
            "SELECT id,bot,actor,body,revision,created,scope,member,destination,notify,updated,
             (SELECT f.body FROM bot_ui_live_feedback f JOIN bot_ui_feedback r USING(event)
              WHERE f.id=bot_ui_views.id AND r.expires>?3),
             (SELECT d.created_ms FROM bot_direct_cards d WHERE d.id=bot_ui_views.id)
             FROM bot_ui_views WHERE peer=?1 AND (actor='' OR actor=?2)
             ORDER BY surface='message',json_extract(body,'$.noticeFor') IS NULL,rowid DESC",
        )?;
        let mut rows = query.query(params![peer, actor.to_string(), now()])?;
        let mut result = vec![];
        let mut bytes = 2;
        let mut destinations = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let bot: EndpointId = row.get::<_, String>(1)?.parse()?;
            let private = !row.get::<_, String>(2)?.is_empty();
            let dest: String = row.get(8)?;
            let entry = destinations
                .entry((bot, dest.clone()))
                .or_insert_with(|| self.ui_destination(bot, &dest, Some(actor)));
            let live = match entry {
                Ok(live) => live,
                Err(e) if e.is::<Denied>() => continue,
                Err(_) => anyhow::bail!("UI access check failed"),
            };
            if live.peer != peer
                || row.get::<_, String>(6)? != live.scope
                || (private && row.get::<_, String>(7)? != live.member)
            {
                continue;
            }
            let body: String = row.get(3)?;
            let mut v: Value = serde_json::from_str(&body)?;
            if let Some(feedback) = row.get::<_, Option<String>>(11)?
                && body.len() + feedback.len() + r#","feedback":"#.len() <= 48 * 1024
            {
                v["feedback"] = serde_json::from_str(&feedback)?;
            }
            if v["feedbackOnly"] == true && v.get("feedback").is_none() {
                continue;
            }
            if v["appOnly"] == true {
                v["supportsAppOnly"] = json!(true);
                if dest != "owner" {
                    // A worker has no authority to turn off a group's chat.
                    v.as_object_mut().ok_or(Denied::Invalid)?.remove("appOnly");
                }
            }
            v["viewId"] = v["id"].take();
            v["id"] = json!(row.get::<_, String>(0)?);
            v["botId"] = json!(bot);
            v["botName"] = json!(live.name);
            v["revision"] = json!(row.get::<_, i64>(4)?);
            if let Some(ms) = row.get::<_, Option<i64>>(12)? {
                v["direct"] = json!(true);
                v["createdMs"] = json!(ms);
            }
            v["created"] = json!(row.get::<_, i64>(5)?);
            v["private"] = json!(private);
            let keyboard = if private && v["surface"] == "keyboard" && v["open"] == true {
                self.db
                    .query_row(
                        "SELECT request FROM bot_ui_keyboard_requests WHERE id=? AND created>?",
                        params![row.get::<_, String>(0)?, now() - OPEN_WINDOW],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
            } else {
                None
            };
            v["open"] = json!(keyboard.is_some());
            if let Some(request) = keyboard {
                v["openRequestId"] = json!(request);
            }
            v["notify"] = json!(row.get::<_, bool>(9)?);
            bytes += serde_json::to_vec(&v)?.len() + 1;
            if bytes > SNAPSHOT_BYTES {
                break;
            }
            result.push(v);
            if result.len() >= 128 {
                break;
            }
        }
        result.reverse();
        Ok(result)
    }

    #[cfg(test)]
    pub(crate) fn ui_invoke(&self, peer: &str, actor: EndpointId, action: Invoke) -> Result<()> {
        self.ui_invoke_seen(peer, actor, action, None)
    }

    pub(crate) fn ui_accepted_payload(
        &self,
        actor: EndpointId,
        request: Uuid,
    ) -> Result<Option<[u8; 32]>> {
        Ok(self
            .db
            .query_row(
                "SELECT payload FROM bot_ui_actions WHERE actor=? AND request=?",
                params![actor.to_string(), request.to_string()],
                |r| r.get::<_, [u8; 32]>(0),
            )
            .optional()?)
    }

    pub(crate) fn ui_invoke_seen(
        &self,
        peer: &str,
        actor: EndpointId,
        action: Invoke,
        seen: Option<i64>,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let payload = digest(&serde_json::to_vec(&(peer, &action))?);
        let request = action.request_id.to_string();
        let prior = self.ui_accepted_payload(actor, action.request_id)?;
        if let Some(expected) = prior {
            ensure!(payload == expected, Denied::Conflict);
            return Ok(());
        }
        let (bot,scope,dest,member,body):(String,String,String,String,String)=tx.query_row(
            "SELECT bot,scope,destination,member,body FROM bot_ui_views WHERE id=? AND revision=? AND peer=? AND (actor='' OR actor=?)",
            params![action.id,action.revision,peer,actor.to_string()],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))
            .optional()?.ok_or(Denied::BotUnavailable)?;
        let bot: EndpointId = bot.parse()?;
        let live = self.ui_destination(bot, &dest, Some(actor))?;
        ensure!(
            live.peer == peer
                && scope == live.scope
                && (member.is_empty() || member == live.member),
            Denied::BotUnavailable
        );
        let view: Value = serde_json::from_str(&body)?;
        ensure!(valid_ui_action(&view, &action), Denied::Invalid);
        let event = Uuid::new_v4().to_string();
        let token = self.ui_grant(&event);
        let (chat, sender) = self.bot_references(bot, actor, (dest != "owner").then_some(peer));
        let mut frame = json!({"type":"event","kind":"action","eventId":event,"owner":live.personal.as_ref().is_some_and(|p| p.owner),
            "chatId":chat,"senderId":sender,"viewId":view["id"],"surface":view["surface"],
            "revision":action.revision,"actionId":action.action_id,"fields":action.fields});
        // Keep these actions off legacy channels, even on the host account.
        // Never downgrade a pending direct action to a temporary actor grant.
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_direct_cards WHERE id=?)",
            [&action.id],
            |row| row.get::<_, bool>(0),
        )? {
            frame["target"] = json!(live.personal.as_ref().ok_or(Denied::BotUnavailable)?.target);
        }
        if let Some(seen) = seen {
            ensure!(
                view["cursor"]
                    .as_i64()
                    .is_some_and(|current| (0..=current).contains(&seen)),
                Denied::Invalid
            );
            frame["seenCursor"] = json!(seen);
        }
        if dest != "owner" {
            frame["destinationId"] = json!(dest);
        }
        let stamp = now();
        tx.execute(
            "DELETE FROM bot_ui_actions WHERE bot=? AND created<=?",
            params![bot.to_string(), stamp - DAY],
        )?;
        let (total, pending): (i64, i64) = tx.query_row(
            "SELECT count(*),count(frame) FROM bot_ui_actions WHERE bot=?",
            [bot.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        ensure!(total < 16384 && pending < 512, Denied::Full);
        tx.execute("INSERT INTO bot_ui_actions(event,bot,peer,actor,request,payload,scope,member,destination,created,grant_digest,frame)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",params![event,bot.to_string(),peer,actor.to_string(),request,payload,scope,live.member,dest,stamp,
                digest(token.as_bytes()),serde_json::to_string(&frame)?])?;
        if actor == self.account.id {
            self.ui_interacted(peer, &action.id, stamp)?;
        }
        if dest.starts_with("cga_") && view["surface"] == "tab" {
            tx.execute(
                "INSERT INTO group_app_change_proofs(event,id) VALUES(?,?)",
                params![event, action.id],
            )?;
        }
        tx.commit()?;
        self.bot_wake_pending.set(true);
        self.wake_bots();
        Ok(())
    }

    // Called only in the account's seen transaction after a real advance.
    // A receipt for an older in-flight event cannot delete its replacement.
    pub(crate) fn ui_queue_seen(
        &self,
        peer: &str,
        id: &str,
        revision: i64,
        cursor: i64,
    ) -> Result<()> {
        let queued = self.db.execute(
            "INSERT INTO bot_ui_seen_events SELECT id,?1,revision,?2,?3 FROM bot_ui_views
             WHERE peer=?4 AND id=?5 AND revision=?6 AND surface='tab' AND destination='owner'
             AND actor='' AND json_extract(body,'$.cursor')=?2
             ON CONFLICT(id) DO UPDATE SET event=excluded.event,revision=excluded.revision,
             cursor=excluded.cursor,created=excluded.created WHERE excluded.cursor>cursor",
            params![
                Uuid::new_v4().to_string(),
                cursor,
                now(),
                peer,
                id,
                revision
            ],
        )?;
        if queued > 0 {
            self.bot_wake_pending.set(true);
        }
        Ok(())
    }

    pub(crate) fn next_ui_seen(&self, bot: EndpointId) -> Result<Option<Value>> {
        self.ui_seen_frame(bot, false)
    }

    pub(crate) fn next_personal_seen(&self, bot: EndpointId) -> Result<Option<Value>> {
        self.ui_seen_frame(bot, true)
    }

    fn ui_seen_frame(&self, bot: EndpointId, personal: bool) -> Result<Option<Value>> {
        let live = match self.ui_destination(bot, "owner", None) {
            Ok(dest) => dest,
            Err(err) if err.is::<Denied>() => return Ok(None),
            Err(err) => return Err(err),
        };
        let account = live.personal.ok_or(Denied::BotUnavailable)?;
        if !personal && !account.owner {
            return Ok(None);
        }
        let entry = self
            .db
            .query_row(
                "SELECT e.id,event,view_id,e.revision,cursor FROM bot_ui_seen_events e
             JOIN bot_ui_views v ON e.id=v.id WHERE v.bot=? AND v.peer=? AND v.destination='owner'
             AND v.scope=? AND e.created>? ORDER BY e.created,e.id LIMIT 1",
                params![bot.to_string(), live.peer, live.scope, now() - DAY],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        json!({"type":"event","kind":"seen","owner":account.owner,
              "eventId":r.get::<_,String>(1)?,"viewId":r.get::<_,String>(2)?,
              "revision":r.get::<_,i64>(3)?,"seenCursor":r.get::<_,i64>(4)?}),
                    ))
                },
            )
            .optional()?;
        if let Some((id, mut frame)) = entry
            && self.ui_approved(&live.peer, &id)?
        {
            if personal {
                frame["target"] = json!(account.target);
                frame["senderId"] = json!(self.bot_references(bot, self.account.id, None).1);
            }
            return Ok(Some(frame));
        }
        Ok(None)
    }

    pub(crate) fn next_ui_action(&self, bot: EndpointId) -> Result<Option<Value>> {
        self.ui_action_frame(bot, false, false)
    }

    pub(crate) fn next_personal_action(
        &self,
        bot: EndpointId,
        direct: bool,
    ) -> Result<Option<Value>> {
        self.ui_action_frame(bot, true, direct)
    }

    fn ui_action_frame(
        &self,
        bot: EndpointId,
        personal: bool,
        direct: bool,
    ) -> Result<Option<Value>> {
        if !personal
            && self
                .bots
                .as_ref()
                .is_none_or(|h| h.owner() != self.account.id)
        {
            return Ok(None);
        }
        self.db.execute(
            "DELETE FROM bot_ui_actions WHERE bot=? AND created<=?",
            params![bot.to_string(), now() - DAY],
        )?;
        loop {
            let row = self
                .db
                .query_row(
                    "SELECT event,frame,destination,actor,scope,member,request,created FROM bot_ui_actions
                WHERE bot=? AND frame IS NOT NULL AND (? OR json_extract(frame,'$.target') IS NULL)
                ORDER BY created,rowid LIMIT 1",
                    params![bot.to_string(), direct],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, String>(6)?,
                            r.get::<_, i64>(7)?,
                        ))
                    },
                )
                .optional()?;
            let Some((event, body, dest, actor, scope, member, request, created)) = row else {
                return Ok(None);
            };
            match self.ui_destination(bot, &dest, Some(actor.parse()?)) {
                Ok(live) if live.scope == scope && live.member == member => {
                    let mut frame: Value = serde_json::from_str(&body)?;
                    frame["requestId"] = json!(request);
                    if dest.starts_with("cga_") {
                        frame["target"] = json!(dest);
                    }
                    if frame["owner"] == true {
                        frame["createdMs"] = json!(created);
                    }
                    if personal && let Some(account) = live.personal {
                        frame["target"] = json!(account.target);
                    } else {
                        frame["actorGrant"] = json!(self.ui_grant(&event));
                    }
                    return Ok(Some(frame));
                }
                Err(e) if !e.is::<Denied>() => return Err(e),
                _ => {
                    self.db
                        .execute("DELETE FROM bot_ui_actions WHERE event=?", [event])?;
                }
            }
        }
    }

    pub(crate) fn ack_ui_action(&self, session: &Session, event: Uuid) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let _grant = hub.worker_grant(session)?;
        self.db.execute("DELETE FROM bot_ui_seen_events WHERE event=? AND id IN (SELECT id FROM bot_ui_views WHERE bot=?)",
            params![event.to_string(),session.id.to_string()])?;
        // Discard submitted data, keep only the receipt and scoped response right.
        self.db.execute(
            "UPDATE bot_ui_actions SET frame=NULL WHERE event=? AND bot=?",
            params![event.to_string(), session.id.to_string()],
        )?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "bot_ui_tests.rs"]
mod tests;
