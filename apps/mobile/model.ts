type GroupInfo = { creator: string; members: Person[]; title?: string; pending?: Person[]; photoVersion?: number; photoRevision?: string; photoBot?: string; botAccessRevision?: string; botAdditionRevision?: string; voiceTranscriptGrant?: string };
export type GroupBotPosting = { grant: string; destinationId: string | null };
export type GroupApp = { name: string; description: string; viewId: string; revision: string; enabled?: boolean; instances?: true;
  creation?: { label: string; placeholder: string; submit: string } };
export type GroupAppSetup = { group: string; id: string; grant: string; botAdditionRevision: string; groupApp: string; enabled: boolean; initialName?: string };
export type BotProfile = {
  // Advertised only on the hosting owner's direct contact, never a group seat.
  ownerPhotos?: boolean;
  ownerVoice?: boolean;
  profileVersion?: number;
  // Eligible direct contacts, including non-hosts with existing group access.
  groupCreation?: 'approve' | 'allowed';
  groupCreationVersion?: number;
  // Direct declaration and group-specific authorization are distinct.
  groupApp?: GroupApp;
  canUseGroupPhoto?: boolean;
  posting?: GroupBotPosting;
  operator: string;
  description: string;
  status: 'new' | 'connected' | 'offline' | 'paused' | 'removed';
  assigned: boolean;
  blocked?: boolean;
  accessRevision?: string;
  pilot?: boolean;
};
export type Person = { id: string; name: string; connectedAt?: number; photo?: string; bio?: string; deleted?: boolean; group?: GroupInfo; saved?: boolean; bot?: BotProfile; viaGroupName?: string };
export type BotProfileEdit = {
  profileVersion: number;
  name: string;
  description: string;
  // Omit to preserve the photo, null to remove it.
  photo?: string | null;
};
export type BotActions = {
  editProfile?: (id: string, edit: BotProfileEdit) => Promise<void>;
  setupGroupApp?: (choice: GroupAppSetup) => Promise<void>;
  setPosting: (id: string, group: string, reviewed: GroupBotPosting, enabled: boolean) => Promise<void>;
  block: (id: string, blocked: boolean) => Promise<void>;
  addToGroup: (id: string, group: string, reviewed?: GroupBotInvite) => Promise<void>;
};
export type Group = Person & { group: GroupInfo };
export type GroupInvite = { id: string; name: string; inviter: Person };
export class GroupAttachmentError extends Error {
  constructor() {
    super('This group includes files or voice messages. Check that the new members’ nodes are online and up to date, then try again.');
  }
}
export type GroupBotChoice = {
  id: string;
  operator: string;
  accessRevision: string;
  profileVersion: number;
  allowGroup: boolean;
  allowUpdates: boolean;
  groupApp?: string;
  initialName?: string;
};
export type GroupBotInvite = { botAdditionRevision: string; bot: GroupBotChoice };
export type GroupBotSelection = { requestId: string; bots: GroupBotChoice[] };
export class GroupCreationError extends Error {}
export type GroupActions = {
  invitations: GroupInvite[];
  canCreateGroupPhoto?: boolean;
  create: (members: string[], title?: string, photo?: string, selection?: GroupBotSelection) => Promise<Group>;
  respond: (group: string, accept: boolean) => Promise<void>;
  rename: (group: string, title: string) => Promise<void>;
  useBotPhoto?: (group: string, id: string, botAdditionRevision: string, photoRevision: string) => Promise<void>;
  setPhoto: (group: string, photo: string | null) => Promise<void>;
  add: (group: string, members: string[]) => Promise<void>;
  remove: (group: string, member: string) => Promise<void>;
  leave: (group: string) => Promise<void>;
};
export type SessionAction = 'logout' | 'delete' | 'forget';
export type PersonInvite = { id: string; code: string; expiresAt: number };
export type PersonActions = {
  invite: () => Promise<PersonInvite>;
  cancel: (invite: PersonInvite) => Promise<void>;
};
export type ContactChange =
  | { action: 'requestGroup'; group: string; peer: string }
  | { action: 'request'; peer: string; name: string; code: string }
  | { action: 'requestProtected'; peer: string; name: string; code: string; pin: string }
  | { action: 'approve' | 'decline'; peer: string };
