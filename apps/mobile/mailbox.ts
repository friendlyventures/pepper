import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseSync } from 'expo-sqlite';

import type { CameraQuality } from './cameraQuality';
import { columns, memoPeaks } from './voicePeaks';
import { evictVideo } from './videoReplay';
import { isGroupId, mineReactions, peerId, reactionLimit, withReaction } from './groups';
import { movePinnedBefore } from './pins';
import { staticLocationBody } from './location';
import { cachedAppOnly } from './botUiSession';
import type { AppPackStore } from './appPackCache';
import { botSendError, canSendBotPhoto, canSendBotVoice, editableBotVersion } from './bots';
import { trimMentions, validMentions } from './mentions';
import { validDisplayName } from './pairing';
import { bioError } from './profileBio';
import { albumGallery, albumIds, albumKey, isAlbumPhoto, missingAlbumParts } from './albums';
import { attachmentInfo, MAX_ATTACHMENT_BYTES } from './attachments';
import { discardFile, largeFilesAvailable, readChunkedPhoto, readStagedMedia, stagedChunk, reconcileUploads, validFileId, type DownloadSink } from './largeFiles';
import { createSharedIndex } from './sharedIndex';
import { createUnreadStore } from './unreadStore';
import { createSearchIndex } from './searchIndex';
import { defaultQuickReactions, mayConvertPhoto, mediaInfo, mediaUri, outgoingMediaInfo, photoFormat } from './model';
import { isMediaQuality, type MediaQuality, type MediaQualityDefaults } from './mediaQuality';
import { isLargeVideo, type MediaFeatures } from './mediaSupport';
import { stillPhotoBase64 } from './motionPhoto';
import type { Deletion, DraftPage, DraftRequest, ForwardingChange, GroupPage, MediaQualityChange, MuteChange, NewsChange, Page, PinChange, PinLayoutChange, PinSnapshot, ReactionChange } from './nodeApi';
import type { NotificationReply } from './notificationReply';
import type { BotProfileEdit, ChatAttachment, ChatImage, ComposerDraft, Device, Group, GroupInvite, LinkPreview, Person, Mention, Message, MessageRef } from './model';

// One paired account per installation. The keychain item alone cannot restore a
// session after an uninstall, and a database backup alone has no API credential.
const db = openDatabaseSync('passkey-mailbox.db');
db.execSync(`
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS transfer_debug (
    slot INTEGER PRIMARY KEY CHECK(slot=1)
  );
  CREATE TABLE IF NOT EXISTS device_flags (
    name TEXT PRIMARY KEY
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS device (
    slot INTEGER PRIMARY KEY CHECK(slot=1), key TEXT NOT NULL,
    url TEXT NOT NULL, account TEXT NOT NULL, contacts TEXT NOT NULL, cursor INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS history (
    sender TEXT NOT NULL, id TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(sender,id)
  );
  CREATE TABLE IF NOT EXISTS video_replays (
    sender TEXT NOT NULL, id TEXT NOT NULL, token TEXT UNIQUE NOT NULL,
    poster TEXT, touched INTEGER, durationMs INTEGER, PRIMARY KEY(sender,id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS group_state (
    slot INTEGER PRIMARY KEY CHECK(slot=1), cursor INTEGER NOT NULL,
    joined TEXT NOT NULL, invitations TEXT NOT NULL, unread TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_pins (
    position INTEGER PRIMARY KEY, peer TEXT NOT NULL UNIQUE
  );
  -- One row per chat. A pending choice keeps its sequence, including
  -- an explicit unmute, until the node acknowledges it in a sync page.
  CREATE TABLE IF NOT EXISTS chat_mutes (
    peer TEXT PRIMARY KEY, until INTEGER NOT NULL, seq INTEGER, scope TEXT
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS discard_mutes AFTER DELETE ON device BEGIN
    DELETE FROM chat_mutes;
  END;
  -- Composer contents are private, never part of the outgoing message queue.
  -- NULL seq is synced, zero stays local, positive waits for a device ack.
  CREATE TABLE IF NOT EXISTS composer_drafts (
    peer TEXT PRIMARY KEY, draft TEXT NOT NULL, seq INTEGER
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS draft_pending ON composer_drafts(seq) WHERE seq>0;
  CREATE TRIGGER IF NOT EXISTS discard_composer_drafts AFTER DELETE ON device BEGIN
    DELETE FROM composer_drafts;
  END;
  CREATE TABLE IF NOT EXISTS bot_ui (
    peer TEXT PRIMARY KEY, value TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS discard_bot_ui AFTER DELETE ON device BEGIN
    DELETE FROM bot_ui;
  END;
  CREATE TABLE IF NOT EXISTS app_pack_parts (
    peer TEXT NOT NULL, scope TEXT NOT NULL, part INTEGER NOT NULL, value TEXT NOT NULL,
    UNIQUE(peer,scope,part)
  );
  CREATE TRIGGER IF NOT EXISTS discard_peer_packs AFTER DELETE ON bot_ui BEGIN
    DELETE FROM app_pack_parts WHERE peer=OLD.peer;
  END;
  CREATE TRIGGER IF NOT EXISTS discard_app_packs AFTER DELETE ON device BEGIN
    DELETE FROM app_pack_parts;
  END;
  CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, photo TEXT
  );
  CREATE TABLE IF NOT EXISTS voice_waveforms (
    sender TEXT NOT NULL, id TEXT NOT NULL, levels TEXT NOT NULL, PRIMARY KEY(sender,id)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS discard_voice_waveform AFTER DELETE ON history BEGIN
    DELETE FROM voice_waveforms WHERE sender=old.sender AND id=old.id;
  END;
  CREATE TABLE IF NOT EXISTS message_images (
    sender TEXT NOT NULL, id TEXT NOT NULL, jpeg TEXT NOT NULL, PRIMARY KEY(sender,id)
  );
  CREATE TABLE IF NOT EXISTS receipts (
    peer TEXT, id TEXT, seen INTEGER NOT NULL, pending INTEGER NOT NULL, PRIMARY KEY(peer, id)
  );
  CREATE TABLE IF NOT EXISTS receipt_alerts (
    peer TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL, entry INTEGER NOT NULL, PRIMARY KEY(peer,id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS receipt_alerts_latest ON receipt_alerts(peer,entry);
  CREATE TRIGGER IF NOT EXISTS discard_receipt_alert AFTER DELETE ON receipts BEGIN
    DELETE FROM receipt_alerts WHERE peer=old.peer AND id=old.id;
  END;
  -- Keep the four-column receipt table compatible with older OTA bundles.
  -- A timestamp is only needed while a read is waiting for the node.
  CREATE TABLE IF NOT EXISTS pending_read_times (
    peer TEXT NOT NULL, id TEXT NOT NULL, readAt INTEGER NOT NULL, PRIMARY KEY(peer, id)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS discard_read_time AFTER DELETE ON receipts BEGIN
    DELETE FROM pending_read_times WHERE peer=old.peer AND id=old.id;
  END;
  CREATE TRIGGER IF NOT EXISTS finish_read_time AFTER UPDATE OF pending ON receipts
    WHEN new.pending=0 AND new.seen=1 BEGIN
    DELETE FROM pending_read_times WHERE peer=new.peer AND id=new.id;
  END;
  CREATE TABLE IF NOT EXISTS queue (
    submissionId TEXT PRIMARY KEY, message TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0
  );
  -- 2 marks an upload the user stopped before this process exited.
  -- Never replay it. A committed submission can still arrive via sync.
  DELETE FROM queue WHERE failed=2;
  CREATE TABLE IF NOT EXISTS notification_replies (
    id TEXT PRIMARY KEY
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS received_shares (
    id TEXT PRIMARY KEY
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS pending_reactions (
    sender TEXT NOT NULL, id TEXT NOT NULL, peer TEXT NOT NULL, emoji TEXT, PRIMARY KEY(sender,id)
  );
  -- Older OTA bundles write four positional values to pending_reactions.
  -- Keep that queue intact and never let one of those clients replay a
  -- caption as a photo, even when the owner is itself a selected photo.
  CREATE TABLE IF NOT EXISTS pending_caption_reactions (
    sender TEXT NOT NULL, id TEXT NOT NULL, peer TEXT NOT NULL, emoji TEXT, PRIMARY KEY(sender,id)
  );
  CREATE TRIGGER IF NOT EXISTS discard_caption_reactions AFTER DELETE ON history BEGIN
    DELETE FROM pending_caption_reactions WHERE sender=old.sender AND id=old.id;
  END;
  CREATE TRIGGER IF NOT EXISTS discard_stale_caption_tap AFTER UPDATE OF message ON history
    WHEN EXISTS(SELECT 1 FROM pending_caption_reactions WHERE sender=old.sender AND id=old.id)
    AND (json_extract(new.message,'$.body') IS NOT json_extract(old.message,'$.body')
      OR json_extract(new.message,'$.editedAt') IS NOT json_extract(old.message,'$.editedAt')) BEGIN
    DELETE FROM pending_caption_reactions WHERE sender=old.sender AND id=old.id;
  END;
  -- A delta is never safe to replay as a legacy replacement after a downgrade.
  CREATE TABLE IF NOT EXISTS pending_reaction_changes (
    sequence INTEGER PRIMARY KEY, sender TEXT NOT NULL, id TEXT NOT NULL, peer TEXT NOT NULL,
    emoji TEXT NOT NULL, selected INTEGER NOT NULL, caption INTEGER NOT NULL, requestId TEXT UNIQUE NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reaction_changes_by_message ON pending_reaction_changes(sender,id);
  CREATE TRIGGER IF NOT EXISTS discard_reaction_changes AFTER DELETE ON history BEGIN
    DELETE FROM pending_reaction_changes WHERE sender=old.sender AND id=old.id;
  END;
  CREATE TRIGGER IF NOT EXISTS discard_stale_caption_changes AFTER UPDATE OF message ON history
    WHEN EXISTS(SELECT 1 FROM pending_reaction_changes WHERE sender=old.sender AND id=old.id AND caption=1)
    AND (json_extract(new.message,'$.body') IS NOT json_extract(old.message,'$.body')
      OR json_extract(new.message,'$.editedAt') IS NOT json_extract(old.message,'$.editedAt')) BEGIN
    DELETE FROM pending_reaction_changes WHERE sender=old.sender AND id=old.id AND caption=1;
  END;
  CREATE TABLE IF NOT EXISTS pending_previews (
    sender TEXT NOT NULL, id TEXT NOT NULL, peer TEXT NOT NULL,
    body TEXT, preview TEXT, PRIMARY KEY(sender,id)
  );
`);

// A local preference only. No route samples are persisted or sent to the node.
export function readDebugMode() {
  return !!db.getFirstSync('SELECT 1 FROM transfer_debug WHERE slot=1');
}

export function writeDebugMode(enabled: boolean) {
  if (enabled) db.runSync('INSERT OR IGNORE INTO transfer_debug (slot) VALUES (1)');
  else db.runSync('DELETE FROM transfer_debug');
}

// The route depends on this device's network. Persist only the opt-in.
// Network plans belong to this device, independently of the paired account.
export function readConserveMobileData() {
  return !!db.getFirstSync("SELECT 1 FROM device_flags WHERE name='conserve_mobile_data'");
}

export function writeConserveMobileData(enabled: boolean) {
  if (enabled) db.runSync("INSERT OR IGNORE INTO device_flags (name) VALUES ('conserve_mobile_data')");
  else db.runSync("DELETE FROM device_flags WHERE name='conserve_mobile_data'");
}

// Camera and network limits vary by device. Keep these flags independent
// of the account's synced photo and video attachment defaults.
export function readCameraQuality(): CameraQuality {
  if (db.getFirstSync("SELECT 1 FROM device_flags WHERE name='camera_save'")) return 'save';
  if (db.getFirstSync("SELECT 1 FROM device_flags WHERE name='camera_hd'")) return 'hd';
  return 'auto';
}

export function writeCameraQuality(mode: CameraQuality) {
  db.withTransactionSync(() => {
    db.runSync("DELETE FROM device_flags WHERE name IN ('camera_save','camera_hd')");
    if (mode === 'save') db.runSync("INSERT INTO device_flags (name) VALUES ('camera_save')");
    if (mode === 'hd') db.runSync("INSERT INTO device_flags (name) VALUES ('camera_hd')");
  });
}

// Only store the opt-out so upgrades and new installations behave alike.
export function readInAppBrowser() {
  return !db.getFirstSync("SELECT 1 FROM device_flags WHERE name='system_browser'");
}

export function writeInAppBrowser(enabled: boolean) {
  if (enabled) db.runSync("DELETE FROM device_flags WHERE name='system_browser'");
  else db.runSync("INSERT OR IGNORE INTO device_flags (name) VALUES ('system_browser')");
}

export function readNodeIndicator() {
  return !!db.getFirstSync("SELECT 1 FROM device_flags WHERE name='node_indicator'");
}

export function writeNodeIndicator(enabled: boolean) {
  if (enabled) db.runSync("INSERT OR IGNORE INTO device_flags (name) VALUES ('node_indicator')");
  else db.runSync("DELETE FROM device_flags WHERE name='node_indicator'");
}

// Old clients advanced past deletion events they didn't understand. Replay
// both logs once, retaining existing rows, receipts and unsent work so the
// catch-up is idempotent. Table creation and both checkpoints commit together.
if (!db.getFirstSync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='deleted_messages'")) {
  db.withTransactionSync(() => db.execSync(`
    CREATE TABLE deleted_messages (
      sender TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(sender,id)
    ) WITHOUT ROWID;
    UPDATE device SET cursor=0;
    UPDATE group_state SET cursor=0 WHERE EXISTS (SELECT 1 FROM device);
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('video_replays') WHERE name = 'durationMs'")) {
  db.execSync('ALTER TABLE video_replays ADD COLUMN durationMs INTEGER');
}
if (db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'home'")) {
  db.execSync('ALTER TABLE device RENAME COLUMN home TO account');
}
// Remember which operations this pairing can queue while offline.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canReact'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN canReact INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN canReply INTEGER NOT NULL DEFAULT 0;
  `));
}

// A dismissal belongs to this device's draft, outside the synced payload.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('composer_drafts') WHERE name = 'skipPreview'")) {
  db.execSync('ALTER TABLE composer_drafts ADD COLUMN skipPreview INTEGER NOT NULL DEFAULT 0');
}

// A pending native lookup cannot survive a process restart. Never refetch it
// on replay. A fully prepared card and an explicit dismissal both survive.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('queue') WHERE name = 'pastePreview'")) {
  db.execSync('ALTER TABLE queue ADD COLUMN pastePreview TEXT');
}
db.execSync(`UPDATE queue SET pastePreview='' WHERE pastePreview=submissionId;
  DELETE FROM pending_previews WHERE body IS NOT NULL AND preview IS NOT NULL;`);

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSavedLinkPreview'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSavedLinkPreview INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canLinkPreview'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canLinkPreview INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendImages'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN canSendImages INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE queue ADD COLUMN jpeg TEXT;
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendPngPhotos'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendPngPhotos INTEGER NOT NULL DEFAULT 0');
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendVideos'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendVideos INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendExtendedMedia'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendExtendedMedia INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendMotionPhotos'")) {
  // Older readers retained both lengths in the message JSON but cached only
  // the standalone JPEG/AVC. Upgrade already-synced history without a replay.
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN canSendMotionPhotos INTEGER NOT NULL DEFAULT 0;
    DELETE FROM message_images WHERE EXISTS (
      SELECT 1 FROM history h WHERE h.sender=message_images.sender AND h.id=message_images.id
        AND json_extract(h.message,'$.image.pairedSize') IS NOT NULL
    );
    UPDATE history SET message=json_remove(
      json_set(message,'$.image.size',json_extract(message,'$.image.pairedSize')), '$.image.pairedSize')
    WHERE json_extract(message,'$.image') IS NOT NULL
      AND json_type(message,'$.image.pairedSize') = 'integer'
      AND json_extract(message,'$.image.pairedSize') > json_extract(message,'$.image.size')
      AND (json_extract(message,'$.image.motionSize') > 0 OR json_extract(message,'$.image.hdrSize') > 0);
  `));
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendHdrVideo'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendHdrVideo INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendLargeVideo'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendLargeVideo INTEGER NOT NULL DEFAULT 0');
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendAttachments'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSendAttachments INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSendLargeFiles'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN canSendLargeFiles INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE queue ADD COLUMN localFileId TEXT;
    CREATE UNIQUE INDEX staged_upload ON queue(localFileId) WHERE localFileId IS NOT NULL;
    CREATE TABLE pending_file_releases (id TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TRIGGER release_upload AFTER DELETE ON queue WHEN old.localFileId IS NOT NULL BEGIN
      INSERT OR IGNORE INTO pending_file_releases(id) VALUES(old.localFileId);
    END;
  `));
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canSaveMessages'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canSaveMessages INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'quickReactions'")) {
  db.execSync('ALTER TABLE device ADD COLUMN quickReactions TEXT');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'supportsMentions'")) {
  db.execSync('ALTER TABLE device ADD COLUMN supportsMentions INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canReactToBots'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canReactToBots INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'supportsCaptionReactions'")) {
  db.execSync('ALTER TABLE device ADD COLUMN supportsCaptionReactions INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'supportsMultipleReactions'")) {
  db.execSync('ALTER TABLE device ADD COLUMN supportsMultipleReactions INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'muteSeq'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN muteSeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN canMute INTEGER NOT NULL DEFAULT 0;
  `));
}

// Import pre-sync pins once, in their original order. The node treats these
// as suggestions so an old device can't undo a deliberate unpin elsewhere.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'pinSeq'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN pinSeq INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE pending_pins (
      seq INTEGER PRIMARY KEY, peer TEXT NOT NULL, pinned INTEGER NOT NULL, legacy INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO pending_pins(seq,peer,pinned,legacy) SELECT position,peer,1,1 FROM chat_pins;
    UPDATE device SET pinSeq=coalesce((SELECT max(seq) FROM pending_pins),0);
    CREATE TRIGGER discard_pin_changes AFTER DELETE ON device BEGIN
      DELETE FROM pending_pins;
    END;
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('pending_pins') WHERE name = 'moveBefore'")) {
  // NULL is a membership change. The empty string is the end of the list.
  db.execSync('ALTER TABLE pending_pins ADD COLUMN moveBefore TEXT');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'canReorderPins'")) {
  db.execSync('ALTER TABLE device ADD COLUMN canReorderPins INTEGER NOT NULL DEFAULT 0');
}
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'draftSeq'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN draftSeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN draftRevision INTEGER NOT NULL DEFAULT 0;
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'pinsAsRows'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN pinsAsRows INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN pinLayoutSeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN pinLayoutPending INTEGER NOT NULL DEFAULT 0;
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'hideSender'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN hideSender INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN forwardingSeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN forwardingPending INTEGER NOT NULL DEFAULT 0;
  `));
}

// NULL means this account has never received an authenticated News snapshot.
// A fresh install must not fetch the channel before learning about an opt-out.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'newsSubscribed'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN newsSubscribed INTEGER;
    ALTER TABLE device ADD COLUMN newsSeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN newsPending INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN newsReadThrough INTEGER NOT NULL DEFAULT 0;
  `));
}

const qualityKeys = ['photoQuality', 'videoQuality'] as const;
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'photoQuality'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN photoQuality TEXT NOT NULL DEFAULT 'standard';
    ALTER TABLE device ADD COLUMN photoQualitySeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN photoQualityPending INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN videoQuality TEXT NOT NULL DEFAULT 'standard';
    ALTER TABLE device ADD COLUMN videoQualitySeq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE device ADD COLUMN videoQualityPending INTEGER NOT NULL DEFAULT 0;
  `));
}

