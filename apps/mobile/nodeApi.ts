import { requireNativeModule } from 'expo';
import { toByteArray } from 'base64-js';

import { contactLink } from './contactLink';
import type { PendingContact } from './groupContact';
import type { DesktopPlatform } from './desktopLink';
import type { NodeLink } from './nodeLink';
import type { MediaQuality, MediaQualityDefaults } from './mediaQuality';
import { maxPairedVideoBytes, mediaExportLimits } from './mediaQuality';
import { isLargeVideo, pairedRequest } from './mediaSupport';
import { maxVideoBytes, outgoingMediaInfo } from './model';
import type { Inbox, ReactionAlert } from './pushInbox';
import { isGroupId } from './groups';
import type { BotProfileEdit, ChatAttachment, ChatImage, ContactChange, ContactInvitation, DeleteScope, Device, Group, GroupAppSetup, GroupBotInvite, GroupBotPosting, GroupBotSelection, GroupInvite, LinkPreview, MediaInfo, Person, Mention, Message, MessageRef, NodePath, PersonInvite } from './model';
import { accountDevice, irohId, validDisplayName } from './pairing';
import { createPasskey, expectedAccountId, getPasskey, PasskeyError } from './passkeys';
import type { ObserveTransfer } from './transfers';
import { checkChunk, readChunkedPhoto, saveFile, uploadFile, UploadCancelled, StagedFileUnavailable, type DownloadSink } from './largeFiles';
import { safeFileName } from './attachments';
import { canPreviewFile, fileKind, type FilePreview } from './filePreview';

export class NodeError extends Error {
  constructor(readonly status: number) {
    super('Node request failed');
  }
}

class InvalidNodeResponse extends Error {}

// A local transport acknowledgement, never a generic network failure.
export { UploadCancelled };

export function rejected(error: unknown): error is NodeError {
  return error instanceof NodeError && [400, 403, 404, 409, 413, 422].includes(error.status);
}

export type Deletion = MessageRef & { submissionId?: string };
export type MuteChange = { peer: string; until: number; seq: number; scope?: string };
export type PinChange = { peer: string; pinned: boolean; seq: number; legacy?: boolean; move?: { before: string | null } };
export type PinSnapshot = { peers: string[]; ack: number };
export type NewsChange = { subscription?: { subscribed: boolean; seq: number }; readThrough?: number };
export type ForwardingChange = { hideSender: boolean; seq: number };
export type PinLayoutChange = { rows: boolean; seq: number };
export type MediaQualityChange = Partial<Record<keyof MediaQualityDefaults, { value: MediaQuality; seq: number }>>;
export type DraftEntry = import('./model').ComposerDraft & { peer: string };
export type DraftRequest = { after: number; changes: (DraftEntry & { seq: number })[] };
export type DraftPage = { revision: number; ack: number; changes: DraftEntry[]; more: boolean };

export function manageNode(device: Device, command: import('./nodeUpdates').NodeUpdateRequest) {
  return request<import('./nodeUpdates').NodeUpdateStatus>(device.url, '/v1/node/updates', device.token, command);
}

export function requestCallHome(device: Device, command: import('./callHomes').HomeCommand) {
  return request<import('./callHomes').HomeReply>(device.url, '/v1/calls', device.token, command);
}

export function observeCall(device: Device, command: import('./callSession').Observation) {
  return request<import('./callSession').ObservationReply>(device.url, '/v1/calls', device.token, command);
}

export function requestGroupCall(device: Device, command: import('./groupCalls').GroupCallRequest) {
  return request<import('./groupCalls').GroupCallPage>(device.url, '/v1/calls', device.token, command);
}

export function registerRing(device: Device, command: import('./ringEnrollment').Registration) {
  return request<{ version: number; expiresAt: number }>(device.url, '/v1/calls/ring', device.token, command);
}

export function callRequest(device: Device, command: import('./callSession').CallCommand) {
  return request<import('./callSession').CallPage>(device.url, '/v1/calls', device.token, command);
}

