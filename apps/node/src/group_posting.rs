//! A bot can have a seat without posting permission. Only the group creator's
//! own hosted bots can be granted a destination. Other nodes verify the
//! creator's signature and bot seat without learning the destination.
use super::*;
use crate::store::{
    Capability, Shared,
    bot_messages::{valid_bot_request, valid_bot_request_id},
};

impl Shared {
    pub(crate) async fn admin_add_group_bot(
        &self,
        id: EndpointId,
        group: String,
        request_id: Uuid,
    ) -> Result<()> {
        let (peers, group, revision) = self
            .with_store(move |s| {
                s.require_hosted_bot(id)?;
                let revision = s.bot_access_revision(id)?;
                s.check_bot_revision(id, &revision)?;
                Ok((s.bot_peers(&group, id, request_id)?, group, revision))
            })
            .await?;
        self.require_capability(peers.clone(), Capability::GroupBots)
            .await?;
        self.run(move |s| {
            s.require_hosted_bot(id)?;
            s.check_bot_revision(id, &revision)?;
            ensure!(
                peers == s.bot_peers(&group, id, request_id)?,
                Denied::GroupBotsUnavailable
            );
            s.confirm_group_bot(&group, id, request_id)
        })
        .await
    }

    pub(crate) async fn require_group_posting(&self, group: String) -> Result<Vec<EndpointId>> {
        let peers = self.with_store(move |s| s.posting_peers(&group)).await?;
        self.require_capability(peers.clone(), Capability::GroupBotPosts)
            .await?;
        Ok(peers)
    }
}

