//! Each participant owns one revisioned set per message or caption. Keep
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
    // Preserve the scalar projection for older readers. Clear the extension
    // on every revision write, including edits from downgraded binaries.
    // New writers refill it in the same transaction for sets of size > 1.
    for table in ["reactions", "caption_reactions"] {
        for slot in ["mine", "theirs"] {
            if !db.column_exists(None, table, &format!("{slot}_all"))? {
                db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {slot}_all TEXT;"))?;
            }
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS clear_{table}_{slot} AFTER UPDATE OF {slot}_rev ON {table}
                 WHEN OLD.{slot}_all IS NOT NULL BEGIN
                    UPDATE {table} SET {slot}_all=NULL WHERE sender=NEW.sender AND id=NEW.id;
                 END;"
            ))?;
        }
    }
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS reaction_requests(
            request TEXT PRIMARY KEY, chat TEXT NOT NULL, sender TEXT NOT NULL, id TEXT NOT NULL, fingerprint BLOB NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS reaction_request_message ON reaction_requests(sender,id,chat);
        CREATE TRIGGER IF NOT EXISTS forget_dm_reactions AFTER INSERT ON dm_deletions BEGIN
            DELETE FROM reaction_requests WHERE sender=NEW.sender AND id=NEW.id AND chat='';
        END;
        CREATE TRIGGER IF NOT EXISTS purge_dm_reactions AFTER DELETE ON messages BEGIN
            DELETE FROM reaction_requests WHERE sender=OLD.sender AND id=OLD.id AND chat='';
        END;
        CREATE TRIGGER IF NOT EXISTS forget_group_reactions AFTER DELETE ON group_messages BEGIN
            DELETE FROM reaction_requests WHERE sender=OLD.sender AND id=OLD.id AND chat=OLD.group_id;
        END;
    ")?;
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
    // Each archive belongs to one account. Read the newest active sets,
    // including Saved Messages, never a peer's vote.
    // Each arm scans its partial index backwards and merges at the limit.
    let mut stmt = db.prepare_cached(
        "SELECT mine,reacted_at,rowid AS position,mine_all FROM reactions WHERE mine IS NOT NULL
         UNION ALL
         SELECT mine,reacted_at,rowid,mine_all FROM caption_reactions WHERE mine IS NOT NULL
         UNION ALL
         SELECT json_extract(payload,'$.Reaction.emoji'),reacted_at,rowid,
            (SELECT json_extract(signed,'$.data.all') FROM group_reaction_sets s
             WHERE s.group_id=c.group_id AND s.author=c.actor AND s.operation=c.operation)
         FROM group_changes c
         WHERE actor=?1 AND kind='caption' AND json_extract(payload,'$.Reaction.emoji') IS NOT NULL
         UNION ALL
         SELECT json_extract(payload,'$.Reaction.emoji'),reacted_at,rowid,
            (SELECT json_extract(signed,'$.data.all') FROM group_reaction_sets s
             WHERE s.group_id=c.group_id AND s.author=c.actor AND s.operation=c.operation)
         FROM group_changes c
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
        let choices = match array(row, 3)? {
            Some(all) => all,
            None => vec![row.get::<_, String>(0)?],
        };
        for emoji in choices.into_iter().rev() {
            *scores.entry(emoji).or_insert(0.0) += weight;
            weight *= decay;
        }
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
    #[serde(rename = "mineAll", skip_serializing_if = "Option::is_none")]
    mine_all: Option<Vec<String>>,
    #[serde(rename = "theirsAll", skip_serializing_if = "Option::is_none")]
    theirs_all: Option<Vec<String>>,
}

fn array(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Option<Vec<String>>> {
    row.get::<_, Option<String>>(index)?
        .map(|raw| {
            serde_json::from_str(&raw).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    index,
                    rusqlite::types::Type::Text,
                    e.into(),
                )
            })
        })
        .transpose()
}

impl Pair {
    pub(super) fn read(
        row: &rusqlite::Row<'_>,
        scalar: usize,
        sets: usize,
    ) -> rusqlite::Result<Option<Self>> {
        let mine: Option<String> = row.get(scalar)?;
        let theirs: Option<String> = row.get(scalar + 1)?;
        if mine.is_none() && theirs.is_none() {
            return Ok(None);
        }
        Ok(Some(Self {
            mine,
            theirs,
            mine_all: array(row, sets)?,
            theirs_all: array(row, sets + 1)?,
        }))
    }
}

const MAX: usize = 8;

