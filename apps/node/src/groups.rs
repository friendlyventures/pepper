//! Signed group streams. Each account owns its own SQLite archive. All mutation
//! and replication work is committed together; network calls occur outside SQLite.
use super::{
    Denied, Mention, MessageRef, Store, digest, images, now, push, valid_body,
    valid_display_name as valid_name,
};
use crate::protocol::group_v2::{CARD_IMAGE, MENTIONS, POST, REACTION_SET, ROSTER, SIGNAL};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::{EndpointId, SecretKey, Signature};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

#[path = "group_bot_addition.rs"]
pub(super) mod addition;
#[path = "group_bot_edits.rs"]
mod bot_edits;
#[path = "group_bot_invitations.rs"]
mod bot_invitations;
#[path = "group_bots.rs"]
mod bot_seats;
#[path = "group_creation.rs"]
pub(super) mod creation;
#[path = "group_posting.rs"]
mod posting;
#[path = "group_bot_ui.rs"]
mod ui;
pub(crate) use bot_seats::{bot_allowed, reply_bot};
#[path = "group_changes.rs"]
pub(crate) mod changes;
use changes::{Change, Kind};
#[path = "group_media.rs"]
mod attachments;
#[path = "group_deletion.rs"]
mod deletion;
pub(super) use attachments::migrate_media;
#[path = "group_avatar.rs"]
mod avatar;
#[path = "group_replication.rs"]
mod replication;
#[cfg(test)]
#[path = "group_tests.rs"]
mod tests;
pub(crate) use replication::{Hello, Job, Summary};

pub(super) const SCHEMA: &str = include_str!("groups.sql");
const INVITATION_LIFETIME_MS: i64 = 7 * 86_400_000;

// A group post is immutable and its digest chains all later posts. Sign
// the optional image separately against the exact post so older members
// can still accept, store and forward the same text card.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CardImage {
    post: Hash,
    image: super::link_previews::Thumbnail,
}
// An optional signature over the complete post lets a legacy group
// member keep the exact same chain tip without understanding mentions.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PostMentions {
    post: Hash,
    spans: Vec<Mention>,
}

// The scalar reaction remains in the signed chain. This optional annotation
// is bound to that exact post and must be signed by the same participant.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReactionSet {
    post: Hash,
    all: Vec<String>,
}

const PAGE_SIZE: usize = 50;
const MAX_REVISIONS: i64 = 128;
pub(crate) const MAX_RESPONSE: usize = images::MAX_MEDIA_REPLY;
type Hash = [u8; 32];

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Signed<T> {
    data: T,
    signature: Signature,
}
impl<T: Serialize> Signed<T> {
    fn new(key: &SecretKey, domain: &[u8], data: T) -> Result<Self> {
        let signature = key.sign(&[domain, &serde_json::to_vec(&data)?].concat());
        Ok(Self { data, signature })
    }
    fn verify(&self, signer: EndpointId, domain: &[u8]) -> Result<()> {
        signer.verify(
            &[domain, &serde_json::to_vec(&self.data)?].concat(),
            &self.signature,
        )?;
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Member {
    id: EndpointId,
    name: String,
    grant: Uuid,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Roster {
    group: String,
    revision: i64,
    previous: Hash,
    title: Option<String>,
    members: Vec<Member>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    bots: Vec<bot_seats::Seat>,
    removed: Option<(Uuid, i64)>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Signal {
    group: String,
    actor: EndpointId,
    grant: Uuid,
    action: Action,
}
#[derive(Clone, Serialize, Deserialize)]
enum Action {
    Invite {
        to: EndpointId,
        title: Option<String>,
        expires: i64,
    },
    Respond {
        accept: bool,
        name: String,
    },
    Cancel {
        to: EndpointId,
    },
    Leave {
        cutoff: i64,
    },
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Photo {
    dimensions: images::Dimensions,
    jpeg: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Post {
    revision: i64,
    roster: Hash,
    grant: Uuid,
    author: EndpointId,
    operation: Uuid,
    sequence: i64,
    previous: Hash,
    clock: i64,
    created: i64,
    id: Uuid,
    body: String,
    photo: Option<Photo>,
    reply: Option<MessageRef>,
    kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bot_access: Option<String>,
}
#[derive(Default, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Tip {
    sequence: i64,
    digest: Hash,
}

fn tip(db: &Connection, g: &str, grant: Uuid) -> Result<Tip> {
    Ok(db.query_row(
        "SELECT seq,digest FROM group_posts WHERE group_id=? AND grant=? ORDER BY seq DESC LIMIT 1",
        params![g,grant.to_string()],
        |r| Ok(Tip {sequence:r.get(0)?,digest:r.get(1)?}),
    ).optional()?.unwrap_or_default())
}
fn key_creator(g: &str) -> Result<EndpointId> {
    let (id, nonce) = g
        .strip_prefix("group:")
        .and_then(|s| s.split_once(':'))
        .ok_or(Denied::Invalid)?;
    let id: EndpointId = id.parse().map_err(|_| Denied::Invalid)?;
    let uuid: Uuid = nonce.parse().map_err(|_| Denied::Invalid)?;
    ensure!(format!("group:{id}:{uuid}") == g, Denied::Invalid);
    Ok(id)
}
fn roster(db: &Connection, g: &str, rev: i64) -> Result<Signed<Roster>> {
    let wire: Vec<u8> = db.query_row(
        "SELECT wire FROM group_rosters WHERE group_id=? AND revision=?",
        params![g, rev],
        |r| r.get(0),
    )?;
    Ok(serde_json::from_slice(&wire)?)
}
pub(crate) fn member(db: &Connection, g: &str, id: EndpointId) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM group_members WHERE group_id=? AND id=? AND pending=0)",
        params![g, id.to_string()],
        |r| r.get(0),
    )?)
}
fn capacity(db: &Connection) -> Result<()> {
    ensure!(
        db.query_row(
            "SELECT count(*) FROM group_chats WHERE state!='left'",
            [],
            |r| r.get::<_, i64>(0)
        )? < 128,
        Denied::Capacity
    );
    Ok(())
}
fn schedule(db: &Connection, g: &str, me: EndpointId) -> Result<()> {
    db.execute(
        "INSERT INTO group_work(group_id,peer)
         SELECT group_id,id FROM group_members WHERE group_id=? AND id!=? AND pending=0
         ON CONFLICT(group_id,peer) WHERE signal IS NULL
         DO UPDATE SET due=0,failures=0,generation=generation+1",
        params![g, me.to_string()],
    )?;
    Ok(())
}
fn queue(db: &Connection, to: EndpointId, s: &Signed<Signal>) -> Result<()> {
    db.execute(
        "INSERT INTO group_work(group_id,peer,signal) VALUES(?,?,?)",
        params![s.data.group, to.to_string(), serde_json::to_vec(s)?],
    )?;
    Ok(())
}
fn revoke(db: &Connection, g: &str, grant: Uuid, cutoff: i64) -> Result<()> {
    ensure!(cutoff >= 0);
    db.execute(
        "INSERT INTO group_revoked VALUES(?,?,?)
         ON CONFLICT DO UPDATE SET cutoff=min(cutoff,excluded.cutoff)",
        params![g, grant.to_string(), cutoff],
    )?;
    // The sender's old subscription cannot survive their departure, even
    // when they return with the same identity before an offline bot wakes.
    db.execute(
        "DELETE FROM bot_events WHERE event IN (
         SELECT event FROM group_bot_triggers WHERE group_id=? AND sender_grant=?)",
        params![g, grant.to_string()],
    )?;
    Ok(())
}
fn exit_chat(db: &Connection, g: &str) -> Result<()> {
    db.execute("UPDATE group_chats SET state='left' WHERE id=?", [g])?;
    super::drafts::clear(db, g)?;
    db.execute(
        "INSERT OR REPLACE INTO chat_pins(peer,position) VALUES(?,NULL)",
        [g],
    )?;
    db.execute("DELETE FROM group_avatars WHERE group_id=?", [g])?;
    db.execute("DELETE FROM group_work WHERE group_id=?", [g])?;
    db.execute("DELETE FROM group_members WHERE group_id=?", [g])?;
    super::activity::human_profiles::prune(db)?;
    let removed = db.execute("DELETE FROM reaction_alerts WHERE peer=?", [g])?;
    if db.execute(
        "UPDATE group_messages SET unread=0 WHERE group_id=? AND unread=1",
        [g],
    )? > 0
        || removed > 0
    {
        push::queue_refresh(db, now())?;
    }
    Ok(())
}