if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'bios'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN bios TEXT;
    ALTER TABLE device ADD COLUMN pendingBio TEXT;
  `));
}

// Guests connect to their own endpoint. Only the node ID verified during
// passkey sign-in can identify the host for recovery on a different device.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name = 'nodeId'")) {
  db.execSync('ALTER TABLE device ADD COLUMN nodeId TEXT');
}

// Consent and unsubmitted recognition results are pairing-local. A job starts
// against a local submission and gains its permanent, scoped history ID on ACK.
// Neither a restored archive nor an older queued recording implies consent.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_info('device') WHERE name='voiceRevision'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE device ADD COLUMN voiceRevision INTEGER;
    ALTER TABLE device ADD COLUMN voiceSharing INTEGER;
    ALTER TABLE device ADD COLUMN voicePending INTEGER;
    CREATE TABLE voice_jobs (
      ticket INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, peer TEXT NOT NULL,
      submission TEXT UNIQUE, id TEXT, text TEXT, expires INTEGER NOT NULL,
      ready INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      UNIQUE(sender,id)
    );
    CREATE TRIGGER discard_voice_account AFTER DELETE ON device BEGIN
      DELETE FROM voice_jobs;
    END;
    CREATE TRIGGER discard_voice_message AFTER DELETE ON history BEGIN
      DELETE FROM voice_jobs WHERE sender=old.sender AND id=old.id;
    END;
    CREATE TRIGGER discard_voice_draft AFTER DELETE ON queue BEGIN
      DELETE FROM voice_jobs WHERE submission=old.submissionId AND id IS NULL;
    END;
    CREATE TRIGGER queue_voice_draft AFTER INSERT ON queue
      WHEN json_extract(new.message,'$.voiceTranscriptRevision') IS NOT NULL BEGIN
      INSERT INTO voice_jobs(sender,peer,submission,expires) VALUES (
        json_extract(new.message,'$.sender'),json_extract(new.message,'$.recipient'),
        new.submissionId,json_extract(new.message,'$.createdAt')+86400000);
    END;
    CREATE TRIGGER limit_voice_jobs AFTER INSERT ON voice_jobs BEGIN
      DELETE FROM voice_jobs WHERE ticket IN (
        SELECT ticket FROM voice_jobs ORDER BY submission IS NOT NULL DESC,
          text IS NOT NULL DESC,ticket DESC LIMIT -1 OFFSET 64
      );
    END;
  `));
}

type Row = MediaQualityDefaults & {
  voiceRevision: number | null; voiceSharing: number | null; voicePending: number | null;
  key: string; url: string; nodeId: string | null; account: string; contacts: string; cursor: number;
  bios: string | null; pendingBio: string | null;
  canSendAttachments: number; canSendLargeFiles: number; canSaveMessages: number;
  canSendExtendedMedia: number; canSendMotionPhotos: number; canSendHdrVideo: number; canSendLargeVideo: number;
  quickReactions: string | null; pinSeq: number; canReorderPins: number;
  muteSeq: number; canMute: number;
  pinsAsRows: number; pinLayoutSeq: number; pinLayoutPending: number;
  newsSubscribed: number | null; newsSeq: number; newsPending: number; newsReadThrough: number;
  hideSender: number; forwardingSeq: number; forwardingPending: number;
  photoQualitySeq: number; videoQualitySeq: number;
  photoQualityPending: number; videoQualityPending: number;
  supportsMentions: number; supportsCaptionReactions: number; supportsMultipleReactions: number; canReactToBots: number; canReact: number; canReply: number; canLinkPreview: number; canSavedLinkPreview: number; canSendImages: number; canSendPngPhotos: number; canSendVideos: number;
};

function current() {
  return db.getFirstSync<Row>('SELECT * FROM device');
}

// Keep rows well below Android's cursor window. The raw, pinned JSON is
// revalidated on every cold read. Never fetch all packs on mailbox startup.
function appPackStore(key: string | null): AppPackStore {
  return {
    digest: text => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text),
    read(peer, scope) {
      const parts = db.getAllSync<{ value: string }>(
        `SELECT value FROM app_pack_parts WHERE peer=? AND scope=?
          AND EXISTS(SELECT 1 FROM device WHERE key=?) ORDER BY part LIMIT 34`, peer, scope, key);
      return parts.length ? parts.map(row => row.value).join('') : undefined;
    },
    write(peer, scope, text) {
      db.withTransactionSync(() => {
        if (!db.getFirstSync('SELECT 1 FROM device WHERE key=?', key)) return;
        db.runSync('DELETE FROM app_pack_parts WHERE peer=? AND scope=?', peer, scope);
        for (let start = 0, part = 0; start < text.length; part++) {
          let end = Math.min(start + 131072, text.length);
          if (end < text.length && /[\udc00-\udfff]/.test(text[end])) end--;
          db.runSync('INSERT INTO app_pack_parts(peer,scope,part,value) VALUES (?,?,?,?)',
            peer, scope, part, text.slice(start, end));
          start = end;
        }
        // A maximum of eight complete packs (at most 32 MiB of source).
        db.runSync(`DELETE FROM app_pack_parts WHERE scope NOT IN (
          SELECT scope FROM app_pack_parts GROUP BY scope ORDER BY MAX(rowid) DESC LIMIT 8)`);
      });
    },
    retain(peer, keys) {
      const rows = db.getAllSync<{ scope: string }>(
        'SELECT DISTINCT scope FROM app_pack_parts WHERE peer=? AND EXISTS(SELECT 1 FROM device WHERE key=?)', peer, key);
      for (const { scope } of rows) if (!keys.has(scope)) {
        db.runSync('DELETE FROM app_pack_parts WHERE peer=? AND scope=? AND EXISTS(SELECT 1 FROM device WHERE key=?)',
          peer, scope, key);
      }
    },
  };
}

// Guard every write with the pairing key. A late response cannot recreate
// cleared state, even if the same user has already paired the device again.
export function botUIStore(device: Device) {
  const row = current();
  const key = row && row.url === device.url && JSON.parse(row.account).id === device.account.id ? row.key : null;
  return {
    packs: appPackStore(key),
    read() {
      const entries = db.getAllSync<{ peer: string; value: string }>(
        'SELECT peer,value FROM bot_ui WHERE EXISTS(SELECT 1 FROM device WHERE key=?)', key);
      return new Map(entries.map(entry => [entry.peer, entry.value]));
    },
    save(peer: string, value?: string) {
      if (value === undefined) {
        db.runSync('DELETE FROM bot_ui WHERE peer=? AND EXISTS(SELECT 1 FROM device WHERE key=?)', peer, key);
      } else {
        db.runSync('INSERT INTO bot_ui(peer,value) SELECT ?,? FROM device WHERE key=? ON CONFLICT(peer) DO UPDATE SET value=excluded.value', peer, value, key);
      }
    },
  };
}

// A process can stop between writing an upload snapshot and committing its
// queue entry. Reconcile once before exposing the picker, even when signed out.
// Failed and canceling sends still own their files until the deletion commits.
let uploadRecovery: Promise<void> | undefined;
export async function restore(): Promise<Device | null> {
  uploadRecovery ??= reconcileUploads(() =>
    db.getAllSync<{ localFileId: string }>('SELECT localFileId FROM queue WHERE localFileId IS NOT NULL')
      .map(row => row.localFileId));
  await uploadRecovery;
  const row = current();
  if (!row) return null;
  // A new process has no user-initiated location session. Never resurrect
  // the initial pin on a later launch. Ordinary static pins still use FIFO.
  db.runSync("DELETE FROM queue WHERE json_extract(message,'$.locationStartUntil') IS NOT NULL");
  releaseFiles();
  const token = await SecureStore.getItemAsync(row.key);
  if (!token) {
    clear();
    return null;
  }
  return { token, account: JSON.parse(row.account), url: row.url, nodeId: row.nodeId ?? undefined };
}

// A locked phone can temporarily deny reads. A notification wake must never
// reset the archive, or borrow the credential of a replacement pairing.
export async function restoreForReply(): Promise<Device | null> {
  const row = current();
  if (!row) return null;
  const token = await SecureStore.getItemAsync(row.key);
  if (!token || current()?.key !== row.key) return null;
  return { token, account: JSON.parse(row.account), url: row.url, nodeId: row.nodeId ?? undefined };
}

export async function remember(device: Device, initialPhoto?: string) {
  const key = 'passkey-account-' + Crypto.randomUUID();
  await SecureStore.setItemAsync(key, device.token, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  try {
    db.runSync("INSERT INTO device (slot,key,url,nodeId,account,contacts,cursor) VALUES (1, ?, ?, ?, ?, '[]', 0)",
      key, device.url, device.nodeId ?? null, JSON.stringify(device.account));
  } catch (error) {
    await SecureStore.deleteItemAsync(key);
    throw error;
  }
  // Passkey registration is complete. A failed optional cache write must
  // never send the user back through account creation.
  if (initialPhoto) {
    try {
      savePhoto(device.account.id, { version: -1, photo: initialPhoto });
    } catch {
      return false;
    }
  }
  return true;
}

// Deleting a queue entry and recording its release commit together. Never
// unlink before commit. Failed unlinks are retried when the mailbox reopens.
const releasing = new Set<string>();
function releaseFiles() {
  if (!largeFilesAvailable()) return;
  for (const { id } of db.getAllSync<{ id: string }>('SELECT id FROM pending_file_releases')) {
    if (releasing.has(id)) continue;
    releasing.add(id);
    void discardFile(id).then(() => {
      db.runSync('DELETE FROM pending_file_releases WHERE id=?', id);
    }).catch(() => {}).finally(() => releasing.delete(id));
  }
}

function clear() {
  evictVideo();
  shared.invalidate();
  mediaCache = { loadImage };
  db.withTransactionSync(() => {
    db.runSync("DELETE FROM device_flags WHERE name='call_privacy_v1'");
    db.execSync('DELETE FROM video_replays; DELETE FROM chat_pins; DELETE FROM received_shares;');
    db.execSync('DELETE FROM pending_previews; DELETE FROM pending_reactions; DELETE FROM receipts; DELETE FROM photos; DELETE FROM message_images; DELETE FROM queue; DELETE FROM notification_replies; DELETE FROM history; DELETE FROM deleted_messages; DELETE FROM group_state; DELETE FROM device;');
  });
  releaseFiles();
}

export async function forget() {
  const row = current();
  if (row) await SecureStore.deleteItemAsync(row.key);
  clear();
}

// Index both archives in place. SQLite appends rowid to each index, giving
// equal timestamps a stable insertion order independent of the sync cursor.
// Double timestamps so failed sends have their own slot just after saved
// messages in the same millisecond. Active drafts come last in queue order.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_xinfo('history') WHERE name='stamp'")) {
  db.withTransactionSync(() => db.execSync(`
    ALTER TABLE history ADD COLUMN stamp INTEGER AS (2 * json_extract(message,'$.createdAt'));
    ALTER TABLE queue ADD COLUMN peer TEXT AS (json_extract(message,'$.recipient'));
    ALTER TABLE queue ADD COLUMN stamp INTEGER AS (
      CASE WHEN failed=1 THEN 2 * json_extract(message,'$.createdAt') + 1 ELSE 9007199254740990 END
    );
    CREATE INDEX queue_chat ON queue(peer,stamp);
    CREATE INDEX queue_active ON queue(failed);
    CREATE INDEX receipts_pending ON receipts(peer) WHERE pending=1;
  `));
}

// Older mailboxes have a virtual peer column based only on the direction
// of a DM. Replace its indexes without rebuilding the table or changing rowids.
if (!db.getFirstSync("SELECT 1 FROM pragma_table_xinfo('history') WHERE name='conversation'")) {
  db.withTransactionSync(() => db.execSync(`
    DROP INDEX IF EXISTS history_chat;
    DROP INDEX IF EXISTS history_sender;
    DROP INDEX IF EXISTS history_photos;
    ALTER TABLE history ADD COLUMN conversation TEXT AS (
      CASE WHEN json_extract(message,'$.status')='received'
        AND json_extract(message,'$.recipient') NOT GLOB 'group:*' THEN sender
      ELSE json_extract(message,'$.recipient') END
    );
    CREATE INDEX history_chat ON history(conversation,stamp);
    CREATE INDEX history_incoming ON history(conversation,stamp) WHERE json_extract(message,'$.status')='received';
    CREATE INDEX history_photos ON history(conversation,stamp) WHERE json_extract(message,'$.image') IS NOT NULL;
  `));
}

export const { unreadState, reconcileUnread } = createUnreadStore(db);
const shared = createSharedIndex(db, decode);
export const { sharedCounts, sharedPage } = shared;
const search = createSearchIndex(db);
export const { searchPage } = search;

// A queued NULL explicitly clears our reaction, unlike an absent row.
// Views keep the same optimistic overlays in summaries, pages and quotes.
db.execSync(`
  CREATE INDEX IF NOT EXISTS history_replies ON history(
    json_extract(message,'$.replyTo.sender'),json_extract(message,'$.replyTo.id')
  ) WHERE json_extract(message,'$.replyTo') IS NOT NULL;
  CREATE INDEX IF NOT EXISTS history_album_submission ON history(
    json_extract(message,'$.submissionId'),sender,conversation
  ) WHERE substr(json_extract(message,'$.submissionId'),15,2)='8a';
  CREATE INDEX IF NOT EXISTS history_bot_notices ON history(
    conversation,json_extract(message,'$.botNoticeId'),stamp
  ) WHERE json_extract(message,'$.botNotice')=1;
  CREATE INDEX IF NOT EXISTS history_bot_post ON history(id)
    WHERE json_extract(message,'$.botAuthorName') IS NOT NULL;
  -- Group receipts identify the conversation and message, but not the sender.
  CREATE INDEX IF NOT EXISTS history_group_id ON history(id) WHERE id GLOB 'group:*';
  -- Use the same local paste in the list and transcript without changing the wire message.
  DROP VIEW IF EXISTS temp.queued_messages;
  CREATE TEMP VIEW queued_messages AS
    SELECT peer, stamp, rowid AS sequence, message,
      CASE WHEN pastePreview=submissionId THEN 2
        WHEN pastePreview<>'' THEN 1 ELSE 0 END AS pendingPreview, pastePreview AS preview
    FROM queue;
  DROP VIEW IF EXISTS temp.saved_messages;
  CREATE TEMP VIEW saved_messages AS
    SELECT h.conversation AS peer, h.stamp, h.rowid AS sequence, h.sender, h.id, h.message,
      p.peer IS NOT NULL AS pending, p.emoji, c.peer IS NOT NULL AS pendingCaption, c.emoji AS captionEmoji,
      (SELECT json_group_array(json_array(emoji,selected,caption)) FROM (
        SELECT emoji,selected,caption FROM pending_reaction_changes
        WHERE sender=h.sender AND id=h.id ORDER BY sequence
      )) AS reactionChanges,
      CASE WHEN l.body IS NULL THEN l.peer IS NOT NULL
        WHEN l.preview IS NOT NULL THEN 2 ELSE 0 END AS pendingPreview, l.preview
    FROM history h LEFT JOIN pending_reactions p USING(sender,id)
    LEFT JOIN pending_caption_reactions c USING(sender,id)
    LEFT JOIN pending_previews l ON l.sender=h.sender AND l.id=h.id;
`);

type Position = { stamp: number; sequence: number };
export type Stored = Position & {
  pendingCaption: number; captionEmoji: string | null; reactionChanges: string | null;
  message: string; pending: number; emoji: string | null; pendingPreview: number; preview: string | null;
};

function decode({ message, pending, emoji, pendingCaption, captionEmoji, reactionChanges, pendingPreview, preview }: Stored): Message {
  const item: Message = JSON.parse(message);
  if (pending) setMine(item, emoji);
  if (!item.body) delete item.captionReactions;
  else if (pendingCaption) setMine(item, captionEmoji, 'caption');
  if (reactionChanges && reactionChanges !== '[]') {
    for (const [symbol, selected, caption] of JSON.parse(reactionChanges)) {
      if (!caption || item.body) setMine(item, symbol, caption ? 'caption' : undefined, !!selected);
    }
  }
  // 2 is an in-flight local paste, never a removal or a new fetch job.
  delete item.previewPending;
  if (pendingPreview === 2 && !item.linkPreview && !item.linkPreviewRemoved && !item.editedAt) item.previewPending = true;
  else if (pendingPreview === 1) setPreview(item, preview);
  return item;
}

// Query each side of the anchor separately. Keeping UNION ALL at the top
// level lets SQLite merge two ordered index scans and stop at LIMIT.
const end: Position = { stamp: Number.MAX_SAFE_INTEGER, sequence: 0 };

// A member can participate in multiple groups and also be a DM contact.
// Namespace IDs on disk so reusing an ID cannot overwrite another chat's
// message or JPEG. References on the wire and in the UI stay unchanged.
function storageId(peer: string, id: string) {
  return isGroupId(peer) ? peer + ':' + id : id;
}

// Keep full resources out of the plain image cache namespace. A reader
// expecting a standalone JPEG or AVC must never reuse bytes with a trailer.
function mediaCacheId(id: string, image: Message['image']) {
  return image?.motionSize || image?.hdrSize ? 'paired:' + id : id;
}

// The pending tables join to history on its scoped ID. Strip that namespace
// before submitting an action, retaining the group as the destination.
function wireJob<T extends MessageRef & { peer: string }>(job: T | null) {
  if (job && isGroupId(job.peer)) return { ...job, id: job.id.slice(job.peer.length + 1) };
  return job;
}

export type WindowRequest = {
  anchor?: Position; before: number; after: number;
};

// A six-photo send may straddle either boundary. Preserve raw cursor
// positions for every member and one extra neighbor for the next page.
function includeAlbum(rows: Stored[], count: number) {
  if (!count || rows.length <= count) return count;
  const edge = decode(rows[count - 1]);
  if (!edge.image) return count;
  const key = albumKey(edge);
  while (count < rows.length && albumKey(decode(rows[count])) === key) count++;
  return count;
}

// Fill interleaved sets without extending the cursor over unrelated messages.
// Received photos use the wire ID. Outgoing photos always use the submission
// ID, even when a queued member is the only one in this window and the node
// has already assigned the others unrelated wire IDs.
function albumSiblings(peer: string, messages: Message[]) {
  const missing = missingAlbumParts(messages);
  if (!missing.length) return [];
  for (const ref of missing) if (ref.id) ref.id = storageId(peer, ref.id);
  const rows = db.getAllSync<Stored & { album: string }>(`
    WITH refs AS (SELECT json_extract(value,'$.key') AS album,json_extract(value,'$.sender') AS sender,
        json_extract(value,'$.id') AS id,json_extract(value,'$.submissionId') AS submission FROM json_each(?)),
    saved AS (
      SELECT album,sender,id FROM refs WHERE id IS NOT NULL
      UNION ALL
      SELECT refs.album,h.sender,h.id FROM refs CROSS JOIN history h INDEXED BY history_album_submission
        WHERE refs.submission IS NOT NULL AND h.sender=refs.sender AND h.conversation=?
          AND substr(json_extract(h.message,'$.submissionId'),15,2)='8a'
          AND json_extract(h.message,'$.submissionId')=refs.submission
    )
    SELECT m.stamp,m.sequence,m.message,m.pending,m.emoji,m.pendingCaption,m.captionEmoji,m.reactionChanges,m.pendingPreview,m.preview,saved.album
      FROM saved CROSS JOIN saved_messages m
      WHERE m.sender=saved.sender AND m.id=saved.id AND m.peer=?
    UNION ALL
    SELECT q.stamp,q.rowid,q.message,0,NULL,0,NULL,NULL,0,NULL,refs.album
      FROM refs CROSS JOIN queue q
      WHERE q.submissionId=refs.submission AND q.peer=?
  `, JSON.stringify(missing), peer, peer, peer);
  const siblings: Message[] = [];
  for (const row of rows) {
    const sibling = decode(row);
    if (albumKey(sibling) === row.album) siblings.push(sibling);
  }
  return siblings;
}

export function messageWindow(peer: string, { anchor = end, before, after }: WindowRequest) {
  const { stamp, sequence } = anchor;
  const left = db.getAllSync<Stored>(`
    SELECT stamp,sequence,message,pending,emoji,pendingCaption,captionEmoji,reactionChanges,pendingPreview,preview
      FROM saved_messages WHERE peer=? AND (stamp,sequence)<(?,?)
    UNION ALL SELECT stamp,sequence,message,0,NULL,0,NULL,NULL,pendingPreview,preview
      FROM queued_messages WHERE peer=? AND (stamp,sequence)<(?,?)
    ORDER BY stamp DESC,sequence DESC LIMIT ?
  `, peer, stamp, sequence, peer, stamp, sequence, before + 6);
  const right = anchor === end ? [] : db.getAllSync<Stored>(`
    SELECT stamp,sequence,message,pending,emoji,pendingCaption,captionEmoji,reactionChanges,pendingPreview,preview
      FROM saved_messages WHERE peer=? AND (stamp,sequence)>=(?,?)
    UNION ALL SELECT stamp,sequence,message,0,NULL,0,NULL,NULL,pendingPreview,preview
      FROM queued_messages WHERE peer=? AND (stamp,sequence)>=(?,?)
    ORDER BY stamp,sequence LIMIT ?
  `, peer, stamp, sequence, peer, stamp, sequence, after + 6);
  before = includeAlbum(left, before);
  after = includeAlbum(right, after);
  const rows = left.slice(0, before).reverse().concat(right.slice(0, after));
  const messages = rows.map(decode);
  const siblings = left.length > before || right.length > after ? albumSiblings(peer, messages) : [];
  const targets = messages.concat(siblings).flatMap(({ replyTo: ref }) => ref ? [{ sender: ref.sender, id: storageId(peer, ref.id) }] : []);
  const quotes = targets.length ? db.getAllSync<Stored>(`
    SELECT m.* FROM json_each(?) refs CROSS JOIN saved_messages m
      WHERE m.sender=json_extract(refs.value,'$.sender') AND m.id=json_extract(refs.value,'$.id')
      AND m.peer=?
  `, JSON.stringify(targets), peer).map(decode) : [];
  return {
    messages, siblings, quotes, hasOlder: left.length > before, hasNewer: right.length > after,
    // Keep day separators and bubble grouping stable when the window moves.
    before: left[before] ? decode(left[before]) : undefined,
    after: right[after] ? decode(right[after]) : undefined,
    positions: rows.map(({ stamp, sequence }) => ({ stamp, sequence })),
  };
}

