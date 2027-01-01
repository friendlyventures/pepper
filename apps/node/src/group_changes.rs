//! The signed post stream carries mutations alongside messages. Keep their
//! projection independent of message arrival order across authors or grants.
use super::*;
use crate::store::link_previews::Preview;
use crate::store::reactions::{self, Selection, Target};
use serde_json::{Value, json};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::store) enum Kind {
    Message,
    // These are carried on the creator's signed stream, never a bot stream.
    BotPost {
        bot: EndpointId,
    },
    BotReply {
        bot: EndpointId,
    },
    BotNotice {
        bot: EndpointId,
    },
    Forward {
        from: String,
    },
    Rename,
    Change(Change),
    Delete {
        target: MessageRef,
        legacy: Vec<Hash>,
    },
    Redacted {
        target: MessageRef,
        digest: Hash,
        legacy: bool,
    },
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::store) enum Change {
    // Only the signer can edit or change a card on their own message.
    Edit {
        id: Uuid,
        body: String,
        edited_at: i64,
    },
    Card {
        id: Uuid,
        #[serde(deserialize_with = "Option::deserialize")]
        preview: Option<Preview>,
    },
    Reaction {
        target: MessageRef,
        #[serde(default, skip_serializing_if = "Target::is_message")]
        scope: Target,
        #[serde(deserialize_with = "Option::deserialize")]
        emoji: Option<String>,
    },
}

const MAX_TIME: i64 = 253402300799999;

fn has_media(message: &Value) -> bool {
    !message["image"].is_null() || !message["attachment"].is_null()
}

fn is_photo(message: &Value) -> bool {
    !message["image"].is_null() && message["image"]["kind"].is_null()
}

fn has_text(message: &Value) -> bool {
    message["body"]
        .as_str()
        .is_some_and(|text| !text.trim().is_empty())
}

// Caption edits and reactions are signed by different authors, so their
// arrival order can vary. Only notify for a currently visible caption.
fn has_visible_caption(db: &Connection, group: &str, sender: &str, id: &str) -> Result<bool> {
    Ok(db
        .query_row(
            "SELECT coalesce(json_extract(c.payload,'$.Edit.body'),m.body)
         FROM group_messages m LEFT JOIN group_changes c ON c.group_id=m.group_id
         AND c.sender=m.sender AND c.id=m.id AND c.kind='edit'
         WHERE m.group_id=? AND m.sender=? AND m.id=? AND m.image IS NOT NULL
         AND json_extract(m.image,'$.kind') IS NULL",
            params![group, sender, id],
            |row| Ok(!row.get_ref(0)?.as_str()?.trim().is_empty()),
        )
        .optional()?
        .unwrap_or(false))
}