export type Page = {
  botUiRevision?: number;
  callsVersion?: number;
  callsMedia?: number;
  callsContinuation?: number;
  callsRevision?: number;
  nodePath?: NodePath;
  /** Local duration on the selected mailbox relay, absent on older builds and direct paths. */
  relayAgeMs?: number;
  nodeUpdates?: import('./nodeUpdates').NodeUpdateStatus;
  adminNodeUpdates?: import('./nodeUpdates').NodeUpdateStatus;
  nodeRole?: import('./adminSignIn').NodeRole;
  adminSignIn?: import('./adminSignIn').AdminSignIn;
  nodeVersion?: string;
  contacts: Person[];
  incoming?: PendingContact[];
  outgoing?: PendingContact[];
  canRequestGroupContacts?: boolean;
  account: Person;
  typing?: string[];
  typingRemainingMs?: Record<string, number>;
  online?: string[];
  lastSeenMinutes?: Record<string, number>;
  photos?: Record<string, number>;
  bios?: Record<string, string>;
  canInviteGuest?: boolean;
  canGroups?: boolean;
  canBots?: boolean;
  canCreateGroupPhoto?: boolean;
  canEnablePush?: boolean;
  canPreviewPush?: boolean;
  canSyncInbox?: boolean;
  canReadTime?: boolean;
  canReadEditAlerts?: boolean;
  inbox?: Inbox;
  reactionAlerts?: ReactionAlert[];
  quietPeers?: string[];
  quickReactions?: string[];
  mutes?: { peers: Record<string, number>; ack: number; scopes?: Record<string, string> };
  pins?: PinSnapshot;
  canReorderPins?: boolean;
  news?: { subscribed: boolean; readThrough: number; ack: number };
  forwarding?: { hideSender: boolean; ack: number };
  pinLayout?: { rows: boolean; ack: number };
  mediaQuality?: MediaQualityDefaults & { photoQualityAck: number; videoQualityAck: number };
  draftRevision?: number;
  canReact?: boolean;
  canReactToBots?: boolean;
  supportsVoiceTranscripts?: boolean;
  voiceTranscriptSharing?: { enabled: boolean | null; revision: number };
  supportsCaptionReactions?: boolean;
  supportsMultipleReactions?: boolean;
  supportsMentions?: boolean;
  canReply?: boolean;
  canLinkPreview?: boolean;
  canRichLinkPreview?: boolean;
  canSavedLinkPreview?: boolean;
  canSocialLinkPreview?: boolean;
  canMapLinkPreview?: boolean;
  canPublicLinkPreview?: boolean;
  canSendImages?: boolean;
  canSendPngPhotos?: boolean;
  canSendVideos?: boolean;
  canSendAttachments?: boolean;
  supportsVoiceWaveforms?: boolean;
  canPreviewFiles?: boolean;
  canSendLargeFiles?: boolean;
  canSendExtendedMedia?: boolean;
  canSendMotionPhotos?: boolean;
  canSendHdrVideo?: boolean;
  canSendLargeVideo?: boolean;
  canSaveMessages?: boolean;
  canForward?: boolean;
  canEdit?: boolean;
  canEditName?: boolean;
  canDelete?: boolean;
  deletions?: Deletion[];
  unreadCount?: number;
  unreadIds?: Record<string, string[]>;
  unreadRevision?: number;
  unreadByPeer?: Record<string, number>;
  wakeRevision?: number;
  messages: Message[];
  cursor: number;
  rewindFrom?: number;
  more: boolean;
};

type IrohModule = {
  request(endpointId: string, json: string): Promise<string>;
  transfer?(endpointId: string, json: string, token: number): Promise<string>;
  transferProgress?(token: number): Promise<number>;
  transferRoute?(token: number): Promise<number>;
  cancelTransfer?(token: number): Promise<boolean>;
  transferWatchdogMs?: number;
  mediaWatchdogMs?: number;
};

// Leave room for concurrent attempts and late native responses across JS reloads.
let nextTransfer = Date.now() * 1024;

async function exchange(client: IrohModule, id: string, json: string, watchdogMs: number, observe?: ObserveTransfer) {
  // Native work has its own deadline. Bound the JS wait too, so a lost
  // bridge callback after sleep can't permanently occupy the only writer.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let cancelRequested = false;
    let pending: Promise<string>;
    let stopped: (() => void) | undefined;
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Transfer timed out.')), watchdogMs);
      stopped = () => reject(new UploadCancelled());
    });
    if (observe && client.transfer && client.transferProgress) {
      const token = ++nextTransfer;
      pending = client.transfer(id, json, token);
      observe(() => client.transferProgress!(token), client.cancelTransfer && (async () => {
        cancelRequested = true;
        if (await client.cancelTransfer!(token)) stopped?.();
      }), client.transferRoute && (() => client.transferRoute!(token)));
    } else {
      pending = client.request(id, json);
      observe?.();
    }
    const raw = await Promise.race([pending, guard]);
    return { raw, cancelRequested };
  } finally {
    clearTimeout(timer);
  }
}

async function request<T>(url: string, path: string, token?: string, body?: object, observe?: ObserveTransfer): Promise<T> {
  const id = irohId(url);
  if (!id) throw new Error('Invalid node');
  return dispatch<T>(id, path, token, body, observe);
}

// A node advertises the base length in size so older readers can fetch just
// the JPEG or AVC. Keep the app's one size invariant (including the 4 MiB
// inline boundary) for both sync pages and individual submission echoes.
function normalizeVisual(image?: MediaInfo & { pairedSize?: number }) {
  if (image?.pairedSize === undefined) return;
  const { pairedSize } = image;
  delete image.pairedSize;
  if (Number.isSafeInteger(pairedSize) && image.size && image.size > 0 && pairedSize > image.size &&
      pairedSize <= (image.kind === 'video' ? maxPairedVideoBytes : mediaExportLimits.photo.maxBytes) &&
      pairedRequest({ ...image, size: pairedSize }).paired) {
    image.size = pairedSize;
  } else {
    // A malformed projection does not authorize a second rendition.
    delete image.motionSize;
    delete image.hdrSize;
  }
}

