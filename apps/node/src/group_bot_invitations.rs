//! An explicit, expiring wait for a single trusted contact's node to support
//! group bot posts. Nothing is sent to the peer before the capability probe.
use super::*;
use crate::store::{Capability, Shared};
use serde_json::{Value, json};

const FIRST_RETRY_MS: i64 = 15_000;
const RETRY_MS: i64 = 30 * 60_000;

#[derive(PartialEq)]
pub(super) struct Wait {
    group: String,
    request: Uuid,
    bot: EndpointId,
    grant: Uuid,
    destination: String,
    contact: EndpointId,
    expires: i64,
    // Part of the post-probe comparison. History can change during a wait.
    capability: Capability,
}

impl Wait {
    fn receipt(&self) -> Value {
        json!({"requestId":self.request, "expiresAt":self.expires})
    }

    fn eligible(&self, store: &Store) -> Result<bool> {
        if self.expires <= now() {
            return Ok(false);
        }
        match store.check_bot_invitation(
            &self.group,
            self.bot,
            self.grant,
            &self.destination,
            self.contact,
        ) {
            Ok(()) => Ok(true),
            Err(error) if error.is::<Denied>() => Ok(false),
            Err(error) => Err(error),
        }
    }

    // Recheck after either network round trip. A newly queued request can
    // refer to exactly the same contact and seat, but has a different UUID.
    fn current(&self, store: &Store) -> Result<bool> {
        if store.bot_invitation_wait(&self.group)?.as_ref() != Some(self) {
            return Ok(false);
        }
        if self.eligible(store)? {
            return Ok(true);
        }
        store.db.execute(
            "DELETE FROM group_bot_invitation_waits WHERE request=?",
            [self.request.to_string()],
        )?;
        Ok(false)
    }
}

impl Store {
    pub(crate) fn bot_invitation_capability(&self, group: &str) -> Result<Capability> {
        Ok(if self.group_has_large_video(group)? {
            Capability::LargeVideo
        } else if self.group_has_paired_media(group)? {
            Capability::PairedMedia
        } else if self.group_has_extended_media(group)? {
            Capability::ExtendedMedia
        } else if self.group_has_png_photos(group)? {
            Capability::PngPhotos
        } else {
            Capability::GroupBotPosts
        })
    }

    fn bot_invitation_wait(&self, group: &str) -> Result<Option<Wait>> {
        let mut query = self.db.prepare_cached(
            "SELECT request,bot,grant,destination,contact,expires
             FROM group_bot_invitation_waits WHERE group_id=?",
        )?;
        let mut rows = query.query([group])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        Ok(Some(Wait {
            group: group.to_owned(),
            capability: self.bot_invitation_capability(group)?,
            request: row.get_ref(0)?.as_str()?.parse()?,
            bot: row.get_ref(1)?.as_str()?.parse()?,
            grant: row.get_ref(2)?.as_str()?.parse()?,
            destination: row.get(3)?,
            contact: row.get_ref(4)?.as_str()?.parse()?,
            expires: row.get(5)?,
        }))
    }

