//! Forward only from the authenticated account's current, visible archive.
//! A new envelope is authored locally. Nothing links it to the source peer,
//! conversation, operation, or reply thread on the destination node.
use super::{
    Capability, Denied, MessageRef, Outgoing, Shared, Store, digest, edits, groups::changes::Kind,
    images, valid_display_name,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// A retry after a lost response must work even after a rename, a deletion
// or an intervening edit. Keep only an account-local request fingerprint.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS forward_submissions(
 id TEXT PRIMARY KEY, fingerprint BLOB NOT NULL CHECK(length(fingerprint)=32)
) STRICT;";

// Only a starting choice for the picker. Each actual forward keeps its own
// explicit options, including when a device retries an earlier submission.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preference {
    pub hide_sender: bool,
    pub ack: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PreferenceUpdate {
    hide_sender: bool,
    seq: i64,
}

impl Store {
    pub(crate) fn update_forwarding(
        &mut self,
        token: &str,
        update: PreferenceUpdate,
    ) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let hash = digest(token.as_bytes());
        ensure!(Self::authorized_digest(&tx, &hash)?, Denied::Auth);
        ensure!((1..(1i64 << 53)).contains(&update.seq), Denied::Invalid);
        // Accept gaps from coalesced offline changes. A replay must not undo
        // another device's edit or wake the account a second time.
        if tx.execute(
            "UPDATE devices SET forwarding_ack=?1 WHERE digest=?2 AND forwarding_ack<?1",
            params![update.seq, hash],
        )? != 0
        {
            tx.execute(
                "UPDATE account SET hide_forward_sender=? WHERE singleton=1",
                [update.hide_sender],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Forward {
    source: String,
    message: MessageRef,
    recipient: String,
    id: Uuid,
    expected_edited_at: i64,
    hide_sender: bool,
    hide_caption: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    paired: bool,
}

struct Copy {
    content: Outgoing,
    origin: Option<String>,
}

type Check = (Vec<EndpointId>, Capability);

fn account(id: &str) -> Result<EndpointId> {
    let peer: EndpointId = id.parse().map_err(|_| Denied::Invalid)?;
    ensure!(peer.to_string() == id, Denied::Invalid);
    Ok(peer)
}

// Match the canonical envelope in apps/mobile/location.ts. An anonymous
// forward has no attribution flag, so freeze the fix before signing the copy.
// Never truncate ordinary text that merely mentions live sharing.
fn location_snapshot(body: &str) -> Option<&str> {
    let (pin, live) = body.split_once("\nLive until: ")?;
    let (point, time) = pin
        .strip_prefix("📍 Location\ngeo:")?
        .split_once("\nTime: ")?;
    let (coordinates, accuracy) = point.split_once(";u=")?;
    let (lat, lon) = coordinates.split_once(',')?;
    let coordinate = |s: &str, limit: f64| {
        s.parse::<f64>().is_ok_and(|value| {
            value.abs() <= limit && s != "-0.000000" && format!("{value:.6}") == s
        })
    };
    let number = |s: &str| s.parse::<u64>().ok().filter(|v| v.to_string() == s);
    if !coordinate(lat, 90.) || !coordinate(lon, 180.) || number(accuracy)? > 1_000_000 {
        return None;
    }
    let time = number(time)?;
    let (expiry, stopped) = live
        .split_once("\nStopped: ")
        .map_or((live, None), |(e, s)| (e, Some(s)));
    let expiry = number(expiry)?;
    if time == 0
        || expiry <= time
        || expiry - time > 8 * 60 * 60 * 1000
        || expiry >= 10_000_000_000_000
    {
        return None;
    }
    if let Some(stop) = stopped
        && !(time..=expiry).contains(&number(stop)?)
    {
        return None;
    }
    Some(pin)
}

impl Forward {
    fn fingerprint(&self) -> Result<[u8; 32]> {
        Ok(digest(&serde_json::to_vec(self)?))
    }

    fn accepted(&self, s: &Store) -> Result<bool> {
        let prior: Option<[u8; 32]> =
            s.db.query_row(
                "SELECT fingerprint FROM forward_submissions WHERE id=?",
                [self.id.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(prior) = prior {
            ensure!(prior == self.fingerprint()?, Denied::Conflict);
            return Ok(true);
        }
        Ok(false)
    }

    fn origin(&self, s: &Store, existing: Option<String>) -> Result<Option<String>> {
        if self.hide_sender {
            return Ok(None);
        }
        let name = if let Some(name) = existing {
            name
        } else if self.message.sender == s.account.id {
            s.account.name.clone()
        } else {
            // Use the same labels as the device preview. Never reveal an
            // old name from a historical group roster for a departed author.
            s.db.query_row(
                "SELECT name FROM peers WHERE id=?1
                 UNION ALL SELECT 'Deleted account' FROM retired_peers WHERE id=?1 AND was_contact
                 UNION ALL SELECT name FROM group_members WHERE id=?1 AND group_id=?2 AND pending=0
                 LIMIT 1",
                params![self.message.sender.to_string(), self.source],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| "Former member".to_string())
        };
        ensure!(valid_display_name(&name), Denied::Name);
        Ok(Some(name))
    }

    fn resolve(&self, s: &Store) -> Result<Copy> {
        let sender = self.message.sender.to_string();
        let id = self.message.id.to_string();
        let group = self.source.starts_with("group:");
        let (mut body, edited, existing, media) = if group {
            let mut m = s
                .group_source(&self.source, self.message)
                .map_err(stale_source)?;
            // The device view advertises the legacy base length. Forward
            // only from the authenticated, original metadata.
            let dims = (m.get("image").is_some() || m.get("attachment").is_some())
                .then(|| s.group_file_metadata(&self.source, self.message))
                .transpose()?;
            (
                serde_json::from_value(m["body"].take())?,
                m["editedAt"].as_i64(),
                m["forwardedFrom"].as_str().map(str::to_owned),
                dims,
            )
        } else {
            let m =
                edits::lookup(&s.db, self.message.sender, self.message.id).map_err(stale_source)?;
            let peer = account(&self.source)?;
            ensure!(
                (m.sender == s.account.id && m.recipient == peer)
                    || (m.sender == peer && m.recipient == s.account.id),
                Denied::StaleForward
            );
            (
                m.body,
                m.edited_at,
                m.forwarded_from,
                m.media.map(|metadata| match metadata {
                    images::Media::Image(image) => images::Dimensions::Visual(image),
                    images::Media::Attachment(file) => images::Dimensions::Attachment(file),
                }),
            )
        };
        ensure!(
            edited.unwrap_or(0) == self.expected_edited_at,
            Denied::StaleForward
        );
        ensure!(
            self.paired || !media.as_ref().is_some_and(images::Dimensions::is_paired),
            Denied::ExtendedMediaUnavailable
        );
        if self.hide_caption {
            ensure!(self.hide_sender && media.is_some(), Denied::Invalid);
            body.clear();
        } else if media.is_none()
            && let Some(pin) = location_snapshot(&body)
        {
            body.truncate(pin.len());
        }
        let image = if let Some(dimensions) = media {
            // Reuse the same content-addressed upload path as the composer.
            // Never take a hash, origin or attachment metadata from a device.
            let sha256 = if group {
                s.db.query_row("SELECT lower(hex(r.hash)) FROM group_messages m
                    JOIN group_posts p ON p.group_id=m.group_id AND p.author=m.sender AND p.operation=m.operation
                    JOIN group_media r ON r.group_id=p.group_id AND r.grant=p.grant AND r.seq=p.seq
                    WHERE m.group_id=? AND m.sender=? AND m.id=?",
                    params![self.source,sender,id],|r|r.get(0))?
            } else {
                s.db.query_row(
                    "SELECT lower(hex(hash)) FROM message_images WHERE sender=? AND id=?",
                    params![sender, id],
                    |r| r.get(0),
                )?
            };
            Some(images::Upload::Existing { dimensions, sha256 })
        } else {
            None
        };
        Ok(Copy {
            content: Outgoing {
                voice_transcript_revision: None,
                mentions: vec![],
                body,
                reply_to: None,
                image,
            },
            origin: self.origin(s, existing)?,
        })
    }

    fn requirements(&self, s: &Store, copy: &Copy) -> Result<Check> {
        let peers = if self.recipient.starts_with("group:") {
            s.post_peers(&self.recipient, self.id)?
        } else {
            let peer = account(&self.recipient)?;
            if peer == s.account.id {
                vec![]
            } else {
                if copy
                    .content
                    .image
                    .as_ref()
                    .is_some_and(images::Upload::is_paired)
                {
                    ensure!(!s.has_bot_contact(peer)?, Denied::BotTextOnly);
                }
                ensure!(s.trusted(peer)?, Denied::Unknown);
                vec![peer]
            }
        };
        let media = copy
            .content
            .image
            .as_ref()
            .map(|upload| s.upload_capability(upload))
            .transpose()?
            .flatten();
        match media {
            Some(
                cap @ (Capability::PngPhotos
                | Capability::LargeFiles
                | Capability::ExtendedMedia
                | Capability::PairedMedia
                | Capability::LargeVideo),
            ) => Ok((peers, cap)),
            _ if copy.origin.is_some() => Ok((peers, Capability::Forwards)),
            Some(cap) => Ok((peers, cap)),
            None => Ok((vec![], Capability::Attachments)),
        }
    }

    fn apply(&self, s: &Store, checked: Check, fallback: bool) -> Result<()> {
        let tx = Transaction::new_unchecked(&s.db, TransactionBehavior::Immediate)?;
        if self.accepted(s)? {
            return Ok(());
        }
        let mut copy = self.resolve(s)?;
        ensure!(
            self.requirements(s, &copy)? == checked,
            checked.1.unavailable()
        );
        if fallback {
            copy.content.image = copy.content.image.map(images::Upload::into_jpeg_fallback);
        }
        if self.recipient.starts_with("group:") {
            let kind = copy
                .origin
                .map_or(Kind::Message, |from| Kind::Forward { from });
            s.insert_post(&tx, &self.recipient, self.id, copy.content, kind)?;
        } else {
            s.insert_direct(
                &tx,
                account(&self.recipient)?,
                self.id,
                copy.content,
                copy.origin,
                None,
            )?;
        }
        tx.execute(
            "INSERT INTO forward_submissions VALUES(?,?)",
            params![self.id.to_string(), self.fingerprint()?],
        )?;
        tx.commit()?;
        Ok(())
    }
}

fn stale_source(error: anyhow::Error) -> anyhow::Error {
    if matches!(error.downcast_ref::<Denied>(), Some(Denied::Invalid)) {
        Denied::StaleForward.into()
    } else {
        error
    }
}

impl Shared {
    pub(crate) async fn forward(&self, token: String, request: Forward) -> Result<()> {
        // No network inside a SQLite transaction. Recheck authorization,
        // source revision and destination membership after the handshake.
        let Some((token, request, checked)) = self
            .with_store(move |s| {
                s.authorize(&token)?;
                if request.accepted(s)? {
                    return Ok(None);
                }
                let checked = request.requirements(s, &request.resolve(s)?)?;
                Ok(Some((token, request, checked)))
            })
            .await?
        else {
            return Ok(());
        };
        let fallback = self
            .needs_jpeg_fallback(checked.0.clone(), checked.1)
            .await?;
        if fallback && !request.hide_sender {
            // The JPEG is baseline, but its attribution still needs support.
            self.require_send_media(checked.0.clone(), Capability::Forwards)
                .await?;
        }
        self.run(move |s| {
            s.authorize(&token)?;
            request.apply(s, checked, fallback)
        })
        .await
    }
}

#[test]
fn forwarding_preference_upgrades_and_restores_with_its_account() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let phone = owner.test_device()?;
    // Simulate a previously paired account without this preference.
    owner.db.execute_batch(
        "ALTER TABLE account DROP COLUMN hide_forward_sender;
         ALTER TABLE devices DROP COLUMN forwarding_ack;",
    )?;
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    let previous = owner.sync_device(&phone, 0)?.forwarding.unwrap();
    assert!(!previous.hide_sender);
    assert_eq!(previous.ack, 0);
    owner.update_forwarding(
        &phone,
        PreferenceUpdate {
            hide_sender: true,
            seq: 4,
        },
    )?;

    let backup = root.path().join("backup");
    owner
        .db
        .execute("VACUUM INTO ?", [backup.to_str().unwrap()])?;
    drop(owner);
    std::fs::rename(backup, path.join("node.sqlite"))?;
    let copy = Store::open(&path, None)?;
    let saved = copy.sync_device(&phone, 0)?.forwarding.unwrap();
    assert!(saved.hide_sender);
    assert_eq!(saved.ack, 4);
    Ok(())
}