async function dispatch<T>(id: string, path: string, token?: string, body?: object, observe?: ObserveTransfer): Promise<T> {
  const client = requireNativeModule<IrohModule>('PepperIroh');
  const json = JSON.stringify({ path, token, body });
  // Allow 5s beyond the native request/transfer or Windows helper cap.
  // Live transfers enforce their own 45s no-progress guard in Rust.
  const watchdog = observe && client.transfer && client.transferProgress
    ? client.mediaWatchdogMs ?? client.transferWatchdogMs ?? 425_000
    : client.transferWatchdogMs ?? (observe ? 50_000 : 17_000);
  // The same writer also waits for receipt, preview, reaction and pin
  // updates. A lost native reply to any one of them must not block sync.
  const syncOrSend = path.startsWith('/v1/sync?') || path === '/v1/file-preview' || path === '/v1/node/updates' || path.startsWith('/v1/bots/') || path === '/v1/messages' || path === '/v1/mutes' || path === '/v1/pins' ||
    path === '/v1/pin-layout' || path === '/v1/news' || path === '/v1/drafts' || path === '/v1/forwarding' || path === '/v1/forward' || path === '/v1/media-quality' ||
    path === '/v1/messages/transcript' || path === '/v1/messages/transcript-sharing' ||
    path === '/v1/photo' || path === '/v1/profile' ||
    (path === '/v1/activity' && body && !('typing' in body)) ||
    (path === '/v1/push' && body && 'action' in body && body.action === 'seenReactions') ||
    (path === '/v1/messages/image' && body && 'largeFile' in body) ||
    (path === '/v1/groups' && body && 'action' in body &&
      (body.action === 'sync' || body.action === 'photo' || body.action === 'read' || body.action === 'delivered' ||
        body.action === 'createWithBots' || body.action === 'addBot' || body.action === 'setupGroupApp' ||
        body.action === 'useBotPhoto' || body.action === 'reaction' || body.action === 'preview' ||
        (body.action === 'send' && !('image' in body && body.image))));
  // Call sync has its own serial queue. Use the same bridge grace period
  // after the native deadline so a missing callback cannot block later rings.
  // Never infer failure of an answer, hangup or other decision from this timer.
  const callSync = path === '/v1/calls' && body && 'action' in body &&
    (body.action === 'sync' || (body.action === 'group' && 'op' in body && body.op === 'sync'));
  // Bound the wait for a one-use invitation too. Never retry it automatically:
  // a lost response may already have spent a grant on the node.
  const invitation = path === '/v1/contacts';
  const { raw, cancelRequested } = observe || syncOrSend || callSync || invitation
    ? await exchange(client, id, json, watchdog, observe)
    : { raw: await client.request(id, json), cancelRequested: false };
  let result: { status: number; body: T; nativeRelayAgeMs?: number | null; nativeNodePath?: NodePath | null };
  // JSON syntax errors may quote credentials from the response.
  try { result = JSON.parse(raw); } catch { throw new InvalidNodeResponse('Invalid node response'); }
  if (!Number.isInteger(result?.status)) throw new InvalidNodeResponse('Invalid node response');
  // The original transfer can deliver the stop acknowledgement first.
  if (cancelRequested && result.status === 499 && (result.body as { cancelled?: boolean })?.cancelled === true) {
    throw new UploadCancelled();
  }
  if (!(result.status >= 200 && result.status < 300)) throw new NodeError(result.status);
  const response = result.body as { messages?: Message[]; message?: Message };
  if (Array.isArray(response?.messages)) {
    for (const message of response.messages) normalizeVisual(message?.image);
  }
  normalizeVisual(response?.message?.image);
  if (path.startsWith('/v1/sync?')) {
    const page = result.body as Page;
    const age = result.nativeRelayAgeMs;
    // Only use transport metadata, never the page supplied by the node.
    const route = result.nativeNodePath;
    if (route === 'direct' || route === 'relay') page.nodePath = route;
    else delete page.nodePath;
    // Older bridges report relay age alone. Never infer a direct route from its absence.
    if ((route === 'relay' || route === undefined) && typeof age === 'number' && Number.isSafeInteger(age) && age >= 0) page.relayAgeMs = age;
    else delete page.relayAgeMs;
  }
  return result.body;
}

// The local listener is not a routable endpoint. A link read from a QR
// code must never reach the control plane or receive the phone's token.
export function controlDesktop<T>(action: 'begin' | 'poll' | 'cancel', body: object) {
  return dispatch<T>('desktop-link', '/local/link/' + action, undefined, body);
}

export function linkRequest<T>(endpoint: string, action: 'hello' | 'approve' | 'redeem', body: object) {
  return request<T>('iroh://' + endpoint, '/v1/link/' + action, undefined, body);
}

export function pushTicket(device: Device, claim: string) {
  return request<{ expires: number; signature: string }>(device.url, '/v1/push', device.token, { action: 'ticket', claim });
}

export function subscribePush(device: Device, route: string, trigger: string, previewKey?: string, badge?: boolean, inbox?: true) {
  return request<{ ok: boolean; inbox?: Inbox }>(device.url, '/v1/push', device.token,
    { action: 'subscribe', route, trigger, previewKey, badge, inbox });
}

export function setPushBadge(device: Device, enabled: boolean, inbox?: true) {
  return request<{ ok: boolean; inbox?: Inbox }>(device.url, '/v1/push', device.token, { action: 'badge', enabled, inbox });
}

export function disablePush(device: Device) {
  return request(device.url, '/v1/push', device.token, { action: 'disable' });
}

export function resolveBotAlert(device: Device, tag: string) {
  return request<{ target: { peer: string; id: string } | null }>(
    device.url, '/v1/push', device.token, { action: 'openBot', tag });
}

export function acknowledgeReactions(device: Device, entries: number[]) {
  return request(device.url, '/v1/push', device.token, { action: 'seenReactions', entries });
}

export function sync(device: Device, after: number, unreadRevision?: number) {
  const revision = unreadRevision === undefined ? '' : '&unreadRevision=' + unreadRevision;
  return request<Page>(device.url, '/v1/sync?after=' + after + revision, device.token);
}

export function requestBotUI(device: Device, command: import('./botUi').BotCommand) {
  return request<unknown>(device.url, '/v1/bots/ui', device.token, command);
}

