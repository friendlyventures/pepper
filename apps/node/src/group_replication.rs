//! A durable generation wakes each destination after a local change. The
//! receiver supplies its own progress on every exchange, including after a
//! restore. One bounded page per job prevents slow peers blocking other chats.
use super::*;
use crate::device::updates::MediaWrites;
use crate::store::activity::human_profiles::{MemberProfile, Versions};
use crate::store::repair::files::Transfer;
use std::sync::Arc;

pub(crate) struct Job {
    pub peer: EndpointId,
    pub id: i64,
    pub hello: Hello,
    pub generation: i64,
    pub failures: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Hello {
    pub group: String,
    #[serde(default)]
    pub(super) attachments: bool,
    #[serde(default)]
    pub(super) forwards: bool,
    #[serde(default)]
    pub(super) caption_reactions: bool,
    #[serde(default)]
    pub(super) png_photos: bool,
    #[serde(default)]
    pub(super) extended_media: bool,
    #[serde(default)]
    pub(super) paired_media: bool,
    #[serde(default)]
    pub(super) large_video: bool,
    #[serde(default)]
    pub(super) bots: bool,
    #[serde(default)]
    pub(super) bot_posts: bool,
    #[serde(default)]
    pub(super) bot_edits: bool,
    pub(super) signal: Option<Signed<Signal>>,
}
#[derive(Serialize, Deserialize)]
pub(crate) enum Summary {
    Done,
    Progress {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        node_version: Option<String>,
        revision: i64,
        head: Hash,
        tips: Vec<(Uuid, Tip)>,
        #[serde(default)]
        rich_previews: bool,
        #[serde(default)]
        mentions: bool,
        #[serde(default)]
        reaction_sets: bool,
        #[serde(default)]
        forwards: bool,
        #[serde(default)]
        caption_reactions: bool,
        #[serde(default)]
        png_photos: bool,
        #[serde(default)]
        extended_media: bool,
        #[serde(default)]
        paired_media: bool,
        #[serde(default)]
        large_video: bool,
        #[serde(default)]
        bot_profiles: Option<Vec<(Uuid, i64)>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        member_profile: Option<Versions>,
        // Absent on JPEG-only peers. Include grants missing their image
        // so upgraded peers can recover a PNG at the same profile version.
        #[serde(default)]
        png_avatars: Option<Vec<Uuid>>,
        #[serde(default)]
        bot_posts: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bot_edit_clock: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ui_stamp: Option<Hash>,
        // A version sent only to the creator advertises app-only support.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ui_app_only: Option<Uuid>,
        #[serde(default)]
        ui_apps: bool,
        // Activity views and action cursors must not reach legacy strict parsers.
        #[serde(default)]
        ui_activity: bool,
        #[serde(default)]
        ui_tiles: bool,
        #[serde(default)]
        ui_instances: bool,
        #[serde(default)]
        ui_packs: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ui_pack: Option<ui::PackRequest>,
        // Only request a positive receipt from a creator that understands it.
        #[serde(default)]
        ui_action_receipts: bool,
        // Signed edit records reject unknown fields. Only include the
        // optional alert when the recipient explicitly understands it.
        #[serde(default)]
        bot_edit_alerts: bool,
        // Missing on legacy peers. Never append avatar edits to the
        // immutable group stream that those peers must be able to parse.
        #[serde(default)]
        avatar: Option<avatar::Stamp>,
        // Signed avatar bodies on earlier nodes reject unknown fields.
        // Nil requests repair after a legacy relay or upgrade. Otherwise the
        // grant breaks ties when different members choose identical photos.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        avatar_source: Option<Uuid>,
    },
}
#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Batch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ui: Option<ui::Page>,
    head: Hash,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    avatar: Option<Signed<avatar::Snapshot>>,
    rosters: Vec<Signed<Roster>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    profiles: Vec<bot_seats::Profile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    member_profile: Option<MemberProfile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) bot_edits: Vec<Signed<bot_edits::Edit>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    proofs: Vec<Signed<Post>>,
    pub(super) posts: Vec<Signed<Post>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    thumbnails: std::collections::BTreeMap<usize, Signed<CardImage>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    annotations: std::collections::BTreeMap<usize, Signed<PostMentions>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    reaction_sets: std::collections::BTreeMap<usize, Signed<ReactionSet>>,
}

