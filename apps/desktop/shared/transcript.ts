import type { ChatsProps, Message } from '../../mobile/model';

// An empty cache before sync says nothing about the account. Wait for
// the same grace period as the local connection title before offering Retry.
// Wake the existing mailbox, never start a second writer or resubmit a message.
export function emptyNotice(chat: Pick<ChatsProps, 'connection' | 'catchingUp' | 'checkingConnection' | 'reconnect'>,
  surface: 'chats' | 'messages', connectionTitle?: string) {
  if (chat.connection === 'offline' && !chat.catchingUp && connectionTitle) {
    return { label: 'Waiting for ' + surface + '…', reconnect: chat.reconnect };
  }
  if (chat.connection === 'demo' || (chat.connection === 'online' && !chat.catchingUp && !chat.checkingConnection)) {
    return { label: 'No ' + surface + ' yet' };
  }
}

// Saved Messages never has a final delivery line. Measure the pending
// message at its final height and put the clock beside the bubble.
export function receiptPlacement(latest: boolean, saved: boolean | undefined, status: Message['status']) {
  if (!latest) return 'none';
  if (!saved || status === 'failed') return 'footer';
  return status === 'queued' ? 'beside' : 'none';
}

// Fit the icon and row gap in the existing outgoing gutter. The editor
// and bubble must keep exactly the same line measure during a send.
export const savingClockSize = 13;
export const savingClockStyle = {
  alignSelf: 'flex-end', marginBottom: 7, marginLeft: -(savingClockSize + 4),
} as const;

export const jumpThreshold = 20;
export const avatarSize = 28;
export const avatarGutter = 34;

// The editor and outgoing bubble need the same line measure during the send.
// Reserve the attachment slot by capability, even while editing hides it.
export const textMetrics = { fontSize: 14, lineHeight: 19 };
export const bubbleInsets = { paddingHorizontal: 12, paddingVertical: 7, gap: 5 };
export const composerHeight = 36;
// A reply starts in its own, unscrolled preview above the editor. On macOS
// the moving layer is the stage, on Windows the already translated bubble.
export function replyOrigin(preview: { left: number; top: number; width: number },
  layer: { left: number; top: number }) {
  return { left: preview.left - layer.left, top: preview.top - layer.top, width: preview.width };
}
export const sendSlot = composerHeight + 8;
export const maxTextBubble = 680;
export const maxPhotoWidth = 320;

// A fan reserves 9% of the cover's width on each side. Every card and
// the send animation use the cover's crop, even for mixed orientations.
export const stackSpan = 1.18;
export function stackWidth(width: number) { return Math.floor(width / stackSpan); }
export function stackHeightRatio(cover: Message) {
  const image = cover.image!;
  return Math.max(0.68, Math.min(1.1, image.height / image.width));
}
export function stackSize(cover: Message, available: number) {
  const width = stackWidth(available);
  return { width, height: Math.round(width * stackHeightRatio(cover)) };
}


export const draftPhotoStyles = {
  strip: { paddingTop: 9, paddingHorizontal: 10, gap: 7 },
  thumbnail: { width: 92, height: 92, borderRadius: 12 },
  remove: { position: 'absolute', top: 4, right: 4, alignItems: 'center', justifyContent: 'center',
    width: 23, height: 23, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.58)' },
} as const;
export const gifPanel = { width: 540, height: 420 };
// Navigation stays at the pane edges when a chat opens its profile.
// Only the profile content is width-limited on large displays.
export const chatToolbar = { top: 5, size: 36, gap: 8, contentWidth: 540, profilePhoto: 96 };
export type SidebarAction = { hidden: boolean; toggle: () => void };

export const wideChat = { inset: 15, editorHeight: 116 };
export const compactChat = { inset: 10, editorHeight: 92 };

// A standalone time sits closer to the body than a row of reactions.
export const bubbleTimeGap = 2;
export function bubbleTimeText(colors: { onOutgoing: string; text: string }, mine: boolean, media = false) {
  return {
    fontSize: 11, fontVariant: ['tabular-nums'] as ['tabular-nums'],
    color: media ? 'white' : mine ? colors.onOutgoing : colors.text, opacity: media ? 1 : 0.72,
  };
}

// Keep playback controls and at least one reaction clear on tiny media.
export const mediaClockWidth = 68;
export function fitsClock(size: { width: number; height: number }) {
  return size.width >= mediaClockWidth + 48 && size.height >= 100;
}

export const mediaClockStyle = {
  position: 'absolute', right: 8, bottom: 8, maxWidth: mediaClockWidth, backgroundColor: '#000000A6',
  paddingVertical: 2, paddingHorizontal: 6, borderRadius: 10,
} as const;