export type ContactInvitation = { id: string; expiresAt: number; protected: boolean; claimedBy?: string };
export type ContactActions = {
  canRequestGroupContacts?: boolean;
  incoming: Person[];
  outgoing: Person[];
  invite: () => Promise<string>;
  inviteProtected?: () => Promise<{ url: string; pin: string; id: string }>;
  listInvites?: () => Promise<ContactInvitation[]>;
  revokeInvite?: (id: string) => Promise<void>;
  change: (change: ContactChange) => Promise<void>;
  add: () => void;
  setSharing: (busy: boolean) => void;
};
export type Device = { token: string; account: Person; url: string; nodeId?: string };
export type NodePath = 'direct' | 'relay';
export type MessageRef = { sender: string; id: string };
export type DeleteScope = 'me' | 'everyone';

// Direct typing is live activity even if the foreground lease hasn't
// arrived yet. Both signals expire independently in useMailbox.
export function contactOnline(person: Person | undefined, { connection, online, typing }: Pick<ChatsProps, 'connection' | 'online' | 'typing'>) {
  return connection === 'online' && !!person && !person.bot && !person.group && !person.saved && !person.deleted &&
    !!(online?.includes(person.id) || typing?.includes(person.id));
}

// Bot typing comes from the worker's live DM lease. It never means that
// a person is online, and a stale hint must not outlive access to the bot.
export function contactTyping(person: Person | undefined, { connection, typing }: Pick<ChatsProps, 'connection' | 'typing'>) {
  if (!person || person.saved || person.deleted || !typing?.includes(person.id)) return false;
  const { bot } = person;
  return !bot || (connection === 'online' && bot.status === 'connected' && bot.assigned && !bot.blocked);
}

// Only a direct chat offers a choice at confirmation time.
export function deletionMode(peer: Person, sender: string, local: string): 'direct' | DeleteScope {
  if (peer.saved || peer.id === local) return 'me';
  if (!peer.group) return 'direct';
  return sender === local || peer.group.creator === local ? 'everyone' : 'me';
}

// The existing jpeg wire slot holds base64 attachment bytes. Only metadata
// travels in history. Still photos omit kind, GIFs are silent looping MP4s.
// Only extended visuals include the exact encoded byte count. For larger
// media the local handle belongs exclusively to the private outbox.
// Total size includes any embedded rendition. Motion and HDR sizes describe
// just the second MP4, without its enclosing metadata.
export type MediaInfo = {
  width: number;
  height: number;
  kind?: 'gif' | 'video';
  size?: number;
  motionSize?: number;
  hdrSize?: number;
};
export type ChatImage = MediaInfo & { jpeg: string; localFileId?: string };
export type AttachmentInfo =
  | { kind: 'file'; name: string; size: number }
  | { kind: 'voice'; size: number; durationMs: number };
// The UUID references a local staged copy. It never belongs in a Message.
export type ChatAttachment = AttachmentInfo & { jpeg: string; localFileId?: string };
export const maxVideoBytes = 4 * 1024 * 1024;

export function mediaLabel(image?: MediaInfo, attachment?: AttachmentInfo) {
  if (attachment) return attachment.kind === 'voice' ? 'Voice message' : attachment.name;
  if (!image) return '';
  return image.kind === 'gif' ? 'GIF' : image.kind === 'video' ? 'Video' : 'Photo';
}

// History and signed posts keep the same shape for both still formats.
// Read the signature from the actual bytes, including cached and queued photos.
export function photoFormat(base64: string) {
  if (base64.startsWith('iVBORw0KGgo')) return 'png';
  if (base64.startsWith('/9j/')) return 'jpeg';
}