impl Batch {
    pub(crate) fn expects_ui_receipt(&self) -> bool {
        matches!(self.ui, Some(ui::Page::Action { receipt: true, .. }))
    }

    pub(crate) fn ui_request(&self) -> Option<Uuid> {
        match &self.ui {
            Some(ui::Page::Action { invoke, .. }) => Some(invoke.request_id),
            _ => None,
        }
    }

    pub(crate) fn transfer(&self, group: &str) -> Result<Option<Arc<Transfer>>> {
        for signed in &self.posts {
            let post = &signed.data;
            if let Some(photo) = &post.photo
                && photo.dimensions.is_large_file()
            {
                ensure!(
                    self.posts.len() == 1
                        && self.ui.is_none()
                        && self.avatar.is_none()
                        && self.rosters.is_empty()
                        && self.profiles.is_empty()
                        && self.member_profile.is_none()
                        && self.bot_edits.is_empty()
                        && self.proofs.is_empty()
                        && self.thumbnails.is_empty()
                        && matches!(post.kind, Kind::Message | Kind::Forward { .. })
                );
                let manifest = photo.dimensions.decode(&photo.jpeg)?;
                return Transfer::group(group, self.head, post.grant, post.sequence, manifest)
                    .map(Some);
            }
        }
        Ok(None)
    }

    // Only the authenticated recipient's "ok" confirms this batch. Ignore
    // forwarded posts: only the original author tracks its audience.
    pub(crate) fn authored_through(&self, author: EndpointId) -> Option<(Uuid, i64)> {
        self.posts
            .iter()
            .map(|signed| &signed.data)
            .filter(|post| {
                post.author == author && matches!(post.kind, Kind::Message | Kind::Forward { .. })
            })
            .max_by_key(|post| (post.revision, post.sequence))
            .map(|post| (post.grant, post.sequence))
    }
}

// One indexed lookup per current or historical grant. The idle path
// must not scan a large transcript to discover its tail.
const GRANTS: &str = "SELECT grant FROM group_members WHERE group_id=?1 AND pending=0
 UNION SELECT grant FROM group_revoked WHERE group_id=?1";