export function syncDrafts(device: Device, requestBody: DraftRequest) {
  return request<DraftPage>(device.url, '/v1/drafts', device.token, requestBody);
}

export async function updateMutes(device: Device, changes: MuteChange[]) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/mutes', device.token, { changes });
  if (result?.ok !== true) throw new Error('Mute changes were not confirmed.');
}

export async function updatePins(device: Device, changes: PinChange[]) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/pins', device.token, { changes });
  if (result?.ok !== true) throw new Error('Pin changes were not confirmed.');
}

export async function updateMediaQuality(device: Device, change: MediaQualityChange) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/media-quality', device.token, change);
  if (result?.ok !== true) throw new Error('Media quality was not confirmed.');
}

export async function updateNews(device: Device, change: NewsChange) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/news', device.token, change);
  if (result?.ok !== true) throw new Error('Pepper News changes were not confirmed.');
}

export async function updatePinLayout(device: Device, change: PinLayoutChange) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/pin-layout', device.token, change);
  if (result?.ok !== true) throw new Error('Pin layout was not confirmed.');
}

export async function updateForwarding(device: Device, change: ForwardingChange) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/forwarding', device.token, change);
  if (result?.ok !== true) throw new Error('Forwarding preference was not confirmed.');
}

export function setPresence(device: Device, active: boolean) {
  return request(device.url, '/v1/presence', device.token, { active });
}

export async function forwardMessage(device: Device, body: import('./forwarding').ForwardRequest) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/forward', device.token, body);
  if (result?.ok !== true) throw new Error('Forwarding was not confirmed.');
}

export type GroupPage = Pick<Page, 'messages' | 'cursor' | 'rewindFrom' | 'more' | 'unreadRevision' | 'typing' | 'typingRemainingMs'> & {
  voiceTranscriptSharing?: Page['voiceTranscriptSharing'];
  groupTypingRemainingMs?: Record<string, Record<string, number>>;
  deletions?: (Deletion & { group: string })[];
  groups: Group[];
  invitations: GroupInvite[];
  unreadByPeer: Record<string, number>;
};

export function syncGroups(device: Device, after: number) {
  return request<GroupPage>(device.url, '/v1/groups', device.token, { action: 'sync', after });
}

export async function editBotProfile(device: Device, id: string, { profileVersion, name, description, photo }: BotProfileEdit) {
  const result = await request<{ ok: boolean; profileVersion: number }>(device.url, '/v1/bots/profile', device.token, {
    id, profileVersion, name, description, photo,
  });
  if (result?.ok !== true || !Number.isSafeInteger(result.profileVersion) || result.profileVersion <= profileVersion) {
    throw new Error('Couldn’t confirm the bot profile.');
  }
  return result.profileVersion;
}

export async function blockBot(device: Device, id: string, blocked: boolean) {
  const result = await request<{ ok: boolean; accessRevision?: string }>(device.url, '/v1/bots/block', device.token, { id, blocked });
  if (result?.ok !== true) throw new Error('Couldn’t confirm the block setting.');
  return result.accessRevision;
}

export async function addGroupBot(device: Device, id: string, group: string, requestId: string, accessRevision: string, reviewed?: GroupBotInvite) {
  if (reviewed) {
    // Older nodes must reject the whole decision, never silently add a seat
    // without applying the hosting and posting choices the owner reviewed.
    const result = await request<{ ok: boolean; botAccessRevision: string }>(device.url, '/v1/groups', device.token, {
      action: 'addBot', group, requestId, botAdditionRevision: reviewed.botAdditionRevision, bot: reviewed.bot,
    });
    if (result?.ok !== true || typeof result.botAccessRevision !== 'string' || !result.botAccessRevision) {
      throw new Error('Couldn’t confirm group access.');
    }
    return;
  }
  const result = await request<{ ok: boolean }>(device.url, '/v1/bots/group', device.token, { id, group, requestId, accessRevision });
  if (result?.ok !== true) throw new Error('Couldn’t confirm bot membership.');
}

export async function setGroupBotPosting(device: Device, id: string, group: string, reviewed: GroupBotPosting, enabled: boolean) {
  const result = await request<{ destinationId: string | null }>(device.url, '/v1/bots/group-posting', device.token, {
    id, group, grant: reviewed.grant, enabled, previousDestinationId: reviewed.destinationId,
  });
  if (enabled ? typeof result?.destinationId !== 'string' || !result.destinationId : result?.destinationId !== null) {
    throw new Error('Couldn’t confirm the posting permission.');
  }
}

export function getGroupPhoto(device: Device, group: string) {
  return request<{ photo: string | null; version: number }>(
    device.url, '/v1/groups', device.token, { action: 'photo', group });
}

export async function createGroup(device: Device, members: string[], title?: string, photo?: string, selection?: GroupBotSelection) {
  // A distinct action prevents older nodes from ignoring the reviews and
  // creating a group without its requested bots.
  const body = selection
    ? { action: 'createWithBots', members, title, photo, requestId: selection.requestId, bots: selection.bots }
    : { action: 'create', members, title, photo };
  const group = await request<Group>(device.url, '/v1/groups', device.token, body);
  if (!group?.group || !isGroupId(group.id) || group.group.creator !== device.account.id) {
    throw new Error('Group creation was not confirmed.');
  }
  return group;
}

