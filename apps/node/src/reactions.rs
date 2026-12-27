//! Each participant owns one independent revision stream per message. Keep
//! revisions after removal so retries and delayed ACKs cannot undo a change.
use super::{Denied, MessageRef};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS reactions(
 sender TEXT NOT NULL, id TEXT NOT NULL,
 mine TEXT, mine_rev INTEGER NOT NULL DEFAULT 0,
 theirs TEXT, theirs_rev INTEGER NOT NULL DEFAULT 0,
 pending_peer TEXT REFERENCES peers(id) ON DELETE SET NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS pending_reactions ON reactions(pending_peer) WHERE pending_peer IS NOT NULL;
-- Separate primary key so older nodes can still upsert ordinary photo reactions.
CREATE TABLE IF NOT EXISTS caption_reactions(
 sender TEXT NOT NULL, id TEXT NOT NULL,
 mine TEXT, mine_rev INTEGER NOT NULL DEFAULT 0,
 theirs TEXT, theirs_rev INTEGER NOT NULL DEFAULT 0,
 pending_peer TEXT REFERENCES peers(id) ON DELETE SET NULL,
 reacted_at INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS pending_captions ON caption_reactions(pending_peer) WHERE pending_peer IS NOT NULL;
CREATE INDEX IF NOT EXISTS recent_captions ON caption_reactions(reacted_at) WHERE mine IS NOT NULL;";

pub(super) fn initialize_ranking(db: &Connection) -> Result<()> {
    // Older archives still contribute votes. Their original reaction times
    // are unknown, so order them by insertion before any newly made choices.
    for table in ["reactions", "group_changes"] {
        if !db.column_exists(None, table, "reacted_at")? {
            db.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN reacted_at INTEGER NOT NULL DEFAULT 0;"
            ))?;
        }
    }
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS recent_mine ON reactions(reacted_at) WHERE mine IS NOT NULL;
         CREATE INDEX IF NOT EXISTS recent_group_captions ON group_changes(actor,reacted_at)
           WHERE kind='caption' AND json_extract(payload,'$.Reaction.emoji') IS NOT NULL;
         CREATE INDEX IF NOT EXISTS recent_group_reactions ON group_changes(actor,reacted_at)
           WHERE kind='reaction' AND json_extract(payload,'$.Reaction.emoji') IS NOT NULL;",
    )?;
    Ok(())
}

const DEFAULTS: [&str; 7] = ["❤️", "👍", "😁", "🎉", "🤯", "👎", "💯"];

pub(super) fn quick(db: &Connection, me: EndpointId) -> Result<Vec<String>> {
    // Each archive belongs to one account. Read just the latest active
    // choice per target, including Saved Messages, never a peer's vote.
    // Each arm scans its partial index backwards and merges at the limit.
    let mut stmt = db.prepare_cached(
        "SELECT mine,reacted_at,rowid AS position FROM reactions WHERE mine IS NOT NULL
         UNION ALL
         SELECT mine,reacted_at,rowid FROM caption_reactions WHERE mine IS NOT NULL
         UNION ALL
         SELECT json_extract(payload,'$.Reaction.emoji'),reacted_at,rowid FROM group_changes
         WHERE actor=?1 AND kind='caption' AND json_extract(payload,'$.Reaction.emoji') IS NOT NULL
         UNION ALL
         SELECT json_extract(payload,'$.Reaction.emoji'),reacted_at,rowid FROM group_changes
         WHERE actor=?1 AND kind='reaction' AND json_extract(payload,'$.Reaction.emoji') IS NOT NULL
         ORDER BY reacted_at DESC,position DESC LIMIT 128",
    )?;
    let mut rows = stmt.query([me.to_string()])?;
    let mut scores = std::collections::HashMap::new();
    // Decay by usage instead of wall time: 32 newer choices halve a vote.
    // A quiet week should never rearrange someone's menu.
    let decay = 0.5_f64.powf(1.0 / 32.0);
    let mut weight = 1.0;
    while let Some(row) = rows.next()? {
        let emoji = row.get::<_, String>(0)?;
        *scores.entry(emoji).or_insert(0.0) += weight;
        weight *= decay;
    }
    // One accidental pick cannot displace a default. Break ties by canonical
    // emoji so every sync page, even after restart, has the same order.
    let mut ranked: Vec<_> = scores
        .into_iter()
        .filter(|(_, score)| *score > 1.0)
        .collect();
    ranked.sort_unstable_by(|(a, x), (b, y)| y.total_cmp(x).then_with(|| a.cmp(b)));
    let mut result: Vec<_> = ranked
        .into_iter()
        .take(DEFAULTS.len())
        .map(|(emoji, _)| emoji)
        .collect();
    for emoji in DEFAULTS {
        if result.len() < DEFAULTS.len() && !result.iter().any(|e| e == emoji) {
            result.push(emoji.to_owned());
        }
    }
    Ok(result)
}

