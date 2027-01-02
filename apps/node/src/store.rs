use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::federation::Capability;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use iroh::{EndpointId, SecretKey};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[path = "bot_messages.rs"]
pub(crate) mod bot_messages;
#[path = "bot_ui.rs"]
pub(crate) mod bot_ui;
#[path = "contact_store.rs"]
mod contact_store;
#[path = "group_contacts.rs"]
mod group_contacts;
#[path = "pilot.rs"]
pub(crate) mod pilot;
pub use contact_store::ContactState;
#[path = "accounts.rs"]
mod accounts;
pub use accounts::{NewAccount, SessionFinish};
#[path = "activity.rs"]
pub mod activity;
#[path = "bot_ui_device.rs"]
pub(crate) mod bot_ui_device;
#[path = "calls.rs"]
pub(crate) mod calls;
#[path = "deletions.rs"]
mod deletions;
#[path = "drafts.rs"]
mod drafts;
#[path = "edits.rs"]
mod edits;
#[path = "mentions.rs"]
mod mentions;
#[path = "transcript_peer.rs"]
pub(crate) mod transcript_peer;
#[path = "transcripts.rs"]
pub(crate) mod transcripts;
pub use edits::EditRequest;
pub(crate) use mentions::Mention;
#[path = "forward.rs"]
mod forward;
#[path = "group_activity.rs"]
pub mod group_activity;
#[path = "group_device.rs"]
pub(crate) mod group_device;
#[path = "groups.rs"]
pub(crate) mod groups;
#[path = "images.rs"]
pub mod images;
#[path = "large_files.rs"]
pub(crate) mod large_files;
#[path = "link_previews.rs"]
mod link_previews;
pub(crate) use link_previews::LegacyPreview;
#[path = "media.rs"]
mod media;
#[path = "media_quality.rs"]
mod media_quality;
#[path = "mutes.rs"]
mod mutes;
#[path = "news.rs"]
mod news;
#[path = "peer_media.rs"]
pub(crate) mod peer_media;
#[path = "pins.rs"]
mod pins;
#[path = "presence.rs"]
mod presence;
#[path = "push.rs"]
pub mod push;
#[path = "reactions.rs"]
mod reactions;
#[path = "repair.rs"]
pub mod repair;
#[cfg(test)]
#[path = "retirement_tests.rs"]
mod retirement_tests;
#[path = "typing.rs"]
mod typing;

pub fn valid_name(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 100 && !s.chars().any(char::is_control)
}

pub(crate) fn valid_display_name(name: &str) -> bool {
    use icu_properties::{CodePointMapData, props::GeneralCategory};
    let categories = CodePointMapData::<GeneralCategory>::new();
    valid_name(name)
        && name
            .chars()
            .any(|c| !c.is_whitespace() && categories.get(c) != GeneralCategory::Format)
        && !name.contains([
            '\u{061c}', '\u{200e}', '\u{200f}', '\u{2028}', '\u{2029}', '\u{fffd}',
        ])
        && !name
            .chars()
            .any(|c| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn new_token() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("no entropy"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

#[derive(Clone, Serialize)]
pub struct Person {
    pub id: EndpointId,
    pub name: String,
}

#[derive(Serialize)]
pub struct PendingContact {
    pub id: EndpointId,
    pub name: String,
    #[serde(rename = "viaGroup", skip_serializing_if = "Option::is_none")]
    pub via_group: Option<String>,
}

#[derive(Serialize)]
pub struct Contact {
    pub id: EndpointId,
    pub name: String,
    pub deleted: bool,
    #[serde(rename = "connectedAt", skip_serializing_if = "Option::is_none")]
    pub connected_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot: Option<bot_messages::BotContact>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageRef {
    pub sender: EndpointId,
    pub id: Uuid,
}

impl MessageRef {
    // Message IDs are scoped to the sender. A reference may point in either
    // direction, but only within this exact conversation.
    fn check(&self, db: &Connection, me: EndpointId, peer: EndpointId) -> Result<()> {
        let recipient = if self.sender == me {
            peer
        } else {
            ensure!(self.sender == peer, Denied::Invalid);
            me
        };
        ensure!(
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE sender=? AND id=? AND recipient=?)",
                params![
                    self.sender.to_string(),
                    self.id.to_string(),
                    recipient.to_string()
                ],
                |r| r.get::<_, bool>(0),
            )?,
            Denied::Invalid
        );
        Ok(())
    }
}

pub(crate) struct Outgoing {
    // Device-only consent snapshot, never part of the immutable event.
    pub(crate) voice_transcript_revision: Option<i64>,
    pub(crate) mentions: Vec<Mention>,
    pub(crate) body: String,
    pub(crate) reply_to: Option<MessageRef>,
    pub(crate) image: Option<images::Upload>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub version: u8,
    pub id: Uuid,
    pub sender: EndpointId,
    pub recipient: EndpointId,
    pub sequence: i64,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<images::Dimensions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<MessageRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forwarded_from: Option<String>,
    pub created_at: i64,
}

pub const MAX_HEADER: usize = 32 * 1024;

// Text events keep their original bytes. JSON cannot contain a literal NUL,
// so the first NUL unambiguously separates a v2 header and its raw attachment.
pub fn split_event(bytes: &[u8]) -> Result<(&[u8], Option<&[u8]>)> {
    let (header, jpeg) = match bytes.iter().position(|b| *b == 0) {
        Some(at) => (&bytes[..at], Some(&bytes[at + 1..])),
        None => (bytes, None),
    };
    ensure!(header.len() <= MAX_HEADER, "oversized message header");
    Ok((header, jpeg))
}

fn event_bytes(row: &rusqlite::Row<'_>) -> rusqlite::Result<Vec<u8>> {
    let mut wire: Vec<u8> = row.get(0)?;
    if let rusqlite::types::ValueRef::Blob(bytes) = row.get_ref(1)? {
        wire.reserve(1 + bytes.len());
        wire.push(0);
        wire.extend_from_slice(bytes);
    }
    Ok(wire)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_transcript: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub needs_voice_transcript: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<Mention>,
    pub id: Uuid,
    pub sender: EndpointId,
    pub recipient: EndpointId,
    pub body: String,
    #[serde(flatten)]
    pub media: Option<images::Media>,
    pub created_at: i64,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edited_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<MessageRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forwarded_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reactions: Option<reactions::Pair>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption_reactions: Option<reactions::Pair>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_preview: Option<link_previews::Preview>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub link_preview_removed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submission_id: Option<String>,
}

impl Message {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let wire: Vec<u8> = row.get(0)?;
        let event: Event = serde_json::from_slice(&wire).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Blob, e.into())
        })?;
        let body = row.get::<_, Option<String>>(10)?.unwrap_or(event.body);
        Ok(Self {
            mentions: mentions::decode(row.get(18)?)?,
            voice_transcript: row.get(19)?,
            needs_voice_transcript: row
                .get::<_, Option<i64>>(20)?
                .is_some_and(|expires| expires > now()),
            id: event.id,
            sender: event.sender,
            recipient: event.recipient,
            caption_reactions: if body.trim().is_empty() {
                None
            } else {
                reactions::Pair::read(row, 16, 23)?
            },
            body,
            edited_at: row.get(11)?,
            media: event.image.map(Into::into),
            reply_to: event.reply_to,
            forwarded_from: event.forwarded_from,
            reactions: reactions::Pair::read(row, 4, 21)?,
            link_preview: link_previews::Preview::from_row(row, 6)?,
            link_preview_removed: row.get(9)?,
            created_at: event.created_at,
            status: row.get(1)?,
            read_at: row.get(15)?,
            submission_id: row.get(2)?,
        })
    }
}

