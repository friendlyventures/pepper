//! Reviewed additions to existing groups. The legacy invite route cannot
//! change policy. Older nodes reject this whole action, including its consent.
use super::*;
use crate::{bots::InitialBot, store::Capability};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AddBot {
    group: String,
    request_id: Uuid,
    bot_addition_revision: String,
    bot: InitialBot,
}

impl Store {
    // The signed head covers accepted members and seats. Pending invitations
    // are private and can change without a signed revision. Never expose their
    // grants, or invalidate the review for ordinary chat activity.
    pub(in crate::store) fn bot_addition_revision(&self, group: &str) -> Result<String> {
        let row = self
            .db
            .prepare_cached(
                "SELECT head,title,(SELECT json_group_array(grant ORDER BY id)
                  FROM group_members WHERE group_id=c.id AND pending)
             FROM group_chats c WHERE id=? AND state='joined'",
            )?
            .query_row([group], |r| {
                Ok((
                    r.get::<_, Hash>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
        Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(digest(&serde_json::to_vec(&(group, row))?)))
    }
}

impl AddBot {
    fn replayed(&self, store: &Store) -> Result<bool> {
        let prior = store
            .db
            .query_row(
                "SELECT v.payload,b.active FROM group_bot_requests r
             LEFT JOIN group_bot_reviews v USING(request)
             JOIN group_bots b USING(group_id,grant) WHERE r.request=?",
                [self.request_id.to_string()],
                |r| Ok((r.get::<_, Option<Hash>>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?;
        let Some((payload, active)) = prior else {
            return Ok(false);
        };
        ensure!(
            active && payload == Some(digest(&serde_json::to_vec(self)?)),
            Denied::GroupBotConflict
        );
        Ok(true)
    }

    pub(in crate::store) fn requirements(
        &self,
        store: &Store,
    ) -> Result<(Vec<EndpointId>, Capability)> {
        let bot = &self.bot;
        let capability = if bot.allow_updates {
            Capability::GroupBotPosts
        } else {
            Capability::GroupBots
        };
        ensure!(
            key_creator(&self.group)? == store.account.id,
            Denied::GroupBotAuthority
        );
        store.joined(&self.group).map_err(stale)?;
        let hub = store.bots.as_ref().ok_or(Denied::GroupBotAuthority)?;
        store
            .check_bot_revision(bot.id, &bot.access_revision)
            .map_err(stale)?;
        ensure!(!hub.is_private_pilot(bot.id)?, Denied::GroupBotAuthority);
        let host = store.owned_bot_registry()?.is_some() && hub.is_local_bot(bot.id)?;
        let policy = hub.access(bot.id)?;
        ensure!(policy.direct_messages, Denied::GroupBotAuthority);
        ensure!(
            host || (policy.all_groups()
                && !bot.allow_group
                && !bot.allow_updates
                && bot.group_app.is_none()),
            Denied::GroupBotAuthority
        );
        ensure!(
            bot.allow_group || policy.all_groups(),
            Denied::GroupBotApproval
        );
        ensure!(
            !bot.allow_group || !policy.all_groups(),
            Denied::GroupBotStale
        );
        let profile = hub.profile(bot.id)?.ok_or(Denied::GroupBotStale)?;
        ensure!(
            profile.version == bot.profile_version && profile.operator == bot.operator,
            Denied::GroupBotStale
        );
        if self.replayed(store)? {
            // A retry can arrive before the first owner sync after restart.
            if host && bot.allow_group {
                hub.finish_pending_seats(&store.db)?;
            }
            ensure!(
                hub.permits_group(bot.id, store.account.id, &self.group)?,
                Denied::GroupBotStale
            );
            return Ok((vec![], capability));
        }
        ensure!(
            self.bot_addition_revision == store.bot_addition_revision(&self.group)?,
            Denied::GroupBotStale
        );
        let peers = store.posting_peers(&self.group)?;
        let seats = store.current(&self.group)?.bots;
        ensure!(
            !seats.iter().any(|s| s.id == bot.id),
            Denied::GroupBotConflict
        );
        ensure!(peers.len() + seats.len() + 1 < 10, Denied::Capacity);
        Ok((peers, capability))
    }

    pub(in crate::store) fn commit(&self, store: &Store) -> Result<Value> {
        let group = &self.group;
        let bot = &self.bot;
        if !self.replayed(store)? {
            let hub = store.bots.as_ref().ok_or(Denied::GroupBotAuthority)?;
            let profile = hub.profile(bot.id)?.ok_or(Denied::GroupBotStale)?;
            ensure!(
                profile.version == bot.profile_version && profile.operator == bot.operator,
                Denied::GroupBotStale
            );
            let tx = store.db.unchecked_transaction()?;
            let grant = store.install_group_bot(group, &profile)?;
            store.install_shared_app(group, grant, bot)?;
            if bot.allow_updates {
                store.install_group_posting(group, &profile, grant, true)?;
            }
            tx.execute(
                "INSERT INTO group_bot_requests VALUES(?,?,?,?)",
                params![
                    self.request_id.to_string(),
                    group,
                    bot.id.to_string(),
                    grant.to_string()
                ],
            )?;
            tx.execute(
                "INSERT INTO group_bot_reviews VALUES(?,?)",
                params![
                    self.request_id.to_string(),
                    digest(&serde_json::to_vec(self)?)
                ],
            )?;
            hub.commit_group_addition(tx, store.account.id, group, grant, bot)
                .map_err(stale)?;
            if bot.group_app.is_some() {
                hub.notify_bots();
            }
        }
        Ok(json!({"ok":true,"botAccessRevision":store.group_bot_revision(group,store.account.id)?}))
    }
}

fn stale(error: anyhow::Error) -> anyhow::Error {
    if matches!(
        error.downcast_ref::<Denied>(),
        Some(Denied::BotUnavailable | Denied::Conflict | Denied::Invalid)
    ) {
        Denied::GroupBotStale.into()
    } else {
        error
    }
}
