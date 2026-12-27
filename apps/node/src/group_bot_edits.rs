//! The group creator signs for hosted bots. A normal Change::Edit targets
//! the signer's own message, so a bot edit instead travels as a signed
//! projection alongside the immutable stream. Only send it to peers that
//! requested it, after their originals, and keep one latest edit per post.
use super::*;
use crate::protocol::group_v2::BOT_EDIT as DOMAIN;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Alert {
    clock: i64,
    revision: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    group: String,
    clock: i64,
    bot: EndpointId,
    message: Uuid,
    body: String,
    edited_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alert: Option<Alert>,
}

impl Store {
    pub(super) fn note_bot_edits(&self, g: &str, peer: EndpointId, supported: bool) -> Result<()> {
        if self.account.id != key_creator(g)? {
            return Ok(());
        }
        self.db.execute(
            if supported {
                "INSERT OR IGNORE INTO group_bot_edit_peers
             SELECT group_id,grant FROM group_members WHERE group_id=? AND id=? AND NOT pending"
            } else {
                "DELETE FROM group_bot_edit_peers WHERE group_id=?1 AND grant IN
             (SELECT grant FROM group_members WHERE group_id=?1 AND id=?2)"
            },
            params![g, peer.to_string()],
        )?;
        Ok(())
    }

    pub(super) fn bot_edit_clock(&self, g: &str) -> Result<i64> {
        Ok(self.db.query_row(
            "SELECT bot_edit_clock FROM group_chats WHERE id=?",
            [g],
            |r| r.get(0),
        )?)
    }

