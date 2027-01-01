//! A worker may advertise a named app. Only a reviewed, active seat
//! gets a tab destination. It is never a posting or notification destination.
use super::*;
use crate::bots::{InitialBot, Session};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Setup {
    group: String,
    id: EndpointId,
    grant: Uuid,
    bot_addition_revision: String,
    group_app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initial_name: Option<String>,
    request_id: Uuid,
    enabled: bool,
}

impl Store {
    pub(crate) fn declare_group_app(
        &self,
        session: &Session,
        meta: Option<(String, String, String, bool)>,
        creation: Option<Value>,
    ) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        self.require_hosted_bot(session.id)?;
        let tx = self.db.unchecked_transaction()?;
        let id = session.id.to_string();
        if let Some((key, name, description, instances)) = meta {
            ensure!(
                schema::view_key(&json!(key))
                    && valid_name(&name)
                    && name.trim() == name
                    && name.len() <= 80
                    && !description.is_empty()
                    && description.trim() == description
                    && description.len() <= 512
                    && !description.chars().any(char::is_control),
                Denied::Invalid
            );
            if let Some(fields) = &creation {
                ensure!(
                    instances
                        && fields.as_object().is_some_and(|f| f.len() == 3)
                        && ["label", "placeholder", "submit"].iter().all(|k| fields[*k]
                            .as_str()
                            .is_some_and(|s| valid_display_name(s)
                                && s.trim() == s
                                && s.len() <= 80)),
                    Denied::Invalid
                );
            }
            let fields = creation.map(|v| serde_json::to_string(&v)).transpose()?;
            // Keep consent across reconnects only for an identical declaration.
            tx.execute(
                "DELETE FROM group_app_declarations WHERE bot=? AND
                (generation<>? OR view_id<>? OR name<>? OR description<>? OR instances<>? OR
                 (SELECT fields FROM group_app_creation WHERE bot=?1) IS NOT ?)",
                params![
                    id,
                    session.generation,
                    key,
                    name,
                    description,
                    instances,
                    fields
                ],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO group_app_declarations VALUES(?,?,?,?,?,?,?)",
                params![
                    id,
                    session.generation,
                    key,
                    name,
                    description,
                    instances,
                    Uuid::new_v4().to_string()
                ],
            )?;
            if let Some(fields) = fields {
                tx.execute(
                    "INSERT OR IGNORE INTO group_app_creation VALUES(?,?)",
                    params![id, fields],
                )?;
            }
        } else {
            tx.execute("DELETE FROM group_app_declarations WHERE bot=?", [id])?;
        }
        let _lease = hub.worker_grant(session)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn shared_app_targets(&self, session: &Session) -> Result<Value> {
        let mut stmt = self.db.prepare(
            "SELECT destination,previous,initial_name FROM group_app_routes LEFT JOIN group_app_handover USING(destination)
             LEFT JOIN group_app_initial_names USING(destination)
             WHERE bot=? AND destination IS NOT NULL ORDER BY destination",
        )?;
        let mut destinations = Vec::new();
        let mut previous = BTreeMap::new();
        let mut names = BTreeMap::new();
        let mut rows = stmt.query([session.id.to_string()])?;
        while let Some(row) = rows.next()? {
            let dest = row.get::<_, String>(0)?;
            match self.ui_destination(session.id, &dest, None) {
                Ok(_) => {
                    if let Some(old) = row.get::<_, Option<String>>(1)? {
                        previous.insert(dest.clone(), old);
                    }
                    if let Some(name) = row.get::<_, Option<String>>(2)? {
                        names.insert(dest.clone(), name);
                    }
                    destinations.push(dest);
                }
                Err(e) if e.is::<Denied>() => (),
                Err(e) => return Err(e),
            }
        }
        ensure!(session.valid(), Denied::BotUnavailable);
        let mut snapshot = json!({"type":"groupApps","destinations":destinations});
        if !previous.is_empty() {
            snapshot["previous"] = json!(previous);
        }
        if !names.is_empty() {
            snapshot["initialNames"] = json!(names);
        }
        Ok(snapshot)
    }