impl Store {
    pub(crate) fn joined(&self, g: &str) -> Result<()> {
        ensure!(
            !self.is_deleted()?
                && self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_chats WHERE id=? AND state='joined')",
                    [g],
                    |r| r.get::<_, bool>(0)
                )?,
            Denied::Invalid
        );
        Ok(())
    }
    pub(crate) fn owner(&self, g: &str) -> Result<()> {
        self.joined(g)?;
        ensure!(key_creator(g)? == self.account.id, Denied::Invalid);
        Ok(())
    }
    fn signal(&self, g: &str, grant: Uuid, action: Action) -> Result<Signed<Signal>> {
        Signed::new(
            &self.key,
            SIGNAL,
            Signal {
                group: g.into(),
                actor: self.account.id,
                grant,
                action,
            },
        )
    }
    #[cfg(test)]
    pub fn create_group(&mut self, title: Option<&str>, contacts: &[EndpointId]) -> Result<String> {
        self.create_group_with_photo(title, contacts, None)
    }

    pub(super) fn create_group_with_photo(
        &mut self,
        title: Option<&str>,
        contacts: &[EndpointId],
        photo: Option<String>,
    ) -> Result<String> {
        ensure!(!self.is_deleted()?, Denied::Invalid);
        let tx = self.db.unchecked_transaction()?;
        let g = self.insert_group(title, contacts, photo)?;
        tx.commit()?;
        Ok(g)
    }

    // Caller commits the new group and any idempotency receipt atomically.
    fn insert_group(
        &self,
        title: Option<&str>,
        contacts: &[EndpointId],
        photo: Option<String>,
    ) -> Result<String> {
        let tx = &self.db;
        capacity(tx)?;
        let title = title.map(str::trim);
        ensure!(title.map_or(!contacts.is_empty(), valid_name), Denied::Name);
        let me = self.account.id;
        let g = format!("group:{me}:{}", Uuid::new_v4());
        let grant = Uuid::new_v4();
        tx.execute(
            "INSERT INTO group_chats(id,creator,title,state,grant,created) VALUES(?,?,?,'joined',?,?)",
            params![g, me.to_string(), title, grant.to_string(), now()],
        )?;
        self.revise(
            &g,
            vec![Member {
                id: me,
                name: self.account.name.clone(),
                grant,
            }],
            None,
        )?;
        self.invite(&g, contacts)?;
        if photo.is_some() {
            self.write_group_photo(&g, photo)?;
        }
        Ok(g)
    }
    pub(crate) fn group_has_large_video(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_large_video_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn group_has_paired_media(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_paired_media_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn group_has_extended_media(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_extended_media_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn group_has_png_photos(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_png_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(super) fn group_has_caption_reactions(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_caption_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(super) fn group_has_forwards(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_forward_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub(super) fn group_has_attachments(&self, group: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_attachment_history WHERE group_id=?)",
            [group],
            |r| r.get(0),
        )?)
    }

    pub fn add_group(&mut self, g: &str, contacts: &[EndpointId]) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.owner(g)?;
        ensure!(!contacts.is_empty(), Denied::Invalid);
        self.invite(g, contacts)?;
        tx.commit()?;
        Ok(())
    }
    fn invite(&self, g: &str, contacts: &[EndpointId]) -> Result<()> {
        self.invite_until(g, contacts, now() + INVITATION_LIFETIME_MS)
    }
    fn invite_until(&self, g: &str, contacts: &[EndpointId], expires: i64) -> Result<()> {
        let count: usize = self.db.query_row(
            "SELECT count(*)+(SELECT count(*) FROM group_bots WHERE group_id=?1 AND active) FROM group_members WHERE group_id=?1",
            [g],
            |r| crate::sql_numbers::get_unsigned(r, 0),
        )?;
        ensure!(count + contacts.len() <= 10, Denied::Capacity);
        // Each pending seat needs an admission AND a later revocation. Reserve
        // revocation space even at the last available protocol revision.
        let reserve: i64 = self.db.query_row(
            "SELECT revision+(SELECT count(*) FROM group_bots WHERE group_id=?1 AND active)+(SELECT sum(1+pending)-1 FROM group_members WHERE group_id=?1)
             FROM group_chats WHERE id=?1",
            [g],
            |r| r.get(0),
        )?;
        ensure!(
            reserve + 2 * contacts.len() as i64 <= MAX_REVISIONS,
            Denied::Capacity
        );
        let title: Option<String> =
            self.db
                .query_row("SELECT title FROM group_chats WHERE id=?", [g], |r| {
                    r.get(0)
                })?;
        for &to in contacts {
            ensure!(
                !self.is_bot(to)? && self.trusted(to)? && !self.retired(to)?,
                Denied::Unknown
            );
            let grant = Uuid::new_v4();
            ensure!(expires > now(), Denied::Invalid);
            let added=self.db.execute(
                "INSERT OR IGNORE INTO group_members SELECT ?,id,name,1,10,?,? FROM peers WHERE id=?",
                params![g,grant.to_string(),expires,to.to_string()],
            )?;
            ensure!(added == 1, Denied::Invalid);
            queue(
                &self.db,
                to,
                &self.signal(
                    g,
                    grant,
                    Action::Invite {
                        to,
                        title: title.clone(),
                        expires,
                    },
                )?,
            )?;
        }
        Ok(())
    }
    pub fn respond_group(&mut self, g: &str, accept: bool) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let creator = key_creator(g)?;
        ensure!(self.trusted(creator)?, Denied::Unknown);
        let grant: String = tx
            .query_row(
                "SELECT c.grant FROM group_chats c JOIN group_members m ON m.group_id=c.id
                 WHERE c.id=? AND c.state='invited' AND m.expires>?",
                params![g, now()],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Denied::Invalid)?;
        let grant: Uuid = grant.parse()?;
        tx.execute(
            "UPDATE group_chats SET state=? WHERE id=?",
            params![if accept { "joining" } else { "left" }, g],
        )?;
        if !accept {
            tx.execute(
                "INSERT OR IGNORE INTO group_cancelled VALUES(?,?)",
                params![g, grant.to_string()],
            )?;
        }
        queue(
            &tx,
            creator,
            &self.signal(
                g,
                grant,
                Action::Respond {
                    accept,
                    name: self.account.name.clone(),
                },
            )?,
        )?;
        tx.commit()?;
        Ok(())
    }
    fn revise(&self, g: &str, members: Vec<Member>, removed: Option<(Uuid, i64)>) -> Result<()> {
        let bots = if removed.is_none() && members.len() == 1 {
            vec![]
        } else {
            self.current(g)?.bots
        };
        self.revise_seats(g, members, bots, removed)
    }
    fn revise_seats(
        &self,
        g: &str,
        members: Vec<Member>,
        bots: Vec<bot_seats::Seat>,
        removed: Option<(Uuid, i64)>,
    ) -> Result<()> {
        let (rev, previous, title) = self.db.query_row(
            "SELECT revision,head,title FROM group_chats WHERE id=?",
            [g],
            |r| Ok((r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let signed = Signed::new(
            &self.key,
            ROSTER,
            Roster {
                group: g.to_string(),
                revision: rev + 1,
                previous,
                title,
                members,
                bots,
                removed,
            },
        )?;
        self.install(g, &[signed])
    }
    fn current(&self, g: &str) -> Result<Roster> {
        let rev = self
            .db
            .query_row("SELECT revision FROM group_chats WHERE id=?", [g], |r| {
                r.get(0)
            })?;
        Ok(roster(&self.db, g, rev)?.data)
    }

    // Read-only authorization for a local three-way call. The signed
    // membership and the current, non-revoked local grants must agree.
    pub(super) fn voice_roster(&self, g: &str) -> Result<([EndpointId; 3], Hash)> {
        let creator = key_creator(g)?;
        let (grant, rev, head): (String, i64, Hash) = self.db.query_row(
            "SELECT grant,revision,head FROM group_chats c WHERE id=?1 AND state='joined'
             AND creator=?2 AND (SELECT count(*) FROM group_members WHERE group_id=?1)=3
             AND NOT EXISTS(SELECT 1 FROM group_bots WHERE group_id=?1 AND active)",
            params![g, creator.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let signed = roster(&self.db, g, rev)?;
        signed.verify(creator, ROSTER)?;
        let r = &signed.data;
        ensure!(
            r.group == g
                && r.revision == rev
                && digest(&serde_json::to_vec(&signed)?) == head
                && r.bots.is_empty()
                && r.members.len() == 3
                && r.members[0].id == creator
                && r.members
                    .iter()
                    .any(|m| m.id == self.account.id && m.grant.to_string() == grant)
                && !self.is_deleted()?,
            Denied::CallUnavailable
        );
        for m in &r.members {
            ensure!(!self.is_bot(m.id)? && !self.retired(m.id)? && !super::repair::blocked(&self.db,m.id)?
                && !revoked(&self.db,g,m.grant)? && self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_members WHERE group_id=? AND id=? AND grant=? AND NOT pending)",
                params![g,m.id.to_string(),m.grant.to_string()],|r|r.get::<_,bool>(0))?, Denied::CallUnavailable);
        }
        Ok((std::array::from_fn(|i| r.members[i].id), head))
    }

    // Verify every intervening creator signature before changing the local projection.
    fn install(&self, g: &str, chain: &[Signed<Roster>]) -> Result<()> {
        let db = &self.db;
        let me = self.account.id;
        let creator = key_creator(g)?;
        let (state, grant, mut rev, mut hash) = db.query_row(
            "SELECT state,grant,revision,head FROM group_chats WHERE id=?",
            [g],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Hash>(3)?,
                ))
            },
        )?;
        ensure!(state == "joined" || state == "joining");
        let grant = grant.parse::<Uuid>()?;
        let (mut prior, mut prior_bots) = if rev == 0 {
            (vec![], vec![])
        } else {
            let current = roster(db, g, rev)?.data;
            (current.members, current.bots)
        };
        for signed in chain {
            let r = &signed.data;
            ensure!(
                r.group == g
                    && r.previous == hash
                    && r.revision == rev + 1
                    && r.revision <= MAX_REVISIONS
            );
            signed.verify(creator, ROSTER)?;
            ensure!(
                r.members.first().is_some_and(|m| m.id == creator)
                    && r.members.len() + r.bots.len() <= 10
                    && r.members
                        .iter()
                        .all(|m| !r.bots.iter().any(|b| b.id == m.id || b.grant == m.grant))
                    && r.members.iter().all(|m| valid_name(&m.name))
            );
            ensure!(r.title.as_deref().is_none_or(valid_name));
            ensure!(
                r.members.iter().map(|m| m.id).collect::<HashSet<_>>().len() == r.members.len()
            );
            ensure!(
                r.members
                    .iter()
                    .map(|m| m.grant)
                    .collect::<HashSet<_>>()
                    .len()
                    == r.members.len()
            );
            if r.bots != prior_bots {
                ensure!(prior == r.members && r.removed.is_none());
                bot_seats::install(db, r, &prior_bots)?;
                prior_bots = r.bots.clone();
            } else if let Some((removed, cutoff)) = r.removed {
                ensure!(prior.len() == r.members.len() + 1 && prior[0].grant != removed);
                prior.retain(|m| m.grant != removed);
                ensure!(prior == r.members);
                revoke(db, g, removed, cutoff)?;
            } else {
                ensure!(r.members.len() == prior.len() + 1 && r.members.starts_with(&prior));
                let added = r.members.last().unwrap();
                ensure!(!revoked(db, g, added.grant)?);
            }
            let wire = serde_json::to_vec(signed)?;
            rev = r.revision;
            hash = digest(&wire);
            db.execute(
                "INSERT INTO group_rosters VALUES(?,?,?,?)",
                params![g, rev, hash, wire],
            )?;
            prior = r.members.clone();
        }
        let last = &chain.last().ok_or(Denied::Invalid)?.data;
        let active = prior.iter().any(|m| m.id == me && m.grant == grant);
        ensure!(active || state == "joined");
        db.execute(
            "UPDATE group_chats SET revision=?,head=?,state='joined',
             title=CASE WHEN rename_clock=0 THEN ? ELSE title END WHERE id=?",
            params![rev, hash, last.title, g],
        )?;
        if !active {
            return exit_chat(db, g);
        }
        if state == "joining" {
            // Devices may have discarded the previous membership's local transcript.
            let max: i64 = db.query_row("SELECT cursor FROM group_high", [], |r| r.get(0))?;
            db.execute(
                "WITH ranked AS MATERIALIZED (
                 SELECT id,row_number() OVER(ORDER BY cursor) AS n FROM group_messages WHERE group_id=?2)
                 UPDATE group_messages SET cursor=?1+ranked.n,unread=0 FROM ranked
                 WHERE ranked.id=group_messages.id",
                params![max,g],
            )?;
        }
        db.execute(
            "DELETE FROM group_members WHERE group_id=? AND pending=0",
            [g],
        )?;
        for (i, m) in prior.iter().enumerate() {
            if !revoked(db, g, m.grant)? {
                db.execute(
                    "INSERT INTO group_members VALUES(?,?,?,0,?,?,NULL)",
                    params![
                        g,
                        m.id.to_string(),
                        m.name,
                        crate::sql_numbers::SqlUnsigned(i),
                        m.grant.to_string()
                    ],
                )?;
            }
        }
        db.execute(
            "DELETE FROM group_work WHERE group_id=?1 AND signal IS NULL
             AND peer NOT IN(SELECT id FROM group_members WHERE group_id=?1 AND pending=0)",
            [g],
        )?;
        super::activity::human_profiles::prune(db)?;
        schedule(db, g, me)
    }
    pub fn remove_group(&mut self, g: &str, id: EndpointId) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.owner(g)?;
        ensure!(id != self.account.id, Denied::Invalid);
        if self.remove_bot_seat(g, id)? {
            tx.commit()?;
            return Ok(());
        }
        let (grant, pending) = tx
            .query_row(
                "SELECT grant,pending FROM group_members WHERE group_id=? AND id=?",
                params![g, id.to_string()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?
            .ok_or(Denied::Invalid)?;
        let grant: Uuid = grant.parse()?;
        if pending {
            tx.execute(
                "DELETE FROM group_members WHERE group_id=? AND id=?",
                params![g, id.to_string()],
            )?;
        } else {
            self.remove_grant(g, grant, tip(&tx, g, grant)?.sequence)?;
        }
        // Keep undelivered cancellations for earlier grants. Otherwise a delayed
        // original invitation could block a later re-invite of the same account.
        tx.execute(
            "DELETE FROM group_work WHERE group_id=? AND peer=?
             AND (signal IS NULL OR json_extract(CAST(signal AS TEXT),'$.data.grant')=?)",
            params![g, id.to_string(), grant.to_string()],
        )?;
        queue(&tx, id, &self.signal(g, grant, Action::Cancel { to: id })?)?;
        tx.commit()?;
        Ok(())
    }
    fn remove_grant(&self, g: &str, grant: Uuid, cutoff: i64) -> Result<()> {
        let mut members = self.current(g)?.members;
        members.retain(|m| m.grant != grant);
        self.revise(g, members, Some((grant, cutoff)))
    }
    pub fn leave_group(&mut self, g: &str) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.joined(g)?;
        ensure!(key_creator(g)? != self.account.id, Denied::Invalid);
        let members = self.current(g)?.members;
        let grant = members
            .iter()
            .find(|m| m.id == self.account.id)
            .ok_or(Denied::Invalid)?
            .grant;
        let cutoff = tip(&tx, g, grant)?.sequence;
        let sig = self.signal(g, grant, Action::Leave { cutoff })?;
        revoke(&tx, g, grant, cutoff)?;
        exit_chat(&tx, g)?;
        for m in members {
            if m.id != self.account.id {
                queue(&tx, m.id, &sig)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn control(&self, peer: EndpointId, s: &Signed<Signal>) -> Result<()> {
        let Signal {
            group: g,
            actor,
            grant,
            action,
        } = &s.data;
        let creator = key_creator(g)?;
        let db = &self.db;
        let me = self.account.id;
        ensure!(!self.is_deleted()? && peer != me);
        s.verify(*actor, SIGNAL)?;
        match action {
            Action::Invite { to, title, expires } => {
                ensure!(*to == me && peer == creator && *actor == creator && self.trusted(peer)?);
                ensure!(title.as_deref().is_none_or(valid_name));
                if *expires <= now()
                    || db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM group_cancelled WHERE group_id=? AND grant=?)",
                        params![g, grant.to_string()],
                        |r| r.get::<_, bool>(0),
                    )?
                {
                    return Ok(());
                }
                let existing = db
                    .query_row("SELECT state,grant FROM group_chats WHERE id=?", [g], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .optional()?;
                if let Some((state, current)) = existing {
                    if current == grant.to_string() {
                        return Ok(());
                    }
                    ensure!(state == "left");
                }
                capacity(db)?;
                db.execute(
                    "INSERT INTO group_chats(id,creator,title,state,grant) VALUES(?,?,?,'invited',?)
                     ON CONFLICT(id) DO UPDATE SET state='invited',title=excluded.title,grant=excluded.grant",
                    params![g,creator.to_string(),title,grant.to_string()],
                )?;
                db.execute("DELETE FROM group_members WHERE group_id=?", [g])?;
                db.execute(
                    "INSERT INTO group_members SELECT ?,id,name,0,0,?,? FROM peers WHERE id=?",
                    params![g, grant.to_string(), expires, peer.to_string()],
                )?;
                push::request(db, g, now())?;
            }
            Action::Respond { accept, name } => {
                ensure!(creator == me && peer == *actor && valid_name(name));
                let removed=db.execute(
                    "DELETE FROM group_members WHERE group_id=? AND id=? AND grant=? AND pending=1 AND expires>?",
                    params![g,peer.to_string(),grant.to_string(),now()],
                )?;
                if removed == 1 && *accept {
                    self.owner(g)?;
                    ensure!(!self.is_bot(peer)? && self.trusted(peer)?);
                    let mut members = self.current(g)?.members;
                    members.push(Member {
                        id: peer,
                        name: name.clone(),
                        grant: *grant,
                    });
                    self.revise(g, members, None)?;
                }
            }
            Action::Cancel { to } => {
                ensure!(*to == me && peer == creator && *actor == creator);
                if self.trusted(peer)? {
                    db.execute(
                        "INSERT OR IGNORE INTO group_cancelled VALUES(?,?)",
                        params![g, grant.to_string()],
                    )?;
                }
                let current = db
                    .query_row("SELECT grant FROM group_chats WHERE id=?", [g], |r| {
                        r.get::<_, String>(0)
                    })
                    .optional()?;
                if current == Some(grant.to_string()) {
                    exit_chat(db, g)?;
                }
            }
            Action::Leave { cutoff } => {
                ensure!(*actor != creator && *actor != me);
                if !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_members WHERE group_id=? AND id=? AND grant=? AND pending=0)",
                    params![g,actor.to_string(),grant.to_string()],|r|r.get::<_,bool>(0),
                )?{return Ok(());}
                self.joined(g)?;
                ensure!(peer == *actor || member(db, g, peer)?);
                if me == creator {
                    self.remove_grant(g, *grant, *cutoff)?;
                } else {
                    revoke(db, g, *grant, *cutoff)?;
                    db.execute(
                        "DELETE FROM group_members WHERE group_id=? AND id=?",
                        params![g, actor.to_string()],
                    )?;
                    db.execute(
                        "DELETE FROM group_work WHERE group_id=? AND peer=? AND signal IS NULL",
                        params![g, actor.to_string()],
                    )?;
                    super::activity::human_profiles::prune(db)?;
                    for m in self.current(g)?.members {
                        if ![peer, me, *actor].contains(&m.id) && member(db, g, m.id)? {
                            queue(db, m.id, s)?;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn send_group(
        &mut self,
        g: &str,
        operation: Uuid,
        body: &str,
        reply: Option<MessageRef>,
        upload: Option<images::Upload>,
    ) -> Result<()> {
        ensure!(valid_body(body, upload.is_some()), Denied::Body);
        self.submit_post(g, operation, body, reply, upload, Kind::Message)
    }
    pub fn rename_group(&mut self, g: &str, title: &str) -> Result<()> {
        ensure!(valid_name(title.trim()), Denied::Name);
        self.submit_post(g, Uuid::new_v4(), title.trim(), None, None, Kind::Rename)
    }
    fn submit_post(
        &self,
        g: &str,
        operation: Uuid,
        body: &str,
        reply: Option<MessageRef>,
        upload: Option<images::Upload>,
        kind: Kind,
    ) -> Result<()> {
        self.submit_content(
            g,
            operation,
            super::Outgoing {
                voice_transcript_revision: None,
                body: body.to_owned(),
                reply_to: reply,
                image: upload,
                mentions: vec![],
            },
            kind,
        )
    }

    pub(super) fn submit_content(
        &self,
        g: &str,
        operation: Uuid,
        content: super::Outgoing,
        kind: Kind,
    ) -> Result<()> {
        let tx = rusqlite::Transaction::new_unchecked(
            &self.db,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        self.insert_post(&tx, g, operation, content, kind)?;
        tx.commit()?;
        self.wake_bots();
        Ok(())
    }

    pub(super) fn insert_post(
        &self,
        tx: &rusqlite::Transaction<'_>,
        g: &str,
        operation: Uuid,
        content: super::Outgoing,
        kind: Kind,
    ) -> Result<()> {
        let super::Outgoing {
            voice_transcript_revision,
            body,
            reply_to: reply,
            image: upload,
            mentions,
        } = content;
        self.joined(g)?;
        let author = self.account.id;
        let prior: Option<Vec<u8>> = tx
            .query_row(
                "SELECT wire FROM group_posts WHERE group_id=? AND author=? AND operation=?",
                params![g, author.to_string(), operation.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        // A mode change blocks only new local submissions. Existing operations
        // still compare against their receipts, and already signed peer history
        // (including messages from older homes) remains replayable.
        if prior.is_none() && matches!(kind, Kind::Message | Kind::Forward { .. }) {
            ensure!(!self.ui_app_only(g)?, Denied::BotAppOnly);
        }
        let photo = upload
            .map(|image| image.decode_for_send(tx, g, author, operation, prior.is_some()))
            .transpose()?
            .map(|(dimensions, jpeg)| Photo {
                dimensions,
                jpeg: STANDARD.encode(jpeg),
            });
        if let Some(wire) = prior {
            let saved = attachments::restore(tx, g, &wire)?.data;
            if let Some(target) = saved.target() {
                ensure!(deletion::proofs(tx, g, target)?.is_none(), Denied::Conflict);
            }
            let previous = post_mentions(tx, g, &author.to_string(), &operation.to_string())?;
            ensure!(
                previous == mentions
                    && saved.body == body
                    && saved.photo == photo
                    && saved.reply == reply
                    && saved.kind == kind,
                Denied::Conflict
            );
            return Ok(());
        }
        if let Some(target) = reply {
            ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM group_messages WHERE group_id=? AND sender=? AND id=?)",params![g,target.sender.to_string(),target.id.to_string()],|r|r.get::<_,bool>(0))?,Denied::Invalid);
        }
        let voice = kind == Kind::Message
            && matches!(
                photo.as_ref().map(|p| &p.dimensions),
                Some(images::Dimensions::Attachment(
                    images::Attachment::Voice { .. }
                ))
            );
        self.author_post(g, operation, (body, mentions), reply, photo, kind)?;
        // Enrol only a new local submission, never signed history or a retry.
        if voice && voice_transcript_revision.is_some() {
            let id: String = tx.query_row(
                "SELECT id FROM group_messages WHERE group_id=? AND sender=? AND operation=?",
                params![g, author.to_string(), operation.to_string()],
                |r| r.get(0),
            )?;
            super::transcripts::enroll(tx, &author.to_string(), &id, g, voice_transcript_revision)?;
        }
        schedule(tx, g, author)?;
        Ok(())
    }
    // The caller owns the transaction and the replication wake-up.
    fn author_post(
        &self,
        g: &str,
        operation: Uuid,
        text: (String, Vec<Mention>),
        reply: Option<MessageRef>,
        photo: Option<Photo>,
        kind: Kind,
    ) -> Result<()> {
        self.author_with_reactions(g, operation, text, reply, photo, (kind, None))
    }

    fn author_with_reactions(
        &self,
        g: &str,
        operation: Uuid,
        text: (String, Vec<Mention>),
        reply: Option<MessageRef>,
        photo: Option<Photo>,
        (kind, emojis): (Kind, Option<Vec<String>>),
    ) -> Result<()> {
        let tx = &self.db;
        let author = self.account.id;
        let (revision, roster, grant, clock) = tx.query_row(
            "SELECT revision,head,grant,clock FROM group_chats WHERE id=?",
            [g],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )?;
        let grant: Uuid = grant.parse()?;
        let last = tip(tx, g, grant)?;
        let mut kind = kind;
        let thumbnail = match &mut kind {
            Kind::Change(Change::Card {
                preview: Some(card),
                ..
            }) => card.image.take(),
            _ => None,
        };
        let bot_target = match &kind {
            Kind::Change(Change::Reaction { target, .. }) => tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM group_bot_posts WHERE message=? AND bot=? AND NOT notice)",
                params![target.id.to_string(), target.sender.to_string()], |r| r.get::<_,bool>(0)
            )?,
            _ => false,
        };
        let bot_access =
            if bot_target || (kind == Kind::Message && (!text.1.is_empty() || reply.is_some())) {
                self.group_bot_revision(g, author)?
            } else {
                None
            };
        let post = Post {
            bot_access,
            revision,
            roster,
            grant,
            author,
            operation,
            sequence: last.sequence + 1,
            previous: last.digest,
            clock: clock + 1,
            created: now(),
            id: images::message_id(author, g, operation, photo.as_ref().map(|p| &p.dimensions)),
            body: text.0,
            photo,
            reply,
            kind,
        };
        // Keep ordinary chats interoperable until the first global
        // deletion already requires every member to understand redactions.
        let detachable = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_deletions WHERE group_id=? AND proof IS NOT NULL)",
            [g],
            |r| r.get::<_, bool>(0),
        )?;
        let signed = if detachable
            || matches!(
                post.kind,
                Kind::BotReply { .. } | Kind::BotNotice { .. } | Kind::BotPost { .. }
            ) {
            post.signed(&self.key)?
        } else {
            Signed::new(&self.key, POST, post)?
        };
        let thumbnail = thumbnail
            .map(|image| {
                Signed::new(
                    &self.key,
                    CARD_IMAGE,
                    CardImage {
                        post: digest(&serde_json::to_vec(&signed)?),
                        image,
                    },
                )
            })
            .transpose()?;
        let mentions = if text.1.is_empty() {
            None
        } else {
            Some(Signed::new(
                &self.key,
                MENTIONS,
                PostMentions {
                    post: digest(&serde_json::to_vec(&signed)?),
                    spans: text.1,
                },
            )?)
        };
        let reactions = emojis
            .map(|all| {
                Signed::new(
                    &self.key,
                    REACTION_SET,
                    ReactionSet {
                        post: digest(&serde_json::to_vec(&signed)?),
                        all,
                    },
                )
            })
            .transpose()?;
        self.append_post(
            g,
            &signed,
            thumbnail.as_ref(),
            mentions.as_ref(),
            reactions.as_ref(),
        )?;
        Ok(())
    }
    #[cfg(test)]
    pub fn group_image(&self, g: &str, target: MessageRef) -> Result<String> {
        self.device_image(Some(g), target, false)
    }

    pub(super) fn group_media_bytes(&self, g: &str, target: MessageRef) -> Result<Vec<u8>> {
        self.joined(g)?;
        self.db
            .query_row(
                "SELECT b.bytes FROM group_messages m JOIN group_posts p
               ON p.group_id=m.group_id AND p.author=m.sender AND p.operation=m.operation
             JOIN group_media r ON r.group_id=p.group_id AND r.grant=p.grant AND r.seq=p.seq
             JOIN media_content b ON b.hash=r.hash
             WHERE m.group_id=? AND m.sender=? AND m.id=? AND m.image IS NOT NULL",
                params![g, target.sender.to_string(), target.id.to_string()],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| Denied::NoImage.into())
    }
    fn post_roster(&self, g: &str, p: &Post) -> Result<(Roster, String)> {
        let db = &self.db;
        let grant = p.grant.to_string();
        let (roster_hash,view,local):(Hash,Vec<u8>,String)=db.query_row("SELECT r.digest,r.wire,c.grant FROM group_rosters r JOIN group_chats c ON c.id=r.group_id WHERE r.group_id=? AND r.revision=?",params![g,p.revision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        ensure!(p.roster == roster_hash);
        let view = serde_json::from_slice::<Signed<Roster>>(&view)?.data;
        ensure!(
            view.members
                .iter()
                .any(|m| m.grant == p.grant && m.id == p.author)
        );
        ensure!(!db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_revoked WHERE group_id=? AND grant=? AND cutoff<?)",
            params![g, grant, p.sequence],
            |r| r.get::<_, bool>(0)
        )?);
        Ok((view, local))
    }
    fn append_post(
        &self,
        g: &str,
        signed: &Signed<Post>,
        thumbnail: Option<&Signed<CardImage>>,
        mentions: Option<&Signed<PostMentions>>,
        reactions: Option<&Signed<ReactionSet>>,
    ) -> Result<bool> {
        let db = &self.db;
        let p = &signed.data;
        let grant = p.grant.to_string();
        let mut wire = serde_json::to_vec(signed)?;
        let (hash, stub) = signed.checked(&wire)?;
        if let Some(image) = thumbnail {
            ensure!(
                matches!(
                    p.kind,
                    Kind::Change(Change::Card {
                        preview: Some(_),
                        ..
                    })
                ) && image.data.post == digest(&wire),
                Denied::Invalid
            );
            image.verify(p.author, CARD_IMAGE)?;
            image.data.image.validate()?;
        }
        if let Some(set) = reactions {
            let Kind::Change(Change::Reaction { emoji, .. }) = &p.kind else {
                bail!(Denied::Invalid)
            };
            ensure!(set.data.post == digest(&wire), Denied::Invalid);
            super::reactions::validate(&set.data.all, emoji.as_deref())?;
            set.verify(p.author, REACTION_SET)?;
        }
        let last = tip(db, g, p.grant)?;
        if p.sequence <= last.sequence {
            ensure!(db.query_row("SELECT EXISTS(SELECT 1 FROM group_posts WHERE group_id=? AND grant=? AND seq=? AND digest=?)",params![g,grant,p.sequence,hash],|r|r.get::<_,bool>(0))?,Denied::Conflict);
            return Ok(false);
        }
        ensure!(p.previous == last.digest && p.sequence == last.sequence + 1);
        let (view, local) = self.post_roster(g, p)?;
        if let Some(m) = mentions {
            let body = match &p.kind {
                Kind::Message => &p.body,
                Kind::Change(Change::Edit { body, .. }) => body,
                _ => bail!(Denied::Invalid),
            };
            ensure!(
                !m.data.spans.is_empty() && m.data.post == digest(&wire),
                Denied::Invalid
            );
            super::mentions::validate(body, &m.data.spans, |id| {
                id != p.author
                    && (view.members.iter().any(|member| member.id == id)
                        || view.bots.iter().any(|b| b.id == id))
            })?;
            m.verify(p.author, MENTIONS)?;
        }
        let displayed = bot_seats::sender(p, &view)?;
        let (hidden, replacement) = self.filter_payload(g, signed, stub)?;
        let redacted = replacement.is_some();
        ensure!(
            (1..=9007199254740991).contains(&p.clock)
                && (1..=8640000000000000).contains(&p.created)
        );
        if let Kind::Change(changes::Change::Reaction {
            scope: super::reactions::Target::Caption,
            ..
        }) = &p.kind
        {
            db.execute("INSERT OR IGNORE INTO group_caption_history VALUES(?)", [g])?;
        }
        if matches!(p.kind, Kind::BotPost { .. }) {
            db.execute(
                "INSERT OR IGNORE INTO group_bot_post_history VALUES(?)",
                [g],
            )?;
        }
        if let Kind::Forward { from } = &p.kind {
            ensure!(valid_name(from) && p.reply.is_none());
            db.execute("INSERT OR IGNORE INTO group_forward_history VALUES(?)", [g])?;
        }
        if matches!(p.kind, Kind::Message | Kind::Forward { .. } | Kind::Rename) {
            ensure!(valid_body(&p.body, p.photo.is_some()));
        }
        let mut media = None;
        let mut sample = images::Thumbnail::default();
        let preview = !hidden && displayed != self.account.id && replacement.is_none();
        if let Some(photo) = &p.photo {
            photo.dimensions.require_writable()?;
            let bytes = photo
                .dimensions
                .decode_with_thumbnail(&photo.jpeg, preview.then_some(&mut sample))?;
            if photo.dimensions.is_large_video() {
                db.execute(
                    "INSERT OR IGNORE INTO group_large_video_history VALUES(?)",
                    [g],
                )?;
            }
            if photo.dimensions.is_paired() {
                db.execute(
                    "INSERT OR IGNORE INTO group_paired_media_history VALUES(?)",
                    [g],
                )?;
            }
            if photo.dimensions.is_extended() {
                db.execute(
                    "INSERT OR IGNORE INTO group_extended_media_history VALUES(?)",
                    [g],
                )?;
            }
            if matches!(&photo.dimensions, images::Dimensions::Visual(v) if v.is_still())
                && bytes.starts_with(images::PNG)
            {
                db.execute("INSERT OR IGNORE INTO group_png_history VALUES(?)", [g])?;
            }
            // A global delete can reach us before the post. Only its
            // signed stub survives in that case, with no reference to keep.
            if replacement.is_none() {
                if photo.dimensions.is_large_file() {
                    photo.dimensions.complete_with_thumbnail(
                        db,
                        &bytes,
                        preview.then_some(&mut sample),
                    )?;
                }
                wire = attachments::compact(signed, photo)?;
                media = Some(bytes);
            }
            if matches!(photo.dimensions, images::Dimensions::Attachment(_)) {
                db.execute(
                    "INSERT OR IGNORE INTO group_attachment_history VALUES(?)",
                    [g],
                )?;
            }
        }
        let sender = p.author.to_string();
        let id = p.id.to_string();
        db.execute(
            "INSERT INTO group_posts VALUES(?,?,?,?,?,?,?,?)",
            params![
                g,
                grant,
                p.sequence,
                sender,
                p.operation.to_string(),
                hash,
                replacement.unwrap_or(wire),
                p.clock
            ],
        )?;
        if let Some(set) = reactions
            && !redacted
            && (!hidden
                || deletion::proofs(db, g, p.target().ok_or(Denied::Invalid)?)?
                    .is_none_or(|proofs| proofs.is_empty()))
        {
            db.execute(
                "INSERT INTO group_reaction_sets VALUES(?,?,?,?)",
                params![
                    g,
                    sender,
                    p.operation.to_string(),
                    serde_json::to_string(set)?
                ],
            )?;
        }
        if let Some(m) = mentions
            && !redacted
        {
            db.execute(
                "INSERT INTO group_mentions VALUES(?,?,?,?)",
                params![
                    g,
                    sender,
                    p.operation.to_string(),
                    serde_json::to_string(m)?
                ],
            )?;
        }
        if let Some(bytes) = media {
            attachments::retain(db, g, p, &bytes)?;
        }
        db.execute(
            "UPDATE group_chats SET clock=max(clock,?) WHERE id=?",
            params![p.clock, g],
        )?;
        if let Some(target) = p.target() {
            db.execute(
                "INSERT INTO group_payloads VALUES(?,?,?,?,?)",
                params![
                    g,
                    grant,
                    p.sequence,
                    target.sender.to_string(),
                    target.id.to_string()
                ],
            )?;
        }
        if hidden {
            return Ok(true);
        }
        // A new grant can replay posts made before this membership.
        let live = displayed != self.account.id
            && view
                .members
                .iter()
                .any(|m| m.id == self.account.id && m.grant.to_string() == local);
        if let Kind::Delete { .. } = &p.kind {
            self.accept_delete(g, signed)?;
        } else if let Kind::Change(change) = &p.kind {
            change.apply(
                self,
                g,
                p,
                live.then_some(self.account.id),
                thumbnail,
                reactions,
            )?;
        } else if p.kind == Kind::Rename {
            ensure!(valid_name(&p.body) && p.photo.is_none() && p.reply.is_none());
            db.execute("UPDATE group_chats SET title=?,rename_clock=?,rename_author=? WHERE id=? AND (rename_clock,rename_author)<(?,?)",params![p.body,p.clock,sender,g,p.clock,sender])?;
        } else {
            let unread = live;
            let sender = displayed.to_string();
            ensure!(!db.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE sender=? AND id=?)",
                params![sender, id],
                |r| r.get::<_, bool>(0)
            )?);
            let origin = match &p.kind {
                Kind::Forward { from } => Some(from),
                _ => None,
            };
            db.execute("INSERT INTO group_messages(cursor,group_id,sender,id,operation,created,body,reply,image,unread,forwarded_from)
                       SELECT cursor+1,?,?,?,?,?,?,?,?,?,? FROM group_high",
                       params![g,sender,id,p.operation.to_string(),p.created,p.body,
                               p.reply.map(|v|serde_json::to_string(&v)).transpose()?,
                               p.photo.as_ref().map(|v|serde_json::to_string(&v.dimensions)).transpose()?,unread,origin])?;
            self.route_bot_message(g, p, &view, mentions)?;
            super::group_activity::record(
                db,
                g,
                p.id,
                displayed,
                self.account.id,
                view.members.iter().map(|m| (m.id, m.grant)),
            )?;
            if unread {
                let preview = push::Preview::new(
                    &p.body,
                    p.photo.as_ref().map(|p| &p.dimensions),
                    Some(&sample),
                );
                push::queue_group(db, self.account.id, g, &sender, &id, preview)?;
            }
        }
        Ok(true)
    }
}
fn post_mentions(db: &Connection, g: &str, sender: &str, operation: &str) -> Result<Vec<Mention>> {
    let row = db
        .prepare_cached(
            "SELECT signed FROM group_mentions WHERE group_id=? AND author=? AND operation=?",
        )?
        .query_row(params![g, sender, operation], |r| r.get::<_, String>(0))
        .optional()?;
    match row {
        Some(json) => Ok(serde_json::from_str::<Signed<PostMentions>>(&json)?
            .data
            .spans),
        None => Ok(vec![]),
    }
}

fn revoked(db: &Connection, g: &str, grant: Uuid) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM group_revoked WHERE group_id=? AND grant=?)",
        params![g, grant.to_string()],
        |r| r.get(0),
    )?)
}