#[derive(Serialize)]
pub struct Page {
    #[serde(rename = "supportsVoiceTranscripts")]
    pub supports_voice_transcripts: bool,
    #[serde(rename = "voiceTranscriptSharing")]
    pub voice_transcript_sharing: transcripts::Sharing,
    #[serde(rename = "callsVersion")]
    calls_version: u8,
    #[serde(rename = "callsMedia")]
    calls_media: u8,
    #[serde(rename = "callsContinuation")]
    calls_continuation: u8,
    #[serde(rename = "callsRevision")]
    calls_revision: u64,
    #[serde(rename = "nodeRole")]
    node_role: crate::bots::roles::Role,
    #[serde(rename = "adminNodeUpdates", skip_serializing_if = "Option::is_none")]
    admin_node_updates: Option<serde_json::Value>,
    #[serde(rename = "nodeUpdates", skip_serializing_if = "Option::is_none")]
    node_updates: Option<serde_json::Value>,
    #[serde(rename = "adminSignIn", skip_serializing_if = "Option::is_none")]
    admin_sign_in: Option<crate::bots::sign_in::AdminSignIn>,
    pub account: Person,
    #[serde(rename = "canEditName")]
    pub can_edit_name: bool,
    #[serde(rename = "canSaveMessages")]
    pub can_save_messages: bool,
    #[serde(rename = "canForward")]
    pub can_forward: bool,
    #[serde(rename = "nodeVersion")]
    pub node_version: &'static str,
    // Ephemeral hint only. The durable message cursor still governs replay.
    #[serde(rename = "wakeRevision")]
    pub wake_revision: u64,
    #[serde(rename = "canReact")]
    pub can_react: bool,
    #[serde(rename = "supportsCaptionReactions")]
    pub supports_caption_reactions: bool,
    #[serde(rename = "supportsMultipleReactions")]
    pub supports_multiple_reactions: bool,
    #[serde(rename = "supportsMentions")]
    pub supports_mentions: bool,
    #[serde(rename = "canReadTime")]
    pub can_read_time: bool,
    #[serde(rename = "quickReactions")]
    pub quick_reactions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pins: Option<pins::Snapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mutes: Option<mutes::Snapshot>,
    #[serde(rename = "canReorderPins")]
    pub can_reorder_pins: bool,
    #[serde(rename = "pinLayout", skip_serializing_if = "Option::is_none")]
    pub pin_layout: Option<pins::Layout>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forwarding: Option<forward::Preference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub news: Option<news::Snapshot>,
    #[serde(rename = "mediaQuality", skip_serializing_if = "Option::is_none")]
    pub media_quality: Option<media_quality::Snapshot>,
    #[serde(rename = "draftRevision", skip_serializing_if = "Option::is_none")]
    pub draft_revision: Option<i64>,
    #[serde(rename = "botUiRevision", skip_serializing_if = "Option::is_none")]
    pub bot_ui_revision: Option<i64>,
    #[serde(rename = "canLinkPreview")]
    pub can_link_preview: bool,
    #[serde(rename = "canRichLinkPreview")]
    pub can_rich_link_preview: bool,
    #[serde(rename = "canSavedLinkPreview")]
    pub can_saved_link_preview: bool,
    #[serde(rename = "canSocialLinkPreview")]
    pub can_social_link_preview: bool,
    #[serde(rename = "canMapLinkPreview")]
    pub can_map_link_preview: bool,
    #[serde(rename = "canPublicLinkPreview")]
    pub can_public_link_preview: bool,
    #[serde(rename = "canSendImages")]
    pub can_send_images: bool,
    #[serde(rename = "canSendPngPhotos")]
    pub can_send_png_photos: bool,
    #[serde(rename = "canReadEditAlerts")]
    pub can_read_edit_alerts: bool,
    #[serde(rename = "canSendVideos")]
    pub can_send_videos: bool,
    #[serde(rename = "supportsVoiceWaveforms")]
    pub supports_voice_waveforms: bool,
    #[serde(rename = "canSendAttachments")]
    pub can_send_attachments: bool,
    #[serde(rename = "canEdit")]
    pub can_edit: bool,
    #[serde(rename = "canDelete")]
    pub can_delete: bool,
    #[serde(rename = "canReply")]
    pub can_reply: bool,
    #[serde(rename = "canBots")]
    pub can_bots: bool,
    #[serde(rename = "canReactToBots")]
    pub can_react_to_bots: bool,
    #[serde(rename = "canGroups")]
    pub can_groups: bool,
    #[serde(rename = "canRequestGroupContacts")]
    pub can_request_group_contacts: bool,
    #[serde(rename = "canCreateGroupPhoto")]
    pub can_create_group_photo: bool,
    #[serde(rename = "canInviteGuest")]
    pub can_invite_guest: bool,
    #[serde(rename = "canEnablePush")]
    pub can_enable_push: bool,
    #[serde(rename = "canPreviewPush")]
    pub can_preview_push: bool,
    #[serde(rename = "canSyncInbox")]
    pub can_sync_inbox: bool,
    #[serde(rename = "unreadCount")]
    pub unread_count: i64,
    #[serde(rename = "unreadByPeer")]
    pub unread_by_peer: std::collections::HashMap<String, i64>,
    #[serde(rename = "unreadRevision")]
    pub unread_revision: i64,
    #[serde(rename = "unreadIds", skip_serializing_if = "Option::is_none")]
    pub unread_ids: Option<std::collections::HashMap<String, Vec<String>>>,
    #[serde(rename = "quietPeers", skip_serializing_if = "Vec::is_empty")]
    pub quiet_peers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inbox: Option<push::Inbox>,
    #[serde(rename = "reactionAlerts")]
    pub reaction_alerts: Vec<push::ReactionAlert>,
    pub typing: Vec<EndpointId>,
    #[serde(rename = "typingRemainingMs")]
    pub typing_remaining_ms: std::collections::BTreeMap<EndpointId, u64>,
    pub online: Vec<EndpointId>,
    #[serde(rename = "lastSeenMinutes")]
    pub last_seen_minutes: std::collections::HashMap<String, u64>,
    pub photos: std::collections::HashMap<String, i64>,
    pub bios: std::collections::HashMap<String, String>,
    pub contacts: Vec<Contact>,
    pub incoming: Vec<PendingContact>,
    pub outgoing: Vec<PendingContact>,
    pub messages: Vec<Message>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub deletions: Vec<deletions::Deletion>,
    pub cursor: i64,
    #[serde(rename = "rewindFrom", skip_serializing_if = "Option::is_none")]
    pub rewind_from: Option<i64>,
    pub more: bool,
}

pub struct Store {
    pub account: Person,
    pub key: SecretKey,
    db: Connection,
    wake: tokio::sync::watch::Sender<u64>,
    calls_revision: std::cell::Cell<u64>,
    calls_missed: std::cell::Cell<Option<i64>>,
    registration: accounts::Registration,
    activity: activity::Activity,
    presence: presence::Presence,
    group_activity: group_activity::Activity,
    repair_due: std::collections::HashSet<EndpointId>,
    // Present only on the owner's archive. Member endpoints cannot route
    // enrollment operations to other accounts on the node.
    pub people: Option<crate::node::People>,
    pub bots: Option<crate::bots::Hub>,
    bot_wake_pending: std::cell::Cell<bool>,
    group_bot_typing:
        std::collections::HashMap<EndpointId, bot_messages::group_progress::GroupHint>,
    bot_typing: std::collections::HashMap<EndpointId, bot_messages::BotTyping>,
    inviter: Option<(EndpointId, Shared)>,
    challenges: accounts::Challenges,
}