    fn legacy_group_tab(
        &self,
        bot: EndpointId,
        grant: Uuid,
        key: &str,
    ) -> Result<Option<(String, String, bool, bool)>> {
        let legacy = self
            .db
            .query_row(
                "SELECT v.peer,v.id,v.destination FROM group_bot_destinations d
             JOIN bot_ui_views v ON v.destination=d.destination AND v.peer=d.group_id
             WHERE d.grant=? AND v.bot=? AND v.view_id=? AND v.surface='tab' AND v.actor=''",
                params![grant.to_string(), bot.to_string(), key],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((peer, id, old)) = legacy else {
            return Ok(None);
        };
        let approved = self.ui_approved(&peer, &id)?;
        let active = self.ui_group_app_only(&peer, &id)?;
        Ok(Some((id, old, approved, active)))
    }

    // The declaration token is never a worker address. Bind a device review
    // to the operator, contact permission and exact placement it displayed.
    pub(in crate::store) fn group_app_details(
        &self,
        bot: EndpointId,
        seat: Option<Uuid>,
    ) -> Result<Option<Value>> {
        let row = self
            .db
            .prepare_cached(
                "SELECT generation,view_id,name,description,revision,instances
             FROM group_app_declarations WHERE bot=?",
            )?
            .query_row([bot.to_string()], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, bool>(5)?,
                ))
            })
            .optional()?;
        let Some((generation, key, name, description, declaration, instances)) = row else {
            return Ok(None);
        };
        let Some(hub) = self.owned_bot_registry()? else {
            return Ok(None);
        };
        let Some(profile) = hub.profile(bot)? else {
            return Ok(None);
        };
        if generation != profile.generation
            || !hub.is_local_bot(bot)?
            || !hub.access(bot)?.direct_messages
            || !self.bot_contact(bot)?
            || hub.is_private_pilot(bot)?
        {
            return Ok(None);
        }
        let access = self.bot_access_revision(bot)?;
        if let Err(e) = self.check_bot_revision(bot, &access) {
            if e.is::<Denied>() {
                return Ok(None);
            }
            return Err(e);
        }
        let mut info = json!({"viewId":key,"name":name,"description":description});
        if instances {
            info["instances"] = json!(true);
        }
        let mut placement = None;
        let mut legacy = None;
        if let Some(grant) = seat {
            let row=self.db.prepare_cached(
                "SELECT revision,destination IS NOT NULL FROM group_app_routes WHERE bot=? AND grant=?"
            )?.query_row(params![bot.to_string(),grant.to_string()],|r|Ok((
                r.get::<_,String>(0)?,r.get::<_,bool>(1)?))
            ).optional()?;
            info["enabled"] = json!(row.as_ref().is_some_and(|p| p.1));
            placement = row.map(|p| p.0);
            if info["enabled"] == false {
                legacy = self.legacy_group_tab(bot, grant, &key)?;
            }
        }
        if legacy.is_none()
            && info["enabled"] != true
            && let Some(fields) = self
                .db
                .query_row(
                    "SELECT fields FROM group_app_creation WHERE bot=?",
                    [bot.to_string()],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
        {
            info["creation"] = serde_json::from_str(&fields)?;
        }
        info["revision"] = json!(URL_SAFE_NO_PAD.encode(digest(&serde_json::to_vec(&(
            declaration,
            access,
            profile.version,
            profile.operator,
            seat,
            placement,
            legacy
        ))?)));
        Ok(Some(info))
    }

    pub(in crate::store) fn install_shared_app(
        &self,
        group: &str,
        grant: Uuid,
        bot: &InitialBot,
    ) -> Result<()> {
        if let Some(review) = &bot.group_app {
            let app = self
                .group_app_details(bot.id, None)?
                .ok_or(Denied::GroupBotAuthority)?;
            ensure!(app["revision"] == *review, Denied::GroupBotStale);
            self.write_app_route(
                group,
                bot.id,
                grant,
                true,
                &app,
                bot.initial_name.as_deref(),
            )?;
        } else {
            ensure!(bot.initial_name.is_none(), Denied::Invalid);
        }
        Ok(())
    }

    fn write_app_route(
        &self,
        group: &str,
        bot: EndpointId,
        grant: Uuid,
        enabled: bool,
        app: &Value,
        initial_name: Option<&str>,
    ) -> Result<String> {
        let db = &self.db;
        let revision = Uuid::new_v4().to_string();
        let target = enabled.then(|| format!("cga_{}", Uuid::new_v4().simple()));
        db.execute(
            "DELETE FROM group_app_routes WHERE group_id=? AND grant=?",
            params![group, grant.to_string()],
        )?;
        db.execute(
            "INSERT INTO group_app_routes VALUES(?,?,?,?,?)",
            params![group, grant.to_string(), bot.to_string(), revision, target],
        )?;
        if let Some(input) = initial_name {
            let dest = target.as_deref().ok_or(Denied::Invalid)?;
            let placeholder = app["creation"]["placeholder"]
                .as_str()
                .ok_or(Denied::GroupBotStale)?;
            let name = if input.is_empty() { placeholder } else { input };
            ensure!(
                valid_display_name(name) && name.trim() == name && name.len() <= 80,
                Denied::Invalid
            );
            db.execute(
                "INSERT INTO group_app_initial_names VALUES(?,?)",
                params![dest, name],
            )?;
        }
        if let Some(dest) = target
            && let Some((id, previous, _, active)) =
                self.legacy_group_tab(bot, grant, app["viewId"].as_str().ok_or(Denied::Invalid)?)?
        {
            // Keep the tab's local identity, selection and seen cursor. Detach
            // the old controls so an in-flight tap cannot acquire the new grant.
            ensure!(!active, Denied::GroupBotConflict);
            let prior = self.ui_destination(bot, &previous, None)?;
            let live = self.ui_destination(bot, &dest, None)?;
            ensure!(
                prior.peer == group && live.peer == group,
                Denied::GroupBotConflict
            );
            let version = db
                .query_row(
                    "UPDATE bot_ui_views SET destination=?,scope=?,revision=revision+1,
                    body=json_remove(body,'$.appOnly'),notify=0
                 WHERE peer=? AND id=? AND scope=? AND (? OR json_extract(body,'$.title')=?)
                 RETURNING revision",
                    params![
                        dest,
                        live.scope,
                        group,
                        id,
                        prior.scope,
                        app["instances"] == true,
                        app["name"].as_str()
                    ],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
                .ok_or(Denied::GroupBotConflict)?;
            db.execute(
                "INSERT INTO group_app_handover VALUES(?,?)",
                params![dest, previous],
            )?;
            self.approve_shared_tab(group, &id)?;
            self.ui_published(group, None, &id, version, false)?;
        }
        if enabled {
            // Bound the complete frame, including escaped names. Retiring
            // a grant or a previous address can only shrink the snapshot.
            let bytes:i64=db.query_row(
                "SELECT coalesce(sum(39+CASE WHEN previous IS NOT NULL THEN 78
                   WHEN initial_name IS NOT NULL THEN 40+length(CAST(json_quote(initial_name) AS BLOB))
                   ELSE 0 END),0)
                 FROM group_app_routes LEFT JOIN group_app_handover USING(destination)
                 LEFT JOIN group_app_initial_names USING(destination)
                 WHERE bot=? AND destination IS NOT NULL",
                [bot.to_string()],|r|r.get(0))?;
            ensure!(bytes + 128 < 65536, Denied::Capacity);
        }
        Ok(revision)
    }

    pub(super) fn approve_shared_tab(&self, group: &str, id: &str) -> Result<()> {
        self.db.execute(
            "INSERT INTO bot_ui_preferences(peer,id,approved) VALUES(?,?,1)
             ON CONFLICT(peer,id) DO UPDATE SET approved=1",
            params![group, id],
        )?;
        Ok(())
    }

    pub(in crate::store) fn setup_group_app(&self, req: Setup) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let hub = self
            .owned_bot_registry()?
            .ok_or(Denied::GroupBotAuthority)?;
        self.owner(&req.group)
            .map_err(|_| Denied::GroupBotAuthority)?;
        self.require_hosted_bot(req.id)?;
        self.require_bot_group_access(req.id, &req.group)
            .map_err(|_| Denied::GroupBotAuthority)?;
        ensure!(
            self.posting_seat(&req.group, req.id)?
                .is_some_and(|p| p.0 == req.grant),
            Denied::GroupBotStale
        );
        let payload = digest(&serde_json::to_vec(&req)?);
        let request = req.request_id.to_string();
        if let Some((old, current)) = tx
            .query_row(
                "SELECT r.payload,coalesce(a.revision=r.revision,0) FROM group_app_receipts r
             LEFT JOIN group_app_routes a USING(group_id,grant) WHERE r.request=?",
                [&request],
                |r| Ok((r.get::<_, [u8; 32]>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?
        {
            ensure!(old == payload, Denied::GroupBotConflict);
            ensure!(current, Denied::GroupBotStale);
            return Ok(json!({"ok":true}));
        }
        // Capture the registry identity before matching the review. Recheck it
        // under the registry lock when committing the archive transaction.
        let profile = hub.profile(req.id)?.ok_or(Denied::GroupBotStale)?;
        let reviewed = InitialBot {
            id: req.id,
            access_revision: self.bot_access_revision(req.id)?,
            profile_version: profile.version,
            operator: profile.operator,
            allow_group: !hub.access(req.id)?.all_groups(),
            allow_updates: false,
            group_app: Some(req.group_app.clone()),
            initial_name: req.initial_name.clone(),
        };
        let app = self
            .group_app_details(req.id, Some(req.grant))?
            .ok_or(Denied::GroupBotStale)?;
        ensure!(
            req.bot_addition_revision == self.bot_addition_revision(&req.group)?
                && app["revision"] == req.group_app
                && app["enabled"] != req.enabled,
            Denied::GroupBotStale
        );
        let revision = self.write_app_route(
            &req.group,
            req.id,
            req.grant,
            req.enabled,
            &app,
            req.initial_name.as_deref(),
        )?;
        tx.execute(
            "INSERT INTO group_app_receipts VALUES(?,?,?,?,?)",
            params![request, payload, req.group, req.grant.to_string(), revision],
        )?;
        hub.commit_group_app(tx, &req.group, &reviewed)
            .map_err(|e| {
                if e.is::<Denied>() {
                    Denied::GroupBotStale.into()
                } else {
                    e
                }
            })?;
        hub.notify_bots();
        Ok(json!({"ok":true}))
    }
}

impl Store {
    // Keep a tombstone with a fresh revision, so delayed approvals cannot
    // resurrect a route after a worker withdraws the tab.
    pub(super) fn retire_shared_app(&self, dest: &str) -> Result<()> {
        let (group, grant, bot): (String, String, String) = self.db.query_row(
            "SELECT group_id,grant,bot FROM group_app_routes WHERE destination=?",
            [dest],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        self.write_app_route(
            &group,
            bot.parse()?,
            grant.parse()?,
            false,
            &Value::Null,
            None,
        )?;
        Ok(())
    }
}
