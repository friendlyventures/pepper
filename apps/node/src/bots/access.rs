//! The host policy is a ceiling. Assignments, human consent and per-group
//! grants remain independent prerequisites. Only private setup may edit general policy. A paired
//! owner may also approve a specific seat in a group they own.
use super::*;
use crate::store::Denied;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum GroupMode {
    All,
    Selected,
    None,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Access {
    revision: i64,
    pub direct_messages: bool,
    pub owner_alerts: bool,
    #[serde(default)]
    pub personal_apps: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub owner_voice: bool,
    pub group_mode: GroupMode,
    pub groups: Vec<String>,
}

impl Default for Access {
    fn default() -> Self {
        // Before the first edit, keep the existing assignment and grant rules.
        Self {
            revision: 0,
            direct_messages: true,
            owner_alerts: true,
            personal_apps: false,
            owner_voice: false,
            group_mode: GroupMode::All,
            groups: Vec::new(),
        }
    }
}

impl Access {
    pub(super) fn read(db: &Connection, bot: EndpointId) -> Result<Self> {
        let value: Option<(String, Option<i64>, Option<i64>)> = db
            .query_row(
                "SELECT policy, a.revision, v.revision FROM bot_policies
                 LEFT JOIN bot_personal_apps a USING(bot)
                 LEFT JOIN bot_owner_voice v USING(bot) WHERE bot=?",
                [bot.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        match value {
            Some((raw, grant, voice)) => {
                let mut access: Self = serde_json::from_str(&raw)?;
                access.personal_apps = grant == Some(access.revision);
                access.owner_voice = access.direct_messages && voice == Some(access.revision);
                Ok(access)
            }
            None => Ok(Self::default()),
        }
    }

    pub(super) fn write(&self, db: &Connection, bot: EndpointId) -> Result<()> {
        // Earlier nodes reject unknown policy fields. Keep the opt-in separate
        // and invalidate it on any policy edit made during a rollback.
        db.execute(
            "INSERT INTO bot_policies(bot,policy) VALUES(?,json_remove(?, '$.personalApps', '$.ownerVoice'))
            ON CONFLICT(bot) DO UPDATE SET policy=excluded.policy WHERE policy<>excluded.policy",
            params![bot.to_string(), serde_json::to_string(self)?],
        )?;
        if self.owner_voice {
            db.execute(
                "INSERT INTO bot_owner_voice(bot,revision) VALUES(?,?)
                 ON CONFLICT(bot) DO UPDATE SET revision=excluded.revision",
                params![bot.to_string(), self.revision],
            )?;
        } else {
            db.execute("DELETE FROM bot_owner_voice WHERE bot=?", [bot.to_string()])?;
        }
        if self.personal_apps {
            db.execute(
                "INSERT INTO bot_personal_apps(bot,revision) VALUES(?,?)
                 ON CONFLICT(bot) DO UPDATE SET revision=excluded.revision",
                params![bot.to_string(), self.revision],
            )?;
        } else {
            db.execute(
                "DELETE FROM bot_personal_apps WHERE bot=?",
                [bot.to_string()],
            )?;
        }
        Ok(())
    }

    fn permits_group(&self, owner: bool, group: &str) -> bool {
        match self.group_mode {
            GroupMode::All => true,
            GroupMode::Selected => owner && self.groups.iter().any(|g| g == group),
            GroupMode::None => false,
        }
    }

    pub(super) fn imported(direct_messages: bool, groups: bool) -> Self {
        Self {
            direct_messages,
            owner_alerts: false,
            group_mode: if groups {
                GroupMode::All
            } else {
                GroupMode::None
            },
            ..Self::default()
        }
    }
}

impl Hub {
    // The caller holds the person's archive lock and supplies its current,
    // unblocked contact revision. A new assignment or block cycle must not
    // let queued work use a target from an earlier grant.
    fn personal_target_locked(
        &self,
        state: &State,
        person: EndpointId,
        bot: EndpointId,
        revision: &str,
    ) -> Result<Option<String>> {
        if state.retired || revision.is_empty() {
            return Ok(None);
        }
        let access = Access::read(&state.db, bot)?;
        let enabled = if person == self.owner() {
            access.owner_alerts
        } else {
            access.personal_apps
        };
        if !access.direct_messages || !enabled {
            return Ok(None);
        }
        let epochs: Option<(i64, i64)> = state
            .db
            .query_row(
                "SELECT b.epoch,a.epoch FROM bots b JOIN assignments a ON a.bot=b.id
             WHERE b.id=? AND a.person=? AND b.external IS NULL AND NOT b.paused AND NOT b.removed",
                params![bot.to_string(), person.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((epoch, assignment)) = epochs else {
            return Ok(None);
        };
        let binding = format!("ui.personal.v1/{bot}/{person}/{epoch}/{assignment}/{revision}");
        let key = digest(binding.as_bytes());
        Ok(Some(format!(
            "cnp_{:032x}",
            u128::from_be_bytes(key[..16].try_into()?)
        )))
    }

    pub(crate) fn personal_target(
        &self,
        person: EndpointId,
        bot: EndpointId,
        revision: &str,
    ) -> Result<Option<String>> {
        let state = self.state()?;
        self.personal_target_locked(&state, person, bot, revision)
    }

    // Keep the registry grant through COMMIT in the recipient's archive.
    pub(crate) fn personal_grant(
        &self,
        session: &Session,
        person: EndpointId,
        target: &str,
        revision: &str,
    ) -> Result<impl Drop + '_> {
        let state = self.active_lease(session)?;
        ensure!(
            self.personal_target_locked(&state, person, session.id, revision)?
                .as_deref()
                == Some(target),
            Denied::BotUnavailable
        );
        Ok(state)
    }

    pub(crate) fn access(&self, bot: EndpointId) -> Result<Access> {
        Access::read(&self.state()?.db, bot)
    }

    pub(crate) fn permits_group(
        &self,
        bot: EndpointId,
        creator: EndpointId,
        group: &str,
    ) -> Result<bool> {
        Ok(self
            .access(bot)?
            .permits_group(creator == self.owner(), group))
    }

    // Other human archives have independent locks. Serialize their final
    // grant checks with policy edits through the archive commit.
    pub(crate) fn seat_grant(
        &self,
        bot: EndpointId,
        creator: EndpointId,
        group: &str,
    ) -> Result<impl Drop + '_> {
        let state = self.state()?;
        ensure!(
            Access::read(&state.db, bot)?.permits_group(creator == self.owner(), group),
            Denied::BotUnavailable
        );
        Ok(state)
    }

    pub(crate) fn event_grant(&self, bot: EndpointId, epoch: i64) -> Result<impl Drop + '_> {
        let state = self.state()?;
        ensure!(!state.retired && state.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bots WHERE id=? AND epoch=? AND NOT removed AND NOT paused)",
            params![bot.to_string(),epoch], |row| row.get::<_,bool>(0))?, Denied::BotUnavailable);
        Ok(state)
    }

    // Called inside the owner's store lock after validating group ownership.
    pub(crate) fn set_access(&self, bot: EndpointId, mut next: Access) -> Result<Access> {
        if !next.direct_messages {
            next.personal_apps = false;
            next.owner_voice = false;
        }
        ensure!(
            next.group_mode == GroupMode::Selected || next.groups.is_empty(),
            Denied::Invalid
        );
        next.groups.sort_unstable();
        next.groups.dedup();
        let mut state = self.state()?;
        ensure!(!state.retired, Denied::BotUnavailable);
        let tx = state.db.transaction()?;
        let mut current = Access::read(&tx, bot)?;
        ensure!(current.revision == next.revision, Denied::Conflict);
        ensure!(
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM bots WHERE id=? AND external IS NULL AND NOT removed)",
                [bot.to_string()],
                |row| row.get::<_, bool>(0)
            )?,
            Denied::BotUnavailable
        );
        if current == next {
            return Ok(current);
        }
        // A personal-apps-only edit does not invalidate the owner's own
        // reader, its notification preferences or the bot's group grants.
        current.personal_apps = next.personal_apps;
        if current != next {
            // Other policy changes invalidate old queue entries everywhere,
            // including archives which missed the change while offline.
            tx.execute(
                "UPDATE bots SET epoch=epoch+1 WHERE id=?",
                [bot.to_string()],
            )?;
        } else if !next.personal_apps {
            // Rotate the affected assignments even when their archives are
            // offline. Enabling the feature again cannot restore an old grant.
            tx.execute(
                "INSERT OR REPLACE INTO assignments(person,bot)
                 SELECT person,bot FROM assignments WHERE bot=? AND person<>? ORDER BY epoch",
                params![bot.to_string(), self.owner().to_string()],
            )?;
        }
        next.revision += 1;
        next.write(&tx, bot)?;
        tx.commit()?;
        state.disconnect(bot);
        self.changed();
        Ok(next)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InitialBot {
    pub id: EndpointId,
    pub access_revision: String,
    pub profile_version: i64,
    pub operator: String,
    pub allow_group: bool,
    pub allow_updates: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_name: Option<String>,
}