impl Store {
    pub(crate) fn require_hosted_bot(&self, bot: EndpointId) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        ensure!(
            self.account.id == hub.owner() && !self.is_deleted()? && hub.is_local_bot(bot)?,
            Denied::BotUnavailable
        );
        Ok(())
    }

    pub(in crate::store) fn require_bot_group_access(
        &self,
        id: EndpointId,
        group: &str,
    ) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        ensure!(
            hub.permits_group(id, self.account.id, group)?,
            Denied::BotUnavailable
        );
        Ok(())
    }

    pub(crate) fn create_bot_group(
        &mut self,
        bot: EndpointId,
        name: &str,
        request: Uuid,
    ) -> Result<String> {
        self.require_hosted_bot(bot)?;
        ensure!(self.bot_contact(bot)?, Denied::BotUnavailable);
        let tx = self.db.unchecked_transaction()?;
        let hash = digest(name.trim().as_bytes());
        let prior = tx
            .query_row(
                "SELECT bot,name_digest,group_id FROM group_bot_creations WHERE request=?",
                [request.to_string()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Hash>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        if let Some((id, old, group)) = prior {
            ensure!(id == bot.to_string() && old == hash, Denied::Conflict);
            self.owner(&group)?;
            return Ok(group);
        }
        let group = self.insert_group(Some(name), &[], None)?;
        tx.execute(
            "INSERT INTO group_bot_creations(request,bot,name_digest,group_id) VALUES(?,?,?,?)",
            params![request.to_string(), bot.to_string(), hash, group],
        )?;
        tx.commit()?;
        Ok(group)
    }

    // This setup shortcut can invite the first human contact to a group
    // created for this bot. All other invitations use the normal group UI.
    pub(crate) fn check_bot_invitation(
        &self,
        group: &str,
        bot: EndpointId,
        grant: Uuid,
        destination: &str,
        contact: EndpointId,
    ) -> Result<()> {
        self.owner(group)?;
        self.require_hosted_bot(bot)?;
        self.require_bot_group_access(bot, group)?;
        ensure!(
            contact != self.account.id
                && !self.is_bot(contact)?
                && self.trusted(contact)?
                && !self.retired(contact)?,
            Denied::Unknown
        );
        ensure!(
            self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_bot_creations WHERE group_id=?1 AND bot=?2)
                 AND EXISTS(SELECT 1 FROM group_bots b JOIN group_bot_destinations d USING(group_id,grant)
                            WHERE b.group_id=?1 AND b.id=?2 AND b.active AND b.grant=?3 AND d.destination=?4)
                 AND NOT EXISTS(SELECT 1 FROM group_bots WHERE group_id=?1 AND active AND id<>?2)
                 AND EXISTS(SELECT 1 FROM group_members WHERE group_id=?1 AND id=?5 AND NOT pending)
                 AND NOT EXISTS(SELECT 1 FROM group_members WHERE group_id=?1 AND id<>?5)",
                params![group,bot.to_string(),grant.to_string(),destination,self.account.id.to_string()],
                |r| r.get::<_,bool>(0),
            )?,
            Denied::Conflict
        );
        Ok(())
    }

    pub(in crate::store) fn requires_bot_posts(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_bot_destinations WHERE group_id=?1)
             OR EXISTS(SELECT 1 FROM group_bot_post_history WHERE group_id=?1)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(in crate::store) fn posting_seat(
        &self,
        group: &str,
        bot: EndpointId,
    ) -> Result<Option<(Uuid, Option<String>)>> {
        let row = self
            .db
            .prepare_cached(
                "SELECT b.grant,d.destination FROM group_bots b
             LEFT JOIN group_bot_destinations d USING(group_id,grant)
             WHERE b.group_id=? AND b.id=? AND b.active",
            )?
            .query_row(params![group, bot.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?))
            })
            .optional()?;
        row.map(|(grant, dest)| Ok((grant.parse()?, dest)))
            .transpose()
    }

    pub(crate) fn set_group_posting(
        &self,
        group: &str,
        bot: EndpointId,
        grant: Uuid,
        enabled: bool,
        previous_destination_id: Option<&str>,
    ) -> Result<Option<String>> {
        let tx = self.db.unchecked_transaction()?;
        self.owner(group)?;
        self.require_hosted_bot(bot)?;
        if enabled {
            self.require_bot_group_access(bot, group)?;
        }
        let (current, destination) = self
            .posting_seat(group, bot)?
            .ok_or(Denied::BotUnavailable)?;
        ensure!(
            grant == current && previous_destination_id == destination.as_deref(),
            Denied::Conflict
        );
        if enabled == destination.is_some() {
            return Ok(destination);
        }
        let profile = self
            .bots
            .as_ref()
            .ok_or(Denied::BotUnavailable)?
            .profile(bot)?
            .ok_or(Denied::BotUnavailable)?;
        let destination = self.install_group_posting(group, &profile, grant, enabled)?;
        tx.commit()?;
        Ok(destination)
    }

    pub(super) fn install_group_posting(
        &self,
        group: &str,
        profile: &crate::bots::BotProfile,
        grant: Uuid,
        enabled: bool,
    ) -> Result<Option<String>> {
        let bot = profile.id;
        let tx = &self.db;
        let destination = if enabled {
            ensure!(
                matches!(profile.status.as_str(), "new" | "connected" | "offline"),
                Denied::BotUnavailable
            );
            let id = format!("cng_{}", Uuid::new_v4().simple());
            tx.execute(
                "INSERT INTO group_bot_destinations(group_id,grant,destination) VALUES(?,?,?)",
                params![group, grant.to_string(), id],
            )?;
            Some(id)
        } else {
            tx.execute(
                "DELETE FROM group_bot_destinations WHERE group_id=? AND grant=?",
                params![group, grant.to_string()],
            )?;
            None
        };
        let body = if enabled {
            format!(
                "{} can now post updates. It can receive mentions, replies and reactions to its messages.",
                profile.name
            )
        } else {
            format!(
                "{} can no longer post updates. It can still receive mentions, replies and reactions to its messages.",
                profile.name
            )
        };
        self.author_post(
            group,
            Uuid::new_v4(),
            (body, vec![]),
            None,
            None,
            Kind::BotNotice { bot },
        )?;
        schedule(tx, group, self.account.id)?;
        Ok(destination)
    }

    pub(crate) fn post_group_bot(
        &self,
        session: &crate::bots::Session,
        destination: &str,
        request: &str,
        text: &str,
    ) -> Result<Uuid> {
        self.bot_update(session, destination, request, None, Some(text), false)
    }

    pub(crate) fn mutate_group_bot(
        &self,
        session: &crate::bots::Session,
        destination: &str,
        request: &str,
        message: Uuid,
        text: Option<&str>,
        notify: bool,
    ) -> Result<()> {
        self.bot_update(session, destination, request, Some(message), text, notify)?;
        Ok(())
    }

    fn bot_update(
        &self,
        session: &crate::bots::Session,
        destination: &str,
        request: &str,
        target: Option<Uuid>,
        text: Option<&str>,
        notify: bool,
    ) -> Result<Uuid> {
        let bot = session.id;
        ensure!(
            match text {
                Some(body) => valid_bot_request(request, body),
                None => target.is_some() && valid_bot_request_id(request),
            },
            Denied::Invalid
        );
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        ensure!(self.account.id == hub.owner(), Denied::BotUnavailable);
        drop(hub.worker_grant(session)?);
        let tx = self.db.unchecked_transaction()?;
        // Resolve the exact live authorization even on a retry. Never look up
        // a replacement destination for an old queued alert.
        let (group, grant): (String, String) = tx.query_row(
            "SELECT d.group_id,d.grant FROM group_bot_destinations d JOIN group_bots b USING(group_id,grant)
             WHERE d.destination=? AND b.id=? AND b.active",
            params![destination,bot.to_string()], |r| Ok((r.get(0)?,r.get(1)?))
        ).optional()?.ok_or(Denied::BotUnavailable)?;
        self.owner(&group)?;
        self.require_bot_group_access(bot, &group)?;
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &self.key.to_bytes());
        let digest = |input: &str| ring::hmac::sign(&key, input.as_bytes());
        // Keep the original request namespace so reusing a key across
        // operations or grants can never perform a second action.
        let request_key = |r: &str| digest(&format!("bot/1/{bot}/post/{r}"));
        let post_digest =
            |r: &str, body: &str| digest(&format!("bot/1/{bot}/post/{r}/{destination}/{body}"));
        let id = request_key(request);
        let payload = match (target, text) {
            (None, Some(body)) => post_digest(request, body),
            // Keep silent edits compatible with existing receipts. A retry
            // cannot turn an already accepted edit into a second alert.
            (Some(m), Some(body)) if notify => digest(&format!(
                "bot/1/{bot}/edit-notify/{request}/{destination}/{m}/{body}"
            )),
            (Some(m), Some(body)) => digest(&format!(
                "bot/1/{bot}/edit/{request}/{destination}/{m}/{body}"
            )),
            (Some(m), None) => digest(&format!("bot/1/{bot}/delete/{request}/{destination}/{m}")),
            _ => bail!(Denied::Invalid),
        };
        let prior = tx.query_row(
            "SELECT payload_digest,message FROM group_bot_receipts WHERE bot=? AND request_digest=?",
            params![bot.to_string(), id.as_ref()],
            |r| Ok((r.get::<_, Hash>(0)?,r.get::<_,Option<String>>(1)?)),
        ).optional()?;
        let message = if let Some((expected, stored)) = prior {
            ensure!(expected == payload.as_ref(), Denied::Conflict);
            if let Some(m) = stored {
                m.parse()?
            } else {
                // Pre-upgrade receipts omitted the ID. Only recover it from
                // a still-visible standalone post under the exact grant.
                let original = tx.query_row(
                    "SELECT m.id FROM bot_message_requests r JOIN group_messages m ON m.id=r.message AND m.sender=r.bot
                     JOIN group_bot_posts b ON b.message=m.id WHERE r.bot=? AND r.request=? AND m.group_id=?
                     AND b.grant=? AND NOT b.notice AND m.reply IS NULL AND m.body=?",
                    params![bot.to_string(),request,group,grant,text],|r|r.get::<_,String>(0)
                ).optional()?;
                if let Some(m) = original {
                    tx.execute(
                        "UPDATE group_bot_receipts SET message=? WHERE bot=? AND request_digest=?",
                        params![m, bot.to_string(), id.as_ref()],
                    )?;
                    m.parse()?
                } else {
                    // A deleted legacy post remains deduplicated. A worker
                    // requiring a real ID receives not_found on this replay.
                    Uuid::nil()
                }
            }
        } else {
            let message = if let Some(message) = target {
                let (sender, seat, original, body) = tx.query_row(
                    "SELECT m.sender,b.grant,r.request,m.body FROM group_messages m
                     LEFT JOIN group_bot_posts b ON b.message=m.id AND NOT b.notice AND m.reply IS NULL
                     LEFT JOIN bot_message_requests r ON r.bot=m.sender AND r.message=m.id
                     WHERE m.group_id=? AND m.id=?",
                    params![group,message.to_string()],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,
                        r.get::<_,Option<String>>(2)?,r.get::<_,String>(3)?))
                ).optional()?.ok_or(Denied::BotPostMissing)?;
                ensure!(
                    sender == bot.to_string() && seat.as_ref() == Some(&grant),
                    Denied::BotUnavailable
                );
                // Turning posting off and on preserves the seat but issues a
                // new destination. Verify the original signed-off payload.
                let original = original.ok_or(Denied::BotUnavailable)?;
                ensure!(tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_bot_receipts WHERE bot=? AND request_digest=?
                     AND payload_digest=? AND (message IS NULL OR message=?))",
                    params![sender,request_key(&original).as_ref(),post_digest(&original,&body).as_ref(),message.to_string()],
                    |r|r.get::<_,bool>(0))?,Denied::BotUnavailable);
                let target = MessageRef {
                    sender: bot,
                    id: message,
                };
                if let Some(text) = text {
                    self.edit_bot_post(&group, target, text, notify)?;
                } else {
                    self.author_post(
                        &group,
                        Uuid::new_v4(),
                        (String::new(), vec![]),
                        None,
                        None,
                        Kind::Delete {
                            target,
                            legacy: vec![],
                        },
                    )?;
                }
                message
            } else {
                let operation = Uuid::new_v4();
                self.author_post(
                    &group,
                    operation,
                    (text.ok_or(Denied::Invalid)?.to_owned(), vec![]),
                    None,
                    None,
                    Kind::BotPost { bot },
                )?;
                let message = self.group_bot_message_id(&group, bot, operation)?;
                self.remember_bot_request(bot, message, session.generation, request)?;
                message
            };
            schedule(&tx, &group, self.account.id)?;
            tx.execute(
                "INSERT INTO group_bot_receipts(bot,request_digest,payload_digest,message) VALUES(?,?,?,?)",
                params![bot.to_string(), id.as_ref(), payload.as_ref(),message.to_string()],
            )?;
            message
        };
        // Validate the exact connection after all work that might acquire
        // the hub lock. Keep the lease through COMMIT.
        let _lease = hub.worker_grant(session)?;
        tx.commit()?;
        Ok(message)
    }
}