type GroupChange =
  | { action: 'useBotPhoto'; id: string; botAdditionRevision: string; photoRevision: string }
  | ({ action: 'setupGroupApp'; requestId: string } & Omit<GroupAppSetup, 'group'>)
  | { action: 'respond'; accept: boolean }
  | { action: 'rename'; title: string }
  | { action: 'setPhoto'; photo: string | null }
  | { action: 'add'; members: string[] }
  | { action: 'remove'; member: string }
  | { action: 'leave' }
  | { action: 'typing'; active: boolean }
  | { action: 'reaction'; sender: string; id: string; emoji: string | null; target?: 'caption' }
  | { action: 'preview'; id: string; preview: LinkPreview | null }
  | { action: 'delete'; sender: string; id: string; scope: DeleteScope }
  | { action: 'delivered'; ids: string[] }
  | { action: 'read'; ids: string[]; readAt?: Record<string, number>; alertEntries?: Record<string, number> };

export async function changeGroup(device: Device, group: string, change: GroupChange) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/groups', device.token, { group, ...change });
  if (result?.ok !== true) throw new Error('Group update was not confirmed.');
}

export type ReactionChange = MessageRef & {
  emoji: string | null; target?: 'caption'; selected?: boolean; requestId?: string;
};

export async function sendReaction(device: Device, peer: string, reaction: ReactionChange) {
  if (reaction.selected === undefined) {
    if (isGroupId(peer)) await changeGroup(device, peer, { action: 'reaction', ...reaction });
    else await activity(device, peer, { reaction });
    return;
  }
  const group = isGroupId(peer);
  const result = await request<{ ok: boolean; reactions: Message['reactions'] | null }>(device.url,
    group ? '/v1/groups' : '/v1/activity', device.token,
    group ? { group: peer, action: 'reaction', ...reaction } : { peer, reaction });
  if (result?.ok !== true) throw new Error('Reaction was not confirmed.');
  // The same request may have landed before a newer edit on a paired device.
  return result.reactions;
}

export function activity(device: Device, peer: string, update: {
  typing?: boolean; receipts?: {id: string; read: boolean; readAt?: number}[];
  reaction?: MessageRef & { emoji: string | null; target?: 'caption' };
  linkPreview?: { id: string; preview: LinkPreview | null };
}) {
  return request(device.url, '/v1/activity', device.token, { peer, ...update });
}

export async function updateVoiceTranscriptSharing(device: Device, change: { enabled: boolean; revision: number }) {
  const result = await request<{ enabled: boolean; revision: number }>(
    device.url, '/v1/messages/transcript-sharing', device.token, { enabled: change.enabled, revision: change.revision });
  if (result?.enabled !== change.enabled || !Number.isSafeInteger(result.revision) || result.revision < change.revision) {
    throw new InvalidNodeResponse('Transcript sharing change was not confirmed.');
  }
  return result;
}

export async function postVoiceTranscript(device: Device, message: Message, text: string) {
  const { sender, id, recipient } = message;
  const result = await request<{ voiceTranscript: string }>(
    device.url, '/v1/messages/transcript', device.token, { sender, id, recipient, text });
  // The first device to finish wins. Never substitute our candidate if the
  // node hasn't actually acknowledged the canonical text.
  if (typeof result?.voiceTranscript !== 'string' || !result.voiceTranscript.trim() ||
      result.voiceTranscript.length > 8192 || new TextEncoder().encode(result.voiceTranscript).length > 8192) {
    throw new InvalidNodeResponse('Voice transcript was not confirmed.');
  }
  return result.voiceTranscript;
}

export function setPhoto(device: Device, photo: string | null, initial?: boolean) {
  return request(device.url, '/v1/profile', device.token, { photo, initial });
}

export async function setDisplayName(device: Device, name: string) {
  const result = await request<{ ok: boolean; name: string }>(device.url, '/v1/profile', device.token, { name });
  if (result?.ok !== true || result.name !== name) throw new Error('Name change was not confirmed.');
}

export async function setProfileBio(device: Device, bio: string) {
  const result = await request<{ ok: boolean; bio: string }>(device.url, '/v1/profile', device.token, { bio });
  if (result?.ok !== true || result.bio !== bio) throw new Error('Bio change was not confirmed.');
}

export function getPhoto(device: Device, id: string) {
  return request<{photo: string | null; version: number}>(device.url, '/v1/photo', device.token, { id });
}

export async function invitePerson(device: Device): Promise<PersonInvite> {
  const { id, code, expiresAt } = await request<PersonInvite>(device.url, '/v1/guests/invite', device.token, {});
  // The only credential that leaves the phone is a fresh, one-use invitation.
  if (id !== device.account.id || code === device.token || typeof code !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(code) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('Invalid node invitation');
  }
  return { id, code, expiresAt };
}

export async function cancelPersonInvite(device: Device, { code }: PersonInvite) {
  const { ok } = await request<{ ok: boolean }>(device.url, '/v1/guests/cancel', device.token, { code });
  if (ok !== true) throw new Error('Could not cancel invitation');
}

type Challenge = { session: string; nodeId: string; options: unknown };

async function challenge(url: string, path: string, body: object, token?: string) {
  const response = await request<Challenge>(url, path + '/start', token, body);
  if (typeof response?.session !== 'string' || !response.session || response.session.length > 128 ||
      typeof response.nodeId !== 'string' || !/^[a-f0-9]{64}$/.test(response.nodeId)) {
    throw new PasskeyError('invalid');
  }
  return response;
}