pub(super) fn notify(
    db: &Connection,
    me: EndpointId,
    chat: &str,
    actor: &str,
    key: &str,
    previous: &[String],
    current: &[String],
) -> Result<()> {
    let added = current.iter().rev().find(|e| !previous.contains(e));
    // A removal must not manufacture a new alert for the remaining emoji,
    // or cancel the outstanding alert if that emoji is still selected.
    if added.is_none()
        && !current.is_empty()
        && db
            .query_row(
                "SELECT emoji FROM reaction_alerts WHERE peer=? AND message=? AND sender=?",
                params![chat, key, actor],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .is_some_and(|e| current.contains(&e))
    {
        return Ok(());
    }
    super::push::reaction(db, me, chat, actor, key, added.map(String::as_str))
}

pub(super) fn canonical(s: &str) -> Result<String> {
    Ok(emojis::get(s).ok_or(Denied::Invalid)?.as_str().to_owned())
}

// A replicated set is an ordered snapshot with the latest emoji last.
// Duplicate or non-canonical entries must never inflate a participant count.
pub(super) fn validate(all: &[String], latest: Option<&str>) -> Result<()> {
    ensure!(
        (2..=MAX).contains(&all.len()) && all.last().map(String::as_str) == latest,
        Denied::Invalid
    );
    for (i, e) in all.iter().enumerate() {
        ensure!(
            canonical(e)? == *e && !all[..i].contains(e),
            Denied::Invalid
        );
    }
    Ok(())
}

// A present null is malformed, not permission to fall back to replacement.
pub(super) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Default)]
pub(super) struct Selection {
    pub selected: Option<bool>,
    pub request: Option<Uuid>,
}

impl Selection {
    // Call inside the mutation transaction. Even a no-op records its intent:
    // a retry after a paired device removes the emoji must not resurrect it.
    pub(super) fn apply(
        &self,
        db: &Connection,
        group: &str,
        target: MessageRef,
        scope: Target,
        emoji: Option<String>,
        previous: &[String],
    ) -> Result<Vec<String>> {
        let (Some(selected), Some(request)) = (self.selected, self.request) else {
            ensure!(
                self.selected.is_none() && self.request.is_none(),
                Denied::Invalid
            );
            return Ok(emoji.into_iter().collect());
        };
        let emoji = emoji.ok_or(Denied::Invalid)?;
        ensure!(!request.is_nil(), Denied::Invalid);
        let fingerprint = super::digest(&serde_json::to_vec(&(
            group,
            target,
            scope.field(),
            &emoji,
            selected,
        ))?);
        let key = request.to_string();
        if db.execute(
            "INSERT OR IGNORE INTO reaction_requests VALUES(?,?,?,?,?)",
            params![
                key,
                group,
                target.sender.to_string(),
                target.id.to_string(),
                fingerprint
            ],
        )? == 0
        {
            let saved: [u8; 32] = db.query_row(
                "SELECT fingerprint FROM reaction_requests WHERE request=?",
                [key],
                |r| r.get(0),
            )?;
            ensure!(saved == fingerprint, Denied::Conflict);
            return Ok(previous.to_vec());
        }
        let mut current = previous.to_vec();
        if selected {
            if !current.contains(&emoji) {
                ensure!(current.len() < MAX, Denied::ReactionLimit);
                current.push(emoji);
            }
        } else {
            current.retain(|existing| *existing != emoji);
        }
        Ok(current)
    }
}

// Keep a legacy one-for-one replacement as one event. Individual additions
// and removals identify only the changed emoji and never grant a reply.
pub(super) fn feedback<'a>(
    old: &'a [String],
    new: &'a [String],
    mut emit: impl FnMut(Option<&'a str>, Option<&'a str>) -> Result<()>,
) -> Result<()> {
    let mut removed = old.iter().filter(|x| !new.contains(x)).map(String::as_str);
    let mut added = new.iter().filter(|x| !old.contains(x)).map(String::as_str);
    loop {
        let (before, after) = (removed.next(), added.next());
        if before.is_none() && after.is_none() {
            break;
        }
        emit(before, after)?;
    }
    Ok(())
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
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    selected: Option<bool>,
    #[serde(
        default,
        rename = "requestId",
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    request: Option<Uuid>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    revision: i64,
    reaction: Reaction,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) all: Vec<String>,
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
    Peer(i64, &'a [String]),
}

