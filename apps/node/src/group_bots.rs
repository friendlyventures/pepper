//! Restricted participants. Only humans exchange group history. The creator
//! owns the bot subscription and signs its attributed responses. A grant is
//! never reused, so late posts cannot cross a removal/re-invitation boundary.
use super::*;
use crate::store::{Capability, Shared, bot_messages};
use serde_json::{Value, json};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Seat {
    pub(super) id: EndpointId,
    pub(super) grant: Uuid,
    name: String,
    operator: String,
    description: String,
}

pub(super) fn install(db: &Connection, r: &Roster, prior: &[Seat]) -> Result<()> {
    if r.bots.len() == prior.len() + 1 && r.bots.starts_with(prior) {
        let b = r.bots.last().ok_or(Denied::Invalid)?;
        ensure!(valid_name(&b.name) && b.description.len() <= 4096 && b.operator.len() <= 1024);
        db.execute("INSERT INTO group_bots(group_id,id,grant,active,name,operator,description) VALUES(?,?,?,1,?,?,?)",
            params![r.group,b.id.to_string(),b.grant.to_string(),b.name,b.operator,b.description])?;
    } else {
        ensure!(prior.len() == r.bots.len() + 1);
        let old = prior
            .iter()
            .find(|b| !r.bots.contains(b))
            .ok_or(Denied::Invalid)?;
        ensure!(prior.iter().filter(|b| *b != old).eq(&r.bots));
        ensure!(db.execute("UPDATE group_bots SET active=0,status='removed',photo=NULL,photo_version=0 WHERE group_id=? AND grant=? AND active",
            params![r.group,old.grant.to_string()])?==1);
        db.execute(
            "DELETE FROM bot_events WHERE bot=? AND group_id=?",
            params![old.id.to_string(), r.group],
        )?;
        db.execute(
            "DELETE FROM group_bot_triggers WHERE group_id=? AND grant=?",
            params![r.group, old.grant.to_string()],
        )?;
    }
    Ok(())
}

impl Shared {
    pub(crate) async fn add_group_bot(
        &self,
        token: String,
        id: EndpointId,
        group: String,
        request_id: Uuid,
        access_revision: String,
    ) -> Result<Value> {
        // Probe accepted and pending human members outside the archive lock.
        // Recheck the entire set after acquiring it again.
        let (peers, group, token, access_revision) = self
            .with_store(move |s| {
                s.authorize(&token)?;
                s.check_bot_revision(id, &access_revision)?;
                Ok((
                    s.bot_peers(&group, id, request_id)?,
                    group,
                    token,
                    access_revision,
                ))
            })
            .await?;
        self.require_capability(peers.clone(), Capability::GroupBots)
            .await?;
        self.run(move |s| {
            s.authorize(&token)?;
            s.check_bot_revision(id, &access_revision)?;
            ensure!(
                peers == s.bot_peers(&group, id, request_id)?,
                Denied::GroupBotsUnavailable
            );
            s.confirm_group_bot(&group, id, request_id)?;
            Ok(json!({"ok":true,"botAccessRevision":s.group_bot_revision(&group,s.account.id)?}))
        })
        .await
    }
}