    pub(crate) fn queue_bot_invitation(
        &mut self,
        group: &str,
        bot: EndpointId,
        grant: Uuid,
        destination: &str,
        contact: EndpointId,
    ) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        self.check_bot_invitation(group, bot, grant, destination, contact)?;
        let at = now();
        if let Some(wait) = self.bot_invitation_wait(group)?
            && wait.expires > at
        {
            ensure!(
                wait.bot == bot
                    && wait.grant == grant
                    && wait.destination == destination
                    && wait.contact == contact,
                Denied::Conflict
            );
            return Ok(wait.receipt());
        }
        let request = Uuid::new_v4();
        let expires = at + INVITATION_LIFETIME_MS;
        tx.execute(
            "INSERT OR REPLACE INTO group_bot_invitation_waits
             (group_id,request,bot,grant,destination,contact,expires,due) VALUES(?,?,?,?,?,?,?,?)",
            params![
                group,
                request.to_string(),
                bot.to_string(),
                grant.to_string(),
                destination,
                contact.to_string(),
                expires,
                at + FIRST_RETRY_MS
            ],
        )?;
        tx.commit()?;
        Ok(json!({"requestId":request, "expiresAt":expires}))
    }

    pub(crate) fn cancel_bot_invitation(
        &mut self,
        bot: EndpointId,
        group: &str,
        request: Uuid,
    ) -> Result<()> {
        self.owner(group)?;
        self.require_hosted_bot(bot)?;
        // A promoted invitation now belongs to normal group management.
        // A stale cancellation must not claim success or cancel a newer wait.
        ensure!(
            self.db.execute(
                "DELETE FROM group_bot_invitation_waits WHERE group_id=? AND bot=? AND request=?",
                params![group, bot.to_string(), request.to_string()]
            )? == 1,
            Denied::Conflict
        );
        Ok(())
    }

    pub(in crate::store) fn pending_bot_invitation(
        &self,
        group: &str,
        bot: EndpointId,
    ) -> Result<Option<Value>> {
        let Some(wait) = self.bot_invitation_wait(group)? else {
            return Ok(None);
        };
        if wait.bot != bot || !wait.eligible(self)? {
            return Ok(None);
        }
        let (name,status): (String,String) = self.db.query_row(
            "SELECT p.name,w.status FROM group_bot_invitation_waits w JOIN peers p ON p.id=w.contact WHERE w.request=?",
            [wait.request.to_string()], |r| Ok((r.get(0)?,r.get(1)?)))?;
        let mut pending = wait.receipt();
        pending["contactId"] = json!(wait.contact);
        pending["name"] = json!(name);
        pending["status"] = json!(status);
        Ok(Some(pending))
    }

    // Reserve one due attempt before releasing the archive lock. This also
    // backs off a failed check, concurrent scheduler pass or interrupted probe.
    pub(super) fn next_bot_invitation(&self) -> Result<Option<Wait>> {
        let at = now();
        self.db.execute(
            "DELETE FROM group_bot_invitation_waits WHERE expires<=?",
            [at],
        )?;
        loop {
            let group: Option<String> = self.db.query_row(
                "SELECT group_id FROM group_bot_invitation_waits WHERE due<=? ORDER BY due LIMIT 1",
                [at], |r| r.get(0)).optional()?;
            let Some(group) = group else { return Ok(None) };
            let Some(wait) = self.bot_invitation_wait(&group)? else {
                continue;
            };
            if !wait.eligible(self)? {
                self.db.execute(
                    "DELETE FROM group_bot_invitation_waits WHERE request=?",
                    [wait.request.to_string()],
                )?;
                continue;
            }
            if self.db.execute(
                "UPDATE group_bot_invitation_waits SET due=? WHERE request=? AND due<=?",
                params![at + RETRY_MS, wait.request.to_string(), at],
            )? == 1
            {
                return Ok(Some(wait));
            }
        }
    }

    pub(super) fn promote_bot_invitation(&self, wait: &Wait) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        if wait.current(self)? {
            // Inserting the pending roster member also consumes the wait.
            self.invite_until(&wait.group, &[wait.contact], wait.expires)?;
        }
        tx.commit()?;
        Ok(())
    }
}

impl Shared {
    pub(crate) async fn retry_bot_invitations(&self) -> Result<()> {
        // Bound each scheduler pass even when many old nodes are offline.
        for _ in 0..4 {
            let Some(wait) = self.with_store(|s| s.next_bot_invitation()).await? else {
                break;
            };
            if self
                .require_capability(vec![wait.contact], wait.capability)
                .await
                .is_ok()
            {
                self.run(move |s| s.promote_bot_invitation(&wait)).await?;
                continue;
            }
            // Only diagnose reachability for a still-authorized request.
            // A successful legacy handshake never substitutes for posting.
            let Some(wait) = self
                .with_store(move |s| Ok(wait.current(s)?.then_some(wait)))
                .await?
            else {
                continue;
            };
            let status = if self
                .require_capability(vec![wait.contact], Capability::GroupBots)
                .await
                .is_ok()
            {
                "legacy"
            } else {
                "unconfirmed"
            };
            self.with_store(move |s| {
                if wait.current(s)? {
                    s.db.execute(
                        "UPDATE group_bot_invitation_waits SET status=? WHERE request=?",
                        params![status, wait.request.to_string()],
                    )?;
                }
                Ok(())
            })
            .await?;
        }
        Ok(())
    }
}
