//! Device views of group chats. The compact projection never loads JPEGs into
//! sync or grants a device access to the peer-to-peer replication protocol.
use super::reactions::Target;
use super::{
    Capability, Denied, MessageRef, Person, Shared, Store, digest, images, link_previews::Preview,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Action {
    Delete {
        group: String,
        sender: EndpointId,
        id: Uuid,
        scope: DeleteScope,
    },
    Sync {
        after: i64,
    },
    CreateWithBots(super::groups::creation::CreateWithBots),
    AddBot(super::groups::addition::AddBot),
    SetupGroupApp(super::bot_ui::group_apps::Setup),
    Create {
        members: Vec<EndpointId>,
        title: Option<String>,
        photo: Option<String>,
    },
    Respond {
        group: String,
        accept: bool,
    },
    Rename {
        group: String,
        title: String,
    },
    UseBotPhoto {
        group: String,
        id: EndpointId,
        bot_addition_revision: String,
        photo_revision: String,
    },
    SetPhoto {
        group: String,
        #[serde(deserialize_with = "Option::deserialize")]
        photo: Option<String>,
    },
    Photo {
        group: String,
    },
    Add {
        group: String,
        members: Vec<EndpointId>,
    },
    Remove {
        group: String,
        member: EndpointId,
    },
    Leave {
        group: String,
    },
    Send {
        voice_transcript_revision: Option<i64>,
        voice_transcript_grant: Option<String>,
        group: String,
        bot_access_revision: Option<String>,
        submission_id: Uuid,
        body: String,
        #[serde(default)]
        mentions: Vec<super::Mention>,
        reply_to: Option<MessageRef>,
        image: Option<images::Upload>,
    },
    Edit {
        group: String,
        id: Uuid,
        body: String,
        #[serde(default)]
        mentions: Vec<super::Mention>,
        expected_edited_at: i64,
    },
    Reaction {
        group: String,
        sender: EndpointId,
        id: Uuid,
        #[serde(default)]
        target: Target,
        #[serde(deserialize_with = "Option::deserialize")]
        emoji: Option<String>,
        #[serde(default, deserialize_with = "super::reactions::present")]
        selected: Option<bool>,
        #[serde(default, deserialize_with = "super::reactions::present")]
        request_id: Option<Uuid>,
    },
    Preview {
        group: String,
        id: Uuid,
        // A missing field must never delete a preview.
        #[serde(deserialize_with = "Option::deserialize")]
        preview: Option<Preview>,
    },
    Image {
        #[serde(default)]
        paired: bool,
        group: String,
        sender: EndpointId,
        id: Uuid,
    },
    Read {
        group: String,
        ids: Vec<Uuid>,
        #[serde(default)]
        read_at: std::collections::HashMap<Uuid, i64>,
        #[serde(default)]
        alert_entries: std::collections::HashMap<Uuid, i64>,
    },
    Delivered {
        group: String,
        ids: Vec<Uuid>,
    },
    Typing {
        group: String,
        active: bool,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DeleteScope {
    Me,
    Everyone,
}

// Stable for this account's current seat, including when other members
// change. Devices can detect a missed leave/rejoin without receiving a grant.
fn transcript_scope(local: EndpointId, group: &str, grant: &str) -> String {
    let input = format!("voice-transcript-v1:{local}:{group}:{grant}");
    digest(input.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct Summary {
    grant: String,
    id: String,
    created: Option<i64>,
    photo_version: i64,
    creator: EndpointId,
    title: Option<String>,
    invited: bool,
    members: Vec<Person>,
    pending: Vec<Person>,
    bots: Vec<(EndpointId, Value)>,
}

impl Summary {
    fn name(&self, local: EndpointId) -> String {
        if let Some(title) = &self.title {
            return title.clone();
        }
        let people: Vec<_> = self
            .members
            .iter()
            .chain(&self.pending)
            .filter(|person| person.id != local)
            .collect();
        if people.is_empty() {
            return "Just you".to_owned();
        }
        let first = |person: &Person| {
            person
                .name
                .split_whitespace()
                .next()
                .unwrap_or_default()
                .to_lowercase()
        };
        let labels: Vec<_> = people
            .iter()
            .take(2)
            .map(|p| {
                if people.iter().any(|q| p.id != q.id && first(p) == first(q)) {
                    p.name.as_str()
                } else {
                    p.name.split_whitespace().next().unwrap_or(&p.name)
                }
            })
            .collect();
        let mut result = labels.join(", ");
        if people.len() > labels.len() {
            result.push_str(&format!(" +{}", people.len() - labels.len()));
        }
        result
    }

    fn group(&self, local: EndpointId) -> Value {
        let mut details = json!({"creator":self.creator,"members":self.members,
            "photoVersion":self.photo_version,
            "voiceTranscriptGrant":transcript_scope(local,&self.id,&self.grant)});
        for (i, member) in self.members.iter().enumerate() {
            if let Some((_, bot)) = self.bots.iter().find(|(id, _)| *id == member.id) {
                details["members"][i]["bot"] = bot.clone();
            }
        }
        if let Some(title) = &self.title {
            details["title"] = json!(title);
        }
        if local == self.creator {
            details["pending"] = json!(self.pending);
        }
        let mut group = json!({"id":self.id, "name":self.name(local), "group":details});
        if let Some(created) = self.created {
            group["connectedAt"] = json!(created);
        }
        group
    }
}

fn summaries(db: &Connection, local: EndpointId, only: Option<&str>) -> Result<Vec<Summary>> {
    // Roster names are immutable signed snapshots. Resolve known identities
    // at read time, including when rebuilding a group from a later roster.
    let mut stmt = db.prepare_cached(
        "SELECT c.id,c.creator,c.title,c.state,m.id,
                CASE WHEN m.id=?2 THEN (SELECT name FROM account)
                     ELSE coalesce(p.name,n.name,m.name) END,m.pending,coalesce(a.version,0),c.grant,c.created
         FROM group_chats c JOIN group_members m ON m.group_id=c.id
         LEFT JOIN peers p ON p.id=m.id
         LEFT JOIN member_names n ON n.id=m.id AND m.pending=0 AND c.state='joined'
         LEFT JOIN group_avatars a ON a.group_id=c.id
         WHERE c.state IN ('joined','invited') AND (?1 IS NULL OR c.id=?1)
         ORDER BY c.id,m.position,m.rowid",
    )?;
    let mut rows = stmt.query(params![only, local.to_string()])?;
    let mut result: Vec<Summary> = Vec::new();
    while let Some(row) = rows.next()? {
        let id: &str = row.get_ref(0)?.as_str()?;
        if result.last().is_none_or(|s| s.id != id) {
            result.push(Summary {
                id: id.to_owned(),
                photo_version: row.get(7)?,
                grant: row.get(8)?,
                created: row.get(9)?,
                creator: row.get_ref(1)?.as_str()?.parse()?,
                title: row.get(2)?,
                invited: row.get_ref(3)?.as_str()? == "invited",
                members: vec![],
                pending: vec![],
                bots: vec![],
            });
        }
        let summary = result.last_mut().expect("summary created above");
        let person = Person {
            id: row.get_ref(4)?.as_str()?.parse()?,
            name: row.get(5)?,
        };
        if row.get::<_, bool>(6)? {
            summary.pending.push(person);
        } else {
            summary.members.push(person);
        }
    }
    let mut bots=db.prepare_cached(
        "SELECT b.group_id,b.id,b.name,b.operator,b.description,b.status,coalesce(p.assigned,0),coalesce(p.blocked,0),b.photo IS NOT NULL AND b.status NOT IN ('paused','removed')
         FROM group_bots b LEFT JOIN bot_contacts p ON b.id=p.id WHERE b.active AND (?1 IS NULL OR b.group_id=?1) ORDER BY b.group_id,b.rowid")?;
    let mut rows = bots.query([only])?;
    while let Some(row) = rows.next()? {
        let group = row.get_ref(0)?.as_str()?;
        if let Ok(idx) = result.binary_search_by(|s| s.id.as_str().cmp(group))
            && !result[idx].invited
        {
            let id = row.get_ref(1)?.as_str()?.parse()?;
            result[idx].members.push(Person {
                id,
                name: row.get(2)?,
            });
            let mut details = json!({
                "operator":row.get_ref(3)?.as_str()?, "description":row.get_ref(4)?.as_str()?,
                "status":row.get_ref(5)?.as_str()?, "assigned":row.get::<_,bool>(6)?, "blocked":row.get::<_,bool>(7)?
            });
            details["canUseGroupPhoto"] = json!(row.get::<_, bool>(8)?);
            result[idx].bots.push((id, details));
        }
    }
    Ok(result)
}

pub(super) fn name(db: &Connection, local: EndpointId, group: &str) -> Result<String> {
    Ok(summaries(db, local, Some(group))?
        .first()
        .map(|chat| chat.name(local))
        .unwrap_or_else(|| "Group".into()))
}

// Ordered exclusively by the local change cursor. A late post can have an
// earlier display timestamp than anything on the previous page.
const MESSAGE: &str =
    "SELECT cursor, group_id, sender, id, operation, created, body, reply, image, status, forwarded_from,
       CASE WHEN status='read' THEN (
         SELECT CASE WHEN count(read_at)=count(*) THEN max(read_at) END
         FROM group_receipts WHERE message=m.id
       ) END
       FROM group_messages m";

fn message(db: &Connection, local: EndpointId, row: &rusqlite::Row<'_>) -> Result<Value> {
    let group = row.get_ref(1)?.as_str()?;
    let sender = row.get_ref(2)?.as_str()?;
    let id = row.get_ref(3)?.as_str()?;
    let mine = sender == local.to_string();
    let mut result = json!({
        "recipient":group, "sender":sender, "id":id,
        "createdAt":row.get::<_,i64>(5)?, "body":row.get_ref(6)?.as_str()?,
        "status":if mine { row.get_ref(9)?.as_str()? } else { "received" },
    });
    if let Some(name) = row.get::<_, Option<String>>(10)? {
        result["forwardedFrom"] = json!(name);
    }
    if mine {
        result["submissionId"] = json!(row.get_ref(4)?.as_str()?);
        if let Some(at) = row.get::<_, Option<i64>>(11)? {
            result["readAt"] = json!(at);
        }
    }
    if let Some(reply) = row.get::<_, Option<String>>(7)? {
        result["replyTo"] = serde_json::from_str(&reply)?;
    }
    if let Some(image) = row.get::<_, Option<String>>(8)? {
        let dimensions: images::Dimensions = serde_json::from_str(&image)?;
        match images::Media::from(dimensions) {
            images::Media::Image(image) => result["image"] = image.device_value(),
            images::Media::Attachment(attachment) => {
                if matches!(attachment, images::Attachment::Voice { .. })
                    && let Some(value) = super::transcripts::lookup(db, sender, id, group)?
                {
                    if let Some(text) = value {
                        result["voiceTranscript"] = json!(text);
                    } else if mine {
                        result["needsVoiceTranscript"] = json!(true);
                    }
                }
                result["attachment"] = json!(attachment);
            }
        }
    }
    if let Some((bot, notice, name, entry, alerted)) = db
        .prepare_cached(
            "SELECT bot,notice,name,entry,alerted FROM group_bot_posts
             LEFT JOIN group_edit_alerts USING(message) WHERE message=?",
        )?
        .query_row([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        })
        .optional()?
    {
        if notice {
            result["botNotice"] = json!(true);
            result["botNoticeId"] = json!(bot);
        } else {
            result["botAuthorName"] = json!(name);
            // A later silent refresh may advance editedAt without changing inbox activity.
            if let (Some(entry), Some(alerted)) = (entry, alerted) {
                result["alertEntry"] = json!(entry);
                result["alertAt"] = json!(alerted);
            }
        }
    }
    super::groups::changes::decorate(
        db,
        local,
        group,
        sender,
        id,
        row.get_ref(4)?.as_str()?,
        &mut result,
    )?;
    Ok(result)
}

enum Echo {
    Submission(Uuid),
    Message(Uuid),
}

impl Shared {
    pub(crate) async fn group_action(&self, token: String, action: Action) -> Result<Value> {
        if matches!(
            &action,
            Action::Add { .. }
                | Action::CreateWithBots(_)
                | Action::AddBot(_)
                | Action::Reaction {
                    target: Target::Caption,
                    ..
                }
        ) || matches!(&action, Action::Send { image: Some(image), .. } if image.needs_media_check())
        {
            // Keep all networking outside the archive lock. Recheck membership
            // under the same lock as the write in case the roster changed.
            let (action, token, (peers, capability)) = self
                .with_store(move |s| {
                    s.authorize(&token)?;
                    let peers = s.group_requirements(&action)?;
                    Ok((action, token, peers))
                })
                .await?;
            let fallback = if matches!(action, Action::Send { .. }) {
                self.needs_jpeg_fallback(peers.clone(), capability).await?
            } else if matches!(action, Action::AddBot(_)) {
                if !peers.is_empty() {
                    self.probe
                        .as_ref()
                        .ok_or(Denied::GroupBotUnreachable)?
                        .check_bot_review(peers.clone(), capability)
                        .await?;
                }
                false
            } else {
                // A new member must understand the actual signed history.
                self.require_capability(peers.clone(), capability).await?;
                false
            };
            return self
                .run(move |s| {
                    s.authorize(&token)?;
                    let current = s.group_requirements(&action)?;
                    // Another paired retry can have committed the receipt
                    // while we were probing. It now needs no network work.
                    ensure!(
                        (matches!(action, Action::CreateWithBots(_) | Action::AddBot(_))
                            && current.0.is_empty())
                            || current == (peers, capability),
                        capability.unavailable()
                    );
                    let mut action = action;
                    if fallback && let Action::Send { image, .. } = &mut action {
                        *image = image.take().map(images::Upload::into_jpeg_fallback);
                    }
                    s.group_action(&token, action)
                })
                .await;
        }
        // Cursor bookkeeping belongs to a single device. Don't wake every
        // other client when recording the cursor this client just fetched.
        let private = matches!(action, Action::Sync { .. } | Action::Photo { .. });
        let apply = move |store: &mut Store| store.group_action(&token, action);
        if private {
            self.with_store(apply).await
        } else {
            self.run(apply).await
        }
    }
}

impl Store {
    pub(super) fn post_peers(&self, group: &str, submission_id: Uuid) -> Result<Vec<EndpointId>> {
        self.joined(group)?;
        let me = self.account.id.to_string();
        let accepted: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_posts WHERE group_id=? AND author=? AND operation=?)",
            params![group, me, submission_id.to_string()], |r| r.get(0))?;
        if accepted {
            return Ok(vec![]);
        }
        self.group_peers(group)
    }

    pub(super) fn group_peers(&self, group: &str) -> Result<Vec<EndpointId>> {
        let me = self.account.id.to_string();
        let mut stmt = self.db.prepare(
            "SELECT id FROM group_members WHERE group_id=? AND id!=? AND pending=0 ORDER BY id",
        )?;
        stmt.query_map(params![group, me], |row| row.get::<_, String>(0))?
            .map(|id| Ok(id?.parse()?))
            .collect()
    }

    fn group_requirements(&self, action: &Action) -> Result<(Vec<EndpointId>, Capability)> {
        match action {
            Action::Send {
                group,
                submission_id,
                image,
                ..
            } => {
                let upload = image.as_ref().ok_or(Denied::Invalid)?;
                upload.check_submission(*submission_id)?;
                let Some(capability) = self.upload_capability(upload)? else {
                    return Ok((vec![], Capability::Attachments));
                };
                Ok((self.post_peers(group, *submission_id)?, capability))
            }
            Action::Reaction {
                group,
                target: Target::Caption,
                ..
            } => {
                self.joined(group)?;
                // Probe once before adding a new kind to the immutable signed
                // stream. Thereafter admission requires this capability too.
                let peers = if self.group_has_caption_reactions(group)? {
                    vec![]
                } else {
                    self.group_peers(group)?
                };
                Ok((peers, Capability::CaptionReactions))
            }
            Action::CreateWithBots(req) => req.requirements(self),
            Action::AddBot(req) => req.requirements(self),
            Action::Add { group, members } => {
                self.owner(group)?;
                let capability = if self.group_has_large_video(group)? {
                    Capability::LargeVideo
                } else if self.group_has_paired_media(group)? {
                    Capability::PairedMedia
                } else if self.group_has_extended_media(group)? {
                    Capability::ExtendedMedia
                } else if self.group_has_png_photos(group)? {
                    Capability::PngPhotos
                } else if self.requires_bot_posts(group)? {
                    Capability::GroupBotPosts
                } else if self.group_has_bot_history(group)? {
                    Capability::GroupBots
                } else if self.group_has_caption_reactions(group)? {
                    Capability::CaptionReactions
                } else if self.group_has_large_files(group)? {
                    Capability::LargeFiles
                } else if self.group_has_forwards(group)? {
                    Capability::Forwards
                } else if self.group_has_attachments(group)? {
                    Capability::Attachments
                } else {
                    return Ok((vec![], Capability::Attachments));
                };
                ensure!((1..10).contains(&members.len()), Denied::Invalid);
                for &peer in members {
                    ensure!(!self.is_bot(peer)? && self.trusted(peer)?, Denied::Unknown);
                }
                Ok((members.clone(), capability))
            }
            _ => Err(Denied::Invalid.into()),
        }
    }

    fn group_echo(&self, group: &str, key: Echo) -> Result<Value> {
        self.group_message(group, self.account.id, key)
    }

    pub(super) fn group_source(&self, group: &str, target: MessageRef) -> Result<Value> {
        self.joined(group)?;
        self.group_message(group, target.sender, Echo::Message(target.id))
    }

    fn group_message(&self, group: &str, sender: EndpointId, key: Echo) -> Result<Value> {
        let (column, id) = match key {
            Echo::Submission(id) => ("operation", id),
            Echo::Message(id) => ("id", id),
        };
        let mut stmt = self.db.prepare_cached(&format!(
            "{MESSAGE} WHERE group_id=? AND sender=? AND {column}=?"
        ))?;
        let mut rows = stmt.query(params![group, sender.to_string(), id.to_string()])?;
        message(
            &self.db,
            self.account.id,
            rows.next()?.ok_or(Denied::Invalid)?,
        )
    }

    pub(crate) fn bot_groups(&self, bot: EndpointId) -> Result<Value> {
        self.require_hosted_bot(bot)?;
        let local = self.account.id;
        let mut groups = Vec::new();
        for chat in summaries(&self.db, local, None)? {
            if chat.creator == local && !chat.invited {
                let (grant, destination) = self.posting_seat(&chat.id, bot)?.unzip();
                let mut row = json!({"group": chat.id, "name": chat.name(local),
                    "grant": grant, "destinationId": destination.flatten()});
                if let Some(wait) = self.pending_bot_invitation(&chat.id, bot)? {
                    row["pendingInvitation"] = wait;
                }
                groups.push(row);
            }
        }
        Ok(json!({"groups": groups}))
    }

    fn group_sync(&self, token: &str, after: i64) -> Result<Value> {
        ensure!(after >= 0, Denied::Invalid);
        let (device, issued): (String, i64) = self
            .db
            .query_row(
                "SELECT d.id,coalesce(c.issued,0) FROM devices d
             LEFT JOIN group_device_cursors c ON c.device=d.id WHERE d.digest=?",
                [digest(token.as_bytes())],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        let local = self.account.id;
        let mut groups = vec![];
        let mut invites = vec![];
        for chat in summaries(&self.db, self.account.id, None)? {
            if chat.invited {
                let inviter = chat
                    .members
                    .iter()
                    .find(|p| p.id == chat.creator)
                    .ok_or(Denied::Invalid)?;
                invites.push(json!({"id":chat.id,"name":chat.name(local),"inviter":inviter}));
            } else {
                groups.push(self.render_group(chat)?);
            }
        }
        let mut unread = json!({});
        // Seek each joined chat's unread range. This is polled even while
        // idle and must not scan the full archive of read messages.
        let mut counts = self.db.prepare_cached(
            "SELECT c.id,(SELECT count(*) FROM group_messages m
                          WHERE m.group_id=c.id AND m.unread=1)
             FROM group_chats c WHERE c.state='joined'",
        )?;
        let mut rows = counts.query([])?;
        while let Some(row) = rows.next()? {
            let count: i64 = row.get(1)?;
            if count > 0 {
                unread[row.get_ref(0)?.as_str()?] = json!(count);
            }
        }

        let high: i64 = self
            .db
            .query_row("SELECT cursor FROM group_high", [], |row| row.get(0))?;
        let typing = self.group_typers()?;
        let mut result = json!({
            "groups":groups,"invitations":invites,"unreadByPeer":unread,
            "voiceTranscriptSharing":super::transcripts::sharing(&self.db)?,
            "unreadRevision":self.unread_revision()?,
            "typing":typing.remaining.keys().collect::<Vec<_>>(),"typingRemainingMs":typing.remaining,
            "groupTypingRemainingMs":typing.members,
            "messages":[],"cursor":0,"more":true,
        });
        // Replay from the device's last checkpoint after a restore, even
        // when new deliveries have already reused the previous cursor.
        if after > issued.min(high) {
            result["cursor"] = json!(issued.min(high));
            result["rewindFrom"] = json!(after);
            return Ok(result);
        }
        let mut stmt = self.db.prepare_cached(&format!(
            "{MESSAGE} WHERE cursor>?1 AND EXISTS(
               SELECT 1 FROM group_chats c WHERE c.id=m.group_id AND c.state='joined')
             UNION ALL
             SELECT cursor,group_id,sender,id,operation,NULL,NULL,NULL,NULL,NULL,NULL,NULL
             FROM group_deletions d WHERE cursor>?1 AND EXISTS(
               SELECT 1 FROM group_chats c WHERE c.id=d.group_id AND c.state='joined')
             ORDER BY cursor LIMIT 51"
        ))?;
        let mut rows = stmt.query([after])?;
        let mut messages = vec![];
        let mut deletions = vec![];
        let mut cursor = after;
        let mut more = false;
        let mut transcript_bytes = 0;
        while let Some(row) = rows.next()? {
            if messages.len() + deletions.len() == 50
                || transcript_bytes >= super::transcripts::PAGE_BYTES
            {
                more = true;
                break;
            }
            if row.get_ref(5)? == rusqlite::types::ValueRef::Null {
                let sender = row.get_ref(2)?.as_str()?;
                let mut deletion = json!({"group":row.get_ref(1)?.as_str()?,
                    "sender":sender, "id":row.get_ref(3)?.as_str()?});
                if sender == local.to_string() {
                    if let Some(operation) = row.get::<_, Option<String>>(4)? {
                        deletion["submissionId"] = json!(operation);
                    }
                }
                deletions.push(deletion);
            } else {
                let item = message(&self.db, local, row)?;
                transcript_bytes += item["voiceTranscript"].as_str().map_or(0, str::len);
                messages.push(item);
            }
            cursor = row.get(0)?;
        }
        if !more {
            cursor = high;
        }
        if cursor > issued {
            self.db.execute(
                "INSERT INTO group_device_cursors(device,issued) VALUES(?,?)
                 ON CONFLICT(device) DO UPDATE SET issued=excluded.issued",
                params![device, cursor],
            )?;
        }
        result["messages"] = Value::Array(messages);
        if !deletions.is_empty() {
            result["deletions"] = Value::Array(deletions);
        }
        result["cursor"] = json!(cursor);
        result["more"] = json!(more);
        Ok(result)
    }

    fn render_group(&self, mut chat: Summary) -> Result<Value> {
        let local = self.account.id;
        if chat.creator == local
            && let Some(hub) = self.bots.as_ref().filter(|hub| hub.owner() == local)
        {
            for (id, profile) in &mut chat.bots {
                if hub.is_local_bot(*id)?
                    && hub.permits_group(*id, local, &chat.id)?
                    && let Some((grant, destination)) = self.posting_seat(&chat.id, *id)?
                {
                    profile["posting"] = json!({"grant":grant,"destinationId":destination});
                    if let Some(app) = self.group_app_details(*id, Some(grant))? {
                        profile["groupApp"] = app;
                    }
                }
            }
        }
        let mut rendered = chat.group(local);
        if !chat.bots.is_empty() {
            rendered["group"]["photoRevision"] = json!(self.group_photo_revision(&chat.id)?);
            if let Some(id) = self.group_photo_source(&chat.id)? {
                rendered["group"]["photoBot"] = json!(id);
            }
        }
        if chat.creator == local || !chat.bots.is_empty() {
            rendered["group"]["botAdditionRevision"] = json!(self.bot_addition_revision(&chat.id)?);
        }
        if !chat.bots.is_empty() {
            rendered["group"]["botAccessRevision"] =
                json!(self.group_bot_revision(&chat.id, local)?);
        }
        Ok(rendered)
    }

    fn group_action(&mut self, token: &str, action: Action) -> Result<Value> {
        if !matches!(action, Action::Sync { .. }) {
            self.authorize(token)?;
        }
        match action {
            Action::Delete {
                group,
                sender,
                id,
                scope,
            } => {
                self.group_delete(
                    &group,
                    MessageRef { sender, id },
                    matches!(scope, DeleteScope::Everyone),
                )?;
            }
            Action::Sync { after } => return self.group_sync(token, after),
            Action::AddBot(req) => return req.commit(self),
            Action::SetupGroupApp(req) => return self.setup_group_app(req),
            Action::CreateWithBots(req) => {
                let id = req.commit(self)?;
                let chat = summaries(&self.db, self.account.id, Some(&id))?
                    .pop()
                    .ok_or(Denied::Invalid)?;
                return self.render_group(chat);
            }
            Action::Create {
                members,
                title,
                photo,
            } => {
                ensure!(members.len() < 10, Denied::Invalid);
                let id = self.create_group_with_photo(title.as_deref(), &members, photo)?;
                let chat = summaries(&self.db, self.account.id, Some(&id))?
                    .pop()
                    .ok_or(Denied::Invalid)?;
                return self.render_group(chat);
            }
            Action::Respond { group, accept } => self.respond_group(&group, accept)?,
            Action::Rename { group, title } => self.rename_group(&group, &title)?,
            Action::UseBotPhoto {
                group,
                id,
                bot_addition_revision,
                photo_revision,
            } => self.use_bot_photo(&group, id, &bot_addition_revision, &photo_revision)?,
            Action::SetPhoto { group, photo } => self.set_group_photo(&group, photo)?,
            Action::Photo { group } => {
                let (photo, version) = self.group_photo(&group)?;
                return Ok(json!({"photo":photo, "version":version}));
            }
            Action::Add { group, members } => {
                ensure!((1..10).contains(&members.len()), Denied::Invalid);
                self.add_group(&group, &members)?
            }
            Action::Remove { group, member } => {
                self.remove_group(&group, member)?;
                if let Some(hub) = &self.bots {
                    hub.notify_bots();
                }
            }
            Action::Leave { group } => self.leave_group(&group)?,
            Action::Send {
                group,
                submission_id,
                voice_transcript_revision,
                voice_transcript_grant,
                bot_access_revision,
                body,
                mentions,
                reply_to,
                image,
            } => {
                ensure!(super::valid_body(&body, image.is_some()), Denied::Body);
                self.check_group_bot_revision(
                    &group,
                    submission_id,
                    &mentions,
                    reply_to,
                    bot_access_revision.as_deref(),
                )?;
                // A delayed draft can arrive before its device observes a
                // rejoin. Consent from the old seat cannot cover this one.
                let mut voice_transcript_revision = voice_transcript_revision;
                if voice_transcript_revision.is_some() {
                    let scope = self
                        .db
                        .query_row(
                            "SELECT grant FROM group_chats WHERE id=? AND state='joined'",
                            [&group],
                            |r| {
                                Ok(transcript_scope(
                                    self.account.id,
                                    &group,
                                    r.get_ref(0)?.as_str()?,
                                ))
                            },
                        )
                        .optional()?;
                    if scope.is_none() || scope != voice_transcript_grant {
                        voice_transcript_revision = None;
                    }
                }
                self.submit_content(
                    &group,
                    submission_id,
                    super::Outgoing {
                        voice_transcript_revision,
                        body,
                        mentions,
                        reply_to,
                        image,
                    },
                    super::groups::changes::Kind::Message,
                )?;
                let echo = self.group_echo(&group, Echo::Submission(submission_id))?;
                return Ok(json!({"ok":true, "message":echo}));
            }
            Action::Edit {
                group,
                id,
                body,
                expected_edited_at,
                mentions,
            } => {
                self.edit_group_text(&group, id, &body, expected_edited_at, mentions)?;
                return Ok(json!({"message":self.group_echo(&group,Echo::Message(id))?}));
            }
            Action::Reaction {
                group,
                sender,
                id,
                emoji,
                target,
                selected,
                request_id,
            } => {
                return self.select_group_reaction(
                    &group,
                    MessageRef { sender, id },
                    emoji,
                    target,
                    super::reactions::Selection {
                        selected,
                        request: request_id,
                    },
                );
            }
            Action::Preview { group, id, preview } => self.group_preview(&group, id, preview)?,
            Action::Image {
                group,
                sender,
                id,
                paired,
            } => {
                let jpeg = self.device_image(Some(&group), MessageRef { sender, id }, paired)?;
                return Ok(json!({"jpeg":jpeg}));
            }
            Action::Read {
                group,
                ids,
                read_at,
                alert_entries,
            } => self.group_receipts(&group, &ids, true, read_at, alert_entries)?,
            Action::Delivered { group, ids } => {
                self.group_receipts(&group, &ids, false, Default::default(), Default::default())?
            }
            Action::Typing { group, active } => {
                self.group_typing(&group, digest(token.as_bytes()), active)?
            }
        }
        Ok(json!({"ok":true}))
    }
}