// A peer-bound, ordinary still can be converted to JPEG by the home node.
// Extended media and paired resources use separate capability checks.
export function mayConvertPhoto(message: Message) {
  return !!message.image && !message.image.kind && !message.image.size &&
    message.sender !== message.recipient && !message.accessRevision;
}

export const pngPrefix = 'data:image/png;base64,';
const jpegPrefix = 'data:image/jpeg;base64,';
const videoPrefix = 'data:video/mp4;base64,';

export function mediaUri(image: MediaInfo, bytes: string) {
  return (image.kind ? videoPrefix : photoFormat(bytes) === 'png' ? pngPrefix : jpegPrefix) + bytes;
}

export function matchesMediaUri(image: MediaInfo, uri: string) {
  if (image.kind) return uri.startsWith(videoPrefix);
  return uri.startsWith(pngPrefix + 'iVBORw0KGgo') || uri.startsWith(jpegPrefix + '/9j/');
}

// Enforce the byte limit before binding to SQLite, accounting for padding at
// the 4 MiB boundary. The node validates the container, codec and dimensions.
export function mediaInfo({ width, height, kind, jpeg, size, motionSize, hdrSize, localFileId }: ChatImage, extended = false): MediaInfo {
  const moving = kind === 'gif' || kind === 'video';
  const staged = localFileId !== undefined;
  const bytes = staged ? size : typeof jpeg === 'string'
    ? jpeg.length / 4 * 3 - (jpeg.endsWith('==') ? 2 : jpeg.endsWith('=') ? 1 : 0) : 0;
  const allowed = extended && kind !== 'gif';
  const videoLimit = staged && hdrSize === undefined ? 4 * 1024 ** 3 : 64 * 1024 ** 2;
  const maxBytes = allowed ? (moving ? videoLimit : 8 * 1024 ** 2) : moving ? maxVideoBytes : 384 * 1024;
  if ((kind !== undefined && !moving) ||
      ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= (moving ? 1920 : allowed ? 2560 : 1600)) ||
      !bytes || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxBytes || (size !== undefined && size !== bytes) ||
      (staged ? jpeg !== '' || bytes <= maxVideoBytes :
        jpeg.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg) || (!moving && !photoFormat(jpeg)))) {
    throw new Error(moving ? 'Invalid or oversized video. Choose a shorter clip or send it as a file.' : 'Invalid or oversized photo.');
  }
  const info: MediaInfo = kind ? { width, height, kind } : { width, height };
  if (motionSize !== undefined) {
    if (!allowed || moving || hdrSize !== undefined || !Number.isSafeInteger(motionSize) || motionSize <= 0 ||
        motionSize > maxVideoBytes || motionSize >= bytes || (!staged && !/^\/9j\/4[QR]/.test(jpeg))) {
      throw new Error('Invalid Motion Photo.');
    }
    info.motionSize = motionSize;
    info.size = bytes;
  } else if (hdrSize !== undefined) {
    // The uuid box uses a 24-byte header after the independently playable SDR base.
    if (!allowed || kind !== 'video' || !Number.isSafeInteger(hdrSize) || hdrSize <= 0 || hdrSize >= bytes - 24) {
      throw new Error('Invalid HDR video.');
    }
    info.hdrSize = hdrSize;
    info.size = bytes;
  } else if (bytes > maxVideoBytes || (!moving && (width > 1600 || height > 1600 || bytes > 384 * 1024))) {
    info.size = bytes;
  }
  return info;
}

export const extendedMediaUnavailable = 'A node may be offline or need an update. Try a lower quality or send again later.';