    pub(super) fn edit_bot_post(
        &self,
        g: &str,
        target: MessageRef,
        text: &str,
        notify: bool,
    ) -> Result<()> {
        ensure!(!self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_members m LEFT JOIN group_bot_edit_peers p USING(group_id,grant)
             WHERE m.group_id=? AND m.id<>? AND NOT m.pending AND p.grant IS NULL)",
            params![g,self.account.id.to_string()],|r|r.get::<_,bool>(0))?,Denied::BotEditUnsupported);
        let message = self.change_target(g, target)?;
        if message["body"] == text {
            return Ok(());
        }
        let previous = message["editedAt"]
            .as_i64()
            .or_else(|| message["createdAt"].as_i64())
            .ok_or(Denied::Invalid)?;
        let clock = self.bot_edit_clock(g)? + 1;
        let alert = if notify {
            let revision =
                self.db
                    .query_row("SELECT revision FROM group_chats WHERE id=?", [g], |r| {
                        r.get(0)
                    })?;
            Some(Alert { clock, revision })
        } else {
            None
        };
        self.project_bot_edit(
            g,
            Edit {
                group: g.to_owned(),
                clock,
                bot: target.sender,
                message: target.id,
                body: text.to_owned(),
                edited_at: now().max(previous + 1),
                alert,
            },
        )
    }

    pub(super) fn bot_edit_page(
        &self,
        g: &str,
        after: i64,
        alerts: bool,
    ) -> Result<Vec<Signed<Edit>>> {
        ensure!(after >= 0 && self.account.id == key_creator(g)?);
        let mut stmt = self.db.prepare_cached(
            "SELECT c.clock,c.sender,c.payload,a.clock,a.revision FROM group_changes c
             LEFT JOIN group_bot_edit_alerts a USING(group_id,sender,id)
             WHERE c.group_id=? AND c.kind='bot-edit' AND c.clock>? ORDER BY c.clock LIMIT ?",
        )?;
        let mut rows = stmt.query(params![
            g,
            after,
            crate::sql_numbers::SqlUnsigned(PAGE_SIZE)
        ])?;
        let mut result = vec![];
        while let Some(row) = rows.next()? {
            let Change::Edit {
                id,
                body,
                edited_at,
            } = serde_json::from_str(row.get_ref(2)?.as_str()?)?
            else {
                bail!(Denied::Invalid)
            };
            let alert = match row.get(3)? {
                Some(clock) if alerts => Some(Alert {
                    clock,
                    revision: row.get(4)?,
                }),
                _ => None,
            };
            result.push(Signed::new(
                &self.key,
                DOMAIN,
                Edit {
                    group: g.to_owned(),
                    clock: row.get(0)?,
                    bot: row.get_ref(1)?.as_str()?.parse()?,
                    message: id,
                    body,
                    edited_at,
                    alert,
                },
            )?);
        }
        Ok(result)
    }

    pub(super) fn receive_bot_edits(
        &self,
        g: &str,
        peer: EndpointId,
        edits: Vec<Signed<Edit>>,
    ) -> Result<()> {
        ensure!(peer == key_creator(g)? && edits.len() <= PAGE_SIZE);
        for edit in edits {
            edit.verify(peer, DOMAIN)?;
            self.project_bot_edit(g, edit.data)?;
        }
        Ok(())
    }

    fn should_alert(&self, edit: &Edit, sender: &str, id: &str) -> Result<bool> {
        let Some(alert) = &edit.alert else {
            return Ok(false);
        };
        ensure!((1..=edit.clock).contains(&alert.clock), Denied::Invalid);
        // Compare against this report's previous projection. Another report
        // may have advanced the group clock past an offline sale while a
        // later, silent edit of this report is still waiting on the next page.
        let grants: Option<(String, String)> = self
            .db
            .query_row(
                "SELECT c.grant,p.grant FROM group_chats c
             JOIN group_bots b ON b.group_id=c.id AND b.active
             JOIN group_bot_posts p ON p.grant=b.grant AND p.bot=b.id
             WHERE c.id=?1 AND p.bot=?2 AND p.message=?3
             AND NOT EXISTS(SELECT 1 FROM group_changes WHERE group_id=?1 AND sender=?2
                 AND id=?3 AND actor=?2 AND kind='bot-edit' AND clock>=?4)",
                params![edit.group, sender, id, alert.clock],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((local, bot)) = grants else {
            return Ok(false);
        };
        // New and rejoining members still receive the latest report body.
        // Only the membership that was present for the sale gets the alert.
        let view = roster(&self.db, &edit.group, alert.revision)?.data;
        ensure!(
            view.bots
                .iter()
                .any(|b| b.id == edit.bot && b.grant.to_string() == bot),
            Denied::Invalid
        );
        Ok(view
            .members
            .iter()
            .any(|m| m.id == self.account.id && m.grant.to_string() == local))
    }

    fn project_bot_edit(&self, g: &str, edit: Edit) -> Result<()> {
        ensure!(
            edit.group == g
                && edit.clock > 0
                && valid_body(&edit.body, false)
                && (1..=253402300799999).contains(&edit.edited_at),
            Denied::Invalid
        );
        // Lost responses can replay a page. Advancing the cursor and the
        // projection together prevents a delayed page undoing a later edit.
        if self.db.execute(
            "UPDATE group_chats SET bot_edit_clock=?1 WHERE id=?2 AND bot_edit_clock<?1",
            params![edit.clock, g],
        )? == 0
        {
            return Ok(());
        }
        let target = MessageRef {
            sender: edit.bot,
            id: edit.message,
        };
        if deletion::proofs(&self.db, g, target)?.is_some() {
            return Ok(());
        }
        let sender = edit.bot.to_string();
        let id = edit.message.to_string();
        ensure!(
            self.db.execute(
                "UPDATE group_messages SET cursor=(SELECT cursor+1 FROM group_high)
             WHERE group_id=? AND sender=? AND id=? AND reply IS NULL AND created<?
             AND EXISTS(SELECT 1 FROM group_bot_posts WHERE message=group_messages.id
                        AND bot=group_messages.sender AND NOT notice)",
                params![g, sender, id, edit.edited_at]
            )? == 1,
            Denied::Invalid
        );
        if self.should_alert(&edit, &sender, &id)? {
            push::queue_group_edit(&self.db, self.account.id, g, &sender, &id, &edit.body)?;
        }
        let payload = Change::Edit {
            id: edit.message,
            body: edit.body,
            edited_at: edit.edited_at,
        };
        self.db.execute(
            "INSERT INTO group_changes(group_id,sender,id,actor,kind,clock,operation,payload)
             VALUES(?1,?2,?3,?2,'bot-edit',?4,?5,?6)
             ON CONFLICT(group_id,sender,id,actor,kind) DO UPDATE SET
             clock=excluded.clock,operation=excluded.operation,payload=excluded.payload",
            params![
                g,
                sender,
                id,
                edit.clock,
                Uuid::new_v4().to_string(),
                serde_json::to_string(&payload)?
            ],
        )?;
        if let Some(alert) = edit.alert
            && self.account.id == key_creator(g)?
        {
            self.db.execute(
                "INSERT INTO group_bot_edit_alerts(group_id,sender,id,clock,revision)
                 VALUES(?,?,?,?,?) ON CONFLICT(group_id,sender,id) DO UPDATE SET
                 clock=excluded.clock,revision=excluded.revision",
                params![g, sender, id, alert.clock, alert.revision],
            )?;
        }
        Ok(())
    }
}