// One paired mailbox per installation. The random key is minted only if
// the committed message still belongs to this chat, and erased with it.
export function replayToken(account: string, message: Message) {
  const { sender, image } = message;
  if (image?.kind !== 'video' || !image.size || image.size <= MAX_ATTACHMENT_BYTES ||
      message.status === 'queued' || message.status === 'failed' || message.notificationPreview) return;
  const peer = peerId(message, account);
  const id = storageId(peer, message.id);
  const row = db.getFirstSync<{ token: string | null }>(`
    SELECT token FROM history LEFT JOIN video_replays USING(sender,id)
    WHERE sender=? AND id=? AND conversation=? AND json_extract(message,'$.image.kind')='video'
      AND EXISTS (SELECT 1 FROM device WHERE json_extract(account,'$.id')=?)
      AND json_extract(message,'$.image.size')=? AND json_extract(message,'$.image.hdrSize') IS ?`,
    sender, id, peer, account, image.size, image.hdrSize ?? null);
  if (!row) return;
  if (row.token) return row.token;
  db.runSync('INSERT OR IGNORE INTO video_replays(sender,id,token) VALUES (?,?,lower(hex(randomblob(32))))', sender, id);
  return db.getFirstSync<{ token: string }>('SELECT token FROM video_replays WHERE sender=? AND id=?', sender, id)?.token;
}

export function readVideoPoster(token: string) {
  return db.getFirstSync<{ poster: string | null }>('SELECT poster FROM video_replays WHERE token=?', token)?.poster;
}

export function readVideoDuration(token: string) {
  const ms = db.getFirstSync<{ durationMs: number | null }>('SELECT durationMs FROM video_replays WHERE token=?', token)?.durationMs;
  return ms == null ? undefined : ms / 1000;
}

export function cacheVideoPoster(token: string, poster: string, duration?: number) {
  // Cap encoded covers separately from full-size files. Keep the identity
  // after trimming so that an existing playback file remains addressable.
  if (poster.length > 2 * 1024 ** 2) return;
  db.withTransactionSync(() => {
    // Desktop adapters bind integers. NULL identifies a legacy poster that
    // predates duration extraction, while zero means the duration was unknown.
    db.runSync('UPDATE video_replays SET poster=?, touched=?, durationMs=? WHERE token=?',
      poster, Date.now(), duration ? Math.max(1, Math.floor(duration * 1000)) : 0, token);
    db.execSync(`UPDATE video_replays SET poster=NULL WHERE token IN (
      SELECT token FROM (
        SELECT token, sum(length(cast(poster AS blob))) OVER (ORDER BY touched DESC,token) AS bytes
        FROM video_replays WHERE poster IS NOT NULL
      ) WHERE bytes > 16777216
    )`);
  });
}

export function locate(peer: string, { sender, id }: MessageRef) {
  return db.getFirstSync<Position>(
    'SELECT stamp,rowid AS sequence FROM history WHERE sender=? AND id=? AND conversation=?', sender, storageId(peer, id), peer,
  );
}

// Match the unread projection's exact IDs and bounded older tail. Searching
// receipts alone would include history already read on a different device.
// Resolve only those candidates, including older posts reopened by bot edits.
export function firstUnread(peer: string): MessageRef | undefined {
  const row = db.getFirstSync<MessageRef>(`
    WITH counts AS (SELECT * FROM unread_counts WHERE peer=? AND total>0),
    candidates AS (
      SELECT r.peer,r.id FROM counts u CROSS JOIN json_each(u.recent) j
      CROSS JOIN receipts r ON r.peer=u.peer AND r.id=j.value WHERE r.seen=0
      UNION ALL
      SELECT r.peer,r.id FROM counts u CROSS JOIN receipts r INDEXED BY receipts_unseen
      WHERE r.peer=u.peer AND r.seen=0 AND r.rowid BETWEEN
        (SELECT rowid FROM receipts WHERE peer=u.peer AND id=u.first_id) AND
        (SELECT rowid FROM receipts WHERE peer=u.peer AND id=u.last_id)
    )
    SELECT sender,id FROM (
      SELECT h.sender,c.id,h.stamp,h.rowid AS sequence FROM candidates c
      CROSS JOIN history h ON h.sender=c.peer AND h.id=c.id
      WHERE c.peer NOT GLOB 'group:*' AND h.conversation=c.peer AND json_extract(h.message,'$.status')='received'
      UNION ALL
      SELECT h.sender,c.id,h.stamp,h.rowid AS sequence FROM candidates c
      CROSS JOIN history h INDEXED BY history_group_id ON h.id GLOB 'group:*' AND h.id=c.peer||':'||c.id
      WHERE c.peer GLOB 'group:*' AND h.conversation=c.peer AND json_extract(h.message,'$.status')='received'
    ) ORDER BY stamp,sequence LIMIT 1`, peer);
  return row ? { sender: row.sender, id: row.id } : undefined;
}

// A submission becomes a different message ID on acceptance. Resolve it
// once, then use the primary key even if the user leaves this conversation.
export function locationSubmission(draft: Message, id?: string): Message | undefined {
  const { sender, recipient, submissionId } = draft;
  if (!submissionId) return;
  if (!id && pendingDraft(submissionId)) return draft;
  const row = id
    ? db.getFirstSync<{ message: string }>('SELECT message FROM history WHERE sender=? AND id=?', sender, id)
    : db.getFirstSync<{ message: string }>(`SELECT message FROM history WHERE conversation=? AND sender=?
        AND json_extract(message,'$.submissionId')=? ORDER BY stamp DESC LIMIT 1`, recipient, sender, submissionId);
  if (row) return JSON.parse(row.message);
}

export function cancelLocationDraft(draft: Message) {
  return db.runSync(`DELETE FROM queue WHERE submissionId=? AND peer=? AND jpeg IS NULL
    AND json_extract(message,'$.sender')=? AND json_extract(message,'$.body')=?`,
  draft.id, draft.recipient, draft.sender, draft.body).changes > 0;
}

export function gallery(peer: string) {
  // All attachment types share one timeline. Fetch bytes separately for
  // the current page and immediate neighbors only.
  const messages = db.getAllSync<{ message: string }>(`
    SELECT message,stamp,rowid AS sequence FROM history
      WHERE conversation=? AND json_extract(message,'$.image') IS NOT NULL
    UNION ALL SELECT message,stamp,rowid FROM queue
      WHERE peer=? AND json_extract(message,'$.image') IS NOT NULL
    ORDER BY stamp,sequence
  `, peer, peer).map(({ message }): Message => JSON.parse(message));
  return albumGallery(messages);
}

type GroupState = { joined: string; invitations: string; unread: string; cursor: number };
function groupState() {
  return db.getFirstSync<GroupState>('SELECT * FROM group_state');
}

// Rotate the identity used by the UI's in-memory thumbnail caches only
// when a media item disappears, independently of ordinary history updates.
let mediaCache = { loadImage };

// Explicitly project only portable fields. Desktop drafts may also hold a
// file handle, a native URL, or a complete message behind the reply strip.
function portableDraft({ body, mentions, reply }: ComposerDraft): ComposerDraft {
  if (typeof body !== 'string') throw new Error('Invalid draft body');
  const ranges = validMentions(body, mentions);
  return {
    body,
    ...(ranges.length && { mentions: ranges }),
    ...(reply && typeof reply.sender === 'string' && typeof reply.id === 'string' &&
      { reply: { sender: reply.sender, id: reply.id } }),
  };
}

export function composerDrafts(): Record<string, ComposerDraft> {
  const entries = db.getAllSync<{ peer: string; draft: string }>('SELECT peer,draft FROM composer_drafts');
  return Object.fromEntries(entries.flatMap(({ peer, draft }) => {
    const value: ComposerDraft = JSON.parse(draft);
    return value.body || value.reply ? [[peer, value] as const] : [];
  }));
}

function retiredBot(person: Person) {
  return person.bot && (!person.bot.assigned || person.bot.blocked || person.bot.status === 'removed');
}

export function dismissDraftPreview(device: Device, peer: string, body: string) {
  db.runSync(`UPDATE composer_drafts SET skipPreview=1 WHERE peer=? AND json_extract(draft,'$.body')=?
    AND EXISTS (SELECT 1 FROM device WHERE json_extract(account,'$.id')=?)`, peer, body, device.account.id);
}

export function draftPreviewDismissed(peer: string, body: string) {
  const row = db.getFirstSync<{ body: string }>(
    "SELECT json_extract(draft,'$.body') AS body FROM composer_drafts WHERE peer=? AND skipPreview=1", peer);
  return row?.body.trim() === body.trim();
}

export function saveComposerDraft(peer: string, value: ComposerDraft, skipPreview = false) {
  // A composer's final flush may arrive after its contact or group was
  // removed. Never recreate a draft that was just retired.
  if (isGroupId(peer)) {
    if (!joined(peer)) return false;
  } else {
    const contact = directContact(peer);
    if (contact ? contact.deleted || retiredBot(contact) :
      !db.getFirstSync("SELECT 1 FROM device WHERE canSaveMessages AND json_extract(account,'$.id')=?", peer)) return false;
  }
  const draft = portableDraft(value);
  const json = JSON.stringify(draft);
  const previous = db.getFirstSync<{ draft: string; skipPreview: number }>(
    'SELECT draft,skipPreview FROM composer_drafts WHERE peer=?', peer);
  if (previous?.draft === json || (!previous && !draft.body && !draft.reply)) return false;
  // The in-memory preview cache starts empty after a restart. A reply or
  // mention change alone must not undo this device's dismissal.
  const dismissed = skipPreview || (previous?.skipPreview === 1 && JSON.parse(previous.draft).body === draft.body);
  // Keep oversized work locally until shortened. A single large paste must
  // never stall delivery of other chats' drafts or overflow a device frame.
  const encoder = new TextEncoder();
  const syncable = encoder.encode(draft.body).length <= 16_000 &&
    encoder.encode(JSON.stringify(draft.body)).length <= 26_000;
  db.withTransactionSync(() => {
    db.runSync('UPDATE device SET draftSeq=draftSeq+1');
    db.runSync(`INSERT OR REPLACE INTO composer_drafts(peer,draft,seq,skipPreview)
      SELECT ?,?,CASE WHEN ? THEN draftSeq ELSE 0 END,? FROM device`, peer, json, Number(syncable), Number(dismissed));
  });
  return true;
}

export function nextComposerSync(revision: number): DraftRequest | undefined {
  const state = db.getFirstSync<{ draftRevision: number }>('SELECT draftRevision FROM device');
  if (!state || !Number.isSafeInteger(revision) || revision < 0) return;
  const after = state.draftRevision;
  if (after > revision) return { after, changes: [] };
  const row = db.getFirstSync<{ peer: string; seq: number; draft: string }>(
    'SELECT peer,seq,draft FROM composer_drafts WHERE seq>0 ORDER BY seq LIMIT 1');
  if (row) return { after, changes: [{ peer: row.peer, seq: row.seq, ...JSON.parse(row.draft) }] };
  if (revision !== after) return { after, changes: [] };
}

export function keepDraftLocal(seq: number) {
  db.runSync('UPDATE composer_drafts SET seq=0 WHERE seq=?', seq);
}

export function applyComposerSync(request: DraftRequest, page: DraftPage) {
  const { revision, ack, changes, more } = page;
  const sent = request.changes[0];
  if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(ack) || ack < 0 ||
      !Array.isArray(changes) || typeof more !== 'boolean' || (sent && ack < sent.seq) ||
      (more && revision === request.after) || (revision < request.after && revision !== 0)) {
    throw new Error('Invalid draft sync response');
  }
  db.withTransactionSync(() => {
    // A restored node may restart its cursor. Preserve all unsynced work.
    if (revision < request.after) db.runSync('DELETE FROM composer_drafts WHERE seq IS NULL');
    db.runSync('UPDATE device SET draftRevision=?,draftSeq=max(draftSeq,?)', revision, ack);
    if (sent) {
      // Only settle the exact edit submitted. A newer local edit (including
      // clearing on send) wins even if a stale response contains this peer.
      if (!sent.body && !sent.reply) db.runSync('DELETE FROM composer_drafts WHERE seq=?', sent.seq);
      else db.runSync('UPDATE composer_drafts SET seq=NULL WHERE seq=?', sent.seq);
    }
    for (const entry of changes) {
      if (typeof entry.peer !== 'string' || !entry.peer) throw new Error('Invalid draft peer');
      const draft = portableDraft(entry);
      if (!draft.body && !draft.reply) {
        db.runSync('DELETE FROM composer_drafts WHERE peer=? AND seq IS NULL', entry.peer);
      } else {
        db.runSync(`INSERT INTO composer_drafts(peer,draft) VALUES (?,?)
          ON CONFLICT(peer) DO UPDATE SET draft=excluded.draft,
          skipPreview=CASE WHEN json_extract(draft,'$.body')=json_extract(excluded.draft,'$.body')
            THEN skipPreview ELSE 0 END WHERE composer_drafts.seq IS NULL`,
          entry.peer, JSON.stringify(draft));
      }
    }
  });
}

type Sharing = { enabled: boolean | null; revision: number };
type SharingChange = { enabled: boolean; revision: number };
const sharingPairings = new WeakMap<SharingChange, string>();

export function setVoiceTranscriptSharing(enabled: boolean) {
  db.withTransactionSync(() => {
    db.runSync(`UPDATE device SET voicePending=? WHERE voiceRevision IS NOT NULL
      AND coalesce(voicePending,voiceSharing) IS NOT ?`, Number(enabled), Number(enabled));
    if (!enabled) db.runSync('DELETE FROM voice_jobs');
  });
}

export function nextVoiceTranscriptSharing(): SharingChange | undefined {
  const row = current();
  if (row?.voiceRevision != null && row.voicePending !== null) {
    const change = { enabled: !!row.voicePending, revision: row.voiceRevision };
    sharingPairings.set(change, row.key);
    return change;
  }
}

// Never apply acknowledgements out of order. A newer decision on another
// device supersedes any pending enable. A pending disable still wins locally.
function reconcileVoiceSharing(row: Row, state?: Sharing, ack?: SharingChange) {
  if (state && (!Number.isSafeInteger(state.revision) || state.revision < 0 ||
      (state.enabled !== null && typeof state.enabled !== 'boolean'))) throw new Error('Invalid voice sharing state');
  const revision = state?.revision ?? null;
  const enabled = state?.enabled == null ? null : Number(state.enabled);
  if (revision !== null && row.voiceRevision !== null && revision < row.voiceRevision) return;
  let pending = row.voicePending;
  if (revision === null || (ack && pending === Number(ack.enabled)) ||
      (revision !== row.voiceRevision && (pending !== 0 || enabled === 0))) pending = null;
  if (row.voiceSharing === enabled && row.voiceRevision === revision && pending === row.voicePending) return;
  return () => {
    // No server-side opt-in, or a skipped disable/enable cycle. Do not
    // reattach work from the older consent period.
    const expected = (row.voiceRevision ?? 0) + (row.voicePending && !row.voiceSharing ? 1 : 0);
    if (revision === null || pending === 0 || (!enabled && !pending) ||
        (pending !== 1 && revision !== expected)) db.runSync('DELETE FROM voice_jobs');
    db.runSync('UPDATE device SET voiceSharing=?, voiceRevision=?, voicePending=?', enabled, revision, pending);
  };
}

export function finishVoiceTranscriptSharing(change: SharingChange, response?: Sharing) {
  const row = current();
  if (!row || sharingPairings.get(change) !== row.key || row.voiceRevision !== change.revision) return;
  sharingPairings.delete(change);
  // On conflict fail closed until the next authoritative account snapshot.
  const apply = reconcileVoiceSharing(row, response, change);
  if (apply) db.withTransactionSync(apply);
}

export function voiceTranscriptRevision(draft: Message): number | undefined {
  if (draft.attachment?.kind !== 'voice' || !draft.submissionId) return;
  return db.getFirstSync<{ revision: number }>(`
    SELECT voiceRevision AS revision FROM device, voice_jobs j JOIN queue q ON q.submissionId=j.submission
    WHERE voiceSharing=1 AND voicePending IS NULL AND voiceRevision=json_extract(q.message,'$.voiceTranscriptRevision')
      AND j.sender=? AND j.peer=? AND j.submission=? AND j.id IS NULL AND j.expires>?
  `, draft.sender, draft.recipient, draft.submissionId, Date.now())?.revision;
}

const transcriptLifetime = 24 * 60 * 60 * 1000;
const voiceTickets = new WeakMap<Message, number>();

function transcriptText(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || !value.trim() || value !== value.trim() ||
      /[\p{Cc}]/u.test(value.replace(/[\n\t]/g, '')) || new TextEncoder().encode(value).length > 8192) return;
  return value;
}

function voiceJobReady(device: Device) {
  return !!db.getFirstSync(`SELECT 1 FROM device WHERE EXISTS (SELECT 1 FROM voice_jobs)
    AND url=? AND json_extract(account,'$.id')=? AND voiceRevision IS NOT NULL
    AND coalesce(voicePending,voiceSharing)=1`, device.url, device.account.id);
}

// The outbox stores only scoped identities and recognized text. Reuse the
// existing audio cache and do not download anything just to schedule a job.
export function nextVoiceTranscript(device: Device, canPost = true, canDownload = true) {
  if (!voiceJobReady(device)) return;
  const now = Date.now();
  db.runSync('DELETE FROM voice_jobs WHERE expires<=?', now);
  const job = db.getFirstSync<{ ticket: number; peer: string; local: number; text: string | null; message: string }>(`
    SELECT j.ticket, j.peer, j.submission IS NOT NULL AS local, j.text, coalesce(h.message,q.message) AS message
    FROM voice_jobs j LEFT JOIN queue q ON q.submissionId=j.submission AND j.id IS NULL
    LEFT JOIN history h ON h.sender=j.sender AND h.id=j.id AND h.conversation=j.peer
    WHERE j.sender=? AND j.ready<=? AND (j.text IS NULL OR ?)
      AND (j.id IS NULL OR j.text IS NOT NULL OR ?
        OR EXISTS(SELECT 1 FROM message_images m WHERE m.sender=j.sender AND m.id=j.id)) AND
      ((j.id IS NULL AND q.failed=0 AND j.text IS NULL) OR h.message IS NOT NULL)
    ORDER BY j.text IS NOT NULL DESC, local DESC, ticket LIMIT 1`, device.account.id, now, Number(canPost), Number(canDownload));
  if (!job) return;
  const message: Message = JSON.parse(job.message);
  voiceTickets.set(message, job.ticket);
  return { message, peer: job.peer, text: job.text ?? undefined, local: !!job.local };
}

export function isPendingVoiceTranscript(device: Device, message: Message) {
  const ticket = voiceTickets.get(message);
  return !!ticket && voiceJobReady(device) && !!db.getFirstSync(`
    SELECT 1 FROM voice_jobs WHERE ticket=? AND sender=? AND expires>? AND ready<expires`,
    ticket, device.account.id, Date.now());
}

export function stageVoiceTranscript(device: Device, message: Message, text: string) {
  if (!isPendingVoiceTranscript(device, message)) return false;
  if (!transcriptText(text)) return finishVoiceTranscript(device, message);
  return !!db.runSync(`UPDATE voice_jobs SET text=?, attempts=0, ready=0
    WHERE ticket=? AND text IS NULL`, text, voiceTickets.get(message)!).changes;
}

export function deferVoiceTranscript(device: Device, message: Message) {
  if (!isPendingVoiceTranscript(device, message)) return;
  db.runSync(`UPDATE voice_jobs SET ready=?+min(900000,5000 << min(attempts,8)),attempts=attempts+1
    WHERE ticket=?`, Date.now(), voiceTickets.get(message)!);
}