#[derive(Serialize)]
pub struct Pair {
    #[serde(skip_serializing_if = "Option::is_none")]
    mine: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    theirs: Option<String>,
}

impl Pair {
    pub(super) fn new(mine: Option<String>, theirs: Option<String>) -> Option<Self> {
        (mine.is_some() || theirs.is_some()).then_some(Self { mine, theirs })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reaction {
    #[serde(default, skip_serializing_if = "Target::is_message")]
    target: Target,
    sender: EndpointId,
    id: Uuid,
    // An explicit null removes a reaction. An omitted field is malformed.
    #[serde(deserialize_with = "Option::deserialize")]
    emoji: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    revision: i64,
    reaction: Reaction,
}

// The absence of a target is the legacy message (including each individual
// album photo). Never treat an unknown target or null as a photo reaction.
#[derive(Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Target {
    #[default]
    #[serde(skip)]
    Message,
    Caption,
}

impl Target {
    pub(super) fn is_message(&self) -> bool {
        *self == Self::Message
    }
    fn table(self) -> &'static str {
        match self {
            Self::Message => "reactions",
            Self::Caption => "caption_reactions",
        }
    }
    pub(super) fn field(self) -> &'static str {
        match self {
            Self::Message => "reactions",
            Self::Caption => "captionReactions",
        }
    }
    pub(super) fn alert_key(self, id: &str) -> String {
        match self {
            Self::Message => id.to_owned(),
            Self::Caption => format!("caption:{id}"),
        }
    }
}

pub(super) enum Origin<'a> {
    Device,
    BotChat(&'a super::Store),
    Peer(i64),
}

