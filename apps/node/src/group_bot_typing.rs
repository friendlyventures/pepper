//! Local, ephemeral progress for one signed group mention or reply. This
//! is not human typing and never enters the group replication queue.
use super::*;

pub(in crate::store) struct GroupHint {
    source: WeakShared,
    creator: EndpointId,
    actor: EndpointId,
    bot: EndpointId,
    event: Uuid,
    message: Uuid,
    group: String,
    seat: Uuid,
    membership: String,
    epoch: i64,
    lease: Weak<ActivityLease>,
    until: Instant,
}

impl GroupHint {
    fn pending(&self, source: &Store) -> Result<bool> {
        let Some(hub) = &source.bots else {
            return Ok(false);
        };
        Ok(source.account.id == self.creator
            && hub.epoch(self.creator, self.bot)?.0 == self.epoch
            && hub.permits_group(self.bot, self.creator, &self.group)?
            && groups::bot_allowed(&source.db, self.bot, &self.group, self.message, self.seat)?
            && source.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_events WHERE event=? AND reply IS NULL AND expires>?)",
                params![self.event.to_string(),now()], |r| r.get::<_,bool>(0))?)
    }

    fn current(&self, actor: &Store) -> Result<bool> {
        if actor.account.id != self.actor || self.lease.strong_count() == 0 {
            return Ok(false);
        }
        // Check the exact local authorship, membership and bot seat as well
        // as the creator's current event. Never wait for a second store lock.
        if !actor.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_chats c
              JOIN group_bots b ON b.group_id=c.id
              JOIN group_messages m ON m.group_id=c.id
              WHERE c.id=? AND c.state='joined' AND c.grant=? AND c.creator=?
              AND m.sender=? AND m.id=? AND b.id=? AND b.grant=? AND b.active
              AND b.status IN ('connected','offline')
              AND NOT EXISTS(SELECT 1 FROM bot_contacts WHERE id=b.id AND blocked))",
            params![
                self.group,
                self.membership,
                self.creator.to_string(),
                self.actor.to_string(),
                self.message.to_string(),
                self.bot.to_string(),
                self.seat.to_string()
            ],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(false);
        }
        if self.creator == self.actor {
            return self.pending(actor);
        }
        let Some(source) = self.source.upgrade() else {
            return Ok(false);
        };
        let Ok(store) = source.store.try_lock() else {
            return Ok(false);
        };
        self.pending(&store)
    }
}

impl Shared {
    pub(crate) async fn group_bot_progress(
        &self,
        bot: EndpointId,
        event: Uuid,
        generation: i64,
        active: bool,
        lease: Arc<ActivityLease>,
    ) -> Result<()> {
        let source = self.downgrade();
        let (actor, hint) = self.run(move |store| {
            let p = store.pending_bot(bot, Some(generation))?
                .filter(|p| p.event==event && matches!(p.kind.as_str(),"mention"|"reply"))
                .ok_or(Denied::Invalid)?;
            let (group,seat) = p.group.ok_or(Denied::Invalid)?;
            let membership = store.db.query_row(
               "SELECT sender_grant FROM group_bot_triggers WHERE event=? AND grant=? AND group_id=?",
               params![event.to_string(),seat.to_string(),group],|row|row.get::<_,String>(0))?;
            let hint = GroupHint {
                source, creator:store.account.id,actor:p.sender,bot,event,message:p.message,group,seat,
                membership,epoch:p.epoch,lease:Arc::downgrade(&lease),until:Instant::now()+typing::TTL,
            };
            ensure!(hint.pending(store)?,Denied::Invalid);
            Ok((store.bots.as_ref().and_then(|hub|hub.store(p.sender)),hint))
        }).await?;
        // Delivery is best effort. Never reveal locality, device presence
        // or a private block through the worker's receipt.
        if let Some(actor) = actor {
            let _ = actor
                .run(move |s| {
                    let now = Instant::now();
                    s.group_bot_typing
                        .retain(|_, v| v.until > now && v.lease.strong_count() != 0);
                    if active && hint.until > now && hint.current(s)? {
                        if let Some(lease) = hint.lease.upgrade() {
                            lease.0.get_or_init(|| s.wake.clone());
                            s.group_bot_typing.insert(bot, hint);
                            s.notify_devices();
                        }
                    } else if !active
                        && s.group_bot_typing
                            .get(&bot)
                            .is_some_and(|v| v.lease.ptr_eq(&hint.lease))
                    {
                        s.group_bot_typing.remove(&bot);
                        s.notify_devices();
                    }
                    Ok(())
                })
                .await;
        }
        Ok(())
    }
}

impl Store {
    pub(in crate::store) fn append_group_bot_typing(
        &self,
        groups: &mut group_activity::GroupTypers,
    ) {
        let now = Instant::now();
        for hint in self.group_bot_typing.values() {
            if let Some(ms) = typing::remaining_ms(hint.until, now)
                && hint.current(self).unwrap_or(false)
            {
                groups
                    .members
                    .entry(hint.group.clone())
                    .or_default()
                    .insert(hint.bot.to_string(), ms);
                let latest = groups.remaining.entry(hint.group.clone()).or_default();
                *latest = (*latest).max(ms);
            }
        }
    }
}