impl Store {
    // Scope each queued device send and signed human post to the sender's
    // membership and the restricted audience it was composed for. A rename,
    // disconnect or ordinary profile edit does not change this revision.
    pub(in crate::store) fn group_bot_revision(
        &self,
        g: &str,
        sender: EndpointId,
    ) -> Result<Option<String>> {
        let mut q = self.db.prepare_cached(
            "SELECT h.grant,b.grant,b.epoch,b.status IN ('offline','connected')
             FROM group_bots b JOIN group_members h ON b.group_id=h.group_id
             WHERE b.group_id=? AND b.active AND h.id=? AND h.pending=0 ORDER BY b.grant",
        )?;
        let seats = q
            .query_map(params![g, sender.to_string()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if seats.is_empty() {
            return Ok(None);
        }
        let hash = digest(&serde_json::to_vec(&(g, seats))?);
        Ok(Some(
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hash),
        ))
    }

    pub(in crate::store) fn check_group_bot_revision(
        &self,
        g: &str,
        operation: Uuid,
        mentions: &[Mention],
        reply: Option<MessageRef>,
        revision: Option<&str>,
    ) -> Result<()> {
        if mentions.is_empty() && reply.is_none() {
            return Ok(());
        }
        let mut q = self
            .db
            .prepare_cached("SELECT id FROM group_bots WHERE group_id=? AND active")?;
        let mut ids = q.query([g])?;
        while let Some(row) = ids.next()? {
            let id: EndpointId = row.get_ref(0)?.as_str()?.parse()?;
            if mentions.iter().any(|m| m.id == id)
                || reply.is_some_and(|target| target.sender == id)
            {
                // Retrying a successful submission cannot create a new event.
                let sent:bool=self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_posts WHERE group_id=? AND author=? AND operation=?)",
                    params![g,self.account.id.to_string(),operation.to_string()],|r|r.get(0))?;
                ensure!(
                    sent || revision.is_some()
                        && revision == self.group_bot_revision(g, self.account.id)?.as_deref(),
                    Denied::BotUnavailable
                );
                break;
            }
        }
        Ok(())
    }
    pub(in crate::store) fn group_has_bot_history(&self, g: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_bots WHERE group_id=?)",
            [g],
            |r| r.get(0),
        )?)
    }

    fn bot_request(&self, g: &str, id: EndpointId, request: Uuid) -> Result<bool> {
        let row=self.db.query_row(
            "SELECT r.group_id,r.bot,b.active FROM group_bot_requests r JOIN group_bots b USING(group_id,grant) WHERE r.request=?",
            [request.to_string()],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?))).optional()?;
        if let Some((group, bot, active)) = row {
            ensure!(
                g == group && id.to_string() == bot && active,
                Denied::Conflict
            );
            return Ok(true);
        }
        Ok(false)
    }

    pub(super) fn bot_peers(
        &self,
        g: &str,
        id: EndpointId,
        request: Uuid,
    ) -> Result<Vec<EndpointId>> {
        self.owner(g)?;
        self.require_bot_group_access(id, g)?;
        if self.bot_request(g, id, request)? {
            return Ok(vec![]);
        }
        ensure!(self.bot_contact(id)?, Denied::Unknown);
        self.posting_peers(g)
    }

    pub(crate) fn posting_peers(&self, g: &str) -> Result<Vec<EndpointId>> {
        self.owner(g)?;
        let mut q = self
            .db
            .prepare("SELECT id FROM group_members WHERE group_id=? AND id!=? ORDER BY id")?;
        q.query_map(params![g, self.account.id.to_string()], |r| {
            r.get::<_, String>(0)
        })?
        .map(|v| Ok(v?.parse()?))
        .collect()
    }

    // Only called after the capability check, or from isolated unit tests.
    pub(super) fn confirm_group_bot(&self, g: &str, id: EndpointId, request: Uuid) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.owner(g)?;
        self.require_bot_group_access(id, g)?;
        if self.bot_request(g, id, request)? {
            return Ok(());
        }
        let hub = self.bots.as_ref().ok_or(Denied::Unknown)?;
        let profile = hub.profile(id)?.ok_or(Denied::Unknown)?;
        ensure!(
            self.bot_contact(id)? && !matches!(profile.status.as_str(), "paused" | "removed"),
            Denied::Unknown
        );
        let grant = self.install_group_bot(g, &profile)?;
        tx.execute(
            "INSERT INTO group_bot_requests VALUES(?,?,?,?)",
            params![request.to_string(), g, id.to_string(), grant.to_string()],
        )?;
        let _grant = hub.seat_grant(id, self.account.id, g)?;
        tx.commit()?;
        Ok(())
    }

    // Called in the archive transaction. The caller must hold or validate
    // the registry grant through commit.
    pub(super) fn install_group_bot(
        &self,
        g: &str,
        profile: &crate::bots::BotProfile,
    ) -> Result<Uuid> {
        let id = profile.id;
        let mut r = self.current(g)?;
        ensure!(!r.bots.iter().any(|b| b.id == id), Denied::Conflict);
        let pending: i64 = self.db.query_row(
            "SELECT count(*) FROM group_members WHERE group_id=? AND pending=1",
            [g],
            |r| r.get(0),
        )?;
        let seats = (r.members.len() + r.bots.len()) as i64;
        ensure!(
            seats + pending < 10 && r.revision + seats + 1 + pending * 2 <= MAX_REVISIONS,
            Denied::Capacity
        );
        let grant = Uuid::new_v4();
        r.bots.push(Seat {
            id,
            grant,
            name: profile.name.clone(),
            operator: profile.operator.clone(),
            description: profile.description.clone(),
        });
        self.revise_seats(g, r.members, r.bots, None)?;
        self.refresh_group_bot(g, profile)?;
        let body = format!(
            "{} added {} · This bot can receive mentions, replies and reactions to its messages.",
            self.account.name, profile.name
        );
        self.author_post(
            g,
            Uuid::new_v4(),
            (body, vec![]),
            None,
            None,
            Kind::BotNotice { bot: id },
        )?;
        Ok(grant)
    }

    pub(super) fn remove_bot_seat(&self, g: &str, id: EndpointId) -> Result<bool> {
        let mut r = self.current(g)?;
        if !r.bots.iter().any(|b| b.id == id) {
            return Ok(false);
        }
        r.bots.retain(|b| b.id != id);
        self.revise_seats(g, r.members, r.bots, None)?;
        self.refresh_bot_avatars(Some(g))?;
        Ok(true)
    }
}