// Run SQLite operations on blocking threads. Never hold the connection over a network await.
#[derive(Clone)]
pub struct Shared {
    calls: Arc<Mutex<calls::Hub>>,
    store: Arc<Mutex<Store>>,
    probe: Option<crate::federation::CapabilityProbe>,
    // Installed only on the authenticated device protocol listener.
    pub(crate) observer: Option<iroh::Endpoint>,
}

pub(crate) struct WeakShared(
    std::sync::Weak<Mutex<Store>>,
    std::sync::Weak<Mutex<calls::Hub>>,
);

impl WeakShared {
    pub(crate) fn upgrade(&self) -> Option<Shared> {
        Some(Shared {
            store: self.0.upgrade()?,
            calls: self.1.upgrade()?,
            probe: None,
            observer: None,
        })
    }
}

impl Shared {
    pub(crate) fn downgrade(&self) -> WeakShared {
        WeakShared(Arc::downgrade(&self.store), Arc::downgrade(&self.calls))
    }

    pub fn new(store: Store) -> Self {
        Self {
            calls: store
                .inviter
                .as_ref()
                .map(|(_, owner)| owner.calls.clone())
                .unwrap_or_default(),
            store: Arc::new(Mutex::new(store)),
            probe: None,
            observer: None,
        }
    }

    pub fn with_federation(
        mut self,
        endpoint: iroh::Endpoint,
        relays: pepper_relays::Relays,
    ) -> Self {
        self.probe = Some(crate::federation::CapabilityProbe(endpoint, relays));
        self
    }

    pub(crate) async fn require_capability(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<()> {
        use crate::device::updates::MediaWrites;
        match capability {
            Capability::ExtendedMedia => ensure!(
                MediaWrites::current() >= MediaWrites::Extended,
                Denied::MediaUpdating
            ),
            Capability::LargeVideo => ensure!(
                MediaWrites::current() >= MediaWrites::LargeVideo,
                Denied::MediaUpdating
            ),
            Capability::PairedMedia => ensure!(
                MediaWrites::current() >= MediaWrites::Paired,
                Denied::MediaUpdating
            ),
            _ => (),
        }
        if !peers.is_empty() {
            self.probe
                .as_ref()
                .ok_or_else(|| capability.unavailable())?
                .check(peers, capability)
                .await?;
        }
        Ok(())
    }

    // The sole optional wire feature for a new photo is PNG. No other
    // capability failure permits substituting or enqueueing different media.
    async fn needs_jpeg_fallback(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<bool> {
        match self.require_send_media(peers, capability).await {
            Ok(()) => Ok(false),
            Err(error)
                if capability == Capability::PngPhotos
                    && matches!(
                        error.downcast_ref::<Denied>(),
                        Some(Denied::PngPhotosUnavailable)
                    ) =>
            {
                Ok(true)
            }
            Err(error) => Err(error),
        }
    }

    pub(crate) async fn check_attachment(
        &self,
        token: String,
        peer: EndpointId,
        submission: Uuid,
        upload: images::Upload,
    ) -> Result<images::Upload> {
        // A retry of an accepted submission must work even when the
        // destination is offline. submit_message still verifies its bytes.
        let (upload, capability) = self
            .with_store(move |s| {
                s.authorize(&token)?;
                // Saved Messages and owner-to-bot attachments never leave this node.
                if peer == s.account.id {
                    return Ok((upload, None));
                }
                if s.has_bot_contact(peer)? {
                    ensure!(upload.is_photo() || upload.is_voice(), Denied::BotTextOnly);
                    return Ok((upload, None));
                }
                ensure!(s.trusted(peer)?, Denied::Unknown);
                let accepted = s.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE submission_id=?)",
                    [submission.to_string()],
                    |r| r.get::<_, bool>(0),
                )?;
                let capability = if accepted {
                    None
                } else {
                    s.upload_capability(&upload)?
                };
                Ok((upload, capability))
            })
            .await?;
        if let Some(required) = capability
            && self.needs_jpeg_fallback(vec![peer], required).await?
        {
            return Ok(upload.into_jpeg_fallback());
        }
        Ok(upload)
    }