export function outgoingMediaInfo(image: ChatImage, extended: boolean): MediaInfo {
  const info = mediaInfo(image, true);
  if (info.size && !extended) throw new Error(extendedMediaUnavailable);
  if (info.size && info.size > maxVideoBytes && !image.localFileId) {
    throw new Error('Couldn’t prepare the attachment. Try again or choose a lower quality.');
  }
  return info;
}
export type LinkPreview = {
  href: string;
  title: string;
  description?: string;
  image?: { jpeg: string; width: number; height: number };
};
// UTF-16 offsets into the plain message body. Only a selected participant has an ID.
export type Mention = { id: string; start: number; length: number };
export type ComposerDraft = { body: string; mentions?: Mention[]; reply?: MessageRef };
export type Message = MessageRef & {
  // Transient notification content. Never stored or eligible for actions.
  notificationPreview?: true;
  /** Ephemeral JPEG from an authenticated push. Never persisted or used as the original. */
  notificationThumbnail?: string;
  // Local outbox only. These must never be refreshed during a retry.
  accessRevision?: string;
  botAccessRevision?: string;
  /** Local outbox only. Bind the request to the sharing choice at send time. */
  voiceTranscriptRevision?: number;
  voiceTranscriptGrant?: string;
  /** Issued only to the original sender's devices by the home node. */
  needsVoiceTranscript?: true;
  voiceTranscript?: string;
  botNotice?: boolean;
  botNoticeId?: string;
  botAuthorName?: string;
  mentions?: Mention[];
  recipient: string;
  body: string;
  // Display-only credit. The authenticated sender is still the forwarder.
  forwardedFrom?: string;
  image?: MediaInfo;
  attachment?: AttachmentInfo;
  createdAt: number;
  editedAt?: number;
  /** Local node's unread entry for the last notification-worthy group bot edit. */
  alertEntry?: number;
  /** Time the home node accepted this alert, independent of later quiet edits. */
  alertAt?: number;
  /** First read in epoch milliseconds. For groups this is when everyone had read it. */
  readAt?: number;
  submissionId?: string;
  replyTo?: MessageRef;
  // Group actor IDs parallel others. Older snapshots may only have emoji.
  captionReactions?: Message['reactions'];
  reactions?: { mine?: string; mineAll?: string[]; theirs?: string; theirsAll?: string[]; others?: string[]; reactors?: string[] };
  /** Local rendering only. A paste request is still resolving across send. */
  previewPending?: true;
  linkPreview?: LinkPreview;
  linkPreviewRemoved?: true;
  status: 'queued' | 'saved' | 'sent' | 'delivered' | 'read' | 'received' | 'failed';
};

export function editBody(local: string, message: Message, text: string) {
  if (message.botNotice) throw new Error('Group notices can’t be edited.');
  if (message.forwardedFrom) throw new Error('Forwarded messages can’t be edited.');
  if (message.sender !== local || message.status === 'received' || message.status === 'queued' || message.status === 'failed') {
    throw new Error('Only your sent messages can be edited.');
  }
  const body = text.trim();
  if (!body && !message.image && !message.attachment) throw new Error('Enter a message.');
  if (new TextEncoder().encode(body).length > 4000) throw new Error('Write a shorter message, up to 4,000 bytes.');
  return body;
}

export type PairProps = {
  initialLink: string;
  setReviewing: (active: boolean) => void;
  contactLink?: string;
  dismissInvitation: () => void;
  onInvitation: (link: string) => void;
  connect: (authenticate: () => Promise<Device>, initialPhoto?: string, created?: boolean) => Promise<void>;
  tryDemo: () => void;
};
export type NotificationMode = 'off' | 'generic' | 'preview';
export type IncomingCalls = {
  diagnostic?: string;
  // The phone's preference and a working registration are separate.
  wanted: boolean;
  enabled: boolean;
  ready: boolean;
  busy: boolean;
  change(enabled: boolean): void;
  error?: string;
};

export type NotificationControl = {
  incomingCalls?: IncomingCalls;
  verifyBotAlert?(peer: string, id: string, notice?: { id: string; revision: number }): Promise<boolean>;
  missingRing?(requestedAt: number): void;
  pendingMessages?: readonly import('./pushInbox').PendingPush[];
  enabled: boolean;
  issue?: 'build' | 'node' | 'blocked' | 'repair';
  busy: boolean;
  previews: boolean;
  supported: boolean;
  offer: boolean;
  dismiss: () => void;
  change: (mode: NotificationMode, includeCalls?: boolean) => void;
};