impl Store {
    pub(super) fn change_target(&self, g: &str, target: MessageRef) -> Result<Value> {
        self.joined(g)?;
        let sender = target.sender.to_string();
        let id = target.id.to_string();
        let (mut message, operation) = self
            .db
            .query_row(
                "SELECT body,created,image IS NOT NULL,forwarded_from,operation FROM group_messages
             WHERE group_id=? AND sender=? AND id=?",
                params![g, sender, id],
                |r| {
                    Ok((
                        json!({"body":r.get_ref(0)?.as_str()?, "createdAt":r.get::<_,i64>(1)?,
                           "image":r.get::<_,bool>(2)?.then_some(true),
                           "forwardedFrom":r.get::<_,Option<String>>(3)?}),
                        r.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()?
            .ok_or(Denied::Invalid)?;
        decorate(
            &self.db,
            self.account.id,
            g,
            &sender,
            &id,
            &operation,
            &mut message,
        )?;
        Ok(message)
    }

    fn submit_change(&self, g: &str, change: Change) -> Result<()> {
        self.submit_post(g, Uuid::new_v4(), "", None, None, Kind::Change(change))
    }

    #[cfg(test)]
    pub(crate) fn group_edit(
        &mut self,
        g: &str,
        id: Uuid,
        body: &str,
        expected: i64,
    ) -> Result<()> {
        self.edit_group_text(g, id, body, expected, vec![])
    }
    pub(crate) fn edit_group_text(
        &mut self,
        g: &str,
        id: Uuid,
        body: &str,
        expected: i64,
        mentions: Vec<Mention>,
    ) -> Result<()> {
        let message = self.change_target(
            g,
            MessageRef {
                sender: self.account.id,
                id,
            },
        )?;
        ensure!(message["forwardedFrom"].is_null(), Denied::Invalid);
        ensure!(
            !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_bot_posts WHERE message=? AND notice)",
                [id.to_string()],
                |r| r.get::<_, bool>(0)
            )?,
            Denied::Invalid
        );
        ensure!(valid_body(body, has_media(&message)), Denied::Body);
        ensure!((0..=MAX_TIME).contains(&expected), Denied::Invalid);
        if message["body"] == body
            && message
                .get("mentions")
                .map_or(mentions.is_empty(), |spans| *spans == json!(mentions))
        {
            return Ok(());
        }
        let current = message["editedAt"].as_i64().unwrap_or_default();
        ensure!(current == expected, Denied::StaleEdit);
        let edited_at =
            now().max(current.max(message["createdAt"].as_i64().ok_or(Denied::Invalid)?) + 1);
        self.submit_content(
            g,
            Uuid::new_v4(),
            super::super::Outgoing {
                voice_transcript_revision: None,
                body: String::new(),
                reply_to: None,
                image: None,
                mentions,
            },
            Kind::Change(Change::Edit {
                id,
                body: body.to_owned(),
                edited_at,
            }),
        )
    }

    pub(crate) fn group_preview(
        &mut self,
        g: &str,
        id: Uuid,
        preview: Option<Preview>,
    ) -> Result<()> {
        let message = self.change_target(
            g,
            MessageRef {
                sender: self.account.id,
                id,
            },
        )?;
        if message["linkPreviewRemoved"] == true {
            return Ok(());
        }
        if let Some(p) = &preview {
            ensure!(
                p.valid_for(message["body"].as_str().ok_or(Denied::Invalid)?),
                Denied::Invalid
            );
            if !message["linkPreview"].is_null() {
                return Ok(());
            }
        }
        self.submit_change(g, Change::Card { id, preview })
    }

    #[cfg(test)]
    pub(crate) fn group_reaction(
        &mut self,
        g: &str,
        target: MessageRef,
        emoji: Option<String>,
        scope: Target,
    ) -> Result<()> {
        self.select_group_reaction(g, target, emoji, scope, Selection::default())
            .map(|_| ())
    }

    pub(in crate::store) fn select_group_reaction(
        &mut self,
        g: &str,
        target: MessageRef,
        emoji: Option<String>,
        scope: Target,
        selection: Selection,
    ) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let message = self.group_source(g, target)?;
        let explicit = selection.selected.is_some();
        if scope == Target::Caption {
            ensure!(
                images::album_id(target.id)
                    && is_photo(&message)
                    && (emoji.is_none() || selection.selected == Some(false) || has_text(&message)),
                Denied::Invalid
            );
        }
        let author = self.account.id;
        let kind = if scope == Target::Caption {
            "caption"
        } else {
            "reaction"
        };
        let before = stored_reactions(&tx, g, target, author, kind)?;
        let emoji = emoji.as_deref().map(reactions::canonical).transpose()?;
        let current = selection.apply(&tx, g, target, scope, emoji, &before)?;
        if before != current {
            let kind = Kind::Change(Change::Reaction {
                target,
                scope,
                emoji: current.last().cloned(),
            });
            let set = (current.len() > 1).then_some(current);
            self.author_with_reactions(
                g,
                Uuid::new_v4(),
                (String::new(), vec![]),
                None,
                None,
                (kind, set),
            )?;
            schedule(&tx, g, author)?;
        }
        let mut result = json!({"ok":true});
        if explicit {
            result["reactions"] = self.group_source(g, target)?[scope.field()].take();
        }
        tx.commit()?;
        self.wake_bots();
        Ok(result)
    }
}

fn stored_reactions(
    db: &Connection,
    g: &str,
    target: MessageRef,
    actor: EndpointId,
    kind: &str,
) -> Result<Vec<String>> {
    let row=db.query_row(
        "SELECT json_extract(c.payload,'$.Reaction.emoji'),s.signed FROM group_changes c
         LEFT JOIN group_reaction_sets s ON s.group_id=c.group_id AND s.author=c.actor AND s.operation=c.operation
         WHERE c.group_id=? AND c.sender=? AND c.id=? AND c.actor=? AND c.kind=?",
        params![g,target.sender.to_string(),target.id.to_string(),actor.to_string(),kind],
        |row| Ok((row.get::<_,Option<String>>(0)?,row.get::<_,Option<String>>(1)?))
    ).optional()?;
    match row {
        Some((_, Some(raw))) => Ok(serde_json::from_str::<Signed<ReactionSet>>(&raw)?.data.all),
        Some((emoji, None)) => Ok(emoji.into_iter().collect()),
        None => Ok(vec![]),
    }
}

impl Change {
    pub(super) fn apply(
        &self,
        store: &Store,
        g: &str,
        post: &Post,
        live_recipient: Option<EndpointId>,
        thumbnail: Option<&Signed<CardImage>>,
        set: Option<&Signed<ReactionSet>>,
    ) -> Result<()> {
        ensure!(post.photo.is_none() && post.reply.is_none() && post.body.is_empty());
        let db = &store.db;
        let actor = post.author;
        let (target, kind) = match self {
            Self::Edit {
                id,
                edited_at,
                body,
            } => {
                ensure!(
                    (1..=MAX_TIME).contains(edited_at) && body.len() <= 4000,
                    Denied::Invalid
                );
                (
                    MessageRef {
                        sender: actor,
                        id: *id,
                    },
                    "edit",
                )
            }
            Self::Card { id, preview } => {
                if let Some(card) = preview {
                    ensure!(
                        card.image.is_none() && card.valid_metadata(),
                        Denied::Invalid
                    );
                }
                (
                    MessageRef {
                        sender: actor,
                        id: *id,
                    },
                    "card",
                )
            }
            Self::Reaction {
                target,
                emoji,
                scope,
            } => {
                ensure!(
                    emoji.as_deref().is_none_or(|e| emojis::get(e).is_some()),
                    Denied::Invalid
                );
                match scope {
                    Target::Message => (*target, "reaction"),
                    Target::Caption => {
                        ensure!(images::album_id(target.id), Denied::Invalid);
                        (*target, "caption")
                    }
                }
            }
        };
        let sender = target.sender.to_string();
        let id = target.id.to_string();
        let notify = live_recipient
            .filter(|local| target.sender == *local && matches!(self, Self::Reaction { .. }));
        // Only the group creator owns the worker queue. Bind feedback to
        // the audience the reactor saw when signing this change.
        let feedback = kind == "reaction"
            && post.bot_access.is_some()
            && store.account.id == key_creator(g)?
            && post.bot_access == store.group_bot_revision(g, actor)?;
        let previous = if notify.is_some() || feedback {
            stored_reactions(db, g, target, actor, kind)?
        } else {
            vec![]
        };
        // The same actor may rejoin with a new grant. Choose the latest
        // mutation deterministically even when the old stream arrives last.
        let changed = db.execute(
            "INSERT INTO group_changes(group_id,sender,id,actor,kind,clock,operation,payload,thumbnail,reacted_at)
             VALUES(?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(group_id,sender,id,actor,kind) DO UPDATE SET
               clock=excluded.clock,operation=excluded.operation,payload=excluded.payload,
               thumbnail=excluded.thumbnail,reacted_at=excluded.reacted_at
             WHERE (excluded.clock,excluded.operation)>(clock,operation)",
            params![
                g,
                sender,
                id,
                actor.to_string(),
                kind,
                post.clock,
                post.operation.to_string(),
                serde_json::to_string(self)?,
                thumbnail.map(serde_json::to_string).transpose()?,
                if matches!(self, Self::Reaction { .. }) { post.created } else { 0 }
            ],
        )?;
        if changed > 0 {
            if kind == "edit" {
                // The new text has no delivery grant. The old text must no
                // longer be released to a reconnecting agent either.
                db.execute(
                    "DELETE FROM bot_events WHERE group_id=? AND sender=? AND message=?",
                    params![g, sender, id],
                )?;
            }
            // Edit and card records can arrive in either order during backfill.
            if kind == "edit" || thumbnail.is_some() {
                db.execute("UPDATE group_changes SET thumbnail=NULL
                WHERE group_id=?1 AND sender=?2 AND id=?3 AND kind='card' AND thumbnail IS NOT NULL
                AND EXISTS(SELECT 1 FROM group_changes WHERE group_id=?1 AND sender=?2 AND id=?3 AND kind='edit')",
                params![g,sender,id])?;
            }
            // Never announce an orphaned reaction during history backfill.
            let visible = db.execute(
                "UPDATE group_messages SET cursor=(SELECT cursor+1 FROM group_high)
                        WHERE group_id=? AND sender=? AND id=?",
                params![g, sender, id],
            )?;
            if visible > 0
                && let Self::Reaction { emoji, scope, .. } = self
            {
                let current = set
                    .map(|v| v.data.all.as_slice())
                    .unwrap_or(emoji.as_slice());
                if feedback {
                    reactions::feedback(&previous, current, |before, after| {
                        store.record_group_bot_reaction(
                            g,
                            post.author,
                            post.grant,
                            target,
                            before,
                            after,
                        )
                    })?;
                }
                if let Some(local) = notify
                    && previous != current
                    && (*scope == Target::Message
                        || emoji.is_none()
                        || has_visible_caption(db, g, &sender, &id)?)
                {
                    reactions::notify(
                        db,
                        local,
                        g,
                        &actor.to_string(),
                        &scope.alert_key(&id),
                        &previous,
                        current,
                    )?;
                }
            }
        }
        Ok(())
    }
}

pub(crate) fn decorate(
    db: &Connection,
    local: EndpointId,
    g: &str,
    sender: &str,
    id: &str,
    operation: &str,
    message: &mut Value,
) -> Result<()> {
    let mut edit_operation = None;
    let mut stmt = db.prepare_cached(
        "SELECT c.actor,c.payload,c.thumbnail,c.operation,s.signed FROM group_changes c
         LEFT JOIN group_reaction_sets s ON s.group_id=c.group_id AND s.author=c.actor AND s.operation=c.operation
         WHERE c.group_id=? AND c.sender=? AND c.id=? ORDER BY c.actor,c.kind",
    )?;
    let mut rows = stmt.query(params![g, sender, id])?;
    let mut reactions = [
        (Target::Message, Vec::new(), Vec::new()),
        (Target::Caption, Vec::new(), Vec::new()),
    ];
    let mut preview = None;
    let local = local.to_string();
    while let Some(row) = rows.next()? {
        let actor = row.get_ref(0)?.as_str()?;
        let change: Change = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        match change {
            Change::Edit {
                body, edited_at, ..
            } => {
                if message["forwardedFrom"].is_null()
                    && edited_at > message["createdAt"].as_i64().unwrap_or_default()
                    && valid_body(&body, has_media(message))
                {
                    edit_operation = Some(row.get::<_, String>(3)?);
                    message["body"] = Value::String(body);
                    message["editedAt"] = json!(edited_at);
                    message["linkPreviewRemoved"] = Value::Bool(true);
                }
            }
            Change::Card { preview: card, .. } => {
                if card.is_none() {
                    message["linkPreviewRemoved"] = Value::Bool(true);
                }
                preview = card;
                if let Some(ref mut card) = preview
                    && let Some(raw) = row.get::<_, Option<String>>(2)?
                {
                    card.image = Some(serde_json::from_str::<Signed<CardImage>>(&raw)?.data.image);
                }
            }
            Change::Reaction { emoji, scope, .. } => {
                if let Some(emoji) = emoji {
                    let all = row
                        .get::<_, Option<String>>(4)?
                        .map(|raw| {
                            serde_json::from_str::<Signed<ReactionSet>>(&raw).map(|s| s.data.all)
                        })
                        .transpose()?;
                    if actor == local {
                        message[scope.field()]["mine"] = Value::String(emoji);
                        if let Some(all) = all {
                            message[scope.field()]["mineAll"] = json!(all);
                        }
                    } else {
                        let (_, others, reactors) =
                            &mut reactions[usize::from(scope == Target::Caption)];
                        for entry in all.unwrap_or_else(|| vec![emoji]) {
                            others.push(entry);
                            reactors.push(actor.to_owned());
                        }
                    }
                }
            }
        }
    }
    let spans = post_mentions(
        db,
        g,
        sender,
        edit_operation.as_deref().unwrap_or(operation),
    )?;
    if !spans.is_empty() {
        message["mentions"] = json!(spans);
    }
    for (scope, others, reactors) in reactions {
        if !others.is_empty() {
            message[scope.field()]["others"] = json!(others);
            message[scope.field()]["reactors"] = json!(reactors);
        }
    }
    if !message["captionReactions"].is_null()
        && (!is_photo(message) || !has_text(message))
        && let Some(fields) = message.as_object_mut()
    {
        fields.remove("captionReactions");
    }
    // The author's original may arrive later. Validate the exact URL against
    // that text before exposing any card. An edit removes the original card.
    if let Some(card) = preview
        && message["linkPreviewRemoved"] != true
        && card.valid_for(message["body"].as_str().unwrap_or_default())
    {
        message["linkPreview"] = json!(card);
    }
    Ok(())
}