impl Access {
    pub(crate) fn all_groups(&self) -> bool {
        self.group_mode == GroupMode::All
    }

    pub(crate) fn group_creation(&self, can_approve: bool) -> Option<&'static str> {
        if self.all_groups() {
            Some("allowed")
        } else if can_approve {
            Some("approve")
        } else {
            None
        }
    }
}

impl Hub {
    // Validate inside the registry lock and retain the lock through archive
    // commit. Authorization can change after the initial device review.
    fn reviewed_policy(
        &self,
        state: &State,
        archive: &Connection,
        person: EndpointId,
        bot: &InitialBot,
    ) -> Result<Access> {
        let id = bot.id;
        let (epoch, assignment): (i64, i64) = archive
            .query_row(
                "SELECT epoch,assignment FROM bot_access WHERE id=? AND revision=?",
                params![id.to_string(), bot.access_revision],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::BotUnavailable)?;
        ensure!(
            state.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bots b JOIN assignments a ON a.bot=b.id
                WHERE b.id=? AND b.version=? AND b.epoch=? AND a.person=? AND a.epoch=?
                AND coalesce(b.external,?)=? AND NOT b.paused AND NOT b.removed)",
                params![
                    id.to_string(),
                    bot.profile_version,
                    epoch,
                    person.to_string(),
                    assignment,
                    state.operator,
                    bot.operator
                ],
                |r| r.get::<_, bool>(0)
            )?,
            Denied::BotUnavailable
        );
        let access = Access::read(&state.db, id)?;
        ensure!(bot.allow_group != access.all_groups(), Denied::Conflict);
        if bot.allow_group || bot.allow_updates || bot.group_app.is_some() {
            ensure!(
                person == self.owner()
                    && state.db.query_row(
                        "SELECT external IS NULL FROM bots WHERE id=?",
                        [id.to_string()],
                        |r| r.get::<_, bool>(0)
                    )?,
                Denied::BotOwner
            );
        }
        Ok(access)
    }

    pub(crate) fn commit_group_app(
        &self,
        archive: rusqlite::Transaction<'_>,
        group: &str,
        bot: &InitialBot,
    ) -> Result<()> {
        let state = self.state()?;
        ensure!(!state.retired, Denied::BotUnavailable);
        let access = self.reviewed_policy(&state, &archive, self.owner(), bot)?;
        ensure!(
            access.direct_messages && access.permits_group(true, group),
            Denied::GroupBotAuthority
        );
        archive.commit()?;
        Ok(())
    }

    // The account holds its store lock. SQLite cannot guarantee a cross-file
    // commit with a WAL archive. Reserve only the brand-new, unguessable group
    // in the registry first, then commit all seats, invitations, destinations
    // and the retry receipt together. No seat can exist before its policy.
    pub(crate) fn commit_initial_bots(
        &self,
        archive: rusqlite::Transaction<'_>,
        person: EndpointId,
        group: &str,
        bots: &[InitialBot],
    ) -> Result<()> {
        let state = self.state()?;
        ensure!(!state.retired, Denied::BotUnavailable);
        let tx = state.db.unchecked_transaction()?;
        for bot in bots {
            let id = bot.id;
            let mut access = self.reviewed_policy(&state, &archive, person, bot)?;
            if bot.allow_group {
                let was_none = access.group_mode == GroupMode::None;
                access.group_mode = GroupMode::Selected;
                access.groups.push(group.to_owned());
                access.groups.sort_unstable();
                // No existing grant changes. Preserve worker epoch and queued
                // events while rejecting a stale policy editor's next write.
                access.revision += 1;
                access.write(&tx, id)?;
                tx.execute(
                    "INSERT INTO bot_pending_group_access VALUES(?,?,?)",
                    params![group, id.to_string(), was_none],
                )?;
            }
        }
        tx.commit()?;
        let result = archive.commit();
        drop(state);
        self.changed();
        result?;
        Ok(())
    }

    // Also run after a restart. A crash between the two commits leaves no
    // useful grant. Only remove that exact unused id, never restore a policy
    // snapshot over subsequent edits.
    pub(crate) fn finish_initial_bots(&self, archive: &Connection) -> Result<()> {
        let state = self.state()?;
        let pending = state
            .db
            .prepare_cached("SELECT group_id,bot,was_none FROM bot_pending_group_access")?
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if pending.is_empty() {
            return Ok(());
        }
        let tx = state.db.unchecked_transaction()?;
        for (group, bot, was_none) in pending {
            if !archive.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_chats WHERE id=?)",
                [&group],
                |r| r.get::<_, bool>(0),
            )? {
                let id = bot.parse()?;
                let mut access = Access::read(&tx, id)?;
                if access.groups.contains(&group) {
                    access.groups.retain(|g| g != &group);
                    if was_none && access.groups.is_empty() {
                        access.group_mode = GroupMode::None;
                    }
                    access.revision += 1;
                    access.write(&tx, id)?;
                }
            }
            tx.execute(
                "DELETE FROM bot_pending_group_access WHERE group_id=? AND bot=?",
                params![group, bot],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

impl Hub {
    // The group already exists, so the group-creation recovery rule (look for
    // the group id) would retain access after a failed archive commit. Stage
    // only an inert review until the exact new seat is durable. Old nodes do
    // not read this table and cannot treat the pending approval as a grant.
    pub(crate) fn commit_group_addition(
        &self,
        archive: rusqlite::Transaction<'_>,
        person: EndpointId,
        group: &str,
        grant: Uuid,
        bot: &InitialBot,
    ) -> Result<()> {
        let state = self.state()?;
        ensure!(!state.retired, Denied::BotUnavailable);
        let policy = self.reviewed_policy(&state, &archive, person, bot)?;
        ensure!(policy.direct_messages, Denied::BotUnavailable);
        if policy.permits_group(person == self.owner(), group) {
            archive.commit()?;
            return Ok(());
        }
        ensure!(bot.allow_group && person == self.owner(), Denied::BotOwner);
        state.db.execute(
            "INSERT INTO bot_pending_seat_access VALUES(?,?,?,?,?)",
            params![
                group,
                bot.id.to_string(),
                grant.to_string(),
                policy.revision,
                serde_json::to_vec(bot)?
            ],
        )?;
        // Stage both writes before committing either. A failed policy write
        // or archive commit rolls back both changes. If the process exits
        // between the commits, only the exact approved seat can finish.
        let tx = state.db.unchecked_transaction()?;
        let grant = grant.to_string();
        let staged = Self::stage_seat(&tx, policy, group, &grant, bot.id)
            .and_then(|()| Ok(archive.commit()?));
        if let Err(error) = staged {
            tx.rollback()?;
            state
                .db
                .execute("DELETE FROM bot_pending_seat_access WHERE grant=?", [grant])?;
            return Err(error);
        }
        tx.commit()?;
        drop(state);
        self.changed();
        Ok(())
    }

    fn stage_seat(
        tx: &rusqlite::Transaction<'_>,
        mut policy: Access,
        group: &str,
        grant: &str,
        bot: EndpointId,
    ) -> Result<()> {
        policy.group_mode = GroupMode::Selected;
        policy.groups.push(group.to_owned());
        policy.groups.sort_unstable();
        policy.revision += 1;
        policy.write(tx, bot)?;
        tx.execute("DELETE FROM bot_pending_seat_access WHERE grant=?", [grant])?;
        Ok(())
    }

    // Called only under the owner's archive lock. A removal, block, stale
    // assignment or intervening policy edit invalidates an unfinished grant.
    pub(crate) fn finish_pending_seats(&self, archive: &Connection) -> Result<()> {
        let state = self.state()?;
        let pending = state
            .db
            .prepare_cached(
                "SELECT group_id,bot,grant,revision,review FROM bot_pending_seat_access",
            )?
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Vec<u8>>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (group, id, grant, revision, review) in pending {
            let bot: InitialBot = serde_json::from_slice(&review)?;
            let active = archive.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_bots b JOIN group_chats c ON c.id=b.group_id
                  WHERE b.group_id=? AND b.id=? AND b.grant=? AND b.active
                  AND c.state='joined' AND c.creator=?)",
                params![group, id, grant, self.owner().to_string()],
                |r| r.get::<_, bool>(0),
            )?;
            if active && !state.retired && bot.id.to_string() == id && bot.allow_group {
                match self.reviewed_policy(&state, archive, self.owner(), &bot) {
                    Ok(policy)
                        if policy.revision == revision && !policy.permits_group(true, &group) =>
                    {
                        let tx = state.db.unchecked_transaction()?;
                        Self::stage_seat(&tx, policy, &group, &grant, bot.id)?;
                        tx.commit()?;
                        self.changed();
                        continue;
                    }
                    Err(error) if !error.is::<Denied>() => return Err(error),
                    _ => {}
                }
            }
            state
                .db
                .execute("DELETE FROM bot_pending_seat_access WHERE grant=?", [grant])?;
        }
        Ok(())
    }
}