    // Two independent SQLite archives cannot commit atomically in WAL mode.
    // The durable handoff survives a crash between writes. Only this path
    // takes two locks, always member then owner, so neither can be deleted
    // between checking for retirement and inserting the reciprocal contact.
    pub async fn finish_join(&self) -> Result<()> {
        self.run(|member| {
            let Some((owner, target)) = &member.inviter else {
                return Ok(());
            };
            let pending: Option<String> = member
                .db
                .query_row("SELECT owner FROM pending_owner_contact", [], |row| {
                    row.get(0)
                })
                .optional()?;
            let Some(id) = pending else { return Ok(()) };
            let owner_id = *owner;
            ensure!(
                id == owner_id.to_string() && owner_id != member.account.id,
                "unexpected owner for pending contact"
            );
            if member.is_deleted()? {
                return Ok(());
            }
            let owner = target
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("owner lock failed"))?;
            ensure!(owner.account.id == owner_id, "unexpected owner archive");
            if owner.is_deleted()? {
                drop(owner);
                return member.retire_peer(owner_id);
            }
            if !owner.retired(member.account.id)? && !member.retired(owner_id)? {
                insert_contact(&owner.db, &member.account)?;
                owner.notify_devices();
            }
            member.db.execute(
                "DELETE FROM pending_owner_contact WHERE owner=?",
                [owner_id.to_string()],
            )?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn with_store<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let shared = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut store = shared
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("database lock failed"))?;
            f(&mut store)
        })
        .await?
    }

    pub async fn sync_device(
        &self,
        token: String,
        after: i64,
        unread_revision: Option<i64>,
    ) -> Result<Page> {
        // Issuing a cursor is private to this device. It must not wake every
        // other device (or invalidate the wake revision in this very page).
        self.with_store(move |store| {
            let mut page = store.sync_device(&token, after)?;
            // Only this authenticated device route includes the temporary
            // sign-in message. It never enters history, push or federation.
            use crate::bots::roles::Role;
            page.node_role = store.node_role()?;
            if page.node_role != Role::Member
                && let Some(hub) = &store.bots
            {
                page.admin_sign_in = hub.pending_code(store.account.id)?;
                let status = crate::device::updates::update_status();
                if page.node_role == Role::Owner {
                    page.node_updates = status;
                } else {
                    page.admin_node_updates = status;
                }
            }
            // Don't repeat the unread window during catch-up or idle polling.
            if !page.more && unread_revision != Some(page.unread_revision) {
                page.unread_ids = Some(store.recent_unread_ids()?);
            }
            Ok(page)
        })
        .await
    }

    pub async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        self.with_store(move |store| {
            let before = store.db.total_changes();
            let result = f(store);
            // Notify after the transaction, under the same lock used to take a
            // sync snapshot. A rolled-back write can at worst cause a refresh.
            if store.db.total_changes() != before {
                store.notify_devices();
            }
            result
        })
        .await
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Denied {
    #[error("Call unavailable")]
    CallUnavailable,
    #[error("Registration is closed")]
    Closed,
    #[error("Registration password required")]
    Password,
    #[error(
        "Could not confirm file and voice support. Check that all recipient nodes are online and updated, then retry."
    )]
    AttachmentsUnavailable,
    #[error(
        "Couldn’t confirm support for larger photos and videos. Check that everyone’s node is online and up to date."
    )]
    ExtendedMediaUnavailable,
    #[error("The node is finishing an update. Try sending this media again shortly.")]
    MediaUpdating,
    #[error(
        "Could not confirm PNG photo support. Check that all recipient nodes are online and updated, then retry."
    )]
    PngPhotosUnavailable,
    #[error("Update every member’s node to use group bots.")]
    GroupBotsUnavailable,
    #[error(
        "Only the group creator can add an eligible bot or app. Only its host can approve access or updates."
    )]
    GroupBotAuthority,
    #[error("Approve access for this group before adding the bot or app.")]
    GroupBotApproval,
    #[error("The group or bot access changed. Refresh and review again.")]
    GroupBotStale,
    #[error("Update the nodes of group members and invitees to support this action.")]
    GroupBotIncompatible,
    #[error(
        "Couldn’t reach every member’s node. Check pending invites and try again when everyone’s node is online."
    )]
    GroupBotUnreachable,
    #[error("This invitation changed or was already used. Refresh the group before trying again.")]
    GroupBotConflict,
    #[error("This bot can’t receive this type of message.")]
    BotTextOnly,
    #[error("This conversation is app-only. Open the app in an updated version of Pepper.")]
    BotAppOnly,
    #[error("This bot is unavailable.")]
    BotUnavailable,
    #[error("Bot post not found")]
    BotPostMissing,
    #[error("Update every member’s node to edit bot posts.")]
    BotEditUnsupported,
    #[error(
        "Could not confirm caption reactions. Make sure group members’ nodes are online and updated."
    )]
    CaptionReactionsUnavailable,
    #[error("You can add up to 8 reactions to this message. Remove one to add another.")]
    ReactionLimit,
    #[error(
        "Could not confirm forwarding support. Check that all recipient nodes are online and updated, then retry."
    )]
    ForwardsUnavailable,
    #[error("This message changed or is no longer available. Select it again.")]
    StaleForward,
    #[error("Invalid activity or attachment")]
    Invalid,
    #[error("Attachment not found")]
    NoImage,
    #[error("Upload the attachment to send this message")]
    UploadRequired,
    #[error("That display name is already in use")]
    NameTaken,
    #[error("Invalid display name")]
    Name,
    #[error("Passkey already set")]
    Registered,
    #[error("Could not verify the passkey or the request expired")]
    Passkey,
    #[error("Too many accounts or outstanding requests")]
    Capacity,
    #[error("Invalid, expired or conflicting contact request")]
    Contact,
    #[error("Too many pending contact invitations or requests")]
    ContactLimit,
    #[error("Invalid or expired invitation")]
    Invite,
    #[error("Device is not authorized")]
    Auth,
    #[error("Only a device of the node owner can add a person")]
    Owner,
    #[error("Only the node owner can manage updates")]
    NodeOwner,
    #[error("Only the node owner can edit a bot hosted here")]
    BotOwner,
    #[error("This bot profile has changed. Refresh and try again.")]
    StaleBotProfile,
    #[error("Unknown contact")]
    Unknown,
    #[error("Message must be nonblank and at most 4000 bytes")]
    Body,
    #[error("Submission ID already used for another message")]
    Conflict,
    #[error("This message was edited on another device")]
    StaleEdit,
    #[error("Node outbox is full")]
    Full,
}

fn valid_body(body: &str, image: bool) -> bool {
    (image || !body.trim().is_empty()) && body.len() <= 4000
}

fn insert_contact(db: &Connection, person: &Person) -> Result<()> {
    // A retry must preserve any label the user has already chosen.
    db.execute(
        "INSERT INTO peers(id,name) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
        params![person.id.to_string(), person.name],
    )?;
    Ok(())
}

impl Store {
    fn maintain_media_db(db: &Connection) {
        if let Err(e) = media::maintain(db) {
            eprintln!("Media migration deferred: {e}");
        }
        if let Err(e) = large_files::maintain(db) {
            eprintln!("File cleanup deferred: {e}");
        }
    }

    pub(crate) fn maintain_media(&mut self) -> Result<()> {
        Self::maintain_media_db(&self.db);
        Ok(())
    }

    pub fn open(data: &Path, initialize: Option<&str>) -> Result<Self> {
        Self::open_with_key(data, initialize.map(|name| (name, SecretKey::generate())))
    }

    pub(crate) fn check_writable(&mut self) -> Result<()> {
        // Exercise the same writer and WAL as a send, without creating a sync event.
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure!(
            tx.execute("UPDATE account SET name=name WHERE singleton=1", [])? == 1,
            "missing account"
        );
        tx.rollback()?;
        self.unread_revision()?;
        Ok(())
    }

    pub(crate) fn health(&self) -> Result<serde_json::Value> {
        self.unread_revision()?;
        Ok(serde_json::json!({
            "ok": true, "version": env!("CARGO_PKG_VERSION"),
            "id": self.account.id, "busy": crate::runtime::busy()
        }))
    }

    // The SQLite application ID identifies the passkey domain. The schema
    // version alone cannot distinguish archives for different applications.
    const APPLICATION_ID: i32 = i32::from_be_bytes(*b"PPPR");

    pub(crate) fn require_archive(db: &Connection) -> Result<()> {
        let id: i32 = db.query_row("PRAGMA application_id", [], |row| row.get(0))?;
        ensure!(
            id == Self::APPLICATION_ID
                && !db.table_exists(None, "pepper_passkey")?
                && !db.table_exists(None, "pepper_devices")?,
            "incompatible Pepper archive: check the data directory and node version"
        );
        Ok(())
    }

