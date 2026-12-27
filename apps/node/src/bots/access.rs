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
            group_mode: GroupMode::All,
            groups: Vec::new(),
        }
    }
}

impl Access {
    pub(super) fn read(db: &Connection, bot: EndpointId) -> Result<Self> {
        let value: Option<String> = db
            .query_row(
                "SELECT policy FROM bot_policies WHERE bot=?",
                [bot.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        match value {
            Some(raw) => Ok(serde_json::from_str(&raw)?),
            None => Ok(Self::default()),
        }
    }

    pub(super) fn write(&self, db: &Connection, bot: EndpointId) -> Result<()> {
        db.execute(
            "INSERT INTO bot_policies(bot,policy) VALUES(?,?)
            ON CONFLICT(bot) DO UPDATE SET policy=excluded.policy WHERE policy<>excluded.policy",
            params![bot.to_string(), serde_json::to_string(self)?],
        )?;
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
        ensure!(
            next.group_mode == GroupMode::Selected || next.groups.is_empty(),
            Denied::Invalid
        );
        next.groups.sort_unstable();
        next.groups.dedup();
        let mut state = self.state()?;
        ensure!(!state.retired, Denied::BotUnavailable);
        let tx = state.db.transaction()?;
        let current = Access::read(&tx, bot)?;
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
        // Invalidate old queue entries everywhere, including archives which
        // missed the change while offline. Do not rotate the worker token.
        tx.execute(
            "UPDATE bots SET epoch=epoch+1 WHERE id=?",
            [bot.to_string()],
        )?;
        next.revision += 1;
        next.write(&tx, bot)?;
        tx.commit()?;
        state.disconnect(bot);
        self.changed();
        Ok(next)
    }
}