export function finishVoiceTranscript(device: Device, message: Message, canonical?: string) {
  if (!isPendingVoiceTranscript(device, message)) return false;
  const ticket = voiceTickets.get(message)!;
  if (!transcriptText(canonical)) {
    // Preserve the decision to share for paired devices if this particular
    // device cannot recognize the clip. Do not spin on repeated sync pages.
    db.runSync('UPDATE voice_jobs SET text=NULL, ready=expires WHERE ticket=?', ticket);
    return false;
  }
  let applied = false;
  db.withTransactionSync(() => {
    const saved = db.getFirstSync<{ message: string; id: string }>(`
      SELECT h.message,h.id FROM voice_jobs j JOIN history h USING(sender,id)
      WHERE j.ticket=? AND j.text IS NOT NULL AND j.peer=h.conversation`, ticket);
    if (!saved) return;
    const item: Message = JSON.parse(saved.message);
    if (item.needsVoiceTranscript && !item.voiceTranscript) {
      item.voiceTranscript = canonical;
      delete item.needsVoiceTranscript;
      db.runSync('UPDATE history SET message=? WHERE sender=? AND id=?', JSON.stringify(item), item.sender, saved.id);
      search.index(item, saved.id);
      applied = true;
    }
    db.runSync('DELETE FROM voice_jobs WHERE ticket=?', ticket);
  });
  return applied;
}

// Pin order and presentation have separate acknowledgements. Changing one
// offline must never replay a stale copy of the other.
export function setPinsAsRows(value: boolean) {
  return db.runSync(`UPDATE device SET pinsAsRows=?, pinLayoutSeq=pinLayoutSeq+1,
    pinLayoutPending=1 WHERE pinsAsRows!=?`, Number(value), Number(value)).changes > 0;
}

export function nextPinLayoutChange(): PinLayoutChange | undefined {
  const pending = db.getFirstSync<{ pinsAsRows: number; seq: number }>(
    'SELECT pinsAsRows, pinLayoutSeq AS seq FROM device WHERE pinLayoutPending=1',
  );
  if (pending) return { rows: !!pending.pinsAsRows, seq: pending.seq };
}

function reconcilePinLayout(snapshot: Page['pinLayout'], row: Row) {
  if (!snapshot) return;
  const { rows, ack } = snapshot;
  if (typeof rows !== 'boolean' || !Number.isSafeInteger(ack) || ack < 0) throw new Error('Invalid pin layout snapshot');
  if (row.pinLayoutPending && ack < row.pinLayoutSeq) return;
  const seq = Math.max(ack, row.pinLayoutSeq);
  if (!row.pinLayoutPending && seq === row.pinLayoutSeq && !!row.pinsAsRows === rows) return;
  return () => db.runSync('UPDATE device SET pinsAsRows=?, pinLayoutSeq=?, pinLayoutPending=0', Number(rows), seq);
}

// Only the latest preference needs replay. Keep it with the pairing, including
// on older nodes that don't advertise the forwarding snapshot yet.
export function setHideSenderByDefault(value: boolean) {
  db.runSync(`UPDATE device SET hideSender=?, forwardingSeq=forwardingSeq+1,
    forwardingPending=1 WHERE hideSender!=?`, Number(value), Number(value));
}

export function nextForwardingChange(): ForwardingChange | undefined {
  const pending = db.getFirstSync<{ hideSender: number; seq: number }>(
    'SELECT hideSender, forwardingSeq AS seq FROM device WHERE forwardingPending=1',
  );
  if (pending) return { hideSender: !!pending.hideSender, seq: pending.seq };
}

export function setNewsSubscribed(subscribed: boolean) {
  return db.runSync(`UPDATE device SET newsSubscribed=?, newsSeq=newsSeq+1, newsPending=1
    WHERE newsSubscribed!=?`, Number(subscribed), Number(subscribed)).changes > 0;
}

export function readNews(through: number) {
  if (!Number.isSafeInteger(through) || through <= 0) return false;
  return db.runSync('UPDATE device SET newsReadThrough=? WHERE newsSubscribed=1 AND newsReadThrough<?',
    through, through).changes > 0;
}

// The account's read cursor is itself the acknowledgement. Only explicit
// subscription edits are sequenced and sent, independently of reads.
export function nextNewsChange(remoteThrough: number): NewsChange | undefined {
  const row = db.getFirstSync<Row>(`SELECT newsSubscribed, newsSeq, newsPending, newsReadThrough
    FROM device WHERE newsPending=1 OR newsReadThrough>?`, remoteThrough);
  if (!row) return;
  const change: NewsChange = {};
  if (row.newsPending) change.subscription = { subscribed: !!row.newsSubscribed, seq: row.newsSeq };
  if (row.newsReadThrough > remoteThrough) change.readThrough = row.newsReadThrough;
  return change;
}

function reconcileNews(snapshot: Page['news'], row: Row) {
  if (!snapshot) return;
  const { subscribed, readThrough, ack } = snapshot;
  if (typeof subscribed !== 'boolean' || !Number.isSafeInteger(ack) || ack < 0 ||
      !Number.isSafeInteger(readThrough) || readThrough < 0) throw new Error('Invalid Pepper News snapshot');
  const pending = Number(row.newsPending && ack < row.newsSeq);
  const choice = pending ? row.newsSubscribed : Number(subscribed);
  const seq = Math.max(row.newsSeq, ack);
  const through = Math.max(row.newsReadThrough, readThrough);
  if (choice === row.newsSubscribed && seq === row.newsSeq &&
      pending === row.newsPending && through === row.newsReadThrough) return;
  return () => db.runSync('UPDATE device SET newsSubscribed=?, newsSeq=?, newsPending=?, newsReadThrough=?',
    choice, seq, pending, through);
}

function reconcileForwarding(snapshot: Page['forwarding'], row: Row) {
  if (!snapshot) return;
  const { hideSender, ack } = snapshot;
  if (typeof hideSender !== 'boolean' || !Number.isSafeInteger(ack) || ack < 0) {
    throw new Error('Invalid forwarding snapshot');
  }
  // A sync requested before a toggle must never undo it. Once acknowledged,
  // other devices can still change the value without advancing our own ack.
  if (row.forwardingPending && ack < row.forwardingSeq) return;
  // Restoring a node backup can rewind its ack. Never reuse a local sequence.
  const seq = Math.max(ack, row.forwardingSeq);
  if (!row.forwardingPending && seq === row.forwardingSeq && !!row.hideSender === hideSender) return;
  return () => db.runSync('UPDATE device SET hideSender=?, forwardingSeq=?, forwardingPending=0', Number(hideSender), seq);
}

// Keep these independent. An offline photo change must not roll back a video
// preference updated on a different device while this one was disconnected.
export function setMediaQuality(key: keyof MediaQualityDefaults, value: MediaQuality) {
  if (!qualityKeys.includes(key) || !isMediaQuality(value)) throw new Error('Invalid media quality');
  if (key === 'photoQuality') {
    db.runSync('UPDATE device SET photoQuality=?, photoQualitySeq=photoQualitySeq+1, photoQualityPending=1 WHERE photoQuality!=?', value, value);
  } else {
    db.runSync('UPDATE device SET videoQuality=?, videoQualitySeq=videoQualitySeq+1, videoQualityPending=1 WHERE videoQuality!=?', value, value);
  }
}

export function nextMediaQualityChange(): MediaQualityChange | undefined {
  const row = db.getFirstSync<Row>(`SELECT photoQuality, videoQuality, photoQualitySeq, videoQualitySeq,
    photoQualityPending, videoQualityPending FROM device WHERE photoQualityPending=1 OR videoQualityPending=1`);
  if (!row) return;
  const change: MediaQualityChange = {};
  for (const key of qualityKeys) {
    if (row[`${key}Pending`]) change[key] = { value: row[key], seq: row[`${key}Seq`] };
  }
  return change;
}

function reconcileMediaQuality(snapshot: Page['mediaQuality'], row: Row) {
  if (!snapshot) return;
  const changed = qualityKeys.filter(key => {
    const ack = snapshot[`${key}Ack`];
    if (!isMediaQuality(snapshot[key]) || !Number.isSafeInteger(ack) || ack < 0) {
      throw new Error('Invalid media quality snapshot');
    }
    if (row[`${key}Pending`]) return ack >= row[`${key}Seq`];
    return row[key] !== snapshot[key] || ack > row[`${key}Seq`];
  });
  if (!changed.length) return;
  return () => {
    for (const key of changed) {
      const seq = Math.max(row[`${key}Seq`], snapshot[`${key}Ack`]);
      if (key === 'photoQuality') {
        db.runSync('UPDATE device SET photoQuality=?, photoQualitySeq=?, photoQualityPending=0', snapshot[key], seq);
      } else {
        db.runSync('UPDATE device SET videoQuality=?, videoQualitySeq=?, videoQualityPending=0', snapshot[key], seq);
      }
    }
  };
}

const maxMuteUntil = 8_640_000_000_000_000; // Largest representable JS Date.
type MuteRow = { peer: string; until: number; seq: number | null; scope: string | null };

export function mutedUntil(): Readonly<Record<string, number>> {
  const active = db.getAllSync<{ peer: string; until: number }>(
    'SELECT peer, until FROM chat_mutes WHERE until=-1 OR until>?', Date.now());
  return Object.fromEntries(active.map(({ peer, until }) => [peer, until]));
}

export function setMutedUntil(peer: string, until: number) {
  if (!Number.isSafeInteger(until) || until < -1 || until > maxMuteUntil || (until > 0 && until <= Date.now())) return false;
  // Recheck the persisted roster in case an open menu outlived its grant.
  if (isGroupId(peer)) {
    if (!joined(peer)) return false;
  } else {
    const person = directContact(peer);
    if (!person || person.deleted || retiredBot(person)) return false;
  }
  let saved = false;
  db.withTransactionSync(() => {
    if (!db.runSync('UPDATE device SET muteSeq=muteSeq+1 WHERE canMute=1').changes) return;
    // Preserve the scope of this particular assignment or membership.
    db.runSync(`INSERT INTO chat_mutes(peer,until,seq) SELECT ?,?,muteSeq FROM device WHERE canMute=1
      ON CONFLICT(peer) DO UPDATE SET until=excluded.until,seq=excluded.seq`, peer, until);
    saved = true;
  });
  return saved;
}

export function nextMuteChanges(): MuteChange[] {
  return db.getAllSync<MuteRow & { seq: number }>(
    'SELECT * FROM chat_mutes WHERE seq IS NOT NULL ORDER BY seq LIMIT 64',
  ).map(({ scope, ...change }) => scope ? { ...change, scope } : change);
}

function reconcileMutes(mutes: Page['mutes'], row: Row) {
  // Keep pending edits across a downgrade but don't offer controls on a
  // node that cannot enforce them for all devices.
  if (!mutes) {
    if (row.canMute) return () => db.runSync('UPDATE device SET canMute=0');
    return;
  }
  const { peers, ack, scopes = {} } = mutes;
  if (!Number.isSafeInteger(ack) || ack < 0 || !peers || typeof peers !== 'object' || Array.isArray(peers) ||
      !scopes || typeof scopes !== 'object' || Array.isArray(scopes)) throw new Error('Invalid mute snapshot');
  const next = new Map<string, MuteRow>();
  for (const [peer, scope] of Object.entries(scopes)) {
    if (!peer || typeof scope !== 'string' || !/^[a-f0-9]{32}$/.test(scope)) throw new Error('Invalid mute scope');
    next.set(peer, { peer, until: 0, seq: null, scope });
  }
  for (const [peer, until] of Object.entries(peers)) {
    if (!peer || !Number.isSafeInteger(until) || until > maxMuteUntil || (until !== -1 && until <= 0)) {
      throw new Error('Invalid mute deadline');
    }
    next.set(peer, { peer, until, seq: null, scope: next.get(peer)?.scope ?? null });
  }
  // Group rosters can lag this page. An old edit must never cross a rejoin
  // or hide a newer paired choice after its original deadline passed.
  const now = Date.now();
  const rows = db.getAllSync<MuteRow>('SELECT * FROM chat_mutes');
  for (const item of rows) {
    const { peer, until, seq, scope } = item;
    if (seq !== null && seq > ack && (until <= 0 || until > now) && (next.get(peer)?.scope ?? null) === scope) {
      next.set(peer, item);
    }
  }
  if (row.canMute && ack <= row.muteSeq && next.size === rows.length && rows.every(({ peer, until, seq, scope }) => {
    const item = next.get(peer);
    return item?.until === until && item.seq === seq && item.scope === scope;
  })) return;
  return () => {
    db.runSync('UPDATE device SET canMute=1, muteSeq=max(muteSeq,?)', ack);
    db.runSync('DELETE FROM chat_mutes');
    db.runSync(`INSERT INTO chat_mutes(peer,until,seq,scope)
      SELECT json_extract(value,'$.peer'),json_extract(value,'$.until'),json_extract(value,'$.seq'),json_extract(value,'$.scope')
      FROM json_each(?)`, JSON.stringify([...next.values()]));
  };
}

function pinnedPeers() {
  return db.getAllSync<{ peer: string }>('SELECT peer FROM chat_pins ORDER BY position').map(row => row.peer);
}

function retireChatState(peer: string) {
  db.runSync('DELETE FROM bot_ui WHERE peer=?', peer);
  db.runSync('DELETE FROM composer_drafts WHERE peer=?', peer);
  db.runSync('DELETE FROM chat_mutes WHERE peer=?', peer);
  db.runSync('DELETE FROM chat_pins WHERE peer=?', peer);
  db.runSync('DELETE FROM pending_pins WHERE peer=?', peer);
}

export function setPinned(peer: string, pinned: boolean) {
  db.withTransactionSync(() => {
    // A menu can outlive group membership or contact deletion.
    const result = pinned ? db.runSync(`INSERT OR IGNORE INTO chat_pins(peer)
      SELECT ? FROM json_each(CASE WHEN ? THEN (SELECT joined FROM group_state) ELSE (SELECT contacts FROM device) END)
      WHERE json_extract(value,'$.id')=? AND NOT coalesce(json_extract(value,'$.deleted'),0)
      UNION ALL SELECT json_extract(account,'$.id') FROM device WHERE canSaveMessages=1 AND json_extract(account,'$.id')=?`,
      peer, Number(isGroupId(peer)), peer, peer)
      : db.runSync('DELETE FROM chat_pins WHERE peer=?', peer);
    if (!result.changes) return;
    db.runSync('UPDATE device SET pinSeq=pinSeq+1');
    db.runSync('INSERT INTO pending_pins(seq,peer,pinned) SELECT pinSeq,?,? FROM device', peer, Number(pinned));
  });
}

function replacePins(ordered: string[]) {
  db.runSync('DELETE FROM chat_pins');
  db.runSync('INSERT INTO chat_pins(peer) SELECT value FROM json_each(?) ORDER BY key', JSON.stringify(ordered));
}

export function movePin(peer: string, before: string | null) {
  db.withTransactionSync(() => {
    if (!db.getFirstSync('SELECT 1 FROM device WHERE canReorderPins=1')) return;
    const previous = pinnedPeers();
    const next = movePinnedBefore(previous, peer, before);
    if (next.every((id, index) => id === previous[index])) return;
    replacePins(next);
    db.runSync('UPDATE device SET pinSeq=pinSeq+1');
    db.runSync('INSERT INTO pending_pins(seq,peer,pinned,moveBefore) SELECT pinSeq,?,1,? FROM device', peer, before ?? '');
  });
}

type PendingPin = { seq: number; peer: string; pinned: number; legacy: number; moveBefore: string | null };

export function nextPinChanges(canReorder = true): PinChange[] {
  const changes: PinChange[] = [];
  for (const { seq, peer, pinned, legacy, moveBefore } of db.getAllSync<PendingPin>('SELECT * FROM pending_pins ORDER BY seq LIMIT 64')) {
    // A rolled-back node rejects unknown fields. Never acknowledge past a move.
    if (moveBefore !== null && !canReorder) break;
    changes.push({ seq, peer, pinned: !!pinned, ...(legacy ? { legacy: true } : {}),
      ...(moveBefore !== null ? { move: { before: moveBefore || null } } : {}) });
  }
  return changes;
}

// A page may have been requested before the last local edit. Replay all
// unacknowledged changes in order, including an unpin followed by a re-pin.
// Groups sync separately, so the local roster may not know a new pin yet.
function reconcilePins(pins: PinSnapshot | undefined, pinSeq: number) {
  if (!pins) return;
  const { peers, ack } = pins;
  if (!Number.isSafeInteger(ack) || ack < 0 || !Array.isArray(peers) || !peers.every(p => typeof p === 'string')) {
    throw new Error('Invalid pin snapshot');
  }
  let next = new Set(peers);
  const pending = db.getAllSync<PendingPin>('SELECT * FROM pending_pins ORDER BY seq');
  for (const change of pending) {
    if (change.seq <= ack) continue;
    if (change.moveBefore !== null) next = new Set(movePinnedBefore(Array.from(next), change.peer, change.moveBefore || null));
    else if (change.pinned) next.add(change.peer);
    else next.delete(change.peer);
  }
  const ordered = Array.from(next);
  const previous = pinnedPeers();
  const changed = previous.length !== ordered.length || previous.some((id, i) => ordered[i] !== id);
  const prune = pending.length > 0 && pending[0].seq <= ack;
  if (!changed && !prune && ack <= pinSeq) return;
  return () => {
    if (prune) db.runSync('DELETE FROM pending_pins WHERE seq<=?', ack);
    if (ack > pinSeq) db.runSync('UPDATE device SET pinSeq=?', ack);
    if (changed) replacePins(ordered);
  };
}

// The desktop switcher requests this once on open. Bound the time-index
// walk before checking the sender, even in an entirely incoming mailbox.
// History excludes the outbox. Return only destination IDs, newest first.
function recentRecipients(accountId: string): string[] {
  return db.getAllSync<{ recipient: string }>(`
    WITH recent AS MATERIALIZED (
      SELECT rowid AS seq, stamp FROM history INDEXED BY history_time
      ORDER BY stamp DESC, rowid DESC LIMIT 1000
    )
    SELECT h.conversation AS recipient FROM recent CROSS JOIN history h ON h.rowid=recent.seq
    WHERE h.sender=? AND h.sender=(SELECT json_extract(account,'$.id') FROM device)
      AND json_extract(h.message,'$.status') IN ('saved','sent','delivered','read')
      AND NOT coalesce(json_extract(h.message,'$.botNotice'),0)
    ORDER BY recent.stamp DESC, recent.seq DESC LIMIT 200
  `, accountId).map(row => row.recipient);
}

// The inbox snapshot is intentionally sparse. Check the stored conversation
// instead, including notices outside the currently loaded transcript window.
export function latestBotNotice(group: string, bot: string) {
  return db.getFirstSync<{ sender: string; id: string }>(`
    SELECT sender,json_extract(message,'$.id') AS id FROM history
    WHERE conversation=? AND json_extract(message,'$.botNoticeId')=?
      AND json_extract(message,'$.botNotice')=1
    ORDER BY stamp DESC,rowid DESC LIMIT 1
  `, group, bot);
}