    pub fn open_with_key(data: &Path, initialize: Option<(&str, SecretKey)>) -> Result<Self> {
        if let Some((name, _)) = &initialize {
            ensure!(valid_name(name), "invalid display name");
            DirBuilder::new().recursive(true).mode(0o700).create(data)?;
        }
        let dir = fs::symlink_metadata(data)?;
        ensure!(
            dir.is_dir() && dir.permissions().mode() & 0o077 == 0,
            "use a private data directory (chmod 700)"
        );
        let path = data.join("node.sqlite");
        if initialize.is_some() {
            fs::File::create_new(&path).context("refusing to overwrite an existing node")?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        }
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        if initialize.is_none() {
            // Check before switching journal modes, migrations, or cleanup.
            Self::require_archive(&db)?;
        }
        db.execute_batch("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON;")?;
        if let Some((name, key)) = initialize {
            let tx = db.transaction()?;
            tx.pragma_update(None, "application_id", Self::APPLICATION_ID)?;
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.execute(
                "INSERT INTO account VALUES (1,?,?)",
                params![name, key.to_bytes()],
            )?;
            tx.commit()?;
        }
        let version = db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?;
        ensure!(matches!(version, 2..=4), "unsupported database version");
        db.pragma_update(None, "foreign_keys", true)?;
        db.execute_batch(contact_store::SCHEMA)?;
        db.execute_batch(deletions::SCHEMA)?;
        db.pragma_update(None, "secure_delete", true)?;
        activity::initialize(&mut db)?;
        db.execute_batch(reactions::SCHEMA)?;
        db.execute_batch(link_previews::SCHEMA)?;
        db.execute_batch(edits::SCHEMA)?;
        db.execute_batch(repair::SCHEMA)?;
        db.execute_batch(groups::SCHEMA)?;
        db.execute_batch(peer_media::SCHEMA)?;
        db.execute_batch(transcripts::SCHEMA)?;
        if !db.column_exists(None, "group_bot_receipts", "message")? {
            db.execute_batch("ALTER TABLE group_bot_receipts ADD COLUMN message TEXT;")?;
        }
        if !db.column_exists(None, "group_chats", "bot_edit_clock")? {
            db.execute_batch(
                "ALTER TABLE group_chats ADD COLUMN bot_edit_clock INTEGER NOT NULL DEFAULT 0;",
            )?;
        }
        // Only the creator's archive knows when a group was made. Leave old
        // groups undated so upgrading never moves them up the inbox.
        if !db.column_exists(None, "group_chats", "created")? {
            db.execute_batch("ALTER TABLE group_chats ADD COLUMN created INTEGER;")?;
        }
        db.execute_batch(mentions::SCHEMA)?;
        if !db.column_exists(None, "message_edits", "mentions")? {
            db.execute_batch("ALTER TABLE message_edits ADD COLUMN mentions TEXT;")?;
        }
        db.execute_batch(pins::SCHEMA)?;
        if !db.column_exists(None, "account", "pins_as_rows")? {
            let tx = db.transaction()?;
            tx.execute_batch(
                "ALTER TABLE account ADD COLUMN pins_as_rows INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE devices ADD COLUMN pin_layout_ack INTEGER NOT NULL DEFAULT 0;",
            )?;
            tx.commit()?;
        }
        db.execute_batch(drafts::SCHEMA)?;
        db.execute_batch(include_str!("calls.sql"))?;
        if !db.column_exists(None, "call_history", "mode")? {
            db.execute_batch("ALTER TABLE call_history ADD COLUMN mode TEXT NOT NULL DEFAULT 'voice' CHECK(mode IN ('voice','video'));")?;
        }
        db.execute_batch(bot_messages::SCHEMA)?;
        db.execute_batch(bot_ui::SCHEMA)?;
        db.execute_batch(group_contacts::SCHEMA)?;
        db.execute_batch(bot_messages::feedback::SCHEMA)?;
        // Events queued before the upgrade must stay reply-only.
        if !db.column_exists(None, "group_bot_triggers", "destination")? {
            db.execute_batch(
                "ALTER TABLE group_bot_triggers ADD COLUMN destination TEXT
                 REFERENCES group_bot_destinations(destination) ON DELETE SET NULL;",
            )?;
        }
        reactions::initialize_ranking(&db)?;
        db.execute_batch(bot_ui_device::SCHEMA)?;
        db.execute_batch(include_str!("group_apps.sql"))?;
        db.execute_batch(mutes::SCHEMA)?;
        db.execute_batch(forward::SCHEMA)?;
        db.execute_batch(images::FALLBACK_SCHEMA)?;
        if !db.column_exists(None, "account", "hide_forward_sender")? {
            let tx = db.transaction()?;
            tx.execute_batch(
                "ALTER TABLE account ADD COLUMN hide_forward_sender INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE devices ADD COLUMN forwarding_ack INTEGER NOT NULL DEFAULT 0;",
            )?;
            tx.commit()?;
        }
        if !db.column_exists(None, "account", "news_subscribed")? {
            let tx = db.transaction()?;
            tx.execute_batch(news::MIGRATION)?;
            tx.commit()?;
        }
        if !db.column_exists(None, "account", "photo_quality")? {
            let tx = db.transaction()?;
            tx.execute_batch(media_quality::MIGRATION)?;
            tx.commit()?;
        }
        if !db.column_exists(None, "group_messages", "forwarded_from")? {
            db.execute_batch("ALTER TABLE group_messages ADD COLUMN forwarded_from TEXT;")?;
        }
        for table in ["link_previews", "group_changes"] {
            if !db.column_exists(None, table, "thumbnail")? {
                db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN thumbnail TEXT;"))?;
            }
        }
        if version == 2 {
            media::migrate(&mut db)?;
        }
        media::upgrade(&mut db)?;
        // A failed conversion keeps the previous copy authoritative. A full
        // disk or a pending cleanup must not block opening the chat archive.
        Self::maintain_media_db(&db);
        group_activity::initialize(&db)?;
        db.execute_batch(transcript_peer::SCHEMA)?;
        activity::human_profiles::prune(&db)?;
        push::initialize(&mut db)?;
        let (name, secret) = db.query_row("SELECT name, secret FROM account", [], |row| {
            Ok((row.get(0)?, row.get::<_, [u8; 32]>(1)?))
        })?;
        let key = SecretKey::from_bytes(&secret);
        let presence = presence::Presence::load(&db)?;
        Ok(Self {
            account: Person {
                id: key.public(),
                name,
            },
            key,
            db,
            wake: tokio::sync::watch::Sender::new(0),
            // Process-local cursors must differ after a restart, even if the
            // first ordinary sync precedes reconciliation of a dropped call.
            calls_revision: std::cell::Cell::new(uuid::Uuid::new_v4().as_u128() as u64 >> 11),
            calls_missed: Default::default(),
            registration: Default::default(),
            activity: Default::default(),
            presence,
            group_activity: Default::default(),
            repair_due: Default::default(),
            people: None,
            bots: None,
            bot_wake_pending: Default::default(),
            group_bot_typing: Default::default(),
            bot_typing: Default::default(),
            challenges: Default::default(),
            inviter: None,
        })
    }