export async function logout(device: Device) {
  try {
    const result = await request<{ ok: boolean }>(device.url, '/v1/logout', device.token, {});
    if (result?.ok !== true) throw new Error('Unconfirmed logout');
  } catch (error) {
    // A previously revoked device can still clear its local archive.
    if (!(error instanceof NodeError && error.status === 401)) throw error;
  }
}

async function confirmAccount(device: Device, path: string, body: object, signal?: AbortSignal) {
  const { nodeId, session, options } = await challenge(device.url, path, body, device.token);
  if (signal?.aborted) throw new PasskeyError('cancelled');
  const credential = await getPasskey(nodeId, options);
  if (signal?.aborted) throw new PasskeyError('cancelled');
  // A shared node can have several saved passkeys. Never send another
  // account's assertion to the active account endpoint.
  if (expectedAccountId(nodeId, options, credential) !== device.account.id) {
    throw new PasskeyError('wrongAccount');
  }
  return { session, credential };
}

export async function issueDesktopGrant(device: Device, verifier: string, platform: DesktopPlatform, signal?: AbortSignal) {
  const path = '/v1/link';
  const proof = await confirmAccount(device, path, { verifier, platform }, signal);
  const result = await request<{ grant: string }>(device.url, path + '/finish', device.token, proof);
  if (typeof result?.grant !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.grant) || result.grant === device.token) {
    throw new Error('Invalid sign-in approval');
  }
  return result.grant;
}

export async function deleteAccount(device: Device) {
  const path = '/v1/account/delete';
  const proof = await confirmAccount(device, path, {});
  const result = await request<{ deleted: boolean }>(device.url, path + '/finish', device.token, proof);
  if (result?.deleted !== true) throw new Error('Unconfirmed deletion');
}

// Both ceremonies run against the node from the link. Only the final,
// verified account endpoint may receive the new device credential.
export async function enterNode({ id, code }: NodeLink, name?: string, password?: string, providerId?: string): Promise<Device> {
  const create = name !== undefined;
  const node = 'iroh://' + id;
  if (!irohId(node) || (create && (!code || !/^[A-Za-z0-9_-]{43}$/.test(code) || !validDisplayName(name)))) {
    throw new PasskeyError('invalid');
  }
  const path = create ? '/v1/guests' : '/v1/recover';
  const { session, nodeId, options } = await challenge(node, path, create ? { code, name, password } : {});
  if (nodeId !== id) throw new PasskeyError('wrongNode');
  let expected: string;
  let credential: unknown;
  if (create) {
    expected = expectedAccountId(id, options);
    credential = await createPasskey(id, options, providerId);
  } else {
    credential = await getPasskey(id, options, providerId);
    expected = expectedAccountId(id, options, credential);
  }
  const result = await request<Device>(node, path + '/finish', undefined, { session, credential });
  const device = accountDevice(result, expected, code, name);
  if (!device) throw new PasskeyError('invalid');
  return device;
}