export const defaultQuickReactions = ['❤️', '👍', '😁', '🎉', '🤯', '👎', '💯'];

export type ChatsProps = {
  botUI?: import('./botUi').BotUI;
  /** A brief invitation to open a newly authorized app, only on this device. */
  groupAppVisit?: { group: string; bot: string; viewId: string; revision: string; consume: () => boolean };
  composerPreviews?: import('./links/composerPreview').ComposerPreviews;
  calls?: import('./calling').CallActions;
  incomingCalls?: IncomingCalls;
  nodeId?: string;
  composerDrafts?: Readonly<Record<string, ComposerDraft>>;
  saveComposerDraft?: (peer: string, draft: ComposerDraft) => void;
  adminSignIn?: import('./adminSignIn').AdminSignIn;
  transfers?: ReturnType<typeof import('./transfers').createTransfers>;
  cancelUpload?: (message: Message) => void;
  linkDesktop?: () => void;
  notifications?: NotificationControl;
  unreadByPeer?: Record<string, number>;
  /** Display only, while delivery acknowledgements precede the unread snapshot. */
  arrivingUnread?: Readonly<Record<string, MessageRef>>;
  unreadPending?: boolean;
  account: Person;
  contacts: Person[];
  /** Active conversation mutes. -1 means indefinitely, positive values are absolute Unix milliseconds. */
  mutedUntil?: Readonly<Record<string, number>>;
  setMutedUntil?: (peer: string, until: number) => void; // 0 restores alerts.
  pinned?: readonly string[];
  setPinned?: (peer: string, pinned: boolean) => void;
  pinsAsRows?: boolean;
  setPinsAsRows?: (value: boolean) => void;
  canSyncPinLayout?: boolean;
  movePin?: (peer: string, before: string | null) => void;
  hideSenderByDefault?: boolean;
  setHideSenderByDefault?: (value: boolean) => void;
  canSyncForwarding?: boolean;
  voiceTranscriptSharing?: boolean | null;
  setVoiceTranscriptSharing?: (enabled: boolean) => void;
  news?: { subscribed: boolean; readThrough: number };
  setNewsSubscribed?: (subscribed: boolean) => void;
  readNews?: (through: number) => void;
  photoQuality?: import('./mediaQuality').MediaQuality;
  videoQuality?: import('./mediaQuality').MediaQuality;
  setPhotoQuality?: (value: import('./mediaQuality').MediaQuality) => void;
  setVideoQuality?: (value: import('./mediaQuality').MediaQuality) => void;
  canSyncMediaQuality?: boolean;
  groups?: GroupActions;
  bots?: BotActions;
  requests?: ContactActions;
  online?: string[];
  lastSeen?: Pick<ReturnType<typeof import('./useProfilePresence').createLastSeen>, 'get' | 'subscribe'>;
  typing?: string[];
  typingMembers?: Record<string, string[]>;
  setTyping?: (peer: string, active: boolean) => void;
  markRead?: (peer: string, ids: string[]) => void;
  markReactionsSeen?: (peer: string) => void;
  updatePhoto?: (photo: string | null) => Promise<void>;
  updateName?: (name: string) => Promise<void>;
  canEditBio?: boolean;
  setBio?: (bio: string) => Promise<void>;
  people?: PersonActions;
  // Oldest-first inbox summaries (all messages in the in-memory demo).
  messages: Message[];
  history?: Pick<typeof import('./mailbox'), 'messageWindow' | 'locate' | 'firstUnread' | 'gallery' | 'sharedCounts' | 'sharedPage' | 'searchPage'> & {
    latestBotNotice?: typeof import('./mailbox').latestBotNotice;
    previews?: readonly Message[];
    recentRecipients?: (accountId: string) => string[];
    pendingReadIds?: (peer: string, ids: string[]) => Set<string>;
  };
  connection: 'connecting' | 'online' | 'offline' | 'revoked' | 'demo';
  // Initial sync and recovery progress for the chat list. Rechecking a
  // resumed session must not disable sending or reset its capabilities.
  checkingConnection?: boolean;
  catchingUp?: boolean;
  // This device's mailbox route, independent of media transfers and other devices.
  nodePath?: NodePath;
  cameraQuality?: import('./cameraQuality').CameraQualityControl;
  conserveMobileData?: boolean;
  setConserveMobileData?: (enabled: boolean) => void;
  conservePrefetch?: boolean;
  refreshNodePath?: () => void;
  // The chat list warns only after a sustained relay. Both paths are online.
  relayed?: boolean;
  retryingSend?: boolean;
  reconnect?: () => void;
  // null means a successful sync with a node predating version reporting.
  nodeVersion?: string | null;
  webAdmin?: ReturnType<typeof import('./adminSignIn').webAdmin>;
  nodeUpdates?: import('./nodeUpdates').NodeUpdates;
  // Returns once the draft is saved locally. Delivery runs independently.
  canReply?: boolean;
  canReact?: boolean;
  canReactToBots?: boolean;
  supportsCaptionReactions?: boolean;
  supportsMultipleReactions?: boolean;
  quickReactions?: string[];
  canSendImages?: boolean;
  canSendVideos?: boolean;
  canSendExtendedMedia?: boolean;
  canSendMotionPhotos?: boolean;
  canSendHdrVideo?: boolean;
  canSendLargeVideo?: boolean;
  photoSources?: ReturnType<typeof import('./photoSources').createPhotoSources>;
  readCachedPhoto?: (message: Message, isActive?: () => boolean) => Promise<string | undefined>;
  loadImage?: (message: Message, isActive?: () => boolean, refresh?: boolean) => Promise<string>;
  videoDurations?: ReturnType<typeof import('./videoDurations').createVideoDurations>;
  loadVideoPreview?: (message: Message, active: () => boolean) => Promise<string | undefined>;
  loadVideo?: {
    (message: Message, sink: import('./largeFiles').DownloadSink): Promise<void>;
    replayToken?: (message: Message) => string | undefined;
  };
  prioritizeMedia?: (galleryKey: string, items?: readonly Message[]) => () => void;
  loadAttachment?: (message: Message) => Promise<string>;
  readCachedVoice?: (message: Message) => Promise<string | undefined>;
  loadVoiceWaveform?: (message: Message, active: () => boolean) => Promise<number[] | undefined>;
  loadFilePreview?: (message: Message, active?: () => boolean) => Promise<import('./filePreview').FilePreview>;
  prepareSend?: () => () => void;
  canSendLargeFiles?: boolean;
  saveLargeFile?: (message: Message, sink?: import('./largeFiles').DownloadSink) => Promise<void>;
  sendAttachment?: (peer: string, body: string, replyTo: MessageRef | undefined, attachment: ChatAttachment, mentions?: readonly Mention[]) => Message;
  sendPhotos?: (peer: string, body: string, replyTo: MessageRef | undefined, photos: ChatImage[], mentions?: readonly Mention[]) => Message[];
  send: (peer: string, body: string, replyTo?: MessageRef, image?: ChatImage, mentions?: readonly Mention[],
    preview?: import('./links/composerPreview').PreparedPreview) => Message;
  editMessage?: (message: Message, body: string, mentions?: readonly Mention[]) => Promise<void>;
  forward?: (messages: readonly Message[], recipient: string, options: import('./forwarding').ForwardOptions) => Promise<void>;
  deleteMessage?: (message: Message, scope: DeleteScope) => Promise<void>;
  react: (message: Message, emoji: string | null, target?: 'caption') => void;
  removeLinkPreview?: (message: Message) => void;
  retry: (submissionId: string) => void;
  discardFailed?: (message: Message) => void;
  endSession: (action: SessionAction) => Promise<void>;
  setBusy: (busy: boolean, scope?: 'automatic') => void;
};