impl Reaction {
    // Only the local node assigns its revision. A federation partner can
    // update only the other slot, and only on a message shared with them.
    pub(super) fn apply(
        &self,
        db: &Connection,
        me: EndpointId,
        peer: EndpointId,
        origin: Origin<'_>,
    ) -> Result<()> {
        let remote_revision = match origin {
            Origin::Peer(revision) => Some(revision),
            Origin::BotChat(_) => {
                ensure!(
                    self.sender == peer && self.target == Target::Message,
                    Denied::Invalid
                );
                None
            }
            Origin::Device => None,
        };
        MessageRef {
            sender: self.sender,
            id: self.id,
        }
        .check(db, me, peer)?;
        if super::deletions::hidden(db, self.sender, self.id)? {
            ensure!(remote_revision.is_some(), Denied::Invalid);
            return Ok(());
        }
        let mut visible = true;
        if self.target == Target::Caption {
            ensure!(super::images::album_id(self.id), Denied::Invalid);
            let message = super::edits::lookup(db, self.sender, self.id)?;
            ensure!(
                matches!(message.media, Some(super::images::Media::Image(v)) if v.is_still()),
                Denied::Invalid
            );
            // The author's edit may arrive on a different stream than a vote.
            // Keep revisions while a caption is absent, but never render or
            // notify about one on a photo without a visible caption.
            if message.body.trim().is_empty() {
                visible = false;
                ensure!(
                    remote_revision.is_some() || self.emoji.is_none(),
                    Denied::Invalid
                );
            }
        }
        let table = self.target.table();
        let emoji = self
            .emoji
            .as_deref()
            .map(|s| emojis::get(s).map(|e| e.as_str()).ok_or(Denied::Invalid))
            .transpose()?;
        let sender = self.sender.to_string();
        let id = self.id.to_string();
        let notify = visible && self.sender == me && peer != me && remote_revision.is_some();
        let bot = matches!(origin, Origin::BotChat(_));
        let previous: Option<String> = if notify || bot {
            let column = if bot { "mine" } else { "theirs" };
            db.query_row(
                &format!("SELECT {column} FROM {table} WHERE sender=? AND id=?"),
                params![sender, id],
                |row| row.get(0),
            )
            .optional()?
            .flatten()
        } else {
            None
        };
        if let Origin::BotChat(store) = origin {
            store.record_bot_reaction(peer, self.id, previous.as_deref(), emoji)?;
            if previous.as_deref() == emoji {
                return Ok(());
            }
        }
        let changed = if let Some(revision) = remote_revision {
            ensure!(revision > 0, Denied::Invalid);
            db.execute(
                &format!("INSERT INTO {table}(sender,id,theirs,theirs_rev) VALUES(?,?,?,?)
                 ON CONFLICT(sender,id) DO UPDATE SET theirs=excluded.theirs,theirs_rev=excluded.theirs_rev
                 WHERE excluded.theirs_rev>{table}.theirs_rev"),
                params![sender,id,emoji,revision],
            )?
        } else {
            db.execute(
                &format!("INSERT INTO {table}(sender,id,mine,mine_rev,pending_peer,reacted_at) VALUES(?,?,?,1,?,?)
                 ON CONFLICT(sender,id) DO UPDATE SET mine=excluded.mine,mine_rev=mine_rev+1,
                 pending_peer=excluded.pending_peer,reacted_at=excluded.reacted_at
                 WHERE excluded.mine IS NOT {table}.mine"),
                params![sender,id,emoji,(peer != me && !bot).then(|| peer.to_string()),super::now()],
            )?
        };
        if changed > 0 {
            if notify && previous.as_deref() != emoji {
                let actor = peer.to_string();
                super::push::reaction(db, me, &actor, &actor, &self.target.alert_key(&id), emoji)?;
            }
            db.execute(
                "UPDATE messages SET changed=(SELECT MAX(changed)+1 FROM messages) WHERE sender=? AND id=?",
                params![sender,id],
            )?;
        }
        Ok(())
    }
}

impl Change {
    pub(super) fn receive(&self, db: &Connection, me: EndpointId, peer: EndpointId) -> Result<()> {
        self.reaction
            .apply(db, me, peer, Origin::Peer(self.revision))
    }

    pub(super) fn acknowledge(&self, db: &Connection, peer: EndpointId) -> Result<()> {
        db.execute(
            &format!("UPDATE {} SET pending_peer=NULL WHERE sender=? AND id=? AND mine_rev=? AND pending_peer=?",self.reaction.target.table()),
            params![self.reaction.sender.to_string(),self.reaction.id.to_string(),self.revision,peer.to_string()],
        )?;
        Ok(())
    }
}

// A message and its reactions travel over independent streams. Only send
// a reaction once the peer has acknowledged storing the original message.
pub(super) const LIMIT: usize = 32;
impl Target {
    pub(super) fn pending(self, db: &Connection, peer: EndpointId) -> Result<Vec<Change>> {
        let mut stmt = db.prepare(&format!(
            "SELECT r.sender,r.id,r.mine,r.mine_rev FROM {} r JOIN messages m USING(sender,id)
         WHERE r.pending_peer=? AND m.status<>'saved' LIMIT ?",
            self.table()
        ))?;
        let mut rows = stmt.query(params![
            peer.to_string(),
            crate::sql_numbers::SqlUnsigned(LIMIT)
        ])?;
        let mut changes = Vec::new();
        while let Some(row) = rows.next()? {
            changes.push(Change {
                revision: row.get(3)?,
                reaction: Reaction {
                    target: self,
                    sender: row.get::<_, String>(0)?.parse()?,
                    id: row.get::<_, String>(1)?.parse()?,
                    emoji: row.get(2)?,
                },
            });
        }
        Ok(changes)
    }
}