impl Reaction {
    pub(super) fn echo(&self, db: &Connection, response: &mut serde_json::Value) -> Result<()> {
        if self.selected.is_some() {
            if self.target == Target::Caption
                && super::edits::lookup(db, self.sender, self.id)?
                    .body
                    .trim()
                    .is_empty()
            {
                response["reactions"] = serde_json::Value::Null;
                return Ok(());
            }
            let result = db
                .query_row(
                    &format!(
                        "SELECT mine,theirs,mine_all,theirs_all FROM {} WHERE sender=? AND id=?",
                        self.target.table()
                    ),
                    params![self.sender.to_string(), self.id.to_string()],
                    |row| Pair::read(row, 0, 2),
                )
                .optional()?
                .flatten();
            response["reactions"] = serde_json::to_value(result)?;
        }
        Ok(())
    }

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
            Origin::Peer(revision, _) => {
                ensure!(
                    self.selected.is_none() && self.request.is_none() && revision > 0,
                    Denied::Invalid
                );
                Some(revision)
            }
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
                    remote_revision.is_some()
                        || self.emoji.is_none()
                        || self.selected == Some(false),
                    Denied::Invalid
                );
            }
        }
        let table = self.target.table();
        let emoji = self.emoji.as_deref().map(canonical).transpose()?;
        let sender = self.sender.to_string();
        let id = self.id.to_string();
        let bot = matches!(origin, Origin::BotChat(_));
        let column = if remote_revision.is_some() {
            "theirs"
        } else {
            "mine"
        };
        let previous = db
            .query_row(
                &format!("SELECT {column},{column}_all FROM {table} WHERE sender=? AND id=?"),
                params![sender, id],
                |row| {
                    let latest: Option<String> = row.get(0)?;
                    Ok(array(row, 1)?.unwrap_or_else(|| latest.into_iter().collect()))
                },
            )
            .optional()?
            .unwrap_or_default();
        let current = if let Origin::Peer(_, all) = origin {
            if all.is_empty() {
                emoji.into_iter().collect()
            } else {
                validate(all, emoji.as_deref())?;
                all.to_vec()
            }
        } else {
            Selection {
                selected: self.selected,
                request: self.request,
            }
            .apply(
                db,
                "",
                MessageRef {
                    sender: self.sender,
                    id: self.id,
                },
                self.target,
                emoji,
                &previous,
            )?
        };
        if let Origin::BotChat(store) = origin {
            if previous == current {
                // Check authorization even on a replay without queueing feedback.
                store.record_bot_reaction(peer, self.id, None, None)?;
            } else {
                feedback(&previous, &current, |before, after| {
                    store.record_bot_reaction(peer, self.id, before, after)
                })?;
            }
        }
        if remote_revision.is_none() && previous == current {
            return Ok(());
        }
        let latest = current.last();
        let changed = if let Some(revision) = remote_revision {
            db.execute(&format!("INSERT INTO {table}(sender,id,theirs,theirs_rev) VALUES(?,?,?,?)
                ON CONFLICT(sender,id) DO UPDATE SET theirs=excluded.theirs,theirs_rev=excluded.theirs_rev
                WHERE excluded.theirs_rev>{table}.theirs_rev"),params![sender,id,latest,revision])?
        } else {
            db.execute(&format!("INSERT INTO {table}(sender,id,mine,mine_rev,pending_peer,reacted_at) VALUES(?,?,?,1,?,?)
                ON CONFLICT(sender,id) DO UPDATE SET mine=excluded.mine,mine_rev=mine_rev+1,
                    pending_peer=excluded.pending_peer,reacted_at=excluded.reacted_at"),
                params![sender,id,latest,(peer!=me && !bot).then(||peer.to_string()),super::now()])?
        };
        if changed > 0 {
            if current.len() > 1 {
                db.execute(
                    &format!("UPDATE {table} SET {column}_all=? WHERE sender=? AND id=?"),
                    params![serde_json::to_string(&current)?, sender, id],
                )?;
            }
            if visible
                && self.sender == me
                && peer != me
                && remote_revision.is_some()
                && previous != current
            {
                let actor = peer.to_string();
                notify(
                    db,
                    me,
                    &actor,
                    &actor,
                    &self.target.alert_key(&id),
                    &previous,
                    &current,
                )?;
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
            .apply(db, me, peer, Origin::Peer(self.revision, &self.all))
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
// Leave room for 100 timestamped reads in a 32 KiB activity frame, even
// with eight multi-codepoint emoji per reaction. Still accept legacy pages.
const SEND_LIMIT: usize = 24;
impl Target {
    pub(super) fn pending(self, db: &Connection, peer: EndpointId) -> Result<Vec<Change>> {
        let mut stmt = db.prepare(&format!(
            "SELECT r.sender,r.id,r.mine,r.mine_rev,r.mine_all FROM {} r JOIN messages m USING(sender,id)
         WHERE r.pending_peer=? AND m.status<>'saved' LIMIT ?",
            self.table()
        ))?;
        let mut rows = stmt.query(params![
            peer.to_string(),
            crate::sql_numbers::SqlUnsigned(SEND_LIMIT)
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
                    selected: None,
                    request: None,
                },
                all: array(row, 4)?.unwrap_or_default(),
            });
        }
        Ok(changes)
    }
}

#[cfg(test)]
#[path = "reaction_tests.rs"]
mod tests;