    pub(crate) fn admin_photo(&self) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT photo FROM portraits WHERE id=?",
                [self.account.id.to_string()],
                |row| row.get(0),
            )
            .optional()?
            .flatten())
    }

    pub(crate) fn validate_bot_photo(photo: &Option<String>) -> Result<()> {
        activity::validate_photo(photo)
    }

    pub fn peer(&self, id: EndpointId, name: &str) -> Result<()> {
        ensure!(
            self.account.id != id
                && valid_name(name)
                && !self.retired(id)?
                && !self.is_bot(id)?
                && !self.is_deleted()?,
            "invalid contact"
        );
        self.db.execute(
            "INSERT INTO peers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name",
            params![id.to_string(), name],
        )?;
        Ok(())
    }

    pub fn trusted(&self, id: EndpointId) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?)",
            [id.to_string()],
            |r| r.get(0),
        )?)
    }

    pub fn set_inviter(&mut self, id: EndpointId, owner: Shared) {
        self.inviter = Some((id, owner));
    }

    #[cfg(test)]
    pub fn test_device(&self) -> Result<String> {
        accounts::add_device(&self.db, "test phone")
    }

    pub(crate) fn notify_devices(&self) {
        self.wake.send_modify(|rev| *rev = rev.wrapping_add(1));
    }

    pub fn subscribe(&self, token: &str) -> Result<tokio::sync::watch::Receiver<u64>> {
        self.authorize(token)?;
        Ok(self.wake.subscribe())
    }

    pub fn authorize(&self, token: &str) -> Result<()> {
        ensure!(
            Self::authorized_digest(&self.db, &digest(token.as_bytes()))?,
            Denied::Auth
        );
        Ok(())
    }

    fn authorized_digest(db: &Connection, hash: &[u8; 32]) -> Result<bool> {
        Ok(db.query_row(
            "SELECT EXISTS(SELECT 1 FROM devices WHERE digest=?)",
            [hash],
            |row| row.get(0),
        )?)
    }

    pub fn devices(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self
            .db
            .prepare("SELECT id,label FROM devices ORDER BY rowid")?;
        Ok(stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn revoke(&self, id: &str) -> Result<()> {
        ensure!(
            self.db.execute("DELETE FROM devices WHERE id=?", [id])? == 1,
            "no such device"
        );
        Ok(())
    }

    #[cfg(test)]
    pub fn submit(
        &mut self,
        peer: EndpointId,
        submission: Uuid,
        body: String,
        reply_to: Option<MessageRef>,
    ) -> Result<Message> {
        self.submit_message(peer, submission, body, reply_to, None)
    }

    #[cfg(test)]
    pub fn submit_message(
        &mut self,
        peer: EndpointId,
        submission: Uuid,
        body: String,
        reply_to: Option<MessageRef>,
        image: Option<images::Upload>,
    ) -> Result<Message> {
        self.submit_with_mentions(peer, submission, body, reply_to, image, Vec::new())
    }

    #[cfg(test)]
    pub(crate) fn submit_with_mentions(
        &mut self,
        peer: EndpointId,
        submission: Uuid,
        body: String,
        reply_to: Option<MessageRef>,
        image: Option<images::Upload>,
        mentions: Vec<Mention>,
    ) -> Result<Message> {
        let revision = self
            .has_bot_contact(peer)?
            .then(|| self.bot_access_revision(peer))
            .transpose()?;
        self.submit_direct(
            peer,
            submission,
            Outgoing {
                voice_transcript_revision: None,
                mentions,
                body,
                reply_to,
                image,
            },
            revision.as_deref(),
        )
    }

    // Resolve references against the same visible bytes as submission. A
    // photo's dimensions alone cannot distinguish PNG from legacy JPEG.
    fn upload_capability(&self, upload: &images::Upload) -> Result<Option<Capability>> {
        Ok(if upload.is_large_video() {
            Some(Capability::LargeVideo)
        } else if upload.is_paired() {
            Some(Capability::PairedMedia)
        } else if upload.is_extended() {
            Some(Capability::ExtendedMedia)
        } else if upload.is_large_file() {
            Some(Capability::LargeFiles)
        } else if upload.is_attachment() {
            Some(Capability::Attachments)
        } else if upload.is_png_photo(&self.db)? {
            Some(Capability::PngPhotos)
        } else {
            None
        })
    }

    pub(crate) fn submit_direct(
        &mut self,
        peer: EndpointId,
        submission: Uuid,
        content: Outgoing,
        access_revision: Option<&str>,
    ) -> Result<Message> {
        let tx = rusqlite::Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate)?;
        let message = self.insert_direct(&tx, peer, submission, content, None, access_revision)?;
        tx.commit()?;
        self.wake_bots();
        Ok(message)
    }

    fn insert_direct(
        &self,
        tx: &rusqlite::Transaction<'_>,
        peer: EndpointId,
        submission: Uuid,
        content: Outgoing,
        forwarded_from: Option<String>,
        access_revision: Option<&str>,
    ) -> Result<Message> {
        let Outgoing {
            voice_transcript_revision,
            mentions,
            body,
            reply_to,
            image,
        } = content;
        ensure!(valid_body(&body, image.is_some()), Denied::Body);
        // Local device submissions can target their own archive. Self is
        // deliberately never a peer, including for repair and federation.
        let local = peer == self.account.id;
        let bot = !local && self.has_bot_contact(peer)?;
        ensure!(bot || access_revision.is_none(), Denied::BotUnavailable);
        ensure!(local || bot || self.trusted(peer)?, Denied::Unknown);
        ensure!(
            !bot || (image
                .as_ref()
                .is_none_or(|item| item.is_photo() || (item.is_voice() && body.is_empty()))
                && forwarded_from.is_none()),
            Denied::BotTextOnly
        );
        mentions::validate(&body, &mentions, |id| !local && id == peer)?;
        let submission_key = submission.to_string();
        ensure!(
            !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages JOIN dm_deletions USING(sender,id)
                 WHERE submission_id=?)",
                [&submission_key],
                |r| r.get::<_, bool>(0)
            )?,
            Denied::Conflict
        );
        let lookup = || {
            tx.query_row(
                &format!("{} WHERE m.submission_id=?", activity::MESSAGES),
                [&submission_key],
                Message::from_row,
            )
        };
        let prior = lookup().optional()?;
        let image = image
            .map(|image| {
                image.decode_for_send(tx, "", self.account.id, submission, prior.is_some())
            })
            .transpose()?;
        let dimensions = image.as_ref().map(|(size, _)| size.clone());
        if let Some(message) = prior {
            // A retry of the original submission must survive a later edit
            // from another device. Return the current message on success.
            let same_body = if message.edited_at.is_some() {
                let wire: Vec<u8> = tx.query_row(
                    "SELECT wire FROM messages WHERE submission_id=?",
                    [&submission_key],
                    |r| r.get(0),
                )?;
                serde_json::from_slice::<Event>(&wire)?.body == body
            } else {
                message.body == body
            };
            ensure!(
                same_body
                    && mentions
                        == mentions::decode(
                            tx.query_row(
                                "SELECT spans FROM message_mentions WHERE sender=? AND id=?",
                                params![message.sender.to_string(), message.id.to_string()],
                                |r| r.get(0)
                            )
                            .optional()?
                        )?
                    && message.recipient == peer
                    && message.reply_to == reply_to
                    && message.forwarded_from == forwarded_from
                    && message.media == dimensions.map(Into::into),
                Denied::Conflict
            );
            if let Some((_, bytes)) = image {
                ensure!(
                    tx.query_row(
                        "SELECT jpeg=? FROM message_images WHERE sender=? AND id=?",
                        params![bytes, message.sender.to_string(), message.id.to_string()],
                        |row| row.get::<_, bool>(0)
                    )?,
                    Denied::Conflict
                );
            }
            return Ok(message);
        }
        if let Some(target) = reply_to {
            target.check(tx, self.account.id, peer)?;
        }
        if let Some((metadata, manifest)) = &image {
            metadata.require_writable()?;
            if metadata.is_large_file() {
                metadata.require_complete(tx, manifest)?;
            }
        }
        let status = if bot {
            "saved"
        } else if local {
            "delivered"
        } else {
            // A peer may have seen a different or longer outgoing stream.
            // Preserve retries above but block new sends until repaired.
            ensure!(!repair::blocked(tx, peer)?, Denied::Conflict);
            let saved: i64 = tx.query_row(
                "SELECT COUNT(*) FROM messages WHERE status='saved' AND recipient IN (SELECT id FROM peers)",
                [],
                |r| r.get(0),
            )?;
            ensure!(saved < 4096, Denied::Full);
            "saved"
        };
        let sender = self.account.id.to_string();
        let recipient = peer.to_string();
        // Photos in one selection are submitted sequentially. Even if two
        // submissions land in the same millisecond, clients sorting by time
        // should see them in the same order as their federation sequence.
        let (sequence, created_at) = tx
            .query_row(
                "SELECT seq + 1, json_extract(CAST(wire AS TEXT),'$.createdAt') + 1
             FROM messages WHERE sender=? AND recipient=? ORDER BY seq DESC LIMIT 1",
                params![sender, recipient],
                |row| Ok((row.get(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?
            .unwrap_or((1, 0));
        let event = Event {
            version: if image.is_some() { 2 } else { 1 },
            id: images::message_id(self.account.id, &recipient, submission, dimensions.as_ref()),
            sender: self.account.id,
            recipient: peer,
            sequence,
            body,
            image: dimensions,
            forwarded_from,
            reply_to,
            created_at: now().max(created_at),
        };
        let wire = serde_json::to_vec(&event)?;
        tx.execute("INSERT INTO messages VALUES(?,?,?,?,?,?,?,(SELECT COALESCE(MAX(changed),0)+1 FROM messages))",
            params![event.id.to_string(), sender, recipient, sequence, wire, submission_key, status])?;
        if !bot
            && event.forwarded_from.is_none()
            && matches!(
                event.image,
                Some(images::Dimensions::Attachment(
                    images::Attachment::Voice { .. }
                ))
            )
        {
            transcripts::enroll(
                tx,
                &sender,
                &event.id.to_string(),
                &recipient,
                voice_transcript_revision,
            )?;
        }
        if bot {
            if let Some(media) = &event.image {
                let allowed = match media {
                    images::Dimensions::Visual(_) => self.bot_accepts_owner_photos(peer)?,
                    images::Dimensions::Attachment(images::Attachment::Voice { .. }) => {
                        self.bot_accepts_owner_voice(peer)?
                    }
                    _ => false,
                };
                ensure!(allowed, Denied::BotTextOnly);
            }
            self.enqueue_bot_dm(
                peer,
                event.id,
                access_revision.ok_or(Denied::BotUnavailable)?,
            )?;
        }
        mentions::save(tx, &sender, &event.id.to_string(), &mentions)?;
        if let Some((_, jpeg)) = image {
            images::insert(tx, &sender, &event.id.to_string(), &jpeg)?;
        }
        Ok(lookup()?)
    }

    #[cfg(test)]
    pub fn receive(&mut self, remote: EndpointId, wire: &[u8]) -> Result<Uuid> {
        self.receive_event(remote, wire, &[], None)
    }

    pub(crate) fn receive_delivery(
        &mut self,
        remote: EndpointId,
        wire: &[u8],
        spans: &[Mention],
    ) -> Result<Uuid> {
        self.receive_event(remote, wire, spans, None)
    }

    fn receive_event(
        &mut self,
        remote: EndpointId,
        wire: &[u8],
        mentions: &[Mention],
        history: Option<repair::Metadata>,
    ) -> Result<Uuid> {
        ensure!(self.trusted(remote)?, Denied::Unknown);
        let (header, jpeg) = split_event(wire)?;
        let event: Event = match serde_json::from_slice(header) {
            Ok(event) => event,
            Err(_) if jpeg.is_none() && mentions.is_empty() => {
                return self.receive_marker(
                    remote,
                    serde_json::from_slice(header)?,
                    history.is_some(),
                );
            }
            Err(error) => return Err(error.into()),
        };
        ensure!(
            event.sender == remote && event.recipient == self.account.id,
            "invalid envelope"
        );
        ensure!(
            valid_body(&event.body, jpeg.is_some())
                && event
                    .forwarded_from
                    .as_ref()
                    .is_none_or(|name| event.reply_to.is_none() && valid_display_name(name))
                && event.created_at > 0
                && event.created_at <= 253402300799999,
            "invalid message"
        );
        mentions::validate(&event.body, mentions, |id| {
            id == self.account.id && event.forwarded_from.is_none()
        })?;
        let mut thumbnail = images::Thumbnail::default();
        match (event.version, event.image.as_ref(), jpeg) {
            (1, None, None) => (),
            (2, Some(size), Some(bytes)) => {
                size.validate_with_thumbnail(bytes, history.is_none().then_some(&mut thumbnail))?
            }
            _ => anyhow::bail!("invalid photo framing"),
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = event.id.to_string();
        if let Some(previous) = tx
            .query_row(
                "SELECT original_digest FROM dm_deletions WHERE sender=? AND id=?",
                params![remote.to_string(), id],
                |r| r.get::<_, [u8; 32]>(0),
            )
            .optional()?
        {
            ensure!(previous == digest(wire), Denied::Conflict);
            return Ok(event.id);
        }
        let original: Option<Vec<u8>> = tx
            .query_row(
                "SELECT wire,jpeg FROM messages LEFT JOIN message_images USING(sender,id) WHERE sender=? AND id=?",
                params![remote.to_string(), id],
                event_bytes,
            )
            .optional()?;
        if let Some(previous) = original {
            if previous != wire && history.is_none() {
                self.repair_due.insert(remote);
            }
            ensure!(previous == wire, "conflicting event");
            return Ok(event.id);
        }
        if let Some(metadata) = &event.image {
            metadata.require_writable()?;
            if metadata.is_large_file() {
                metadata.complete_with_thumbnail(
                    &tx,
                    jpeg.ok_or(Denied::Invalid)?,
                    history.is_none().then_some(&mut thumbnail),
                )?;
            }
        }
        let sender = remote.to_string();
        let recipient = self.account.id.to_string();
        if event.sequence != next_sequence(&tx, &sender, &recipient)? {
            if history.is_none() {
                self.repair_due.insert(remote);
            }
            anyhow::bail!("sequence gap");
        }
        if let Some(target) = event.reply_to
            && let Err(error) = target.check(&tx, self.account.id, remote)
        {
            if history.is_none() {
                self.repair_due.insert(remote);
            }
            return Err(error);
        }
        tx.execute("INSERT INTO messages VALUES(?,?,?,?,?,NULL,'received',(SELECT COALESCE(MAX(changed),0)+1 FROM messages))",
            params![id, sender, recipient, event.sequence, header])?;
        if let Some(bytes) = jpeg {
            images::insert(&tx, &sender, &id, bytes)?;
        }
        mentions::save(&tx, &sender, &id, mentions)?;
        if let Some(metadata) = history {
            // The sender has a durable acknowledgment for this original.
            // Restoring it must neither enqueue push nor recreate an unread.
            metadata.apply(&tx, self.account.id, remote, event.id)?;
            tx.commit()?;
            return Ok(event.id);
        }
        tx.execute(
            "INSERT INTO unread(entry,sender,id) SELECT revision+1,?,? FROM unread_clock",
            params![sender, id],
        )?;
        let preview = push::Preview::new(&event.body, event.image.as_ref(), Some(&thumbnail));
        push::queue(&tx, now(), &sender, preview, tx.last_insert_rowid())?;
        tx.commit()?;
        self.activity.incoming.remove(&remote);
        Ok(event.id)
    }

    fn people(&self, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Person>> {
        let mut result = Vec::new();
        let mut stmt = self.db.prepare(sql)?;
        let mut rows = stmt.query(args)?;
        while let Some(row) = rows.next()? {
            result.push(Person {
                id: row.get::<_, String>(0)?.parse()?,
                name: row.get(1)?,
            });
        }
        Ok(result)
    }

    fn unread_revision(&self) -> Result<i64> {
        Ok(self
            .db
            .query_row("SELECT revision FROM unread_clock", [], |r| r.get(0))?)
    }

    pub fn sync(&self, after: i64) -> Result<Page> {
        let time = now();
        self.expire_bot_events(time)?;
        // Local reads do not advance the message cursor. Always send the full snapshot.
        let unread_by_peer = self
            .db
            .prepare("SELECT sender,count(*) FROM unread GROUP BY sender")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<std::collections::HashMap<String, i64>>>()?;
        let (online, last_seen_minutes) = self.presence.snapshot(std::time::Instant::now());
        // A worker lease can end concurrently. Capture the revision first
        // so a disconnect during this snapshot always triggers a new sync.
        let wake_revision = *self.wake.borrow();
        let mut typing_remaining_ms = self.typing();
        self.append_bot_typing(&mut typing_remaining_ms, time)?;
        let mut page = Page {
            supports_voice_transcripts: true,
            voice_transcript_sharing: transcripts::sharing(&self.db)?,
            calls_version: 1,
            calls_media: 1,
            calls_continuation: 1,
            calls_revision: self.calls_revision.get(),
            node_role: crate::bots::roles::Role::Member,
            admin_node_updates: None,
            node_updates: None,
            admin_sign_in: None,
            account: self.account.clone(),
            can_edit_name: self.people.is_some() || self.inviter.is_some(),
            can_save_messages: true,
            can_forward: true,
            node_version: env!("CARGO_PKG_VERSION"),
            wake_revision,
            can_react: true,
            supports_caption_reactions: true,
            supports_multiple_reactions: true,
            supports_mentions: true,
            can_read_time: true,
            quick_reactions: reactions::quick(&self.db, self.account.id)?,
            pins: None,
            mutes: None,
            can_reorder_pins: true,
            pin_layout: None,
            forwarding: None,
            news: None,
            media_quality: None,
            draft_revision: None,
            bot_ui_revision: None,
            can_link_preview: true,
            can_rich_link_preview: true,
            can_saved_link_preview: true,
            can_social_link_preview: true,
            can_map_link_preview: true,
            can_public_link_preview: true,
            can_send_images: true,
            can_send_png_photos: true,
            can_read_edit_alerts: true,
            can_send_videos: true,
            supports_voice_waveforms: true,
            can_send_attachments: true,
            can_edit: true,
            can_delete: true,
            can_reply: true,
            can_bots: self.bots.is_some(),
            can_react_to_bots: self.bots.is_some(),
            can_groups: true,
            can_request_group_contacts: true,
            can_create_group_photo: true,
            can_invite_guest: self.people.is_some() && self.registration.enabled,
            can_enable_push: true,
            can_preview_push: true,
            can_sync_inbox: true,
            unread_count: unread_by_peer.values().sum(),
            unread_by_peer,
            unread_revision: self.unread_revision()?,
            unread_ids: None,
            quiet_peers: Vec::new(),
            inbox: None,
            reaction_alerts: Vec::new(),
            typing: typing_remaining_ms.keys().copied().collect(),
            typing_remaining_ms,
            online,
            last_seen_minutes,
            photos: self.photos()?,
            bios: self.bios()?,
            contacts: self.contacts()?,
            incoming: self.pending_contacts(time, true)?,
            outgoing: self.pending_contacts(time, false)?,
            messages: Vec::new(),
            deletions: Vec::new(),
            cursor: after,
            rewind_from: None,
            more: false,
        };
        let mut stmt = self.db.prepare(&format!(
            "{} WHERE m.changed>? ORDER BY m.changed LIMIT 101",
            activity::MESSAGES
        ))?;
        let mut rows = stmt.query([after])?;
        let mut transcript_bytes = 0;
        while let Some(row) = rows.next()? {
            if page.messages.len() + page.deletions.len() == 100
                || transcript_bytes >= transcripts::PAGE_BYTES
            {
                page.more = true;
                break;
            }
            if let Some(id) = row.get::<_, Option<String>>(12)? {
                page.deletions.push(deletions::Deletion {
                    id: id.parse()?,
                    sender: row.get::<_, String>(13)?.parse()?,
                    submission_id: row.get(2)?,
                });
            } else {
                let message = Message::from_row(row)?;
                transcript_bytes += message.voice_transcript.as_ref().map_or(0, String::len);
                page.messages.push(message);
            }
            page.cursor = row.get(3)?;
        }
        Ok(page)
    }

    fn contacts(&self) -> Result<Vec<Contact>> {
        let mut stmt = self.db.prepare(
            "SELECT id,name,0,connected_at FROM peers LEFT JOIN peer_connections ON peer=id
             UNION ALL SELECT id,'Deleted account',1,NULL FROM retired_peers WHERE was_contact
             ORDER BY name,id",
        )?;
        let mut rows = stmt.query([])?;
        let mut contacts = Vec::new();
        while let Some(row) = rows.next()? {
            contacts.push(Contact {
                id: row.get::<_, String>(0)?.parse()?,
                name: row.get(1)?,
                deleted: row.get(2)?,
                connected_at: row.get(3)?,
                bot: None,
            });
        }
        self.append_bot_contacts(&mut contacts)?;
        Ok(contacts)
    }

    pub fn waiting(&self) -> Result<Vec<EndpointId>> {
        let mut stmt = self
            .db
            .prepare("SELECT DISTINCT recipient FROM messages WHERE status='saved' AND recipient IN (SELECT id FROM peers EXCEPT SELECT peer FROM dm_conflicts)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|r| Ok(r?.parse()?)).collect()
    }

    pub fn has_pending(&self, peer: EndpointId) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE recipient=? AND status='saved'
               AND recipient IN (SELECT id FROM peers EXCEPT SELECT peer FROM dm_conflicts))",
            [peer.to_string()],
            |r| r.get(0),
        )?)
    }

    #[cfg(test)]
    pub fn pending(&self, peer: EndpointId) -> Result<Option<Vec<u8>>> {
        Ok(self.pending_delivery(peer)?.map(|(wire, _)| wire))
    }

    pub(crate) fn pending_delivery(
        &self,
        peer: EndpointId,
    ) -> Result<Option<(Vec<u8>, Option<String>)>> {
        if !self.trusted(peer)? || repair::blocked(&self.db, peer)? {
            return Ok(None);
        }
        Ok(self
            .db
            .query_row(
                "SELECT coalesce(d.delivery,wire),bytes,spans FROM messages LEFT JOIN message_mentions USING(sender,id)
            LEFT JOIN message_media USING(sender,id) LEFT JOIN media_content USING(hash)
            LEFT JOIN dm_deletions d USING(sender,id)
            WHERE status='saved' AND recipient=? ORDER BY seq LIMIT 1",
                [peer.to_string()],
                |row|Ok((event_bytes(row)?,row.get(2)?)),
            )
            .optional()?)
    }

    pub fn delivered(&self, id: Uuid) -> Result<()> {
        ensure!(self.db.execute("UPDATE messages SET status='delivered', changed=(SELECT MAX(changed)+1 FROM messages) WHERE sender=? AND id=? AND status='saved' AND recipient IN (SELECT id FROM peers)", params![self.account.id.to_string(), id.to_string()])? == 1, "no pending message");
        Ok(())
    }
}

fn next_sequence(db: &Connection, sender: &str, recipient: &str) -> Result<i64> {
    Ok(db.query_row(
        "SELECT COALESCE(MAX(seq),0)+1 FROM messages WHERE sender=? AND recipient=?",
        [sender, recipient],
        |r| r.get(0),
    )?)
}
