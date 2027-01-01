//! Shared tab activity uses the existing per-account alert channel. No
//! message, content preview, worker-specified audience or chat grant.
use super::*;

const DELAY: i64 = 45_000;
const PROOF_AGE: i64 = 60_000;
const DELIVERY_GRACE: i64 = 300_000;

impl Store {
    pub(crate) fn publish_group_change(
        &self,
        session: &Session,
        request: &str,
        target: &str,
        view: &Value,
        event: Uuid,
    ) -> Result<i64> {
        ensure!(
            target.starts_with("cga_") && view["surface"] == "tab" && valid_ui_view(view),
            Denied::Invalid
        );
        self.write_ui(
            session,
            request,
            target,
            view,
            Publication::GroupChange(event),
        )
    }

    // Runs in the publication transaction. A stale or repeated event must
    // never block a legitimate repaint or give it new notification rights.
    pub(super) fn record_group_change(&self, id: &str, event: Uuid, changed: bool) -> Result<()> {
        let time = now();
        let event = event.to_string();
        if self.db.execute(
            "DELETE FROM group_app_change_proofs WHERE event=? AND id=?",
            params![event, id],
        )? == 0
            || !changed
        {
            return Ok(());
        }
        let proof = self
            .db
            .query_row(
                "SELECT a.peer,a.member,v.revision FROM bot_ui_actions a
             JOIN bot_ui_views v ON v.id=?1 AND v.bot=a.bot AND v.peer=a.peer
              AND v.scope=a.scope AND v.destination=a.destination
             JOIN group_members m ON m.group_id=a.peer AND m.id=a.actor AND m.grant=a.member
             WHERE a.event=?2 AND a.frame IS NOT NULL AND NOT m.pending
              AND a.created>?3 AND a.created<=?4",
                params![id, event, time - PROOF_AGE, time],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((peer, editor, revision)) = proof else {
            return Ok(());
        };
        let due = time + DELAY;
        if self.db.execute(
            "INSERT OR IGNORE INTO group_app_changes(id,revision,due) VALUES(?,?,?)",
            params![id, revision, due],
        )? > 0
        {
            self.db.execute(
                "INSERT INTO group_app_change_members(id,member)
                 SELECT ?,grant FROM group_members WHERE group_id=? AND NOT pending AND grant<>?",
                params![id, peer, editor],
            )?;
        } else {
            self.db.execute(
                "UPDATE group_app_changes SET revision=?,due=? WHERE id=?",
                params![revision, due, id],
            )?;
            self.db.execute(
                "DELETE FROM group_app_change_members WHERE id=? AND member=?",
                params![id, editor],
            )?;
        }
        Ok(())
    }

    // Use the same scheduler and transaction boundary as group replication.
    // An offline creator can resume a short window, never a backlog.
    pub(crate) fn dispatch_group_changes(&self, time: i64) -> Result<()> {
        let ready = self
            .db
            .prepare_cached(
                "SELECT c.id,v.peer,c.revision,c.due FROM group_app_changes c
             JOIN bot_ui_views v ON v.id=c.id WHERE c.due<=? ORDER BY c.due LIMIT 16",
            )?
            .query_map([time], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, peer, revision, due) in ready {
            let tx = self.db.unchecked_transaction()?;
            if due >= time - DELIVERY_GRACE {
                let views = self.ui_device_views(&peer)?;
                if views.iter().any(|v| {
                    v["id"] == id
                        && v["revision"] == revision
                        && v["approved"] == true
                        && v.get("groupAppRevision").is_some()
                }) && !views.iter().any(|v| v["appOnly"] == true && v["id"] != id)
                {
                    let me = self.account.id.to_string();
                    let remote = tx.execute(
                        "INSERT INTO group_ui_notifications(group_id,member,id,revision)
                         SELECT g.group_id,g.grant,c.id,?3 FROM group_members g
                         JOIN group_app_change_members c ON c.member=g.grant
                         WHERE g.group_id=?1 AND c.id=?2 AND NOT g.pending AND g.id<>?4
                         ON CONFLICT(group_id,member,id) DO UPDATE SET revision=excluded.revision",
                        params![peer, id, revision, me],
                    )?;
                    if remote > 0 {
                        self.ui_publish_group(&peer, None, &id, revision, false)?;
                    }
                    if tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM group_members g
                         JOIN group_app_change_members c ON c.member=g.grant
                         WHERE g.group_id=?1 AND c.id=?2 AND NOT g.pending AND g.id=?3)",
                        params![peer, id, me],
                        |r| r.get::<_, bool>(0),
                    )? {
                        self.ui_received(&peer, &id, revision, true)?;
                    }
                }
            }
            tx.execute("DELETE FROM group_app_changes WHERE id=?", [&id])?;
            tx.commit()?;
        }
        Ok(())
    }
}
