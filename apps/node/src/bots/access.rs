//! The host policy is a ceiling. Assignments, human consent and per-group
//! grants remain independent prerequisites. Only private setup may edit it.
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
