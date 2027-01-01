//! Explicit group creation with an initial restricted roster. A separate
//! action makes older nodes reject the whole request rather than drop bots.
use super::*;
use crate::{bots::InitialBot, store::Capability};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateWithBots {
    request_id: Uuid,
    members: Vec<EndpointId>,
    title: Option<String>,
    photo: Option<String>,
    bots: Vec<InitialBot>,
}

impl CreateWithBots {
    fn receipt(&self, store: &Store) -> Result<Option<String>> {
        let prior = store
            .db
            .query_row(
                "SELECT payload,group_id FROM group_creation_receipts WHERE request=?",
                [self.request_id.to_string()],
                |r| Ok((r.get::<_, Hash>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((hash, id)) = prior {
            ensure!(hash == digest(&serde_json::to_vec(self)?), Denied::Conflict);
            store.owner(&id)?;
            return Ok(Some(id));
        }
        Ok(None)
    }

    pub(in crate::store) fn requirements(
        &self,
        store: &Store,
    ) -> Result<(Vec<EndpointId>, Capability)> {
        let capability = if self.bots.iter().any(|b| b.allow_updates) {
            Capability::GroupBotPosts
        } else {
            Capability::GroupBots
        };
        if self.receipt(store)?.is_some() {
            return Ok((vec![], capability));
        }
        ensure!(
            !store.is_deleted()?
                && !self.bots.is_empty()
                && self.members.len() + self.bots.len() < 10,
            Denied::Invalid
        );
        ensure!(
            self.title
                .as_deref()
                .map_or(!self.members.is_empty(), |t| valid_name(t.trim())),
            Denied::Name
        );
        let mut ids = HashSet::new();
        for &peer in &self.members {
            ensure!(
                ids.insert(peer)
                    && !store.is_bot(peer)?
                    && store.trusted(peer)?
                    && !store.retired(peer)?,
                Denied::Unknown
            );
        }
        let hub = store.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        for bot in &self.bots {
            ensure!(ids.insert(bot.id), Denied::Invalid);
            store.check_bot_revision(bot.id, &bot.access_revision)?;
            if bot.allow_group || bot.allow_updates || bot.group_app.is_some() {
                ensure!(
                    store.owned_bot_registry()?.is_some() && hub.is_local_bot(bot.id)?,
                    Denied::BotOwner
                );
            }
            ensure!(
                hub.access(bot.id)?.all_groups() != bot.allow_group
                    && !hub.is_private_pilot(bot.id)?,
                Denied::BotUnavailable
            );
        }
        Ok((self.members.clone(), capability))
    }

    pub(in crate::store) fn commit(self, store: &Store) -> Result<String> {
        if let Some(group) = self.receipt(store)? {
            return Ok(group);
        }
        let hub = store.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let payload = digest(&serde_json::to_vec(&self)?);
        let tx = store.db.unchecked_transaction()?;
        let group = store.insert_group(self.title.as_deref(), &self.members, self.photo)?;
        for bot in &self.bots {
            let profile = hub.profile(bot.id)?.ok_or(Denied::BotUnavailable)?;
            ensure!(
                profile.version == bot.profile_version
                    && profile.operator == bot.operator
                    && matches!(profile.status.as_str(), "new" | "connected" | "offline"),
                Denied::BotUnavailable
            );
            let grant = store.install_group_bot(&group, &profile)?;
            store.install_shared_app(&group, grant, bot)?;
            if bot.allow_updates {
                store.install_group_posting(&group, &profile, grant, true)?;
            }
        }
        tx.execute(
            "INSERT INTO group_creation_receipts VALUES(?,?,?)",
            params![self.request_id.to_string(), payload, group],
        )?;
        let result = hub.commit_initial_bots(tx, store.account.id, &group, &self.bots);
        if self.bots.iter().any(|b| b.allow_group) {
            hub.finish_initial_bots(&store.db)?;
        }
        result?;
        Ok(group)
    }
}