export function snapshot() {
  const row = current()!;
  const account: Person = JSON.parse(row.account);
  const contacts: Person[] = JSON.parse(row.contacts);
  // Only the chat directory gets the alias. Profile and group membership
  // still reference the account's own display name and photo.
  const saved: Person[] = row.canSaveMessages ? [{ id: account.id, name: 'Saved Messages', saved: true }] : [];
  const state = groupState();
  const groups: Group[] = JSON.parse(state?.joined ?? '[]');
  // One indexed seek per contact and source. Windows also needs the most
  // recent incoming message even when the newest message is our own.
  const messages = db.getAllSync<Stored>(`
    WITH contacts AS (SELECT value AS person FROM json_each(?))
    SELECT stamp,sequence,message,pending,emoji,pendingCaption,captionEmoji,reactionChanges,pendingPreview,preview FROM saved_messages WHERE sequence IN (
      SELECT (SELECT rowid FROM history WHERE conversation=person ORDER BY stamp DESC,rowid DESC LIMIT 1) FROM contacts
      UNION SELECT (SELECT rowid FROM history WHERE conversation=person AND json_extract(message,'$.status')='received'
        ORDER BY stamp DESC,rowid DESC LIMIT 1) FROM contacts
      UNION SELECT (SELECT h.rowid FROM receipt_alerts a
        CROSS JOIN history h ON h.sender=a.sender AND h.id=a.peer||':'||a.id
        WHERE a.peer=person ORDER BY a.entry DESC LIMIT 1) FROM contacts WHERE person GLOB 'group:*'
    )
    UNION ALL SELECT stamp,sequence,message,0,NULL,0,NULL,NULL,pendingPreview,preview FROM queued_messages WHERE sequence IN (
      SELECT (SELECT rowid FROM queue WHERE peer=person ORDER BY stamp DESC,rowid DESC LIMIT 1) FROM contacts
    )
    ORDER BY stamp,sequence
  `, JSON.stringify([...contacts, ...groups, ...saved].map(p => p.id))).map(decode);
  const photos = new Map(db.getAllSync<{ id: string; photo: string }>(
    'SELECT id,photo FROM photos WHERE photo IS NOT NULL',
  ).map(row => [row.id, row.photo]));
  const bios: Record<string, string> = JSON.parse(row.bios ?? '{}');
  if (row.bios !== null && row.pendingBio !== null) bios[account.id] = row.pendingBio;
  const withProfile = (person: Person) => {
    const bio = !person.deleted && !person.group && !person.bot && bios[person.id];
    return { ...person, photo: person.deleted ? undefined : photos.get(person.id) ?? person.photo, ...(bio && { bio }) };
  };
  if (groups.length) {
    // Group pages have their own cursor. Keep author labels in step with a
    // confirmed rename even while the next roster is still in flight.
    const names = new Map([account, ...contacts].filter(p => !p.deleted).map(p => [p.id, p.name]));
    for (const { group } of groups) {
      group.members = group.members.map(p => withProfile({ ...p, name: names.get(p.id) ?? p.name }));
    }
  }
  return {
    contacts: [...contacts.map(withProfile), ...groups.map(withProfile), ...saved], account: withProfile(account), messages,
    supportsVoiceTranscripts: row.voiceRevision !== null,
    voiceTranscriptSharing: (row.voicePending ?? row.voiceSharing) === null ? null : !!(row.voicePending ?? row.voiceSharing),
    canEditBio: row.bios !== null,
    mutedUntil: row.canMute ? mutedUntil() : undefined,
    pinned: pinnedPeers(),
    pinsAsRows: !!row.pinsAsRows,
    canReorderPins: !!row.canReorderPins,
    news: row.newsSubscribed === null ? undefined : { subscribed: !!row.newsSubscribed, readThrough: row.newsReadThrough },
    hideSenderByDefault: !!row.hideSender,
    photoQuality: row.photoQuality,
    videoQuality: row.videoQuality,
    composerDrafts: composerDrafts(),
    invitations: JSON.parse(state?.invitations ?? '[]') as GroupInvite[],
    groupUnreadByPeer: JSON.parse(state?.unread ?? '{}') as Record<string, number>,
    history: { messageWindow, locate, firstUnread, latestBotNotice, gallery, sharedCounts, sharedPage, searchPage, recentRecipients, pendingReadIds,
      directCursor: row.cursor, groupCursor: state?.cursor ?? 0 }, mediaCache,
    canSendAttachments: !!row.canSendAttachments,
    canSendLargeFiles: !!row.canSendAttachments && !!row.canSendLargeFiles && largeFilesAvailable(),
    quickReactions: row.quickReactions ? JSON.parse(row.quickReactions) as string[] : defaultQuickReactions,
    supportsCaptionReactions: !!row.supportsCaptionReactions,
    supportsMultipleReactions: !!row.supportsMultipleReactions,
    canReactToBots: !!row.canReactToBots,
    canReact: !!row.canReact, canReply: !!row.canReply, canLinkPreview: !!row.canLinkPreview,
    canSendImages: !!row.canSendImages, canSendVideos: !!row.canSendVideos,
    canSendExtendedMedia: !!row.canSendExtendedMedia,
    canSendMotionPhotos: !!row.canSendMotionPhotos,
    canSendHdrVideo: !!row.canSendHdrVideo,
    canSendLargeVideo: !!row.canSendLargeVideo,
  };
}

// A queued draft only has a temporary submission ID. Only reference messages
// the node has already assigned an ID in this conversation.
function target(local: string, peer: string, { sender, id }: MessageRef, caption?: Message) {
  const row = db.getFirstSync<{ message: string }>('SELECT message FROM history WHERE sender=? AND id=? AND conversation=?',
    sender, storageId(peer, id), peer);
  const message: Message | undefined = row ? JSON.parse(row.message) : undefined;
  if (!message || message.status === 'failed' || message.status === 'queued' ||
      peerId(message, local) !== peer) {
    throw new Error('Message unavailable.');
  }
  if (caption && (caption.recipient !== message.recipient || !isAlbumPhoto(message) || !message.body || message.body !== caption.body ||
      message.editedAt !== caption.editedAt || !current()?.supportsCaptionReactions)) {
    throw new Error('Caption unavailable.');
  }
  return { sender, id };
}

function scopedMentions(sender: string, recipient: string, ranges: Mention[], roster?: Person[]) {
  if (!ranges.length || sender === recipient) return;
  const allowed = new Set(isGroupId(recipient)
    ? roster?.filter(m => !m.deleted).map(m => m.id) ??
      db.getAllSync<{ id: string }>(`SELECT json_extract(member.value,'$.id') AS id
        FROM group_state, json_each(joined) AS room, json_each(room.value,'$.group.members') AS member
        WHERE json_extract(room.value,'$.id')=? AND NOT coalesce(json_extract(member.value,'$.deleted'),0)`,
        recipient).map(m => m.id)
    : [recipient]);
  const scoped = ranges.filter(m => m.id !== sender && allowed.has(m.id));
  return scoped.length ? scoped : undefined;
}

// Old nodes reject unknown fields. Persist their capability across launches
// and check membership again on replay in case a participant left offline.
export function outgoingMentions(local: string, peer: string, text: string, mentions?: readonly Mention[]) {
  if (!mentions?.length || !db.getFirstSync('SELECT 1 FROM device WHERE supportsMentions=1')) return;
  return scopedMentions(local, peer, trimMentions(text, mentions).mentions);
}

function incomingMentions(message: Message, roster?: Person[]) {
  if (message.forwardedFrom || !message.mentions) return;
  return scopedMentions(message.sender, message.recipient, validMentions(message.body, message.mentions), roster);
}

// The notification worker, system shares and an open composer can all
// outlive their original address book. Check the persisted grant at enqueue.
export function directContact(peer: string): Person | undefined {
  const row = db.getFirstSync<{ value: string }>(
    "SELECT value FROM device, json_each(contacts) WHERE json_extract(value,'$.id')=?", peer);
  if (row) return JSON.parse(row.value);
}

// A forward or restored upload can outlive the capability/roster that the
// composer saw. Bot contacts never receive the video or its audio.
export function mediaAllowed(peer: string, features: MediaFeatures) {
  const row = current();
  if (!row?.canSendExtendedMedia || (features.motion && !row.canSendMotionPhotos) ||
      (features.hdr && !row.canSendHdrVideo) || (features.largeVideo && !row.canSendLargeVideo)) return false;
  if (isGroupId(peer)) return !!joined(peer);
  if (peer === JSON.parse(row.account).id) return !!row.canSaveMessages;
  const person = directContact(peer);
  return !!person && !person.deleted && !person.bot;
}

// A composer can spend minutes exporting. Never attach a new bot grant to
// an old send intent, even if the UI hasn't rendered the new roster yet.
export function checkMediaRecipient(device: Device, captured: Person) {
  const row = current();
  if (!row || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) {
    throw new Error('This session has ended.');
  }
  if (captured.id === device.account.id) return;
  if (isGroupId(captured.id)) {
    const room = joined(captured.id);
    if (room && captured.group && (room.botAccessRevision ?? undefined) === captured.group.botAccessRevision) return;
  } else {
    const person = directContact(captured.id);
    if (person && !person.deleted && !!person.bot === !!captured.bot &&
        person.bot?.accessRevision === captured.bot?.accessRevision) return;
  }
  throw new Error('This chat changed while preparing your attachment. Review it before sending again.');
}

export function enqueue(device: Device, peer: string, text: string, replyTo?: MessageRef, media?: ChatImage | ChatAttachment,
  mentions?: readonly Mention[], id: string = Crypto.randomUUID(), locationStartUntil?: number,
  prepared?: Pick<import('./links/composerPreview').PreparedPreview, 'pending' | 'page'>) {
  if (peer === device.account.id && !current()?.canSaveMessages) throw new Error('Update your node to use Saved Messages.');
  let accessRevision: string | undefined;
  const room = isGroupId(peer) ? joined(peer) : undefined;
  if (isGroupId(peer) && !room) throw new Error('Group unavailable.');
  if (!room && peer !== device.account.id) {
    const person = directContact(peer);
    if (person?.bot) {
      const reason = botSendError(person);
      if (reason) throw new Error(reason);
      if (media?.kind === 'voice') {
        if (!canSendBotVoice(person)) throw new Error('Voice messages aren’t available in this chat.');
        if (text.trim()) throw new Error('Send the recording and text separately.');
      } else if (media) {
        if (!canSendBotPhoto(person)) throw new Error(canSendBotVoice(person)
          ? 'Only voice messages and text are available in this chat.' : `${person.name} only accepts text messages.`);
        if (media.kind !== undefined || media.motionSize !== undefined) throw new Error(`Choose a still photo for ${person.name}.`);
      }
      accessRevision = person.bot.accessRevision;
      if (!accessRevision) throw new Error('Reconnect to refresh your bot contact.');
    }
  }
  const body = staticLocationBody(text.trim());
  if ((!body && !media) || new TextEncoder().encode(body).length > 4000) {
    throw new Error('Write a shorter message, up to 4,000 bytes.');
  }
  const message: Message = {
    id, submissionId: id, sender: device.account.id, recipient: peer,
    body, status: 'queued', createdAt: Date.now(),
    replyTo: replyTo && target(device.account.id, peer, replyTo),
  };
  const ranges = body === text.trim() ? outgoingMentions(device.account.id, peer, text, mentions) : undefined;
  if (ranges) message.mentions = ranges;
  // A queued message must never gain permission from a later unblock,
  // reassignment or group re-invitation. The node checks the original stamp.
  if (accessRevision) message.accessRevision = accessRevision;
  if (room?.botAccessRevision && (ranges || message.replyTo)) message.botAccessRevision = room.botAccessRevision;
  let localFileId: string | undefined;
  if (media) {
    const row = current();
    if (media.kind === 'file' || media.kind === 'voice') {
      if (!row?.canSendAttachments) throw new Error('Update your node to send files and voice messages.');
      message.attachment = attachmentInfo(media);
      if (media.kind === 'voice' && !accessRevision && row.voiceRevision !== null && (row.voicePending ?? row.voiceSharing) &&
          (!room || /^[a-f0-9]{64}$/.test(room.voiceTranscriptGrant ?? ''))) {
        message.voiceTranscriptRevision = row.voiceRevision + (row.voicePending && !row.voiceSharing ? 1 : 0);
        if (room?.voiceTranscriptGrant) message.voiceTranscriptGrant = room.voiceTranscriptGrant;
      }
      localFileId = media.localFileId;
      if (localFileId && (!row.canSendLargeFiles || !largeFilesAvailable())) {
        throw new Error('Update the app and your node to send files over 4 MiB.');
      }
    } else {
      if (media.kind && !row?.canSendVideos) throw new Error('Update your node to send GIFs and videos.');
      if (!row?.canSendImages) throw new Error('Update your node to send photos.');
      if (media.motionSize !== undefined && !row.canSendMotionPhotos) {
        throw new Error('Turn off motion or update your node to send this photo.');
      }
      if (media.hdrSize !== undefined && !row.canSendHdrVideo) throw new Error('Choose this video again.');
      // A still-only entry point (paste/share, including to a bot) must not
      // smuggle the original clip through by dropping its metadata.
      if (!media.kind && media.motionSize === undefined && media.jpeg && stillPhotoBase64(media.jpeg) !== media.jpeg) {
        throw new Error('Choose a still photo or enable motion before sending.');
      }
      message.image = outgoingMediaInfo(media, !!row.canSendExtendedMedia && !accessRevision);
      if (isLargeVideo(message.image) && !row.canSendLargeVideo) throw new Error('Update your node to send large videos.');
      localFileId = media.localFileId;
      if (localFileId !== undefined && (!validFileId(localFileId) || !largeFilesAvailable() || !row.canSendLargeFiles)) {
        throw new Error('Couldn’t stage this attachment. Try a lower quality or send as a file.');
      }
      if (!media.kind && photoFormat(media.jpeg) === 'png' && !row.canSendPngPhotos) {
        throw new Error('Update your node to send transparent photos.');
      }
    }
  }
  // Keep local paste state outside the wire message. NULL delegates to normal
  // post-send lookup, empty suppresses it, and the submission ID awaits a result.
  const paste = !media && prepared && body === text.trim() ? prepared : undefined;
  const preview = !paste ? null : paste.pending ? id : paste.page ? JSON.stringify(paste.page) : '';
  db.runSync('INSERT INTO queue (submissionId, message, jpeg, localFileId, pastePreview) VALUES (?, ?, ?, ?, ?)',
    id, JSON.stringify(locationStartUntil ? { ...message, locationStartUntil } : message), media?.jpeg ?? null, localFileId ?? null, preview);
  return message;
}

function checkDestination(device: Device, peer: string, source: 'share' | 'notification') {
  const row = current();
  if (!row || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) throw new Error('Conversation unavailable.');
  const allowed = peer === device.account.id
    ? source === 'share' && row.canSaveMessages
    : isGroupId(peer) || (JSON.parse(row.contacts) as Person[]).some(contact =>
      contact.id === peer && !contact.deleted && (source !== 'share' || !contact.bot));
  if (!allowed || cachedAppOnly(db.getFirstSync<{ value: string }>(
    'SELECT value FROM bot_ui WHERE peer=?', peer)?.value)) throw new Error('Conversation unavailable.');
}

// Keep only the opaque action ID after acceptance, including after a message
// is deleted. Replaying a cold-launch callback must never recreate the send.
export function enqueueNotificationReply(device: Device, { id, peer, text }: NotificationReply) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(id) ||
      typeof peer !== 'string' || typeof text !== 'string') throw new Error('Invalid notification reply.');
  let draft: Message | undefined;
  db.withTransactionSync(() => {
    checkDestination(device, peer, 'notification');
    if (db.runSync('INSERT OR IGNORE INTO notification_replies(id) VALUES (?)', id).changes) {
      draft = enqueue(device, peer, text);
    }
  });
  return draft;
}

// A lifetime check must not read a queued video's base64 payload.
export function hasPendingDraft() {
  return !!db.getFirstSync('SELECT 1 FROM queue WHERE failed=0 LIMIT 1');
}

export function pendingDraft(id: string, includeStopping = false) {
  // A live attempt can still acknowledge a stop or a commit after cancellation.
  const row = db.getFirstSync<{ failed: number }>('SELECT failed FROM queue WHERE submissionId=?', id);
  return row?.failed === 0 || (includeStopping && row?.failed === 2);
}

// Persist the user's intent before crossing the bridge. Keep the bytes for
// rekeying if the node accepted the draft just as cancellation was requested.
export function stopRetryingUpload(message: Message) {
  return !!db.runSync('UPDATE queue SET failed=2 WHERE submissionId=? AND peer=? AND failed=0 AND jpeg IS NOT NULL',
    message.id, message.recipient).changes;
}

export function dropStoppedUpload(message: Message) {
  const dropped = !!db.runSync('DELETE FROM queue WHERE submissionId=? AND peer=? AND failed=2',
    message.id, message.recipient).changes;
  if (dropped) releaseFiles();
  return dropped;
}

// Cancellations only touch the durable outbox. Accepted media and other
// album members have separate submission IDs and remain available.
export function discardUpload(device: Device, message: Message) {
  const { submissionId, recipient } = message;
  if (!submissionId || message.sender !== device.account.id || message.id !== submissionId) return;
  db.withTransactionSync(() => {
    const row = db.getFirstSync<{ message: string }>(
      'SELECT message FROM queue WHERE submissionId=? AND peer=? AND failed IN (0,2) AND jpeg IS NOT NULL',
      submissionId, recipient);
    if (!row) return;
    const draft: Message = JSON.parse(row.message);
    if (draft.sender !== device.account.id || draft.status !== 'queued') return;
    // The caption and reply belong to the batch. Carry them to the next
    // unsent photo if the user canceled its cover.
    if (draft.body || draft.replyTo) {
      for (const sibling of missingAlbumParts([draft])) {
        if (!sibling.submissionId || sibling.submissionId <= submissionId) continue;
        const next = db.getFirstSync<{ message: string }>(
          'SELECT message FROM queue WHERE submissionId=? AND peer=? AND failed=0',
          sibling.submissionId, recipient);
        if (!next) continue;
        const cover: Message = JSON.parse(next.message);
        if (cover.body || cover.replyTo || albumKey(cover) !== albumKey(draft)) break;
        db.runSync('UPDATE queue SET message=? WHERE submissionId=?',
          JSON.stringify({ ...cover, body: draft.body, mentions: draft.mentions, replyTo: draft.replyTo,
            botAccessRevision: draft.botAccessRevision }), sibling.submissionId);
        break;
      }
    }
    db.runSync('DELETE FROM queue WHERE submissionId=?', submissionId);
  });
  releaseFiles();
}

export function enqueuePhotos(device: Device, peer: string, text: string, replyTo: MessageRef | undefined, photos: ChatImage[],
  mentions?: readonly Mention[]) {
  let messages: Message[] = [];
  db.withTransactionSync(() => { messages = insertPhotos(device, peer, text, replyTo, photos, mentions); });
  return messages;
}

function insertPhotos(device: Device, peer: string, text: string, replyTo: MessageRef | undefined, photos: ChatImage[],
  mentions?: readonly Mention[]) {
  if (!photos.length || photos.length > 6) throw new Error('Choose up to six photos.');
  if (photos.length > 1 && !isGroupId(peer) && directContact(peer)?.bot) {
    throw new Error('Send one photo at a time to a bot.');
  }
  const ids = albumIds(photos, Crypto.randomUUID);
  return photos.map((photo, i) => enqueue(device, peer, i ? '' : text, i ? undefined : replyTo, photo, i ? undefined : mentions, ids?.[i]));
}

// Failed and canceling drafts still own their upload until deletion commits.
// A database error must propagate so callers retain the staged copy.
export function hasQueuedUpload(localFileId: string): boolean {
  return !!db.getFirstSync('SELECT 1 FROM queue WHERE localFileId=?', localFileId);
}

// A crash after this commit but before clearing the native share must not
// enqueue a second copy, even if the first has already reached the node.
export function enqueueShare(device: Device, id: string, peer: string, text: string, photos: ChatImage[], file?: ChatAttachment) {
  if (!/^[\w-]{16,128}$/.test(id)) throw new Error('Invalid share.');
  if (photos.length && file) throw new Error('Share files separately from photos and videos.');
  db.withTransactionSync(() => {
    checkDestination(device, peer, 'share');
    if (!db.runSync('INSERT OR IGNORE INTO received_shares(id) VALUES (?)', id).changes) return;
    if (photos.length) insertPhotos(device, peer, text, undefined, photos);
    else enqueue(device, peer, text, undefined, file);
  });
}

export function nextDraft(textOnly = false): (Message & { image?: ChatImage; attachment?: ChatAttachment }) | undefined {
  // Every attachment uses the jpeg slot (including an empty string for a
  // staged file). During an upload or its backoff, only pass earlier media
  // in other chats. A sync echo removes the barrier even before a late reply.
  type DraftRow = { message: string; jpeg: string | null; localFileId: string | null };
  const row = textOnly
    ? db.getFirstSync<DraftRow>(`SELECT message, jpeg, localFileId FROM queue q
        WHERE failed=0 AND jpeg IS NULL AND NOT EXISTS (
          SELECT 1 FROM queue media WHERE media.peer=q.peer AND media.rowid<q.rowid
            AND media.failed IN (0,2) AND media.jpeg IS NOT NULL)
        ORDER BY rowid LIMIT 1`)
    : db.getFirstSync<DraftRow>("SELECT message, jpeg, localFileId FROM queue WHERE failed=0 ORDER BY rowid LIMIT 1");
  if (!row) return;
  const draft = JSON.parse(row.message);
  if (draft.locationStartUntil !== undefined) {
    if (draft.locationStartUntil <= Date.now()) {
      return cancelLocationDraft(draft) ? nextDraft(textOnly) : undefined;
    }
    delete draft.locationStartUntil;
  }
  if (draft.mentions) draft.mentions = outgoingMentions(draft.sender, draft.recipient, draft.body, draft.mentions);
  if (draft.image) {
    draft.image.jpeg = row.jpeg;
    if (row.localFileId) draft.image.localFileId = row.localFileId;
  }
  if (draft.attachment) {
    if (draft.voiceTranscriptRevision !== undefined && voiceTranscriptRevision(draft) === undefined) {
      delete draft.voiceTranscriptRevision;
      // The pending CAS can complete during upload preparation. Preserve
      // its original grant only while the same membership remains active.
      if (draft.voiceTranscriptGrant && joined(draft.recipient)?.voiceTranscriptGrant !== draft.voiceTranscriptGrant) {
        delete draft.voiceTranscriptGrant;
      }
    }
    draft.attachment.jpeg = row.jpeg;
    if (row.localFileId) draft.attachment.localFileId = row.localFileId;
  }
  return draft;
}