pub(super) fn sender(p: &Post, view: &Roster) -> Result<EndpointId> {
    match p.kind {
        Kind::BotReply { bot } | Kind::BotNotice { bot } | Kind::BotPost { bot } => {
            ensure!(
                p.author == key_creator(&view.group)?
                    && view.bots.iter().any(|b| b.id == bot)
                    && p.photo.is_none()
                    && valid_body(&p.body, false)
            );
            if matches!(p.kind, Kind::BotReply { .. }) {
                ensure!(
                    p.reply
                        .is_some_and(|r| view.members.iter().any(|m| m.id == r.sender))
                );
                return Ok(bot);
            }
            ensure!(p.reply.is_none());
            if matches!(p.kind, Kind::BotPost { .. }) {
                return Ok(bot);
            }
        }
        _ => {}
    }
    Ok(p.author)
}

impl Store {
    pub(super) fn route_bot_message(
        &self,
        g: &str,
        p: &Post,
        view: &Roster,
        mentions: Option<&Signed<PostMentions>>,
    ) -> Result<()> {
        let db = &self.db;
        if let Kind::BotReply { bot } | Kind::BotNotice { bot } | Kind::BotPost { bot } = p.kind {
            let b = view
                .bots
                .iter()
                .find(|b| b.id == bot)
                .ok_or(Denied::Invalid)?;
            db.execute(
                "INSERT INTO group_bot_posts VALUES(?,?,?,?,?)",
                params![
                    p.id.to_string(),
                    b.grant.to_string(),
                    bot.to_string(),
                    matches!(p.kind, Kind::BotNotice { .. }),
                    b.name
                ],
            )?;
            return Ok(());
        }
        if view.bots.is_empty()
            || p.kind != Kind::Message
            || p.body.trim().is_empty()
            || self.account.id != key_creator(g)?
            || p.bot_access.is_none()
            || p.bot_access != self.group_bot_revision(g, p.author)?
        {
            return Ok(());
        }
        for seat in &view.bots {
            let grant = seat.grant.to_string();
            let bot = seat.id.to_string();
            let kind = if mentions.is_some_and(|m| m.data.spans.iter().any(|s| s.id == seat.id)) {
                "mention"
            } else if let Some(target) = p.reply
                && target.sender == seat.id
                && db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_bot_posts WHERE message=? AND grant=? AND bot=? AND NOT notice)",
                    params![target.id.to_string(), grant, bot],
                    |r| r.get::<_, bool>(0),
                )?
            {
                "reply"
            } else {
                continue;
            };
            // Both the sender's signed view and today's projection must
            // authorize this exact grant. Never expand reply targets.
            let active: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_bots WHERE group_id=? AND grant=? AND active
                 AND status NOT IN ('paused','removed'))
                 AND EXISTS(SELECT 1 FROM group_members WHERE group_id=? AND grant=? AND pending=0)",
                params![g, grant, g, p.grant.to_string()],
                |r| r.get(0),
            )?;
            if active {
                bot_messages::enqueue_group(self, seat.id, g, p.author, p.id, kind, seat.grant)?;
                db.execute(
                    "INSERT INTO group_bot_triggers(event,sender_grant,message,group_id,grant,destination)
                     SELECT e.event,?,e.message,e.group_id,e.grant,d.destination FROM bot_events e
                     LEFT JOIN group_bot_destinations d USING(group_id,grant)
                     WHERE e.sender=? AND e.message=? AND e.group_id=? AND e.grant=? AND e.bot=?",
                    params![
                        p.grant.to_string(),
                        p.author.to_string(),
                        p.id.to_string(),
                        g,
                        grant,
                        bot
                    ],
                )?;
            }
        }
        Ok(())
    }
}

