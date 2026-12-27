//! A large file belongs to one message in this exchange. There is no RPC
//! allowing a peer to look up an arbitrary hash in another account's store.
use crate::store::{
    Denied, Event, MessageRef, Store, digest, groups, large_files, next_sequence, now, split_event,
    valid_body, valid_display_name,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{OptionalExtension, params};
use std::sync::Arc;
use uuid::Uuid;

enum Route {
    Direct {
        sender: EndpointId,
        recipient: EndpointId,
        id: Uuid,
        reply: Option<MessageRef>,
        sequence: i64,
    },
    Group {
        group: String,
        head: [u8; 32],
        grant: Uuid,
        sequence: i64,
    },
}

pub(crate) struct Transfer {
    route: Route,
    manifest: Vec<u8>,
    hash: [u8; 32],
    size: u64,
}

impl Transfer {
    // Only construct from validated Dimensions::Attachment(File) on a real
    // envelope. Ordinary files can contain arbitrary manifest-shaped bytes.
    fn new(route: Route, manifest: Vec<u8>) -> Result<Arc<Self>> {
        let size = u64::from_le_bytes(manifest.get(4..12).ok_or(Denied::Invalid)?.try_into()?);
        large_files::validate(&manifest, size)?;
        Ok(Arc::new(Self {
            route,
            size,
            hash: digest(&manifest),
            manifest,
        }))
    }

    pub(crate) fn group(
        group: &str,
        head: [u8; 32],
        grant: Uuid,
        sequence: i64,
        manifest: Vec<u8>,
    ) -> Result<Arc<Self>> {
        Self::new(
            Route::Group {
                group: group.into(),
                head,
                grant,
                sequence,
            },
            manifest,
        )
    }

    pub(crate) fn direct(wire: &[u8]) -> Result<Option<Arc<Self>>> {
        let (header, Some(bytes)) = split_event(wire)? else {
            return Ok(None);
        };
        let event: Event = serde_json::from_slice(header)?;
        let Some(image) = event.image.filter(|image| image.is_large_file()) else {
            return Ok(None);
        };
        image.validate(bytes)?;
        ensure!(
            event.version == 2
                && valid_body(&event.body, true)
                && event
                    .forwarded_from
                    .as_ref()
                    .is_none_or(|name| event.reply_to.is_none() && valid_display_name(name))
                && (1..=253402300799999).contains(&event.created_at),
            Denied::Invalid
        );
        Self::new(
            Route::Direct {
                sender: event.sender,
                recipient: event.recipient,
                id: event.id,
                reply: event.reply_to,
                sequence: event.sequence,
            },
            bytes.to_vec(),
        )
        .map(Some)
    }

    pub(crate) fn count(&self) -> u32 {
        self.size.div_ceil(large_files::CHUNK_BYTES) as u32
    }

    pub(crate) fn length(&self, index: u32) -> usize {
        self.size
            .saturating_sub(u64::from(index) * large_files::CHUNK_BYTES)
            .min(large_files::CHUNK_BYTES) as usize
    }

    // Recheck membership and the exact retained reference for every read,
    // even when removal or deletion races with a long-running transfer.
    fn authorize(&self, store: &Store, peer: EndpointId, sending: bool) -> Result<()> {
        ensure!(!store.is_deleted()?, Denied::Unknown);
        let db = &store.db;
        match &self.route {
            Route::Direct {
                sender,
                recipient,
                id,
                ..
            } => {
                ensure!(store.trusted(peer)?, Denied::Unknown);
                if sending {
                    ensure!(*sender == store.account.id && *recipient == peer);
                    ensure!(!super::blocked(db, peer)?, Denied::Conflict);
                    ensure!(db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM message_media JOIN messages USING(sender,id)
                         WHERE sender=? AND recipient=? AND id=? AND hash=?)",
                        params![sender.to_string(), peer.to_string(), id.to_string(), self.hash],
                        |r|r.get::<_,bool>(0))?, Denied::NoImage);
                } else {
                    ensure!(*sender == peer && *recipient == store.account.id);
                }
            }
            Route::Group {
                group,
                head,
                grant,
                sequence,
            } => {
                store.joined(group)?;
                ensure!(!store.retired(peer)? && groups::member(db, group, peer)?);
                ensure!(
                    db.query_row(
                        "SELECT head=? FROM group_chats WHERE id=?",
                        params![head, group],
                        |r| r.get::<_, bool>(0)
                    )?,
                    Denied::Conflict
                );
                if sending {
                    ensure!(db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM group_media WHERE group_id=? AND grant=? AND seq=? AND hash=?)",
                        params![group,grant.to_string(),sequence,self.hash],|r|r.get::<_,bool>(0))?,
                        Denied::NoImage);
                }
            }
        }
        Ok(())
    }

    pub(crate) fn read(&self, store: &Store, peer: EndpointId, index: u32) -> Result<Vec<u8>> {
        self.authorize(store, peer, true)?;
        large_files::get(
            &store.db,
            &self.manifest,
            u64::from(index) * large_files::CHUNK_BYTES,
        )
    }

    fn cursor(&self, peer: EndpointId) -> [u8; 32] {
        digest(&[peer.as_bytes().as_slice(), &self.hash].concat())
    }

    pub(crate) fn resume(&self, store: &mut Store, peer: EndpointId) -> Result<u32> {
        self.authorize(store, peer, false)?;
        let db = &store.db;
        if let Route::Direct {
            sequence,
            id,
            reply,
            ..
        } = self.route
        {
            let next = next_sequence(db, &peer.to_string(), &store.account.id.to_string())?;
            // Let the normal idempotence/conflict checks decide a replay.
            if sequence < next {
                return Ok(self.count());
            }
            if sequence != next {
                store.repair_due.insert(peer);
                anyhow::bail!("sequence gap");
            }
            ensure!(
                !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE sender=? AND id=?)",
                    params![peer.to_string(), id.to_string()],
                    |r| r.get::<_, bool>(0)
                )?,
                Denied::Conflict
            );
            if let Some(target) = reply
                && let Err(error) = target.check(db, store.account.id, peer)
            {
                store.repair_due.insert(peer);
                return Err(error);
            }
        }
        // Only acknowledge a prefix THIS authenticated peer has proved.
        // A third party knowing a manifest cannot probe which chunks we hold.
        db.execute(
            "DELETE FROM peer_file_progress WHERE touched < ?",
            [now() - 86_400_000],
        )?;
        let proved = db
            .query_row(
                "SELECT next FROM peer_file_progress WHERE transfer=?",
                [self.cursor(peer)],
                |r| r.get::<_, u32>(0),
            )
            .optional()?
            .unwrap_or_default();
        let missing = large_files::missing(db, &self.manifest)?;
        Ok(proved.min(missing.first().copied().unwrap_or_else(|| self.count())))
    }

    pub(crate) fn write(
        &self,
        store: &Store,
        peer: EndpointId,
        index: u32,
        bytes: &[u8],
    ) -> Result<()> {
        let tx = store.db.unchecked_transaction()?;
        self.authorize(store, peer, false)?;
        large_files::receive(&tx, &self.manifest, index, bytes)?;
        tx.execute(
            "INSERT INTO peer_file_progress VALUES(?,?,?)
             ON CONFLICT(transfer) DO UPDATE SET next=max(next,excluded.next),touched=excluded.touched",
            params![self.cursor(peer), index + 1, now()],
        )?;
        tx.commit()?;
        Ok(())
    }
}