// A confirmation may outlive a retry or sync acknowledgment. Only
// delete the failed outbox row, never a sending or committed message.
export function discardFailed(device: Device, message: Message) {
  if (message.status !== 'failed' || message.sender !== device.account.id ||
      !message.submissionId || message.id !== message.submissionId) return false;
  const removed = db.runSync(`DELETE FROM queue WHERE submissionId=? AND peer=? AND failed=1
    AND json_extract(message,'$.sender')=?`, message.id, message.recipient, message.sender);
  if (removed.changes) releaseFiles();
  return !!removed.changes;
}

export function markFailed(submissionId: string, failed: boolean) {
  const status = failed ? 'failed' : 'queued';
  db.runSync("UPDATE queue SET failed=?, message=json_set(message, '$.status', ?) WHERE submissionId=? AND failed<>2",
    Number(failed), status, submissionId);
}

function deleted(sender: string, id: string) {
  return db.getFirstSync('SELECT 1 FROM deleted_messages WHERE sender=? AND id=?', sender, id);
}

// Keep only the scoped identity. A delayed send acknowledgement, a stale
// page, or a replay after a cursor rewind must never recreate the content.
function erase(local: string, ref: Deletion, group?: string) {
  const { sender, id: wireId } = ref;
  if (!sender || !wireId || wireId.includes(':')) throw new Error('Invalid deletion');
  const id = storageId(group ?? '', wireId);
  const scope = group ?? null;
  const original = db.getFirstSync<{ image: number; submissionId: string | null }>(
    `SELECT json_extract(message,'$.image') IS NOT NULL AS image,
      json_extract(message,'$.submissionId') AS submissionId FROM history WHERE sender=? AND id=?`, sender, id);
  db.runSync('INSERT OR IGNORE INTO deleted_messages VALUES (?,?)', sender, id);
  db.runSync('DELETE FROM pending_reactions WHERE sender=? AND id=?', sender, id);
  db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=?', sender, id);
  db.runSync("DELETE FROM message_images WHERE sender=? AND id IN (?, 'paired:' || ?)", sender, id, id);
  db.runSync('DELETE FROM history WHERE sender=? AND id=?', sender, id);
  shared.invalidate();
  if (sender !== local) {
    db.runSync('DELETE FROM receipts WHERE peer=? AND id=?', group ?? sender, wireId);
  } else {
    const submission = original?.submissionId ?? ref.submissionId;
    if (submission) {
      db.runSync(`DELETE FROM queue WHERE submissionId=? AND
        (CASE WHEN peer GLOB 'group:*' THEN peer END) IS ?`, submission, scope);
    }
  }
  // Preserve what people wrote in replies, removing just the reference
  // from committed messages and any queued or failed outgoing replies.
  db.runSync(`UPDATE history SET message=json_remove(message,'$.replyTo')
    WHERE json_extract(message,'$.replyTo') IS NOT NULL
    AND json_extract(message,'$.replyTo.sender')=? AND json_extract(message,'$.replyTo.id')=?
    AND (CASE WHEN conversation GLOB 'group:*' THEN conversation END) IS ?`, sender, wireId, scope);
  db.runSync(`UPDATE queue SET message=json_remove(message,'$.replyTo')
    WHERE json_extract(message,'$.replyTo.sender')=? AND json_extract(message,'$.replyTo.id')=?
    AND (CASE WHEN peer GLOB 'group:*' THEN peer END) IS ?`, sender, wireId, scope);
  if (original?.image) {
    const video = db.getFirstSync<{ token: string }>('SELECT token FROM video_replays WHERE sender=? AND id=?', sender, id);
    if (video) {
      db.runSync('DELETE FROM video_replays WHERE sender=? AND id=?', sender, id);
      evictVideo(video.token);
    }
    mediaCache = { loadImage };
  }
}

export function applyDeletion(device: Device, message: Message) {
  const group = isGroupId(message.recipient) ? message.recipient : undefined;
  db.withTransactionSync(() => erase(device.account.id, message, group));
  releaseFiles();
}

function reconcileVoice(message: Message, id: string, localId: string, bot: boolean) {
  const { sender, recipient, submissionId, attachment } = message;
  const voice = attachment?.kind === 'voice' && !bot && !message.forwardedFrom &&
    !message.botNotice && !message.botAuthorName && !message.notificationPreview &&
    message.status !== 'failed' && message.status !== 'queued';
  if (message.voiceTranscriptRevision !== undefined || message.voiceTranscriptGrant !== undefined || message.voiceTranscript !== undefined ||
      message.needsVoiceTranscript !== undefined || voice) {
    const prior = voice && db.getFirstSync<{ message: string }>(`
      SELECT message FROM history
      WHERE sender=? AND id=? AND json_extract(message,'$.recipient')=?
        AND json_extract(message,'$.attachment.kind')='voice'
        AND json_extract(message,'$.attachment.size')=? AND json_extract(message,'$.createdAt')=?
    `, sender, id, recipient, attachment.size, message.createdAt);
    const existing: Message | undefined = prior ? JSON.parse(prior.message) : undefined;
    const canonical = voice && (transcriptText(existing?.voiceTranscript) ?? transcriptText(message.voiceTranscript));
    // A caption and its transcript can arrive on independent timelines.
    // An older page can still add text without rolling back a newer edit.
    if (canonical && existing?.editedAt && existing.editedAt > (message.editedAt ?? 0)) message = existing;
    else message = { ...message };
    delete message.voiceTranscriptRevision;
    delete message.voiceTranscriptGrant;
    delete message.voiceTranscript;
    if (canonical) message.voiceTranscript = canonical;
    if (!voice || canonical || sender !== localId || message.needsVoiceTranscript !== true ||
        !Number.isSafeInteger(message.createdAt) || message.createdAt <= Date.now() - transcriptLifetime) {
      delete message.needsVoiceTranscript;
    }
  }
  if (sender !== localId || attachment?.kind !== 'voice') return message;
  if (!message.needsVoiceTranscript) {
    db.runSync('DELETE FROM voice_jobs WHERE sender=? AND id=?', sender, id);
    return message;
  }
  // Both the send response and an ordinary page can be the first ACK.
  // Preserve any work already in progress, including staged offline text.
  if (submissionId) db.runSync(`
    UPDATE OR IGNORE voice_jobs SET id=? WHERE submission=? AND sender=? AND peer=? AND id IS NULL
      AND EXISTS(SELECT 1 FROM queue WHERE submissionId=? AND peer=? AND
        json_extract(message,'$.attachment.kind')='voice' AND json_extract(message,'$.attachment.size')=?)`,
    id, submissionId, sender, recipient, submissionId, recipient, attachment.size);
  const now = Date.now();
  db.runSync(`INSERT OR IGNORE INTO voice_jobs(sender,peer,id,ready,expires)
    SELECT ?,?,?,?,? FROM device WHERE voiceSharing=1 AND voicePending IS NULL`,
    sender, recipient, id, now + 30000, Math.min(message.createdAt, now) + transcriptLifetime);
  return message;
}

function save(message: Message, localId: string, canLinkPreview: number, roster?: Person[], bot = false) {
  const { sender, submissionId, recipient, body } = message;
  // The wire submission still retires an outbox row below. A cancelled
  // server event has no local retry action and a program cannot read as a human.
  if (bot && sender === localId) {
    if (message.status === 'failed') message = { ...message, submissionId: undefined };
    if (message.status === 'read') message = { ...message, status: 'delivered', readAt: undefined };
  }
  const group = isGroupId(recipient);
  const id = storageId(recipient, message.id);
  if (deleted(sender, id)) {
    if (sender === localId && submissionId) {
      db.runSync('DELETE FROM queue WHERE submissionId=? AND peer=?', submissionId, recipient);
    }
    return;
  }
  if (message.replyTo && deleted(message.replyTo.sender, storageId(recipient, message.replyTo.id))) {
    message = { ...message, replyTo: undefined };
  }
  // Treat invalid annotations as plain text. On initial group sync the
  // authoritative roster belongs to this same page, not the previous one.
  if (message.mentions !== undefined) message = { ...message, mentions: incomingMentions(message, roster) };
  // Keep the first observed time per alert on nodes without alertAt. A
  // subsequent silent edit changes editedAt without changing the alert.
  if (group && message.alertEntry && message.botAuthorName && message.status === 'received' && !message.alertAt) {
    const prior = db.getFirstSync<{ at: number | null }>(`
      SELECT coalesce(json_extract(message,'$.alertAt'),json_extract(message,'$.editedAt')) AS at
      FROM history WHERE sender=? AND id=? AND json_extract(message,'$.alertEntry')=?
    `, sender, id, message.alertEntry);
    if (prior?.at && prior.at !== message.editedAt) message = { ...message, alertAt: prior.at };
  }
  message = reconcileVoice(message, id, localId, bot);
  // A page requested before the edit may arrive after its acknowledgement.
  // Never roll back a newer revision or restore a removed preview.
  const saved = db.runSync(`INSERT INTO history(sender,id,message) VALUES (?, ?, ?) ON CONFLICT(sender,id) DO UPDATE SET message=
    CASE WHEN json_extract(history.message,'$.linkPreviewRemoved')=1
      THEN json_set(json_remove(excluded.message,'$.linkPreview'),'$.linkPreviewRemoved',json('true'))
      ELSE excluded.message END
    WHERE coalesce(json_extract(excluded.message,'$.editedAt'),0) >= coalesce(json_extract(history.message,'$.editedAt'),0)`,
    sender, id, JSON.stringify(message));
  if (saved.changes) {
    shared.index(peerId(message, localId), id, message);
    search.index(message, id);
  }
  if (message.status === 'received' && sender !== localId) {
    db.runSync('INSERT OR IGNORE INTO receipts VALUES (?,?,0,1)', group ? recipient : sender, message.id);
    if (group && saved.changes && message.botAuthorName && message.alertEntry === undefined) {
      // An older restored node may resend the same report without its entry.
      db.runSync('DELETE FROM receipt_alerts WHERE peer=? AND id=?', recipient, message.id);
    } else if (group && saved.changes && message.alertEntry && Number.isSafeInteger(message.alertEntry)) {
      const alert = db.runSync(`INSERT INTO receipt_alerts VALUES (?,?,?,?)
        ON CONFLICT(peer,id) DO UPDATE SET entry=excluded.entry WHERE entry<>excluded.entry`,
        recipient, message.id, sender, message.alertEntry);
      if (alert.changes) {
        // Retire a pending offline read of the previous report. An ordinary
        // edit or replay has the same entry and leaves that read intact.
        db.runSync('DELETE FROM pending_read_times WHERE peer=? AND id=?', recipient, message.id);
        db.runSync('UPDATE receipts SET seen=0,pending=0 WHERE peer=? AND id=? AND seen=1', recipient, message.id);
        db.runSync('UPDATE unread_counts SET dirty=1 WHERE peer=?', recipient);
      }
    }
  }
  // A sync can find our submission even if its HTTP response was lost.
  if (message.sender !== localId) return;
  if (message.linkPreviewRemoved || message.editedAt) {
    db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=?', sender, id);
  } else if (message.linkPreview) {
    // A sync can acknowledge an upload, but must never undo a queued removal.
    db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=? AND (body IS NOT NULL OR preview IS NOT NULL)', sender, id);
  } else if (!bot && !message.image && !message.attachment && canLinkPreview && submissionId && message.status !== 'failed') {
    // Only an exact match for a draft on this installation can start a fetch.
    // Never take a URL from restored history or another sender/device.
    db.runSync(`INSERT OR IGNORE INTO pending_previews (sender,id,peer,body,preview)
      SELECT ?,?,?,CASE WHEN pastePreview IS NULL OR pastePreview=submissionId THEN json_extract(message,'$.body') END,
      pastePreview FROM queue WHERE submissionId=? AND failed=0 AND pastePreview IS NOT ''
      AND json_extract(message,'$.recipient')=? AND json_extract(message,'$.body')=?`,
      sender, id, recipient, submissionId, recipient, body);
  }
  if (submissionId) {
    if (message.image || message.attachment) {
      // Don't promote a peer-bound PNG to the permanent cache. The node
      // may have sent a JPEG with identical dimensions, even on a lost ACK.
      const result = db.runSync(`INSERT OR REPLACE INTO message_images
        SELECT ?,?,jpeg FROM queue WHERE submissionId=? AND peer=? AND jpeg IS NOT NULL AND localFileId IS NULL
          AND (?=0 OR substr(jpeg,1,11)<>'iVBORw0KGgo')
          AND json_extract(message,'$.image.motionSize') IS ? AND json_extract(message,'$.image.hdrSize') IS ?`,
        sender, mediaCacheId(id, message.image), submissionId, recipient, Number(!bot && mayConvertPhoto(message)),
        message.image?.motionSize ?? null, message.image?.hdrSize ?? null);
      if (result.changes) trimImages();
    }
    db.runSync('DELETE FROM queue WHERE submissionId=? AND peer=?', submissionId, recipient);
  }
}

// Cap the cache at 32 attachments and 16 MiB of encoded data. Unsent originals live separately
// in the durable queue and can never be evicted by incoming messages.
function trimImages() {
  db.execSync(`DELETE FROM message_images WHERE rowid NOT IN (
    SELECT id FROM (
      SELECT rowid AS id, sum(length(CAST(jpeg AS BLOB))) OVER (ORDER BY rowid DESC) AS bytes
      FROM message_images ORDER BY rowid DESC LIMIT 32
    ) WHERE bytes <= 16 * 1024 * 1024
  )`);
}

type FetchBytes = (checkAvailable: () => void, active: () => boolean) => Promise<{ jpeg: string }>;
type Reader = { pending: Map<string, PendingDownload>; active?: () => boolean };
export type PendingDownload = { readers: (() => boolean)[]; result: Promise<string> };

// Never trust handles in synced metadata. Only this account's private queue
// can associate a staged visual with a particular submission and chat.
function queuedFile(message: Message) {
  const { sender, id, recipient, image } = message;
  return db.getFirstSync<{ localFileId: string }>(
    `SELECT localFileId FROM queue WHERE submissionId=? AND peer=? AND localFileId IS NOT NULL
       AND json_extract(message,'$.sender')=? AND json_extract(message,'$.image.size')=?
       AND json_extract(message,'$.image.kind') IS ? AND json_extract(message,'$.image.motionSize') IS ?
       AND json_extract(message,'$.image.hdrSize') IS ?`,
    id, recipient, sender, image?.size ?? null, image?.kind ?? null, image?.motionSize ?? null, image?.hdrSize ?? null)?.localFileId;
}

export async function queuedVideoChunk(message: Message, offset: number) {
  const local = queuedFile(message);
  if (!local || !message.image?.size || message.image.kind !== 'video') throw new Error('Video unavailable.');
  const data = await stagedChunk(local, message.image.size, offset);
  if (local !== queuedFile(message)) throw new Error('Video unavailable.');
  return data;
}

export async function readQueuedMedia(message: Message, sink: DownloadSink) {
  const { image } = message;
  const local = queuedFile(message);
  if (!local || !image?.size) throw new Error('Attachment unavailable.');
  await readStagedMedia(local, image.size, {
    active: () => sink.active() && queuedFile(message) === local,
    write: sink.write,
  });
}

type CachedImage = { jpeg: string };

function cachedBytes(cached: CachedImage | null, image: Message['image']) {
  if (cached?.jpeg && (!(image?.motionSize || image?.hdrSize) ||
      cached.jpeg.length === Math.ceil((image.size ?? 0) / 3) * 4)) return cached.jpeg;
}

// A speculative read never enters the download queue or touches staged files.
// Yield first so the selected page can submit work before either neighbor.
export async function readCachedPhoto(message: Message, active = () => true) {
  const { sender, recipient, image } = message;
  if (!image || (image.kind && (image.size ?? 0) > MAX_ATTACHMENT_BYTES) || message.notificationPreview || !active() ||
      message.status === 'queued' || message.status === 'failed') return;
  const id = storageId(recipient, message.id);
  const key = current()?.key;
  const available = () => active() && current()?.key === key && !deleted(sender, id) &&
    (!isGroupId(recipient) || joined(recipient));
  if (!key) return;
  await new Promise(resolve => setTimeout(resolve, 0));
  if (!available()) return;
  const cacheId = mediaCacheId(id, image);
  // The desktop SQLite adapters only expose synchronous statements.
  const reader: Pick<typeof db, 'getFirstSync'> & {
    getFirstAsync?: (sql: string, sender: string, id: string) => Promise<CachedImage | null>;
  } = db;
  const row = reader.getFirstAsync
    ? await reader.getFirstAsync('SELECT jpeg FROM message_images WHERE sender=? AND id=?', sender, cacheId)
    : cachedImageSync(sender, cacheId);
  const bytes = cachedBytes(row, image);
  if (bytes && available()) return mediaUri(image, bytes);
}

export async function loadImage(message: Message, fetch: FetchBytes, refresh = false, reader?: Reader) {
  if (!message.image) throw new Error('Image unavailable.');
  if (message.image.kind && (message.image.size ?? 0) > MAX_ATTACHMENT_BYTES) {
    throw new Error('Open this video to play it.');
  }
  return mediaUri(message.image, await loadBytes(message, fetch, refresh, reader));
}

// A waveform can use bytes already present on this device. Never start a
// network transfer just because a message scrolled into view.
export async function readCachedVoice(message: Message, active = () => true) {
  const { sender, recipient, attachment } = message;
  if (attachment?.kind !== 'voice' || attachment.size > MAX_ATTACHMENT_BYTES ||
      message.notificationPreview || !active()) return;
  const key = current()?.key;
  if (!key) return;
  const id = storageId(recipient, message.id);
  await new Promise(resolve => setTimeout(resolve, 0));
  if (!active() || current()?.key !== key || deleted(sender, id) ||
      (isGroupId(recipient) && !joined(recipient))) return;
  const row = message.status === 'queued' || message.status === 'failed'
    ? db.getFirstSync<CachedImage>('SELECT jpeg FROM queue WHERE submissionId=? AND peer=?', message.id, recipient)
    : cachedImageSync(sender, mediaCacheId(id, undefined));
  if (row?.jpeg?.length === Math.ceil(attachment.size / 3) * 4) return row.jpeg;
}