// The renderer emits baseline JPEGs. Bound the decoded surface too: a tiny
// compressed file can still claim a very large allocation in a native view.
function previewJpeg(value: unknown): value is string {
  const limit = 64 * 1024;
  if (typeof value !== 'string' || value.length % 4 !== 0 || value.length > Math.ceil(limit / 3) * 4 ||
      !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const data = toByteArray(value);
  if (data.length > limit || data[data.length - 2] !== 0xff || data[data.length - 1] !== 0xd9) return false;
  for (let pos = 2; pos + 4 < data.length && data[pos] === 0xff;) {
    const marker = data[pos + 1];
    const size = data[pos + 2] * 256 + data[pos + 3];
    if (size < 2 || pos + 2 + size > data.length || marker === 0xda) return false;
    if (marker === 0xc0 && size >= 11) {
      const height = data[pos + 5] * 256 + data[pos + 6];
      const width = data[pos + 7] * 256 + data[pos + 8];
      return height > 0 && height <= 600 && width > 0 && width <= 600;
    }
    pos += 2 + size;
  }
  return false;
}

// A preview is always optional. Never interpret a server string as a URL,
// filename or original file. Ignore hints unrelated to this attachment type.
export async function getFilePreview(device: Device, message: Message): Promise<FilePreview> {
  const { attachment, sender, id, recipient } = message;
  if (attachment?.kind !== 'file' || !canPreviewFile(attachment) || /\.(doc|xls|ppt)$/i.test(attachment.name) ||
      message.image || message.notificationPreview ||
      message.status === 'failed' || message.status === 'queued') return {};
  const group = isGroupId(recipient) ? recipient : undefined;
  if (!group && sender !== device.account.id && recipient !== device.account.id) return {};
  const body = await request<FilePreview>(device.url, '/v1/file-preview', device.token, { sender, id, group });
  const kind = fileKind(attachment.name);
  const { thumbnail, pages, excerpt } = body ?? {};
  const hint: FilePreview = {};
  if (kind === 'text') {
    if (typeof excerpt === 'string' && excerpt.length <= 400 && Array.from(excerpt).length <= 200 &&
        !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(excerpt)) {
      hint.excerpt = excerpt.trim();
    }
    return hint;
  }
  if (kind === 'pdf' && typeof pages === 'number' && Number.isSafeInteger(pages) && pages > 0 && pages <= 1_000_000) {
    hint.pages = pages;
  }
  if (previewJpeg(thumbnail)) hint.thumbnail = thumbnail;
  return hint;
}

export async function getVoiceWaveform(device: Device, message: Message) {
  const { sender, id, recipient } = message;
  const group = isGroupId(recipient) ? recipient : undefined;
  if (!group && sender !== device.account.id && recipient !== device.account.id) throw new Error('Not your chat.');
  const result = await request<{ waveform: number[] }>(device.url, '/v1/file-preview', device.token, { sender, id, group, voice: true });
  return result.waveform;
}

export function getMessageImage(device: Device, message: Message, observe?: ObserveTransfer,
  check = () => {}, active = () => true) {
  const { sender, id, recipient, image } = message;
  if (image?.size && image.size > maxVideoBytes) {
    if (image.kind || message.attachment) throw new Error('Photo unavailable.');
    return readChunkedPhoto(image.size, active, sink =>
      saveLargeFile(device, message, check, observe ?? (() => {}), sink)).then(jpeg => ({ jpeg }));
  }
  if (isGroupId(recipient)) {
    return request<{ jpeg: string }>(device.url, '/v1/groups', device.token,
      { action: 'image', group: recipient, sender, id, ...pairedRequest(image) }, observe);
  }
  return request<{ jpeg: string }>(device.url, '/v1/image', device.token, { sender, id, ...pairedRequest(image) }, observe);
}

export async function deleteMessage(device: Device, { sender, id, recipient }: Message, scope: DeleteScope) {
  if (isGroupId(recipient)) {
    return changeGroup(device, recipient, { action: 'delete', sender, id, scope });
  }
  const result = await request<{ ok: boolean }>(device.url, '/v1/messages/delete', device.token, { sender, id, scope });
  if (result?.ok !== true) throw new Error('Message deletion was not confirmed.');
}

export function edit(device: Device, message: Message, body: string, mentions?: Mention[]) {
  const update = { id: message.id, body, mentions, expectedEditedAt: message.editedAt ?? 0 };
  if (isGroupId(message.recipient)) {
    return request<{ message: Message }>(device.url, '/v1/groups', device.token, {
      action: 'edit', group: message.recipient, ...update,
    });
  }
  return request<{ message: Message }>(device.url, '/v1/messages/edit', device.token, update);
}

// Poster reads use the same authenticated, message-scoped chunk endpoint as
// playback. A speculative preview never registers as a user-initiated download.
export async function videoPreviewChunk(device: Device, message: Message, offset: number) {
  const { image, sender, recipient, id } = message;
  const chunk = 1024 ** 2;
  if (image?.kind !== 'video' || !image.size || image.size > mediaExportLimits.video.maxBytes ||
      !Number.isSafeInteger(offset) || offset < 0 || offset >= image.size || offset % chunk) {
    throw new Error('Invalid video preview.');
  }
  const group = isGroupId(recipient) ? recipient : undefined;
  const largeFile = { action: 'get', sender, id, group, offset, ...pairedRequest(image) };
  const { data } = await request<{ data: string }>(device.url, '/v1/messages/image', device.token, { largeFile });
  checkChunk(data, Math.min(chunk, image.size - offset));
  return data;
}

// A handoff may reject several requests immediately. Keep the open sink and
// its verified chunks, but don't multiply native timeouts or retry bad data.
const chunkRetryDelays = [400, 1600, 3200, 3400, 3400];
function retryChunk(error: unknown) {
  if (error instanceof NodeError) return [408, 425, 429, 500, 502, 503, 504].includes(error.status);
  return !(error instanceof InvalidNodeResponse || error instanceof UploadCancelled);
}

export async function saveLargeFile(device: Device, message: Message, check: () => void, observe: ObserveTransfer,
  sink?: DownloadSink) {
  const { sender, id, recipient, attachment, image } = message;
  const file = attachment?.kind === 'file' && !image ? attachment : undefined;
  const size = file?.size ?? image?.size;
  if (!size || (!file && (!sink || attachment || !image || image.kind === 'gif' ||
      size > mediaExportLimits[image.kind ?? 'photo'].maxBytes))) {
    throw new Error('File unavailable.');
  }
  const group = isGroupId(recipient) ? recipient : undefined;
  return saveFile(file ? safeFileName(file.name) : 'media', size, check, async (offset, track, verify) => {
    const largeFile = { action: 'get', sender, id, group, offset, ...pairedRequest(image) };
    let retryUntil: number | undefined;
    for (let retry = 0; ; retry++) {
      try {
        return await request<{ data: string }>(device.url, '/v1/messages/image', device.token, { largeFile }, track);
      } catch (error) {
        const delay = chunkRetryDelays[retry];
        retryUntil ??= Date.now() + 15_000;
        if (!delay || !retryChunk(error) || Date.now() + delay > retryUntil) throw error;
        track(async () => 'retrying' as const);
        // Release a bounded download slot promptly on dismissal or sign-out.
        const wake = Date.now() + delay;
        for (let remaining = delay; remaining > 0; remaining -= 200) {
          await new Promise(resolve => setTimeout(resolve, Math.min(200, remaining)));
          verify();
          if (Date.now() >= wake) break;
        }
        if (Date.now() > retryUntil) throw error;
      }
    }
  }, observe, sink);
}

export async function submit(device: Device, draft: Message & { image?: ChatImage; attachment?: ChatAttachment },
  observe?: ObserveTransfer, active: () => boolean = () => true) {
  const { attachment, submissionId } = draft;
  const visual = draft.image;
  if (visual && attachment) throw new StagedFileUnavailable();
  // Construct the wire object explicitly. Preview, source and localFileId
  // are private, even when the composer supplied them on the same object.
  const metadata = visual && outgoingMediaInfo(visual, true);
  if (draft.accessRevision && (metadata?.motionSize !== undefined || metadata?.hdrSize !== undefined)) throw new NodeError(422);
  // Recheck the current roster before moving gigabytes from a restored draft.
  if (metadata && isLargeVideo(metadata)) {
    if (draft.accessRevision) throw new NodeError(422);
    const target = isGroupId(draft.recipient) ? { group: draft.recipient } : { peer: draft.recipient };
    const probe = await request<{ supported?: boolean; largeVideo?: boolean }>(
      device.url, '/v1/messages/image', device.token, { largeFile: { action: 'probe', largeVideo: true, ...target } });
    if (probe.supported !== true || probe.largeVideo !== true) throw new NodeError(422);
  }
  let image: object | undefined = visual ? { ...metadata, jpeg: visual.jpeg } : attachment;
  const staged = visual ?? attachment;
  if (staged?.localFileId !== undefined) {
    if (!submissionId || !staged.size || (attachment && attachment.kind !== 'file')) throw new StagedFileUnavailable();
    observe = await uploadFile(staged.localFileId, submissionId, staged.size, (largeFile, track) =>
      request(device.url, '/v1/messages/image', device.token, { largeFile }, track), active, observe);
    if (!active()) throw new Error('Upload interrupted.');
    image = attachment?.kind === 'file'
      ? { kind: 'file', name: attachment.name, size: attachment.size, uploadId: submissionId }
      : { ...metadata, uploadId: submissionId };
  }
  const content = {
    body: draft.body, mentions: draft.mentions, submissionId, replyTo: draft.replyTo, image,
    voiceTranscriptRevision: attachment?.kind === 'voice' && !draft.accessRevision ? draft.voiceTranscriptRevision : undefined,
  };
  // A node predating photos could accept just the caption at the text route.
  const result = isGroupId(draft.recipient)
    ? await request<{ message: Message }>(device.url, '/v1/groups', device.token, {
      action: 'send', group: draft.recipient, botAccessRevision: draft.botAccessRevision, ...content,
      voiceTranscriptGrant: content.voiceTranscriptRevision !== undefined ? draft.voiceTranscriptGrant : undefined,
    }, observe)
    : await request<{ message: Message }>(device.url, content.image ? '/v1/messages/image' : '/v1/messages', device.token, {
      peer: draft.recipient, accessRevision: draft.accessRevision, ...content,
    }, observe);
  // A malformed or unrelated success must leave this submission in backoff
  // for sync to reconcile, never drain another draft or loop on the same row.
  if (!submissionId || result?.message?.submissionId !== submissionId ||
      result.message.sender !== device.account.id || result.message.recipient !== draft.recipient ||
      (metadata?.size && (result.message.image?.size !== metadata.size || result.message.image.width !== metadata.width ||
        result.message.image.height !== metadata.height || result.message.image.kind !== metadata.kind ||
        result.message.image.motionSize !== metadata.motionSize || result.message.image.hdrSize !== metadata.hdrSize))) {
    throw new Error('The node did not confirm this submission.');
  }
  return result;
}

async function issueContact(device: Device, name: string, locked: boolean) {
  const { code, expiresAt, pin, id } = await request<{ code: string; expiresAt: number; pin?: string; id?: string }>(
    device.url, '/v1/contacts', device.token, { action: locked ? 'inviteProtected' : 'invite' },
  );
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error('Expired invitation');
  if (code === device.token || (locked ? typeof pin !== 'string' || !/^\d{6}$/.test(pin) : pin !== undefined)) {
    throw new Error('Invalid contact invitation');
  }
  return { url: contactLink({ id: device.account.id, name, protected: locked }, code), pin, id };
}

export async function inviteContact(device: Device, name: string) {
  return (await issueContact(device, name, false)).url;
}

export async function inviteProtected(device: Device, name: string) {
  const { url, pin, id } = await issueContact(device, name, true);
  if (!pin || !id || !/^[\w-]{43}$/.test(id) || id === device.token) throw new Error('Invalid contact invitation');
  return { url, pin, id };
}

export async function listInvites(device: Device): Promise<ContactInvitation[]> {
  const { invitations } = await request<{ invitations: ContactInvitation[] }>(
    device.url, '/v1/contacts', device.token, { action: 'listInvites' },
  );
  if (!Array.isArray(invitations)) throw new Error('Invalid invitations');
  return invitations.map(({ id, expiresAt, protected: locked, claimedBy }) => {
    if (typeof id !== 'string' || !/^[\w-]{43}$/.test(id) || id === device.token ||
        !Number.isSafeInteger(expiresAt) || typeof locked !== 'boolean' ||
        (claimedBy !== undefined && !validDisplayName(claimedBy))) throw new Error('Invalid invitation');
    return { id, expiresAt, protected: locked, claimedBy };
  });
}

export async function revokeInvite(device: Device, id: string) {
  const result = await request<{ ok: boolean }>(device.url, '/v1/contacts', device.token, { action: 'revokeInvite', id });
  if (result.ok !== true) throw new Error('Could not revoke invitation');
}

export async function changeContact(device: Device, change: ContactChange) {
  if (change.action === 'requestProtected' && !/^\d{6}$/.test(change.pin)) throw new Error('Invalid invite code');
  const { ok } = await request<{ ok: boolean }>(device.url, '/v1/contacts', device.token, change);
  if (!ok) throw new Error('Contact update failed');
}