pub(crate) fn bot_allowed(
    db: &Connection,
    bot: EndpointId,
    group: &str,
    source: Uuid,
    grant: Uuid,
) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM group_bot_triggers t JOIN group_bots b USING(group_id,grant)
         JOIN group_chats c ON c.id=t.group_id JOIN group_messages m ON m.id=t.message AND m.group_id=t.group_id
         JOIN group_members h ON h.group_id=t.group_id AND h.id=m.sender AND h.pending=0 AND h.grant=t.sender_grant
         WHERE t.message=? AND t.group_id=? AND t.grant=? AND b.id=? AND b.active
         AND b.status NOT IN ('paused','removed') AND c.state='joined')",
        params![source.to_string(),group,grant.to_string(),bot.to_string()],|r|r.get(0))?)
}

pub(crate) fn reply_bot(
    store: &Store,
    bot: EndpointId,
    g: &str,
    source: Uuid,
    text: &str,
    grant: Uuid,
) -> Result<Uuid> {
    store.owner(g)?;
    ensure!(
        bot_allowed(&store.db, bot, g, source, grant)?,
        Denied::Invalid
    );
    let sender = store
        .db
        .query_row(
            "SELECT sender FROM group_messages WHERE group_id=? AND id=?",
            params![g, source.to_string()],
            |r| r.get::<_, String>(0),
        )?
        .parse()?;
    let op = Uuid::new_v4();
    store.author_post(
        g,
        op,
        (text.to_owned(), vec![]),
        Some(MessageRef { sender, id: source }),
        None,
        Kind::BotReply { bot },
    )?;
    schedule(&store.db, g, store.account.id)?;
    store.group_bot_message_id(g, bot, op)
}

impl Store {
    pub(super) fn group_bot_message_id(
        &self,
        group: &str,
        bot: EndpointId,
        op: Uuid,
    ) -> Result<Uuid> {
        Ok(self
            .db
            .query_row(
                "SELECT id FROM group_messages WHERE group_id=? AND sender=? AND operation=?",
                params![group, bot.to_string(), op.to_string()],
                |r| r.get::<_, String>(0),
            )?
            .parse()?)
    }
}

// Mutable profile state is sent only by the creator on the authenticated
// human-to-human connection. It never consumes roster revisions or creates
// chat messages. Each grant has its own version space.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    grant: Uuid,
    version: i64,
    epoch: i64,
    name: String,
    operator: String,
    description: String,
    status: String,
    photo: Option<String>,
}

