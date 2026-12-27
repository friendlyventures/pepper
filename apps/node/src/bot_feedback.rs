//! Reactions are observations, never reply grants. Use a separate, bounded
//! queue so a legacy worker can keep receiving messages indefinitely.
use super::*;

pub(in crate::store) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS bot_message_requests(
 bot TEXT NOT NULL REFERENCES bot_contacts(id) ON DELETE CASCADE,
 message TEXT NOT NULL, generation INTEGER NOT NULL, request TEXT NOT NULL,
 PRIMARY KEY(bot,message)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bot_feedback(
 event TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bot_contacts(id) ON DELETE CASCADE,
 message TEXT NOT NULL, sender TEXT NOT NULL, emoji TEXT, previous TEXT,
 epoch INTEGER NOT NULL, assignment INTEGER NOT NULL, expires INTEGER NOT NULL,
 group_id TEXT, grant TEXT, sender_grant TEXT,
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE,
 CHECK ((group_id IS NULL AND grant IS NULL AND sender_grant IS NULL) OR
        (group_id IS NOT NULL AND grant IS NOT NULL AND sender_grant IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_queue ON bot_feedback(bot);
CREATE INDEX IF NOT EXISTS feedback_expiry ON bot_feedback(expires);
CREATE INDEX IF NOT EXISTS feedback_source ON bot_feedback(bot,message);
CREATE TRIGGER IF NOT EXISTS feedback_dm_erased AFTER INSERT ON dm_deletions BEGIN
 DELETE FROM bot_feedback WHERE bot=NEW.sender AND message=NEW.id AND group_id IS NULL;
 DELETE FROM bot_message_requests WHERE bot=NEW.sender AND message=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS feedback_group_erased AFTER DELETE ON group_messages BEGIN
 DELETE FROM bot_feedback WHERE bot=OLD.sender AND message=OLD.id AND group_id=OLD.group_id;
 DELETE FROM bot_message_requests WHERE bot=OLD.sender AND message=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS feedback_block AFTER UPDATE OF blocked,assigned ON bot_contacts
 WHEN NEW.blocked OR NOT NEW.assigned BEGIN
 DELETE FROM bot_feedback WHERE bot=NEW.id AND group_id IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS feedback_seat_removed AFTER UPDATE OF active ON group_bots
 WHEN NOT NEW.active BEGIN
 DELETE FROM bot_feedback WHERE bot=NEW.id AND group_id=NEW.group_id AND grant=NEW.grant;
END;
CREATE TRIGGER IF NOT EXISTS feedback_sender_removed AFTER INSERT ON group_revoked BEGIN
 DELETE FROM bot_feedback WHERE group_id=NEW.group_id AND sender_grant=NEW.grant;
END;";

struct Feedback {
    event: String,
    message: String,
    sender: String,
    epoch: i64,
    assignment: i64,
    expires: i64,
    generation: Option<i64>,
    emoji: Option<String>,
    previous: Option<String>,
    group: Option<String>,
    request: Option<String>,
}

impl Store {
    pub(in crate::store) fn remember_bot_request(
        &self,
        bot: EndpointId,
        message: Uuid,
        generation: i64,
        request: &str,
    ) -> Result<()> {
        self.db.execute(
            "INSERT INTO bot_message_requests VALUES(?,?,?,?)",
            params![bot.to_string(), message.to_string(), generation, request],
        )?;
        Ok(())
    }

    pub(super) fn expire_bot_feedback(&self, time: i64) -> Result<()> {
        if self
            .db
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM bot_feedback WHERE expires<=?)")?
            .query_row([time], |r| r.get::<_, bool>(0))?
        {
            self.db
                .execute("DELETE FROM bot_feedback WHERE expires<=?", [time])?;
        }
        Ok(())
    }

    pub(in crate::store) fn record_bot_reaction(
        &self,
        bot: EndpointId,
        message: Uuid,
        previous: Option<&str>,
        emoji: Option<&str>,
    ) -> Result<()> {
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        let grant = self.current_bot_grant(bot)?;
        ensure!(hub.access(bot)?.direct_messages, Denied::BotUnavailable);
        if previous != emoji {
            self.queue_feedback(
                MessageRef {
                    sender: bot,
                    id: message,
                },
                self.account.id,
                grant,
                None,
                previous,
                emoji,
            )?;
        }
        Ok(())
    }

    pub(in crate::store) fn record_group_bot_reaction(
        &self,
        group: &str,
        actor: EndpointId,
        sender_grant: Uuid,
        target: MessageRef,
        previous: Option<&str>,
        emoji: Option<&str>,
    ) -> Result<()> {
        let Some(hub) = &self.bots else { return Ok(()) };
        let bot = target.sender;
        // The bot must still hold the exact seat it held when it wrote
        // this post. A notice signed on its behalf is not a bot message.
        let seat = self.db.query_row(
            "SELECT b.grant,b.epoch FROM group_bot_posts p JOIN group_bots b ON b.grant=p.grant AND p.bot=b.id
             JOIN group_members h ON h.group_id=b.group_id AND h.id=? AND h.grant=? AND h.pending=0
             WHERE b.group_id=? AND b.id=? AND b.active AND b.status IN ('connected','offline')
                AND p.message=? AND NOT p.notice",
            params![actor.to_string(), sender_grant.to_string(), group, bot.to_string(), target.id.to_string()],
            |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).optional()?;
        if let Some((grant, epoch)) = seat
            && hub.epoch(self.account.id, bot)?.0 == epoch
            && hub.permits_group(bot, self.account.id, group)?
            && hub
                .profile(bot)?
                .is_some_and(|p| matches!(p.status.as_str(), "connected" | "offline"))
            && !self.is_bot(actor)?
        {
            self.queue_feedback(
                target,
                actor,
                (epoch, 0),
                Some((group, grant, sender_grant)),
                previous,
                emoji,
            )?;
        }
        Ok(())
    }

    fn queue_feedback(
        &self,
        target: MessageRef,
        actor: EndpointId,
        (epoch, assignment): (i64, i64),
        seat: Option<(&str, String, Uuid)>,
        previous: Option<&str>,
        emoji: Option<&str>,
    ) -> Result<()> {
        let bot = target.sender.to_string();
        let (group, grant, sender_grant) = seat
            .map(|(g, b, h)| (Some(g), Some(b), Some(h.to_string())))
            .unwrap_or_default();
        self.db.execute("INSERT INTO bot_feedback(event,bot,message,sender,emoji,previous,epoch,assignment,expires,group_id,grant,sender_grant)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params![Uuid::new_v4().to_string(),bot,target.id.to_string(),actor.to_string(),emoji,previous,epoch,assignment,now()+LIFETIME_MS,group,grant,sender_grant])?;
        // Keep the latest transitions under overload. Never fail a human
        // reaction or evict an ordinary DM on account of an idle worker.
        self.db.execute(
            "DELETE FROM bot_feedback WHERE rowid IN
            (SELECT rowid FROM bot_feedback WHERE bot=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
            params![bot, MAX_PENDING],
        )?;
        self.bot_wake_pending.set(true);
        Ok(())
    }

    fn pending_feedback(
        &self,
        bot: EndpointId,
        generation: Option<i64>,
    ) -> Result<Option<Feedback>> {
        let Some(hub) = &self.bots else {
            return Ok(None);
        };
        let id = bot.to_string();
        loop {
            let row = self
                .db
                .query_row(
                    "SELECT f.event,f.message,f.sender,f.epoch,f.assignment,f.emoji,f.previous,
                        f.group_id,f.expires,r.request,r.generation
                 FROM bot_feedback f LEFT JOIN bot_message_requests r USING(bot,message)
                 WHERE f.bot=? ORDER BY f.rowid LIMIT 1",
                    [&id],
                    |r| {
                        Ok(Feedback {
                            event: r.get(0)?,
                            message: r.get(1)?,
                            sender: r.get(2)?,
                            epoch: r.get(3)?,
                            assignment: r.get(4)?,
                            emoji: r.get(5)?,
                            previous: r.get(6)?,
                            group: r.get(7)?,
                            expires: r.get(8)?,
                            request: r.get(9)?,
                            generation: r.get(10)?,
                        })
                    },
                )
                .optional()?;
            let Some(mut row) = row else { return Ok(None) };
            let current = hub.epoch(self.account.id, bot)?;
            let allowed = if let Some(g) = &row.group {
                hub.permits_group(bot, self.account.id, g)? && self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM bot_feedback f JOIN group_bots b USING(group_id,grant)
                     JOIN group_members m ON m.group_id=f.group_id AND m.id=f.sender AND m.grant=f.sender_grant
                     WHERE f.event=? AND b.active AND b.id=f.bot AND NOT m.pending)",
                    [&row.event], |r| r.get::<_,bool>(0))?
            } else {
                row.assignment == current.1
                    && hub.access(bot)?.direct_messages
                    && self.bot_contact(bot)?
            };
            if row.expires > now() && row.epoch == current.0 && allowed {
                let profile = hub.profile(bot)?.ok_or(Denied::BotUnavailable)?;
                ensure!(
                    generation.is_none_or(|g| g == profile.generation),
                    Denied::BotUnavailable
                );
                if profile.status != "connected" {
                    return Ok(None);
                }
                // A replacement credential can correlate the message itself,
                // but must not inherit a previous worker's private request IDs.
                if row.generation != Some(profile.generation) {
                    row.request = None;
                }
                return Ok(Some(row));
            }
            self.db
                .execute("DELETE FROM bot_feedback WHERE event=?", [row.event])?;
        }
    }

    // The extra flag stays between nodes so the host can enforce its
    // independent DM and group policies. No posting destination is granted.
    pub(crate) fn next_feedback(
        &self,
        bot: EndpointId,
        worker: bool,
    ) -> Result<Option<(Value, bool)>> {
        let Some(p) = self.pending_feedback(bot, None)? else {
            return Ok(None);
        };
        let (chat, sender) = self.bot_references(bot, p.sender.parse()?, p.group.as_deref());
        let mut frame = json!({"type":"event","kind":"reaction","eventId":p.event,
            "chatId":chat,"senderId":sender,"messageId":p.message,
            "emoji":p.emoji,"previousEmoji":p.previous});
        if let Some(id) = p.request {
            frame["requestId"] = json!(id);
        }
        if worker
            && p.group.is_none()
            && self
                .bots
                .as_ref()
                .is_some_and(|h| h.owner() == self.account.id)
        {
            frame["owner"] = json!(true);
        }
        Ok(Some((frame, p.group.is_some())))
    }

    pub(super) fn ack_feedback(
        &self,
        bot: EndpointId,
        event: Uuid,
        generation: i64,
    ) -> Result<Option<i64>> {
        if !self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_feedback WHERE event=? AND bot=?)",
            params![event.to_string(), bot.to_string()],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(None);
        }
        let pending = self
            .pending_feedback(bot, Some(generation))?
            .filter(|p| p.event == event.to_string())
            .ok_or(Denied::Invalid)?;
        self.db.execute(
            "DELETE FROM bot_feedback WHERE event=?",
            [event.to_string()],
        )?;
        Ok(Some(pending.epoch))
    }
}