// A tiny preview survives audio eviction but is removed with the message.
// Never issue the full attachment request on a speculative read.
export async function loadVoiceWaveform(message: Message, active: () => boolean,
  fetch?: (available: () => boolean) => Promise<number[]>) {
  const { sender, recipient, attachment } = message;
  if (attachment?.kind !== 'voice' || message.image || message.notificationPreview || !active()) return;
  const key = current()?.key;
  if (!key) return;
  if (message.status === 'queued' || message.status === 'failed') {
    const data = await readCachedVoice(message, active);
    return data ? memoPeaks(data) : undefined;
  }
  const id = storageId(recipient, message.id);
  const available = () => active() && current()?.key === key && !deleted(sender, id) &&
    (!isGroupId(recipient) || !!joined(recipient)) &&
    !!db.getFirstSync('SELECT 1 FROM history WHERE sender=? AND id=?', sender, id);
  if (!available()) return;
  const row = db.getFirstSync<{ levels: string }>(
    'SELECT levels FROM voice_waveforms WHERE sender=? AND id=?', sender, id);
  if (row) return (JSON.parse(row.levels) as number[]).map(n => n / 255);
  const data = await readCachedVoice(message, active);
  if (!available()) return;
  const levels = data ? memoPeaks(data).map(n => Math.round(n * 255)) : await fetch?.(available);
  if (!available() || !Array.isArray(levels) || levels.length !== columns ||
      !levels.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return;
  db.runSync('INSERT OR REPLACE INTO voice_waveforms VALUES (?,?,?)', sender, id, JSON.stringify(levels));
  return levels.map(n => n / 255);
}

export async function loadAttachment(message: Message, fetch: FetchBytes, reader?: Reader) {
  if (!message.attachment || message.attachment.size > MAX_ATTACHMENT_BYTES) throw new Error('Attachment unavailable.');
  return loadBytes(message, fetch, false, reader);
}

async function loadBytes(message: Message, fetch: FetchBytes, refresh: boolean, reader?: Reader) {
  const { sender, recipient, image, attachment } = message;
  const id = storageId(recipient, message.id);
  const group = isGroupId(recipient);
  const key = current()?.key;
  if (!key || deleted(sender, id) || (group && !joined(recipient))) throw new Error('Attachment unavailable.');
  // A decoder can request fresh bytes, but a local submission has no remote ID yet.
  if (message.status === 'queued' || message.status === 'failed') {
    if (image?.size && image.size > MAX_ATTACHMENT_BYTES) {
      const jpeg = await readChunkedPhoto(image.size, reader?.active ?? (() => true), sink => readQueuedMedia(message, sink));
      checkAvailable();
      mediaInfo({ ...image, jpeg }, true);
      return jpeg;
    }
    const draft = db.getFirstSync<{ jpeg: string }>('SELECT jpeg FROM queue WHERE submissionId=? AND peer=?', message.id, recipient);
    if (!draft?.jpeg) throw new Error('Attachment unavailable.');
    return draft.jpeg;
  }
  const cacheId = mediaCacheId(id, image);
  if (!refresh) {
    const bytes = cachedBytes(cachedImageSync(sender, cacheId), image);
    if (bytes) return bytes;
  }
  // Recheck after waiting in the queue, on retries and before caching a late response.
  function checkAvailable() {
    if (current()?.key !== key || (group && !joined(recipient))) throw new Error('Pairing changed while loading attachment.');
    if (deleted(sender, id)) throw new Error('Attachment unavailable.');
  }
  async function retrieve(active: () => boolean) {
    const { jpeg } = await fetch(checkAvailable, active);
    checkAvailable();
    if (attachment) attachmentInfo({ ...attachment, jpeg });
    else if (image) mediaInfo({ ...image, jpeg }, image.size !== undefined);
    db.withTransactionSync(() => {
      db.runSync('INSERT OR REPLACE INTO message_images VALUES (?,?,?)', sender, cacheId, jpeg);
      trimImages();
    });
    return jpeg;
  }
  const active = reader?.active ?? (() => true);
  if (!reader) return retrieve(active);
  // A transcript remount, gallery prefetch or copy can miss the same cache
  // entry. Share the entire operation through validation and SQLite commit.
  const identity = JSON.stringify([key, sender, id, image?.motionSize, image?.hdrSize]);
  const existing = reader.pending.get(identity);
  if (existing) {
    existing.readers.push(active);
    return existing.result;
  }
  const readers = [active];
  const result = retrieve(() => readers.some(visible => visible()));
  reader.pending.set(identity, { readers, result });
  try {
    return await result;
  } finally {
    if (reader.pending.get(identity)?.result === result) reader.pending.delete(identity);
  }
}

// The Windows preload builds its statement catalog from literal SQL at db calls.
function cachedImageSync(sender: string, cacheId: string) {
  return db.getFirstSync<CachedImage>('SELECT jpeg FROM message_images WHERE sender=? AND id=?', sender, cacheId);
}

export function accepted(device: Device, message: Message) {
  if (isGroupId(message.recipient) && !joined(message.recipient)) return;
  // Only a live submission can promote recognition on an upload reply.
  // A delayed ACK can predate a new sharing cycle or group membership.
  // Let authoritative sync introduce work from another paired device.
  if (message.attachment?.kind === 'voice' && voiceTranscriptRevision(message) === undefined) {
    const id = storageId(message.recipient, message.id);
    if (db.getFirstSync('SELECT 1 FROM history WHERE sender=? AND id=?', message.sender, id)) return;
    message = { ...message, voiceTranscript: undefined, needsVoiceTranscript: undefined };
  }
  const bot = !isGroupId(message.recipient) && !!directContact(message.recipient)?.bot;
  const row = current()!;
  const previews = message.recipient === device.account.id ? row.canSavedLinkPreview : row.canLinkPreview;
  db.withTransactionSync(() => save(message, device.account.id, previews, undefined, bot));
  releaseFiles();
}

export function applyEdit(device: Device, original: Message, body: string, response: Message) {
  const { sender, editedAt } = response;
  if (sender !== device.account.id || sender !== original.sender || response.id !== original.id ||
      response.recipient !== original.recipient || response.body !== body) {
    throw new Error('The node returned a different message.');
  }
  if (body === original.body && editedAt === original.editedAt) return;
  if (!editedAt || !Number.isSafeInteger(editedAt) || editedAt <= (original.editedAt ?? 0)) {
    throw new Error('The node did not confirm the edit.');
  }
  // Only the content belongs to this acknowledgement. A sync may already
  // have advanced delivery, reactions or even the text on a second device.
  const id = storageId(original.recipient, original.id);
  const mentions = incomingMentions(response);
  db.withTransactionSync(() => {
    const edited = db.runSync(`UPDATE history SET message=json_patch(json_set(json_remove(
      CASE WHEN ?='' THEN json_remove(message,'$.captionReactions') ELSE message END,'$.linkPreview'),
      '$.body',?,'$.editedAt',?,'$.linkPreviewRemoved',json('true')), json_object('mentions',json(?)))
      WHERE sender=? AND id=? AND coalesce(json_extract(message,'$.editedAt'),0) < ?`,
      body, body, editedAt, mentions ? JSON.stringify(mentions) : null, sender, id, editedAt);
    if (edited.changes) {
      // A transcript can land while the caption editor is open.
      const updated: Message = original.attachment?.kind === 'voice'
        ? JSON.parse(db.getFirstSync<{ message: string }>('SELECT message FROM history WHERE sender=? AND id=?', sender, id)!.message)
        : { ...original, body, mentions, editedAt };
      shared.index(original.recipient, id, updated);
      search.index(updated, id);
    }
    db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=?', sender, id);
  });
}

export function cursor() {
  return current()!.cursor;
}

export function groupCursor() {
  return db.getFirstSync<{ cursor: number }>('SELECT cursor FROM group_state')?.cursor ?? 0;
}

function joined(id: string) {
  return db.getFirstSync<{ botAccessRevision: string | null; voiceTranscriptGrant: string | null }>(`
    SELECT json_extract(value,'$.group.botAccessRevision') AS botAccessRevision,
           json_extract(value,'$.group.voiceTranscriptGrant') AS voiceTranscriptGrant
    FROM group_state, json_each(joined) WHERE json_extract(value,'$.id')=?`, id);
}

function retireReceipts(peer: string) {
  db.runSync('DELETE FROM unread_counts WHERE peer=?', peer);
  db.runSync('DELETE FROM reaction_reads WHERE peer=?', peer);
  db.runSync('DELETE FROM receipts WHERE peer=?', peer);
}

function retireConversation(id: string) {
  const videos = db.getAllSync<{ token: string }>(`
    SELECT token FROM video_replays JOIN history USING (sender,id) WHERE conversation=?`, id);
  db.runSync(`DELETE FROM video_replays WHERE (sender,id) IN (
    SELECT sender,id FROM history WHERE conversation=?
  )`, id);
  for (const { token } of videos) evictVideo(token);
  mediaCache = { loadImage };
  retireChatState(id);
  db.runSync('DELETE FROM pending_reactions WHERE peer=?', id);
  db.runSync('DELETE FROM pending_previews WHERE peer=?', id);
  db.runSync(`DELETE FROM message_images WHERE (sender,id) IN (
    SELECT sender,id FROM history WHERE conversation=? UNION ALL
    SELECT sender,'paired:' || id FROM history WHERE conversation=?
  )`, id, id);
  db.runSync('DELETE FROM history WHERE conversation=?', id);
  shared.invalidate();
  retireReceipts(id);
  db.runSync('DELETE FROM queue WHERE peer=?', id);
}

// A direct or group sync requested before a preference change may complete
// afterward. Keep delivered messages, but never revive the old consent.
function voiceRequest(message: Message, row: Row, sharing?: Sharing) {
  if (message.needsVoiceTranscript && (!sharing?.enabled || sharing.revision < (row.voiceRevision ?? 0) ||
      row.voicePending === 0)) return { ...message, needsVoiceTranscript: undefined };
  return message;
}

export function applyGroupPage(device: Device, page: GroupPage) {
  const previous = groupState();
  const after = previous?.cursor ?? 0;
  const rewind = page.rewindFrom !== undefined;
  if (!Number.isSafeInteger(page.cursor) || page.cursor < 0 ||
      (rewind ? page.rewindFrom !== after || page.cursor >= after || page.messages.length || page.deletions?.length || !page.more
              : page.cursor < after || (page.more && page.cursor === after))) {
    throw new Error('Invalid group cursor');
  }
  const roster = JSON.stringify(page.groups);
  const invites = JSON.stringify(page.invitations);
  const unread = JSON.stringify(page.unreadByPeer);
  const row = current();
  if (!row || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) {
    throw new Error('Account changed');
  }
  const syncSharing = page.voiceTranscriptSharing && reconcileVoiceSharing(row, page.voiceTranscriptSharing);
  const changed = !!syncSharing || roster !== previous?.joined || invites !== previous?.invitations ||
    unread !== previous?.unread || !!page.messages.length || !!page.deletions?.length;
  if (!changed && page.cursor === after) return false;

  const local = device.account.id;
  if (page.groups.some(g => !isGroupId(g.id) || !g.group?.members.some(p => p.id === local))) {
    throw new Error('Invalid group membership');
  }
  const rosters = new Map(page.groups.map(g => [g.id, g.group.members]));
  db.withTransactionSync(() => {
    syncSharing?.();
    if (rewind) db.runSync('DELETE FROM reaction_reads');
    // Rejoining between polls can leave the same group ID in both snapshots.
    // Drop the previous grant's annotations before applying any new history.
    if (previous && previous.joined !== roster) {
      const grants = new Map(page.groups.map(g => [g.id, g.group.voiceTranscriptGrant]));
      for (const { id, group } of JSON.parse(previous.joined) as Group[]) {
        if (!grants.has(id) || grants.get(id) === group.voiceTranscriptGrant) continue;
        db.runSync('DELETE FROM voice_jobs WHERE peer=?', id);
        db.runSync(`UPDATE history SET message=json_remove(message,'$.voiceTranscript','$.needsVoiceTranscript')
          WHERE conversation=? AND (json_extract(message,'$.voiceTranscript') IS NOT NULL
            OR json_extract(message,'$.needsVoiceTranscript') IS NOT NULL)`, id);
      }
    }
    for (const ref of page.deletions ?? []) {
      if (!isGroupId(ref.group)) throw new Error('Invalid group deletion');
      erase(local, ref, ref.group);
    }
    for (const message of page.messages) {
      if (!rosters.has(message.recipient) || (message.sender !== local) !== (message.status === 'received')) {
        throw new Error('Invalid group message');
      }
      save(voiceRequest(message, row, page.voiceTranscriptSharing), local, row.canLinkPreview, rosters.get(message.recipient));
    }
    if (previous && previous.joined !== roster) {
      const versions = new Map(page.groups.map(g => [g.id, g.group.photoVersion]));
      for (const { id, group } of JSON.parse(previous.joined) as Group[]) {
        // A cleared photo, old node or lost membership must restore the
        // composite immediately, even while a previous download is pending.
        if (versions.get(id) !== group.photoVersion) db.runSync('DELETE FROM photos WHERE id=?', id);
        if (rosters.has(id)) continue;
        retireConversation(id);
      }
    }
    db.runSync('INSERT OR REPLACE INTO group_state(slot,cursor,joined,invitations,unread) VALUES(1,?,?,?,?)',
      page.cursor, roster, invites, unread);
  });
  releaseFiles();
  return changed;
}

export function saveName(device: Device, name: string) {
  const result = db.runSync(`UPDATE device SET account=json_set(account, '$.name', ?)
    WHERE url=? AND json_extract(account, '$.id')=?`, name, device.url, device.account.id);
  if (!result.changes) throw new Error('Account changed');
}

// A null pending value means no edit. The empty string is a deliberate removal.
export function queueBio(device: Device, value: string) {
  const bio = value.trim();
  const error = bioError(bio);
  if (error) throw new Error(error);
  const result = db.runSync(`UPDATE device SET pendingBio=?
    WHERE bios IS NOT NULL AND url=? AND json_extract(account,'$.id')=?`, bio, device.url, device.account.id);
  if (!result.changes) throw new Error('Connect to an updated node to edit your bio.');
}

export function pendingBio() {
  return db.getFirstSync<{ pendingBio: string | null }>('SELECT pendingBio FROM device WHERE bios IS NOT NULL')?.pendingBio;
}

export function finishBio(device: Device, bio: string, accepted: boolean) {
  // The user can edit again while this request is in flight. Keep the newer
  // draft visible even if the first request was rejected.
  const row = current();
  if (!row?.bios || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) return false;
  const bios = JSON.parse(row.bios);
  if (accepted) {
    if (bio) bios[device.account.id] = bio;
    else delete bios[device.account.id];
  }
  db.runSync('UPDATE device SET bios=?, pendingBio=nullif(pendingBio,?)', JSON.stringify(bios), bio);
  return row.pendingBio === bio;
}

function stopBotSends(id: string) {
  db.runSync('DELETE FROM pending_reactions WHERE peer=?', id);
  db.runSync('DELETE FROM pending_caption_reactions WHERE peer=?', id);
  db.runSync('DELETE FROM pending_reaction_changes WHERE peer=?', id);
  db.runSync("UPDATE queue SET failed=1,message=json_set(message,'$.status','failed') WHERE peer=? AND failed=0", id);
  db.runSync('DELETE FROM pending_previews WHERE peer=?', id);
}

// A concurrent sync may already have applied this change, a newer edit or a
// revocation. Never let a late acknowledgement overwrite that snapshot.
export function saveBotProfile(device: Device, id: string, edit: BotProfileEdit, version: number) {
  const row = current();
  if (!row || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) throw new Error('Account changed.');
  const contacts: Person[] = JSON.parse(row.contacts);
  const person = contacts.find(p => p.id === id);
  if (!person?.bot || editableBotVersion(person) !== edit.profileVersion) return;
  person.name = edit.name;
  person.bot.description = edit.description;
  person.bot.profileVersion = version;
  if (person.bot.groupCreationVersion === edit.profileVersion) person.bot.groupCreationVersion = version;
  db.withTransactionSync(() => {
    db.runSync('UPDATE device SET contacts=? WHERE slot=1', JSON.stringify(contacts));
    if (edit.photo !== undefined) savePhoto(id, { version, photo: edit.photo });
  });
}

// Apply only an acknowledged change to this account. In particular, never
// infer a group removal or an assignment from a personal block decision.
export function saveBotBlock(device: Device, id: string, blocked: boolean, accessRevision?: string) {
  const row = current();
  if (!row || row.url !== device.url || JSON.parse(row.account).id !== device.account.id) throw new Error('Account changed.');
  const contacts: Person[] = JSON.parse(row.contacts);
  const person = contacts.find(p => p.id === id);
  if (!person?.bot) return;
  person.bot.blocked = blocked;
  person.bot.accessRevision = accessRevision;
  db.withTransactionSync(() => {
    db.runSync('UPDATE device SET contacts=? WHERE slot=1', JSON.stringify(contacts));
    if (blocked) {
      db.runSync('DELETE FROM bot_ui WHERE peer=?', id);
      stopBotSends(id);
    }
  });
}

// Native menus share a bridge for emoji and named commands. Only accept
// pictographs (including joined sequences and skin tones), flags and keycaps.
const reactionGlyph = /^(?:\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*|\p{Regional_Indicator}{2}|🏴[\u{E0061}-\u{E007A}]+\u{E007F}|[0-9#*]\uFE0F?\u20E3)$/u;

function reactionList(value: unknown) {
  if (!Array.isArray(value) || value.length !== defaultQuickReactions.length ||
      !value.every(emoji => typeof emoji === 'string' && emoji.length <= 64 && reactionGlyph.test(emoji)) ||
      new Set(value.map(emoji => emoji.replace(/\uFE0F/g, ''))).size !== value.length) return null;
  return JSON.stringify(value);
}

export function applyPage(device: Device, page: Page) {
  const row = current()!;
  const account: Person = JSON.parse(row.account);
  if (page.account.id !== device.account.id || account.id !== device.account.id || row.url !== device.url ||
      !Number.isSafeInteger(page.cursor) || page.cursor < 0) {
    throw new Error('Node identity or archive changed');
  }
  // A restored node may have reused change numbers. Preserve this device's
  // messages and pending work, then ask for the first page after its checkpoint.
  if (page.rewindFrom !== undefined) {
    if (page.rewindFrom !== row.cursor || page.cursor >= row.cursor || page.messages.length || page.deletions?.length || !page.more) {
      throw new Error('Invalid sync rewind');
    }
    db.withTransactionSync(() => {
      // Alert sequences, unlike message IDs, can be reused after restore.
      db.runSync('DELETE FROM reaction_reads');
      db.runSync('UPDATE device SET cursor=? WHERE slot=1', page.cursor);
    });
    return false;
  }
  if (page.cursor < row.cursor) {
    throw new Error('Node identity or archive changed');
  }
  // Absence alone never authorizes deleting history. The node may not have
  // seen a first offline DM, or may have restored an earlier snapshot.
  let contacts = JSON.stringify(page.contacts);
  let absent: Person[] = [];
  if (row.contacts !== contacts) {
    const ids = new Set(page.contacts.map(p => p.id));
    absent = (JSON.parse(row.contacts) as Person[]).filter(p => p.bot && !ids.has(p.id));
    const retained = absent.filter(p => page.canBots !== true || (p.bot?.pilot !== true &&
      db.getFirstSync('SELECT 1 FROM queue WHERE peer=? UNION ALL SELECT 1 FROM history WHERE conversation=? LIMIT 1', p.id, p.id)));
    if (retained.length) {
      contacts = JSON.stringify([...page.contacts, ...retained.map(p => ({ ...p, bot: {
        ...p.bot, status: 'removed', assigned: false, accessRevision: undefined, profileVersion: undefined,
      } }))]);
    }
  }
  // The full version map covers contacts and joined members, including
  // people already absent from the latest group page. Group avatars have
  // their own cursor, and a pending signup photo has no server version yet.
  const removedPhotos = page.photos && !page.more
    ? db.getAllSync<{ id: string }>(`SELECT id FROM photos WHERE id<>? AND id NOT LIKE 'group:%'
        AND id NOT IN (SELECT key FROM json_each(?))`, account.id, JSON.stringify(page.photos)) : [];
  // Map iteration order can change on each sync without a profile edit.
  const bios = page.bios ? JSON.stringify(page.bios, Object.keys(page.bios).sort()) : null;
  const bioConfirmed = page.bios && row.pendingBio === (page.bios[account.id] ?? '');
  const renamed = page.account.name !== account.name && validDisplayName(page.account.name);
  const quickReactions = reactionList(page.quickReactions);
  const canReact = Number(page.canReact === true);
  const canReactToBots = Number(canReact && page.canReactToBots === true);
  const supportsMentions = Number(page.supportsMentions === true);
  const supportsMultipleReactions = Number(canReact && page.supportsMultipleReactions === true);
  const supportsCaptionReactions = Number(canReact && page.supportsCaptionReactions === true);
  const canReply = Number(page.canReply === true);
  const canLinkPreview = Number(page.canLinkPreview === true);
  const canSavedLinkPreview = Number(canLinkPreview && page.canSaveMessages === true && page.canSavedLinkPreview === true);
  const canSendImages = Number(page.canSendImages === true);
  const canSendPngPhotos = Number(page.canSendPngPhotos === true);
  const canSendVideos = Number(page.canSendVideos === true);
  const canSendExtendedMedia = Number(page.canSendExtendedMedia === true);
  const canSendMotionPhotos = Number(canSendImages && canSendExtendedMedia && page.canSendMotionPhotos === true);
  const canSendLargeVideo = Number(canSendVideos && canSendExtendedMedia && page.canSendLargeVideo === true);
  const canSendHdrVideo = Number(canSendVideos && canSendExtendedMedia && page.canSendHdrVideo === true);
  const canSendAttachments = Number(page.canSendAttachments === true);
  const canSendLargeFiles = Number(page.canSendLargeFiles === true);
  const canSaveMessages = Number(page.canSaveMessages === true);
  const syncMutes = reconcileMutes(page.mutes, row);
  const syncPins = reconcilePins(page.pins, row.pinSeq);
  const syncPinLayout = reconcilePinLayout(page.pinLayout, row);
  const canReorderPins = Number(!!page.pins && page.canReorderPins === true);
  const syncNews = reconcileNews(page.news, row);
  const sharing = page.supportsVoiceTranscripts ? page.voiceTranscriptSharing : undefined;
  const syncSharing = reconcileVoiceSharing(row, sharing);
  const syncForwarding = reconcileForwarding(page.forwarding, row);
  const syncMediaQuality = reconcileMediaQuality(page.mediaQuality, row);
  if (!syncSharing && bios === row.bios && !bioConfirmed && !syncMutes && !syncPins && !syncPinLayout && !syncNews && !syncForwarding && !syncMediaQuality && !renamed && !removedPhotos.length && page.cursor === row.cursor && contacts === row.contacts && !page.messages.length && !page.deletions?.length &&
      canReorderPins === row.canReorderPins && canReactToBots === row.canReactToBots && supportsMentions === row.supportsMentions && supportsCaptionReactions === row.supportsCaptionReactions &&
      supportsMultipleReactions === row.supportsMultipleReactions &&
      quickReactions === row.quickReactions && canReact === row.canReact && canReply === row.canReply && canLinkPreview === row.canLinkPreview && canSavedLinkPreview === row.canSavedLinkPreview &&
      canSendImages === row.canSendImages && canSendPngPhotos === row.canSendPngPhotos && canSendVideos === row.canSendVideos &&
      canSendExtendedMedia === row.canSendExtendedMedia && canSendMotionPhotos === row.canSendMotionPhotos && canSendHdrVideo === row.canSendHdrVideo &&
      canSendLargeVideo === row.canSendLargeVideo &&
      canSendAttachments === row.canSendAttachments && canSendLargeFiles === row.canSendLargeFiles && canSaveMessages === row.canSaveMessages) return false;

  db.withTransactionSync(() => {
    syncMutes?.();
    syncPins?.();
    syncPinLayout?.();
    if (row.canReorderPins !== canReorderPins) db.runSync('UPDATE device SET canReorderPins=?', canReorderPins);
    syncNews?.();
    syncSharing?.();
    syncForwarding?.();
    syncMediaQuality?.();
    if (bios !== row.bios || bioConfirmed) {
      db.runSync('UPDATE device SET bios=?, pendingBio=?', bios, bioConfirmed ? null : row.pendingBio);
    }
    if (renamed) saveName(device, page.account.name);
    for (const { id } of removedPhotos) db.runSync('DELETE FROM photos WHERE id=?', id);
    for (const ref of page.deletions ?? []) erase(device.account.id, ref);
    for (const person of absent) {
      // Only the node's verified private pilot marker can authorize cleanup.
      // Never infer that permission from a display name or missing contact.
      if (page.canBots === true && person.bot?.pilot === true) retireConversation(person.id);
      else {
        stopBotSends(person.id);
        if (page.canBots === true) retireChatState(person.id);
      }
      if (page.canBots === true && !page.photos?.[person.id]) db.runSync('DELETE FROM photos WHERE id=?', person.id);
    }
    const bots = new Set(page.contacts.filter(p => p.bot).map(p => p.id));
    for (const message of page.messages) {
      if (isGroupId(message.recipient)) throw new Error('Invalid direct message');
      const previews = message.recipient === device.account.id ? canSavedLinkPreview : canLinkPreview;
      save(voiceRequest(message, row, sharing), device.account.id, previews, undefined, bots.has(peerId(message, device.account.id)));
    }
    // A page can contain old messages from a deleted account. Keep our
    // history but cancel any outstanding work, including newly queued receipts.
    for (const peer of page.contacts) {
      if (peer.bot || peer.deleted) db.runSync('DELETE FROM voice_jobs WHERE peer=?', peer.id);
      if (peer.bot && botSendError(peer)) stopBotSends(peer.id);
      if (retiredBot(peer)) {
        db.runSync('DELETE FROM composer_drafts WHERE peer=?', peer.id);
        if (!peer.bot?.assigned || peer.bot.status === 'removed') db.runSync('DELETE FROM chat_mutes WHERE peer=?', peer.id);
      }
      if (peer.bot && !peer.bot.assigned && !page.photos?.[peer.id]) db.runSync('DELETE FROM photos WHERE id=?', peer.id);
      if (!peer.deleted) continue;
      retireChatState(peer.id);
      db.runSync('DELETE FROM pending_reactions WHERE peer=?', peer.id);
      db.runSync('DELETE FROM pending_caption_reactions WHERE peer=?', peer.id);
      db.runSync('DELETE FROM pending_reaction_changes WHERE peer=?', peer.id);
      db.runSync('DELETE FROM pending_previews WHERE peer=?', peer.id);
      retireReceipts(peer.id);
      db.runSync('DELETE FROM photos WHERE id=?', peer.id);
      db.runSync("DELETE FROM queue WHERE json_extract(message, '$.recipient')=?", peer.id);
    }
    db.runSync('UPDATE device SET contacts=?, cursor=?, canReact=?, canReactToBots=?, canReply=?, canLinkPreview=?, canSavedLinkPreview=?, canSendImages=?, canSendPngPhotos=?, canSendVideos=?, canSendExtendedMedia=?, canSendMotionPhotos=?, canSendHdrVideo=?, canSendLargeVideo=?, canSendAttachments=?, canSendLargeFiles=?, canSaveMessages=?, quickReactions=?, supportsCaptionReactions=?, supportsMultipleReactions=?, supportsMentions=?',
      contacts, page.cursor, canReact, canReactToBots, canReply, canLinkPreview, canSavedLinkPreview, canSendImages, canSendPngPhotos, canSendVideos, canSendExtendedMedia, canSendMotionPhotos, canSendHdrVideo, canSendLargeVideo, canSendAttachments, canSendLargeFiles, canSaveMessages, quickReactions, supportsCaptionReactions, supportsMultipleReactions, supportsMentions);
  });
  releaseFiles();
  return true;
}

type Reaction = ReactionChange & { peer: string };

function setMine(message: Message, emoji: string | null, scope?: 'caption', selected?: boolean) {
  const key = scope === 'caption' ? 'captionReactions' : 'reactions';
  message[key] = withReaction(message[key], emoji, selected);
}

export function queueReaction(device: Device, peer: string, message: Message, emoji: string | null, scope?: 'caption') {
  const { sender, id } = target(device.account.id, peer, message, scope === 'caption' ? message : undefined);
  const key = storageId(peer, id);
  // Rapid taps can precede a React render. Resolve against the saved
  // message with all pending changes applied.
  const row = db.getFirstSync<Stored & { multiple: number }>(
    'SELECT *, (SELECT supportsMultipleReactions FROM device) AS multiple FROM saved_messages WHERE sender=? AND id=?',
    sender, key);
  if (!row) throw new Error('Message unavailable.');
  const item = decode(row);
  const mine = mineReactions(scope ? item.captionReactions : item.reactions);
  if (row.multiple) {
    const symbol = emoji ?? mine.at(-1);
    if (!symbol) return true;
    const selected = !mine.includes(symbol);
    if (selected && mine.length >= reactionLimit) return false;
    db.runSync('INSERT INTO pending_reaction_changes(sender,id,peer,emoji,selected,caption,requestId) VALUES (?,?,?,?,?,?,?)',
      sender, key, peer, symbol, Number(selected), Number(!!scope), Crypto.randomUUID());
    return true;
  }
  if (mine.length > 1 || (row.reactionChanges && row.reactionChanges !== '[]')) {
    throw new Error('Update your node to edit multiple reactions.');
  }
  const replacement = emoji === mine[0] ? null : emoji;
  if (scope === 'caption') {
    db.runSync('INSERT OR REPLACE INTO pending_caption_reactions VALUES (?,?,?,?)', sender, key, peer, replacement);
  } else {
    db.runSync('INSERT OR REPLACE INTO pending_reactions VALUES (?,?,?,?)', sender, key, peer, replacement);
  }
  return true;
}

export function nextReaction(): Reaction | null {
  // Finish pre-upgrade replacements before any per-emoji changes.
  const normal = db.getFirstSync<Reaction>('SELECT * FROM pending_reactions ORDER BY rowid LIMIT 1');
  const legacy = normal ?? db.getFirstSync<Reaction>(`
    SELECT *, 'caption' AS target FROM pending_caption_reactions
    WHERE (SELECT supportsCaptionReactions FROM device)=1 ORDER BY rowid LIMIT 1`);
  if (legacy) return wireJob(legacy);
  const change = db.getFirstSync<MessageRef & {
    peer: string; emoji: string; selected: number; caption: number; requestId: string;
  }>(`
    SELECT sender,id,peer,emoji,selected,caption,requestId FROM pending_reaction_changes
    WHERE (SELECT supportsMultipleReactions FROM device)=1
      AND (caption=0 OR (SELECT supportsCaptionReactions FROM device)=1)
    ORDER BY sequence LIMIT 1`);
  if (!change) return null;
  const { selected, caption, ...job } = change;
  return wireJob<Reaction>({ ...job, selected: !!selected, ...(caption ? { target: 'caption' } : {}) });
}

export function finishReaction({ sender, id: wireId, peer, emoji, target, selected, requestId }: Reaction,
  accepted: boolean, confirmed?: Message['reactions'] | null) {
  const id = storageId(peer, wireId);
  let current = false;
  db.withTransactionSync(() => {
    // An older response must not clear a newer tap, including explicit removal.
    const result = requestId
      ? db.runSync(`DELETE FROM pending_reaction_changes WHERE sender=? AND id=? AND peer=? AND emoji=?
          AND caption=? AND selected=? AND requestId=?`, sender, id, peer, emoji, Number(!!target), Number(selected), requestId)
      : target === 'caption'
        ? db.runSync('DELETE FROM pending_caption_reactions WHERE sender=? AND id=? AND emoji IS ?', sender, id, emoji)
        : db.runSync('DELETE FROM pending_reactions WHERE sender=? AND id=? AND emoji IS ?', sender, id, emoji);
    current = !!result.changes;
    if (!current || !accepted) return;
    const row = db.getFirstSync<{ message: string }>('SELECT message FROM history WHERE sender=? AND id=?', sender, id);
    if (!row) return;
    const message: Message = JSON.parse(row.message);
    if (confirmed !== undefined) message[target ? 'captionReactions' : 'reactions'] = confirmed ?? undefined;
    else setMine(message, emoji, target, selected);
    db.runSync('UPDATE history SET message=? WHERE sender=? AND id=?', JSON.stringify(message), sender, id);
  });
  return current;
}

// The ACK can move the job from queue to pending_previews while the same
// native request is in flight. Replace only its exact marker. Edits, removal,
// deletion or a pairing reset invalidate it, even if the URL is reused.
export function finishPaste({ id, sender, recipient, body }: Message, page: LinkPreview | null) {
  const json = page && JSON.stringify(page);
  if (db.runSync(`UPDATE queue SET pastePreview=? WHERE submissionId=? AND pastePreview=submissionId
    AND peer=? AND json_extract(message,'$.sender')=? AND json_extract(message,'$.body')=?`,
  json ?? '', id, recipient, sender, body).changes) return true;
  if (!json) {
    return !!db.runSync('DELETE FROM pending_previews WHERE sender=? AND peer=? AND body=? AND preview=?',
      sender, recipient, body, id).changes;
  }
  const updated = db.runSync('UPDATE pending_previews SET body=NULL,preview=? WHERE sender=? AND peer=? AND body=? AND preview=?',
    json, sender, recipient, body, id).changes;
  if (updated) shared.invalidate(recipient);
  return !!updated;
}

// A body without a marker is an unprocessed local send. Once processed, the
// row is either an upload (serialized preview) or a removal (both fields null).
type FetchJob = MessageRef & { peer: string; body: string };
type PreviewUpdate = MessageRef & { peer: string; preview: string | null };

function setPreview(message: Message, preview: string | null) {
  if (preview === null) {
    delete message.linkPreview;
    message.linkPreviewRemoved = true;
  } else if (!message.linkPreviewRemoved) {
    message.linkPreview = JSON.parse(preview);
  }
}

export function nextPreviewFetch() {
  return wireJob(db.getFirstSync<FetchJob>('SELECT sender,id,peer,body FROM pending_previews WHERE body IS NOT NULL AND preview IS NULL ORDER BY rowid LIMIT 1'));
}

export function finishPreviewFetch({ sender, id: wireId, peer }: FetchJob, preview: LinkPreview | null) {
  const id = storageId(peer, wireId);
  if (!preview) {
    db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=? AND body IS NOT NULL', sender, id);
    return false;
  }
  // A removal or retirement during the request takes precedence.
  const changed = !!db.runSync('UPDATE pending_previews SET body=NULL,preview=? WHERE sender=? AND id=? AND body IS NOT NULL',
    JSON.stringify(preview), sender, id).changes;
  if (changed) shared.invalidate(peer);
  return changed;
}

export function removeLinkPreview(device: Device, message: Message) {
  if (message.sender !== device.account.id) throw new Error('Only the sender can remove a preview.');
  const { sender, id } = target(device.account.id, message.recipient, message);
  db.runSync('INSERT OR REPLACE INTO pending_previews (sender,id,peer) VALUES (?,?,?)',
    sender, storageId(message.recipient, id), message.recipient);
  shared.invalidate(message.recipient);
}

export function nextPreviewUpdate() {
  return wireJob(db.getFirstSync<PreviewUpdate>(`SELECT sender,id,peer,preview FROM pending_previews
    WHERE body IS NULL ORDER BY preview IS NOT NULL, rowid LIMIT 1`));
}

export function finishPreviewUpdate({ sender, id: wireId, peer, preview }: PreviewUpdate, accepted: boolean) {
  const id = storageId(peer, wireId);
  let matched = false;
  db.withTransactionSync(() => {
    matched = !!db.runSync('DELETE FROM pending_previews WHERE sender=? AND id=? AND preview IS ? AND body IS NULL',
      sender, id, preview).changes;
    if (!matched || !accepted) return;
    const row = db.getFirstSync<{ message: string }>('SELECT message FROM history WHERE sender=? AND id=?', sender, id);
    if (!row) return;
    const message: Message = JSON.parse(row.message);
    setPreview(message, preview);
    db.runSync('UPDATE history SET message=? WHERE sender=? AND id=?', JSON.stringify(message), sender, id);
  });
  if (matched && !accepted) shared.invalidate(peer);
  return matched;
}

// Acknowledgements refer to the exact notification the user observed. A
// newer reaction on the same message has a different entry and survives.
export function rememberReactionAlerts(alerts: { entry: number; peer: string }[]) {
  // The node retains at most 16. Store neither the push credentials nor the
  // notification content. Drop acknowledgements already sent by another device.
  const previous = db.getAllSync<{ entry: number; peer: string }>('SELECT entry,peer FROM reaction_reads ORDER BY entry');
  if (alerts.length === previous.length &&
      alerts.every((a, i) => a.entry === previous[i].entry && a.peer === previous[i].peer)) return;
  db.withTransactionSync(() => {
    for (const old of previous) {
      if (!alerts.some(a => a.entry === old.entry && a.peer === old.peer)) {
        db.runSync('DELETE FROM reaction_reads WHERE entry=?', old.entry);
      }
    }
    for (const { entry, peer } of alerts) {
      db.runSync('INSERT OR IGNORE INTO reaction_reads VALUES (?,?,0)', entry, peer);
    }
  });
}

export function queueReactionReads(peer: string) {
  return !!db.runSync('UPDATE reaction_reads SET pending=1 WHERE peer=? AND pending=0', peer).changes;
}

export function nextReactionReads() {
  return db.getAllSync<{ entry: number }>('SELECT entry FROM reaction_reads WHERE pending=1 ORDER BY entry LIMIT 16')
    .map(row => row.entry);
}

export function ackReactionReads(entries: number[]) {
  db.runSync('DELETE FROM reaction_reads WHERE pending=1 AND entry IN (SELECT value FROM json_each(?))',
    JSON.stringify(entries));
}

// Windows builds notifications from sync. A report can be well outside
// the chat list preview, so look it up by the latest unread ID per chat.
export function unreadEdits(ids: Record<string, string[]>): Message[] {
  return db.getAllSync<{message: string}>(`
    SELECT h.message FROM json_each(?) j
    CROSS JOIN receipt_alerts a ON a.peer=j.key AND a.id=json_extract(j.value,'$[0]')
    CROSS JOIN history h ON h.sender=a.sender AND h.id=a.peer||':'||a.id
    CROSS JOIN receipts r ON r.peer=a.peer AND r.id=a.id WHERE r.seen=0`,
    JSON.stringify(ids)).map(row => JSON.parse(row.message));
}

// One indexed lookup per incoming message in the loaded window. Account
// badge totals can lag a partial sync, so use the same state as markRead.
export function pendingReadIds(peer: string, candidates: string[]) {
  const tokens = new Set<string>();
  if (!candidates.length) return tokens;
  const ids = isGroupId(peer) ? candidates.map(token => token.split('@', 1)[0]) : candidates;
  const rows = db.getAllSync<{ id: string; entry: number | null }>(`
    SELECT r.id, a.entry FROM json_each(?) j
    CROSS JOIN receipts r ON r.peer=? AND r.id=j.value
    LEFT JOIN receipt_alerts a ON a.peer=r.peer AND a.id=r.id
    WHERE r.seen=0`, JSON.stringify(ids), peer);
  for (const row of rows) tokens.add(row.entry ? row.id + '@' + row.entry : row.id);
  return tokens;
}

export function markRead(peer: string, ids: string[]) {
  let changed = false;
  const readAt = Date.now();
  db.withTransactionSync(() => {
    for (const token of ids) {
      const [id, entry] = isGroupId(peer) ? token.split('@') : [token];
      const result = db.runSync(`UPDATE receipts SET seen=1,pending=1 WHERE peer=? AND id=? AND seen=0
        AND (SELECT entry FROM receipt_alerts WHERE peer=receipts.peer AND id=receipts.id) IS ?`,
        peer, id, entry ? Number(entry) : null);
      if (result.changes) {
        db.runSync('INSERT INTO pending_read_times VALUES (?,?,?)', peer, id, readAt);
        changed = true;
      }
    }
  });
  return changed;
}

export function nextReceipts(canReadEditAlerts = false) {
  // Drain reads before reconciling account counts, including when other
  // peers have a backlog of delivery-only receipts from a history import.
  // Without an entry, an offline read of the original bot post could look
  // newer than its first unseen alert. Suppress the legacy timestamp fallback
  // for that post only. Human receipts retain their original read time.
  return db.getAllSync<{peer: string; id: string; seen: number; readAt: number | null; alertEntry: number | null}>(
    `SELECT peer,id,seen,CASE WHEN ? AND seen=1 AND entry IS NULL AND peer LIKE 'group:%'
       AND EXISTS (SELECT 1 FROM history WHERE id=receipts.peer||':'||receipts.id
         AND json_extract(message,'$.botAuthorName') IS NOT NULL)
       THEN NULL ELSE readAt END AS readAt,entry AS alertEntry
     FROM receipts LEFT JOIN pending_read_times USING(peer,id)
     LEFT JOIN receipt_alerts USING(peer,id)
     WHERE pending=1 AND peer=coalesce(
       (SELECT peer FROM receipts WHERE pending=1 AND seen=1 LIMIT 1),
       (SELECT peer FROM receipts WHERE pending=1 LIMIT 1))
     ORDER BY seen DESC LIMIT 100`, canReadEditAlerts ? 1 : 0,
  );
}

export function ackReceipts(rows: ReturnType<typeof nextReceipts>) {
  db.withTransactionSync(() => {
    // A newer read can supersede a delivery while it is in flight.
    for (const { peer, id, seen, alertEntry } of rows) {
      db.runSync(`UPDATE receipts SET pending=0 WHERE peer=? AND id=? AND seen=?
        AND (SELECT entry FROM receipt_alerts WHERE peer=receipts.peer AND id=receipts.id) IS ?`,
        peer, id, seen, alertEntry);
    }
  });
}

// Portrait revisions start at 1, including removals. -1 is an unsent
// signup photo and 0 keeps its preview until the next authoritative sync.
// The pairing key prevents a delayed result from touching a new enrollment.
export function pendingProfilePhoto(device: Device) {
  return db.getFirstSync<{ key: string; photo: string }>(
    `SELECT device.key,photos.photo FROM device JOIN photos ON photos.id=json_extract(device.account,'$.id')
     WHERE device.url=? AND photos.id=? AND photos.version=-1 AND photos.photo IS NOT NULL`, device.url, device.account.id);
}

export function finishProfilePhoto(id: string, key: string, photo: string | null) {
  db.runSync(`UPDATE photos SET version=0,photo=? WHERE id=? AND version=-1 AND EXISTS
    (SELECT 1 FROM device WHERE key=?)`, photo, id, key);
}

// One indexed join instead of a SQLite bridge round trip per contact or group member.
export function missingPortraits(versions: Record<string, number>) {
  return db.getAllSync<{ id: string; version: number }>(`SELECT p.key AS id, p.value AS version
    FROM json_each(?) p LEFT JOIN photos ON photos.id=p.key WHERE photos.version IS NOT p.value`,
    JSON.stringify(versions));
}

export function missingGroupPhotos() {
  return db.getAllSync<{ id: string }>(`
    SELECT json_extract(g.value,'$.id') AS id
    FROM group_state, json_each(joined) g
    WHERE json_extract(g.value,'$.group.photoVersion') > 0
      AND NOT EXISTS (SELECT 1 FROM photos WHERE photos.id=json_extract(g.value,'$.id'))`);
}

export function saveGroupPhoto(id: string, { version, photo }: { version: number; photo: string | null }) {
  if (!photo || !Number.isSafeInteger(version) || version <= 0) return false;
  return !!db.runSync(`INSERT OR REPLACE INTO photos(id,version,photo)
    SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM group_state, json_each(joined)
      WHERE json_extract(value,'$.id')=? AND json_extract(value,'$.group.photoVersion')=?)`,
    id, version, photo, id, version).changes;
}

export function savePhoto(id: string, {version, photo}: {version: number; photo: string | null}) {
  db.runSync('INSERT OR REPLACE INTO photos VALUES (?,?,?)', id, version, photo);
}