impl Store {
    pub(super) fn profile_versions(&self, g: &str) -> Result<Vec<(Uuid, i64, bool)>> {
        let mut q = self.db.prepare_cached(
            "SELECT grant,version,photo IS NULL FROM group_bots WHERE group_id=? AND active",
        )?;
        q.query_map([g], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?)))?
            .map(|row| {
                let (id, v, empty) = row?;
                Ok((id.parse()?, v, empty))
            })
            .collect()
    }
    pub(super) fn group_profiles(
        &self,
        g: &str,
        known: &[(Uuid, i64)],
        png_avatars: Option<&[Uuid]>,
    ) -> Result<Vec<Profile>> {
        ensure!(known.len() <= 9 && png_avatars.is_none_or(|v| v.len() <= 9));
        if self.account.id != key_creator(g)? {
            return Ok(vec![]);
        }
        let mut result = vec![];
        for (grant, version, empty) in self.profile_versions(g)? {
            let needs_photo = !empty && png_avatars.is_some_and(|v| v.contains(&grant));
            if known.iter().any(|&(id, remote)| {
                id == grant && (remote > version || (remote == version && !needs_photo))
            }) {
                continue;
            }
            let mut profile = self.db.query_row("SELECT name,operator,description,status,photo,epoch FROM group_bots WHERE group_id=? AND grant=?",
                params![g,grant.to_string()],|r|Ok(Profile{grant,version,name:r.get(0)?,operator:r.get(1)?,description:r.get(2)?,status:r.get(3)?,photo:r.get(4)?,epoch:r.get(5)?}))?;
            if png_avatars.is_none() && super::super::activity::is_png(&profile.photo) {
                profile.photo = None;
            }
            result.push(profile);
        }
        Ok(result)
    }
    pub(super) fn receive_profiles(
        &self,
        g: &str,
        peer: EndpointId,
        updates: Vec<Profile>,
    ) -> Result<()> {
        if updates.is_empty() {
            return Ok(());
        }
        ensure!(peer == key_creator(g)? && updates.len() <= 9);
        for p in updates {
            ensure!(
                p.version > 0
                    && p.epoch > 0
                    && valid_name(&p.name)
                    && p.description.len() <= 4096
                    && p.operator.len() <= 1024
                    && matches!(
                        p.status.as_str(),
                        "connected" | "offline" | "new" | "paused"
                    )
            );
            super::super::activity::validate_photo(&p.photo)?;
            self.save_group_profile(g, &p)?;
        }
        Ok(())
    }
    fn save_group_profile(&self, g: &str, p: &Profile) -> Result<()> {
        let stamp = p
            .photo
            .as_ref()
            .map(|v| {
                1 + (i64::from_be_bytes(digest(v.as_bytes())[..8].try_into().unwrap())
                    & ((1 << 52) - 1))
            })
            .unwrap_or(0);
        self.db.execute("UPDATE group_bots SET name=?,operator=?,description=?,status=?,photo=?,photo_version=?,version=?,epoch=?
            WHERE group_id=? AND grant=? AND active AND (version<?7 OR (version=?7 AND photo IS NULL AND ?5 IS NOT NULL))",
            params![p.name,p.operator,p.description,p.status,p.photo,stamp,p.version,p.epoch,g,p.grant.to_string()])?;
        Ok(())
    }
    fn refresh_group_bot(&self, g: &str, p: &crate::bots::BotProfile) -> Result<()> {
        let (epoch, _) = self
            .bots
            .as_ref()
            .ok_or(Denied::Unknown)?
            .epoch(self.account.id, p.id)?;
        let update=self.db.query_row("SELECT grant,version FROM group_bots WHERE group_id=? AND id=? AND active
            AND (version=0 OR name<>? OR operator<>? OR description<>? OR status<>? OR photo IS NOT ? OR epoch<>?)",
            params![g,p.id.to_string(),p.name,p.operator,p.description,p.status,p.photo,epoch],
            |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).optional()?;
        if let Some((grant, version)) = update {
            self.save_group_profile(
                g,
                &Profile {
                    grant: grant.parse()?,
                    version: version + 1,
                    epoch,
                    name: p.name.clone(),
                    operator: p.operator.clone(),
                    description: p.description.clone(),
                    status: p.status.clone(),
                    photo: p.photo.clone(),
                },
            )?;
            schedule(&self.db, g, self.account.id)?;
        }
        Ok(())
    }
    pub(in crate::store) fn sync_group_bots(&self) -> Result<()> {
        let Some(hub) = &self.bots else { return Ok(()) };
        let tx = self.db.unchecked_transaction()?;
        let seats = tx
            .prepare(
                "SELECT b.group_id,b.id FROM group_bots b JOIN group_chats c ON b.group_id=c.id
            WHERE b.active AND c.creator=? AND c.state='joined'",
            )?
            .query_map([self.account.id.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (g, id) in seats {
            let id = id.parse()?;
            if let Some(mut p) = hub.profile(id)? {
                if p.status == "removed" {
                    self.remove_bot_seat(&g, id)?;
                } else {
                    if !hub.permits_group(id, self.account.id, &g)? {
                        p.status = "paused".to_owned();
                        tx.execute(
                            "DELETE FROM group_bot_invitation_waits WHERE group_id=? AND bot=?",
                            params![g, id.to_string()],
                        )?;
                    }
                    self.refresh_group_bot(&g, &p)?;
                }
            }
        }
        self.refresh_bot_avatars(None)?;
        tx.commit()?;
        Ok(())
    }

    pub(in crate::store) fn group_bot_photo(
        &self,
        id: EndpointId,
    ) -> Result<Option<(i64, String)>> {
        Ok(self.db.query_row("SELECT b.photo_version,b.photo FROM group_bots b JOIN group_chats c ON b.group_id=c.id
            WHERE b.id=? AND b.active AND c.state='joined' AND b.photo IS NOT NULL ORDER BY b.group_id LIMIT 1",
            [id.to_string()],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)
    }
    pub(in crate::store) fn group_bot_photos(
        &self,
        map: &mut std::collections::HashMap<String, i64>,
    ) -> Result<()> {
        let mut stmt = self.db.prepare_cached(
            "SELECT b.id,b.photo_version FROM group_bots b JOIN group_chats c ON b.group_id=c.id
            WHERE b.active AND c.state='joined' AND b.photo IS NOT NULL ORDER BY b.group_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            map.entry(row.get(0)?).or_insert(row.get(1)?);
        }
        Ok(())
    }

    // Only the offline pilot command can call this. Verify both the signed
    // origin and the current state; renaming a real chat must never suffice.
    pub(crate) fn purge_pilot_group(&self, g: &str, bot: EndpointId) -> Result<()> {
        ensure!(!self.db.is_autocommit());
        self.owner(g)?;
        let first = roster(&self.db, g, 1)?;
        first.verify(self.account.id, ROSTER)?;
        let title = first.data.title.ok_or(Denied::Invalid)?;
        let pilot = title
            .strip_prefix("Bot pilot ")
            .ok_or(Denied::Invalid)?
            .parse::<Uuid>()?;
        ensure!(title == format!("Bot pilot {pilot}") && first.data.group == g);
        ensure!(self.db.query_row("SELECT
             EXISTS(SELECT 1 FROM group_chats WHERE id=?1 AND title=?2)
             AND NOT EXISTS(SELECT 1 FROM group_members WHERE group_id=?1 AND id<>?3)
             AND NOT EXISTS(SELECT 1 FROM group_rosters WHERE group_id=?1 AND json_array_length(CAST(wire AS TEXT),'$.data.members')<>1)
             AND NOT EXISTS(SELECT 1 FROM group_work WHERE group_id=?1)
             AND NOT EXISTS(SELECT 1 FROM group_bots WHERE (group_id=?1 AND id<>?4) OR (group_id<>?1 AND id=?4))
             AND NOT EXISTS(SELECT 1 FROM group_media WHERE group_id=?1)
             AND NOT EXISTS(SELECT 1 FROM group_avatars WHERE group_id=?1)
             AND NOT EXISTS(SELECT 1 FROM group_posts WHERE group_id=?1 AND author<>?3)",
             params![g,title,self.account.id.to_string(),bot.to_string()],|r|r.get::<_,bool>(0))?);
        for table in [
            "bot_events",
            "group_messages",
            "group_posts",
            "group_members",
            "group_cancelled",
            "group_revoked",
            "group_rosters",
        ] {
            self.db
                .execute(&format!("DELETE FROM {table} WHERE group_id=?"), [g])?;
        }
        self.db.execute("DELETE FROM chat_pins WHERE peer=?", [g])?;
        super::super::drafts::clear(&self.db, g)?;
        self.db
            .execute("DELETE FROM reaction_alerts WHERE peer=?", [g])?;
        self.db.execute("DELETE FROM group_chats WHERE id=?", [g])?;
        Ok(())
    }
}