impl Store {
    // A pending invitation may predate the group's first large file. Check
    // both the invitation and the peer's current protocol on every sync.
    pub(crate) fn group_has_large_files(&self, g: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_media JOIN group_posts USING(group_id,grant,seq)
             WHERE group_id=? AND json_extract(CAST(wire AS TEXT),'$.data.photo.dimensions.size')>?)",
            params![g,crate::sql_numbers::SqlUnsigned(images::MAX_MEDIA)],|r|r.get(0))?)
    }

    // Validate the signed post and its original author's grant before staging
    // chunks. apply_group_batch repeats the checks in the commit transaction.
    pub(crate) fn check_group_file(
        &self,
        group: &str,
        peer: EndpointId,
        batch: &Batch,
    ) -> Result<Option<Arc<Transfer>>> {
        let Some(transfer) = batch.transfer(group)? else {
            return Ok(None);
        };
        self.joined(group)?;
        ensure!(!self.retired(peer)? && member(&self.db, group, peer)?);
        let signed = batch.posts.first().ok_or(Denied::Invalid)?;
        let post = &signed.data;
        signed.checked(&serde_json::to_vec(signed)?)?;
        self.post_roster(group, post)?;
        let last = tip(&self.db, group, post.grant)?;
        ensure!(post.previous == last.digest && post.sequence == last.sequence + 1);
        ensure!(
            valid_body(&post.body, true)
                && (1..=9007199254740991).contains(&post.clock)
                && (1..=8640000000000000).contains(&post.created)
        );
        if let Kind::Forward { from } = &post.kind {
            ensure!(valid_name(from) && post.reply.is_none());
        }
        Ok(Some(transfer))
    }

    pub(crate) fn group_job_active(&self, id: i64) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_work WHERE id=? AND peer NOT IN(SELECT id FROM retired_peers))",
            [id],|r|r.get(0),
        )?)
    }

    // Run seat cleanup at a slower cadence than the outbox. The creator
    // also learns of deleted accounts via its existing direct contacts.
    pub(crate) fn expire_group_seats(&mut self) -> Result<()> {
        let expired = self.db
            .prepare("SELECT group_id,id FROM group_members WHERE pending=1 AND expires<=?
                      UNION SELECT m.group_id,m.id FROM group_members m
                      JOIN group_chats c ON c.id=m.group_id
                      WHERE c.creator=? AND c.state='joined' AND m.id IN (SELECT id FROM retired_peers)")?
            .query_map(params![now(),self.account.id.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (g, id) in expired {
            self.remove_group(&g, id.parse()?)?;
        }
        // Expired inbound invitations cannot be redeemed. Let the creator's
        // cancellation retire a joining grant, which might already be admitted.
        self.db.execute(
            "UPDATE group_chats SET state='left' WHERE state='invited' AND id IN
             (SELECT group_id FROM group_members WHERE pending=0 AND expires<=?)",
            [now()],
        )?;
        self.db.execute(
            "DELETE FROM group_work WHERE peer IN (SELECT id FROM retired_peers)",
            [],
        )?;
        Ok(())
    }

    pub(crate) fn group_jobs(&self) -> Result<Vec<Job>> {
        self.dispatch_group_changes(now())?;
        let writes = MediaWrites::current();
        let mut jobs = vec![];
        let mut q = self.db.prepare(
            "SELECT id,group_id,peer,signal,generation,failures FROM group_work
             WHERE due<=? AND peer NOT IN(SELECT id FROM retired_peers)
             ORDER BY due,id LIMIT 32",
        )?;
        let mut rows = q.query([now()])?;
        while let Some(r) = rows.next()? {
            let wire: Option<Vec<u8>> = r.get(3)?;
            let hello = Hello {
                attachments: true,
                forwards: true,
                caption_reactions: true,
                png_photos: true,
                extended_media: writes >= MediaWrites::Extended,
                paired_media: writes >= MediaWrites::Paired,
                large_video: writes >= MediaWrites::LargeVideo,
                bots: true,
                bot_posts: true,
                bot_edits: true,
                group: r.get(1)?,
                signal: wire.map(|s| serde_json::from_slice(&s)).transpose()?,
            };
            jobs.push(Job {
                id: r.get(0)?,
                peer: r.get::<_, String>(2)?.parse()?,
                hello,
                generation: r.get(4)?,
                failures: r.get(5)?,
            });
        }
        Ok(jobs)
    }

    pub(crate) fn finish_group_job(&self, job: Job, more: Option<bool>) -> Result<()> {
        if job.hello.signal.is_some() && more.is_some() {
            self.db
                .execute("DELETE FROM group_work WHERE id=?", [job.id])?;
        } else {
            let (delay, failures) = match more {
                Some(true) => (0, 0),
                Some(false) => (30000, 0),
                None => (500i64 << job.failures.min(6), job.failures + 1),
            };
            self.db.execute(
                "UPDATE group_work SET due=?,failures=? WHERE id=? AND generation=?",
                params![now() + delay, failures, job.id, job.generation],
            )?;
        }
        Ok(())
    }

    pub(crate) fn group_summary(&self, peer: EndpointId, hello: &Hello) -> Result<Summary> {
        ensure!(!self.is_deleted()? && !self.retired(peer)?);
        let g = &hello.group;
        if let Some(signal) = &hello.signal {
            ensure!(signal.data.group == *g);
            let tx = self.db.unchecked_transaction()?;
            // A pending invite may predate the first file in this chat.
            if matches!(signal.data.action, Action::Respond { accept: true, .. }) {
                ensure!(
                    hello.large_video || !self.group_has_large_video(g)?,
                    Denied::ExtendedMediaUnavailable
                );
                ensure!(
                    hello.paired_media || !self.group_has_paired_media(g)?,
                    Denied::ExtendedMediaUnavailable
                );
                ensure!(
                    hello.extended_media || !self.group_has_extended_media(g)?,
                    Denied::ExtendedMediaUnavailable
                );
                ensure!(
                    hello.png_photos || !self.group_has_png_photos(g)?,
                    Denied::PngPhotosUnavailable
                );
                ensure!(
                    hello.bot_posts || !self.requires_bot_posts(g)?,
                    Denied::GroupBotsUnavailable
                );
                ensure!(
                    hello.bots || !self.group_has_bot_history(g)?,
                    Denied::GroupBotsUnavailable
                );
                ensure!(
                    hello.caption_reactions || !self.group_has_caption_reactions(g)?,
                    Denied::CaptionReactionsUnavailable
                );
                ensure!(
                    hello.forwards || !self.group_has_forwards(g)?,
                    Denied::ForwardsUnavailable
                );
                ensure!(
                    hello.attachments || !self.group_has_attachments(g)?,
                    Denied::AttachmentsUnavailable
                );
            }
            self.control(peer, signal)?;
            tx.commit()?;
            return Ok(Summary::Done);
        }
        let (state, revision, head) = self.db.query_row(
            "SELECT state,revision,head FROM group_chats WHERE id=?",
            [g],
            |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let mut tips = vec![];
        if state == "joining" {
            ensure!(key_creator(g)? == peer);
        } else {
            self.joined(g)?;
            ensure!(member(&self.db, g, peer)?);
            if !hello.bot_edits {
                self.note_bot_edits(g, peer, false)?;
            }
            // A successful inbound connection is evidence the other account
            // came back online. Don't make it wait out the retry backoff.
            self.db.execute(
                "UPDATE group_work SET due=0,failures=0 WHERE group_id=? AND peer=? AND failures>0",
                params![g, peer.to_string()],
            )?;
            let mut q = self.db.prepare(GRANTS)?;
            let mut rows = q.query([g])?;
            while let Some(r) = rows.next()? {
                let grant = r.get::<_, String>(0)?.parse()?;
                let end = tip(&self.db, g, grant)?;
                if end.sequence > 0 {
                    tips.push((grant, end));
                }
            }
        }
        let profiles = self.profile_versions(g)?;
        let writes = MediaWrites::current();
        Ok(Summary::Progress {
            node_version: (state == "joined").then(|| env!("CARGO_PKG_VERSION").to_owned()),
            rich_previews: true,
            mentions: true,
            reaction_sets: true,
            forwards: true,
            caption_reactions: true,
            png_photos: true,
            extended_media: writes >= MediaWrites::Extended,
            paired_media: writes >= MediaWrites::Paired,
            large_video: writes >= MediaWrites::LargeVideo,
            png_avatars: Some(
                profiles
                    .iter()
                    .filter_map(|&(id, _, empty)| empty.then_some(id))
                    .collect(),
            ),
            member_profile: if state == "joined" {
                Some(self.member_versions(peer)?)
            } else {
                None
            },
            bot_profiles: Some(
                profiles
                    .iter()
                    .copied()
                    .map(|(id, version, _)| (id, version))
                    .collect(),
            ),
            bot_posts: true,
            bot_edit_alerts: true,
            ui_apps: true,
            ui_activity: true,
            ui_tiles: true,
            ui_instances: true,
            ui_packs: true,
            ui_pack: if state == "joined" && !profiles.is_empty() && key_creator(g)? == peer {
                self.ui_next_pack(g)?
            } else {
                None
            },
            ui_action_receipts: true,
            ui_app_only: if state == "joined" && !profiles.is_empty() && key_creator(g)? == peer {
                Some(self.ui_version(g)?)
            } else {
                None
            },
            ui_stamp: if state == "joined" && !profiles.is_empty() {
                self.ui_progress(g, peer)?
            } else {
                None
            },
            bot_edit_clock: if hello.bot_edits && peer == key_creator(g)? {
                Some(self.bot_edit_clock(g)?)
            } else {
                None
            },
            avatar: Some(avatar::stamp(&self.db, g)?),
            avatar_source: Some(self.avatar_grant(g)?),
            revision,
            head,
            tips,
        })
    }

    pub(crate) fn group_batch(
        &self,
        g: &str,
        peer: EndpointId,
        summary: Summary,
    ) -> Result<(Batch, bool)> {
        self.joined(g)?;
        let db = &self.db;
        ensure!(!self.retired(peer)? && member(db, g, peer)?);
        let Summary::Progress {
            node_version,
            rich_previews,
            mentions,
            reaction_sets,
            forwards,
            caption_reactions,
            png_photos,
            extended_media,
            paired_media,
            large_video,
            member_profile,
            bot_profiles,
            png_avatars,
            bot_posts,
            bot_edit_clock,
            ui_stamp,
            ui_app_only,
            ui_apps,
            ui_activity,
            ui_tiles,
            ui_instances,
            ui_packs,
            ui_pack,
            ui_action_receipts,
            bot_edit_alerts,
            avatar,
            avatar_source,
            revision,
            head,
            tips,
        } = summary
        else {
            bail!("Missing peer progress")
        };
        self.observe_media(
            peer,
            node_version.map(|version| crate::store::peer_media::MediaSupport {
                version,
                png: png_photos,
                extended: extended_media,
                paired: paired_media,
            }),
        )?;
        if bot_edit_clock.is_none() {
            self.note_bot_edits(g, peer, false)?;
        }
        ensure!(
            bot_posts || !self.requires_bot_posts(g)?,
            Denied::GroupBotsUnavailable
        );
        ensure!(
            (bot_profiles.is_some() && mentions) || !self.group_has_bot_history(g)?,
            Denied::GroupBotsUnavailable
        );
        // A peer can restore an older binary or join concurrently
        // with a first forward on another member's node.
        ensure!(
            large_video || !self.group_has_large_video(g)?,
            Denied::ExtendedMediaUnavailable
        );
        ensure!(
            paired_media || !self.group_has_paired_media(g)?,
            Denied::ExtendedMediaUnavailable
        );
        ensure!(
            extended_media || !self.group_has_extended_media(g)?,
            Denied::ExtendedMediaUnavailable
        );
        ensure!(
            png_photos || !self.group_has_png_photos(g)?,
            Denied::PngPhotosUnavailable
        );
        ensure!(
            caption_reactions || !self.group_has_caption_reactions(g)?,
            Denied::CaptionReactionsUnavailable
        );
        ensure!(
            forwards || !self.group_has_forwards(g)?,
            Denied::ForwardsUnavailable
        );
        let (current, local) = db.query_row(
            "SELECT revision,grant FROM group_chats WHERE id=?",
            [g],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )?;
        ensure!((0..=MAX_REVISIONS).contains(&revision) && tips.len() <= MAX_REVISIONS as usize);
        let mut batch = Batch {
            ui: None,
            head,
            avatar: None,
            rosters: vec![],
            profiles: vec![],
            member_profile: None,
            bot_edits: vec![],
            proofs: vec![],
            posts: vec![],
            thumbnails: Default::default(),
            annotations: Default::default(),
            reaction_sets: Default::default(),
        };
        if revision > current {
            return Ok((batch, false));
        }
        if revision == 0 {
            ensure!(head == [0; 32]);
        } else {
            ensure!(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_rosters WHERE group_id=? AND revision=? AND digest=?)",
                params![g,revision,head],|r|r.get::<_,bool>(0),
            )?,"roster conflict");
        }
        if revision < current {
            for rev in revision + 1..=current {
                batch.rosters.push(roster(db, g, rev)?);
            }
            return Ok((batch, true));
        }
        if bot_edit_clock.is_some() {
            self.note_bot_edits(g, peer, true)?;
        }
        if let Some(known) = bot_profiles {
            batch.profiles = self.group_profiles(g, &known, png_avatars.as_deref())?;
            if !batch.profiles.is_empty() {
                return Ok((batch, true));
            }
        }
        // Send each grant's contiguous missing suffix, including streams whose
        // original author has since left. Never go beyond a signed departure.
        let mut bytes = 256;
        if let Some(remote) = avatar
            && let Some(snapshot) =
                self.avatar_for(g, head, remote, png_avatars.is_some(), avatar_source)?
        {
            bytes += serde_json::to_vec(&snapshot)?.len() + 10;
            batch.avatar = Some(snapshot);
        }
        let mut confirming = false;
        let mut q = db.prepare(GRANTS)?;
        let mut rows = q.query([g])?;
        while let Some(row) = rows.next()? {
            let grant: String = row.get(0)?;
            let token = grant.parse::<Uuid>()?;
            let after = tips
                .iter()
                .find(|(t, _)| *t == token)
                .map(|(_, t)| *t)
                .unwrap_or_default();
            ensure!(after.sequence >= 0);
            if after.sequence > 0 {
                if after.sequence > tip(db, g, token)?.sequence {
                    continue;
                }
                ensure!(db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_posts WHERE group_id=? AND grant=? AND seq=? AND digest=?)",
                    params![g,grant,after.sequence,after.digest],|r|r.get::<_,bool>(0),
                )?,"divergent group prefix");
                // The authenticated peer may already hold this prefix after
                // a lost acknowledgment or a transfer from another member.
                if grant == local {
                    confirming = self.group_stored(g, peer, token, after.sequence)?;
                }
            }
            let mut posts=db.prepare_cached(
                "SELECT wire,coalesce(b.byte_length,0),a.signed,s.signed FROM group_posts
                 LEFT JOIN group_reaction_sets s USING(group_id,author,operation)
                 LEFT JOIN group_mentions a USING(group_id,author,operation)
                 LEFT JOIN group_media r USING(group_id,grant,seq)
                 LEFT JOIN media_content b ON b.hash=r.hash
                 WHERE group_id=?1 AND grant=?2 AND seq>?3
                 AND seq<=coalesce((SELECT cutoff FROM group_revoked WHERE group_id=?1 AND grant=?2),
                                   9223372036854775807)
                 ORDER BY seq LIMIT ?4",
            )?;
            let mut data = posts.query(params![
                g,
                grant,
                after.sequence,
                crate::sql_numbers::SqlUnsigned(PAGE_SIZE + 1)
            ])?;
            while let Some(r) = data.next()? {
                let wire = r.get_ref(0)?.as_blob()?;
                // Charge the full base64 payload before reading it from SQLite.
                let spans = r.get::<_, Option<String>>(2)?.filter(|_| mentions);
                let set = r.get::<_, Option<String>>(3)?.filter(|_| reaction_sets);
                if let Some(json) = &set {
                    bytes += json.len() + 16;
                }
                if let Some(json) = &spans {
                    bytes += json.len() + 16;
                }
                bytes += wire.len()
                    + crate::sql_numbers::get_unsigned::<usize>(r, 1)?.div_ceil(3) * 4
                    + 1;
                // Keep ordinary pages at 1 MiB. A larger clip travels alone.
                if (!batch.posts.is_empty() && bytes > 1024 * 1024)
                    || batch.posts.len() >= PAGE_SIZE
                {
                    return Ok((batch, true));
                }
                let post = attachments::restore(db, g, wire)?;
                let large = post
                    .data
                    .photo
                    .as_ref()
                    .is_some_and(|photo| photo.dimensions.is_large_file());
                if large && (!batch.posts.is_empty() || batch.avatar.is_some()) {
                    return Ok((batch, true));
                }
                if let Kind::Redacted { target, .. } = post.data.kind {
                    let mut known = false;
                    for proof in &batch.proofs {
                        known |= deletion::covered(&post, proof)?;
                    }
                    if !known {
                        let mut witness = None;
                        for proof in deletion::proofs(db, g, target)?.unwrap_or_default() {
                            if deletion::covered(&post, &proof)? {
                                witness = Some(proof);
                                break;
                            }
                        }
                        let proof = witness.ok_or(Denied::Invalid)?;
                        bytes += serde_json::to_vec(&proof)?.len() + 1;
                        if !batch.posts.is_empty() && bytes > 1024 * 1024 {
                            return Ok((batch, true));
                        }
                        batch.proofs.push(proof);
                    }
                }
                if rich_previews
                    && let Kind::Change(Change::Card { id, preview:Some(_) }) = &post.data.kind
                    && let Some(raw) = db.query_row(
                        "SELECT thumbnail FROM group_changes
                         WHERE group_id=?1 AND sender=?2 AND id=?3 AND actor=?2 AND kind='card' AND operation=?4",
                        params![g,post.data.author.to_string(),id.to_string(),post.data.operation.to_string()],
                        |row| row.get::<_,Option<String>>(0)
                    ).optional()?.flatten()
                {
                    bytes += raw.len()+16;
                    if !batch.posts.is_empty() && bytes > 1024*1024 {
                        return Ok((batch,true));
                    }
                    batch.thumbnails.insert(batch.posts.len(),serde_json::from_str(&raw)?);
                }
                ensure!(bytes <= MAX_RESPONSE);
                if let Some(raw) = spans {
                    batch
                        .annotations
                        .insert(batch.posts.len(), serde_json::from_str(&raw)?);
                }
                if let Some(raw) = set {
                    batch
                        .reaction_sets
                        .insert(batch.posts.len(), serde_json::from_str(&raw)?);
                }
                batch.posts.push(post);
                if large {
                    return Ok((batch, true));
                }
            }
        }
        if let Some(after) = bot_edit_clock
            && self.account.id == key_creator(g)?
            && after < self.bot_edit_clock(g)?
        {
            // Send separately so a full media page and the edit page each
            // remain bounded. All posts through this snapshot precede it.
            if !batch.posts.is_empty() || batch.avatar.is_some() {
                return Ok((batch, true));
            }
            batch.bot_edits = self.bot_edit_page(g, after, bot_edit_alerts)?;
            confirming |= batch.bot_edits.len() == PAGE_SIZE;
        }
        // Optional, addressed pages remain separate from signed history,
        // including transfers to peers from before bot UI support.
        if let Some(base) = ui_stamp
            && let Some(page) = self.ui_page(
                g,
                peer,
                base,
                ui_app_only,
                ui_apps,
                ui_activity && ui_apps,
                ui_tiles,
                ui_instances && ui_apps,
                ui_action_receipts,
                ui_packs && ui_apps,
                ui_pack,
            )?
        {
            if batch.posts.is_empty() && batch.avatar.is_none() && batch.bot_edits.is_empty() {
                let more = page.more_packs();
                batch.ui = Some(page);
                return Ok((batch, more));
            }
            confirming = true;
        }
        // Profiles only use space left after history. Full pages, large
        // transfers and roster changes above already request another pass.
        if let Some(known) = member_profile
            && let Some(profile) = self.member_profile(known)?
        {
            if !batch.bot_edits.is_empty()
                || bytes + serde_json::to_vec(&profile)?.len() + 32 > 1024 * 1024
            {
                confirming = true;
            } else {
                batch.member_profile = Some(profile);
            }
        }
        Ok((batch, confirming))
    }

    // True requests a positive action receipt. Ordinary pages, refusals and
    // legacy peers all keep the existing transport acknowledgement.
    pub(crate) fn receive_group(
        &mut self,
        g: &str,
        peer: EndpointId,
        batch: Batch,
    ) -> Result<bool> {
        let (authors, accepted) = self.apply_group_page(g, peer, batch)?;
        self.group_messages_arrived(g, &authors);
        Ok(accepted)
    }

    #[cfg(test)]
    pub(super) fn apply_group_batch(
        &self,
        g: &str,
        peer: EndpointId,
        batch: Batch,
    ) -> Result<HashSet<Uuid>> {
        Ok(self.apply_group_page(g, peer, batch)?.0)
    }

    fn apply_group_page(
        &self,
        g: &str,
        peer: EndpointId,
        batch: Batch,
    ) -> Result<(HashSet<Uuid>, bool)> {
        let mut authors = HashSet::new();
        let tx = self.db.unchecked_transaction()?;
        let (state, head) =
            tx.query_row("SELECT state,head FROM group_chats WHERE id=?", [g], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Hash>(1)?))
            })?;
        ensure!(!self.is_deleted()? && !self.retired(peer)? && head == batch.head);
        if state == "joining" {
            ensure!(peer == key_creator(g)? && !batch.rosters.is_empty());
        } else {
            self.joined(g)?;
            ensure!(member(&tx, g, peer)?);
        }
        ensure!(
            batch
                .thumbnails
                .keys()
                .chain(batch.annotations.keys())
                .chain(batch.reaction_sets.keys())
                .all(|&index| index < batch.posts.len())
        );
        if let Some(page) = batch.ui {
            ensure!(
                state == "joined"
                    && batch.rosters.is_empty()
                    && batch.profiles.is_empty()
                    && batch.posts.is_empty()
                    && batch.bot_edits.is_empty()
                    && batch.proofs.is_empty()
                    && batch.avatar.is_none()
                    && batch.member_profile.is_none()
            );
            match page {
                ui::Page::Pack {
                    member,
                    base,
                    id,
                    chunk,
                } => {
                    self.ui_accept_pack(g, peer, member, base, id, chunk)?;
                    tx.commit()?;
                }
                ui::Page::Snapshot {
                    member,
                    base,
                    version,
                    views,
                } => {
                    self.ui_accept_snapshot(g, peer, member, base, version, views)?;
                    tx.commit()?;
                }
                ui::Page::Action {
                    member,
                    invoke,
                    seen_cursor,
                    receipt,
                } => {
                    tx.commit()?;
                    let accepted = self.ui_accept_action(g, peer, member, invoke, seen_cursor)?;
                    return Ok((authors, receipt && accepted));
                }
            }
            return Ok((authors, false));
        }
        if let Some(profile) = batch.member_profile {
            ensure!(
                state == "joined"
                    && peer != self.account.id
                    && batch.rosters.is_empty()
                    && batch.bot_edits.is_empty()
            );
            profile.apply(&tx, peer)?;
        }
        if !batch.bot_edits.is_empty() {
            ensure!(
                batch.rosters.is_empty()
                    && batch.posts.is_empty()
                    && batch.proofs.is_empty()
                    && batch.profiles.is_empty()
                    && batch.avatar.is_none()
            );
            self.receive_bot_edits(g, peer, batch.bot_edits)?;
        } else if !batch.rosters.is_empty() {
            ensure!(
                batch.posts.is_empty()
                    && batch.proofs.is_empty()
                    && batch.avatar.is_none()
                    && batch.profiles.is_empty()
            );
            self.install(g, &batch.rosters)?;
            self.refresh_bot_avatars(Some(g))?;
        } else {
            self.receive_profiles(g, peer, batch.profiles)?;
            if let Some(snapshot) = batch.avatar {
                self.accept_avatar(g, head, peer, snapshot)?;
            }
            self.refresh_bot_avatars(Some(g))?;
            ensure!(batch.posts.len() <= PAGE_SIZE);
            ensure!(batch.proofs.len() <= batch.posts.len());
            for proof in &batch.proofs {
                let mut used = false;
                for post in &batch.posts {
                    if matches!(post.data.kind, Kind::Redacted { .. })
                        && deletion::covered(post, proof)?
                    {
                        used = true;
                        break;
                    }
                }
                ensure!(used);
                self.accept_delete(g, proof)?;
            }
            let mut changed = false;
            for (index, post) in batch.posts.iter().enumerate() {
                if self.append_post(
                    g,
                    post,
                    batch.thumbnails.get(&index),
                    batch.annotations.get(&index),
                    batch.reaction_sets.get(&index),
                )? {
                    changed = true;
                    if matches!(post.data.kind, Kind::Message | Kind::Forward { .. }) {
                        authors.insert(post.data.grant);
                    }
                }
            }
            if changed {
                self.attest_late(g, &batch.posts)?;
                schedule(&tx, g, self.account.id)?;
            }
        }
        tx.commit()?;
        if !authors.is_empty() {
            self.wake_bots();
        }
        Ok((authors, false))
    }
}
impl Hello {
    pub(crate) fn joins(&self) -> bool {
        self.signal
            .as_ref()
            .is_some_and(|s| matches!(s.data.action, Action::Respond { accept: true, .. }))
    }

    pub(crate) fn is_signal(&self) -> bool {
        self.signal.is_some()
    }
}
impl Store {
    pub(crate) fn reset_group_jobs(&self) -> Result<()> {
        self.db.execute("DELETE FROM group_bot_edit_peers", [])?;
        self.db
            .execute("UPDATE group_work SET due=0,failures=0", [])?;
        Ok(())
    }
}
