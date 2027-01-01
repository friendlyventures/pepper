import type { ChatAttachment, ChatImage, ChatsProps, ComposerDraft, Mention, Message } from '../../mobile/model';

export type Draft = {
  text: string; mentions?: Mention[]; reply?: Message; images?: ChatImage[]; attachment?: ChatAttachment;
  botPhotoRevision?: string;
  botVoiceRevision?: string;
  // Only present between a successful export and the synchronous enqueue.
  discardExport?: () => void;
};

// A video preview may be a still. Never submit a draft preview as media.
export const draftPreviews = new WeakSet<ChatImage>();

export const maxPhotos = 6;

// Never persist an attachment handle, a media payload or the quoted message.
export function composerDraft({ text, mentions, reply }: Draft): ComposerDraft {
  return {
    body: text,
    ...(mentions?.length && { mentions }),
    ...(reply && { reply: { sender: reply.sender, id: reply.id } }),
  };
}

export function staged(draft?: Draft) {
  return !!draft?.attachment || !!draft?.images?.length;
}

// A synced draft may arrive while the native attachment menu is open.
// Recheck at selection time so a shortcut never replaces text or searches it.
export function gifShortcut(draft?: Draft) {
  if (draft?.text || staged(draft)) return;
  const text = '@gif ';
  return { text, caret: text.length, mentions: [] as Mention[] };
}

export function saveDraft(drafts: Map<string, Draft>, peer: string, draft: Draft) {
  if (draft.text || draft.reply || draft.images?.length || draft.attachment) drafts.set(peer, draft);
  else drafts.delete(peer);
}

export function canSaveRevision(message: Message, value: string, mentions: readonly Mention[] = []) {
  const text = value.trim();
  if (text !== message.body) return !!text || !!message.image || !!message.attachment;
  // Retagging the same first name can change the person without changing a glyph.
  const leading = value.length - value.trimStart().length;
  return mentions.length !== (message.mentions?.length ?? 0) || mentions.some((next, i) => {
    const old = message.mentions?.[i];
    return !old || old.id !== next.id || old.start !== next.start - leading || old.length !== next.length;
  });
}

export function hasContent(draft: Draft) {
  return !!draft.text.trim() || !!draft.images?.length || !!draft.attachment;
}

// A draft can outlive its window. Check every chat, but ignore empty
// bookkeeping entries and whitespace left behind by the editor.
export function hasUpdateDraft(drafts: ReadonlyMap<string, Draft>) {
  for (const draft of drafts.values()) {
    if (draft.reply || hasContent(draft)) return true;
  }
  return false;
}

// The sidebar can remove a draft without knowing about work in the editor
// (for example a recording). Report only transitions across the native bridge.
export function createUpdateGuard(report: (busy: boolean) => void) {
  let last: boolean | undefined;
  let editorBusy = false;
  return {
    setBusy(hasDraft: boolean, editing = editorBusy) {
      editorBusy = editing;
      const busy = hasDraft || editing;
      if (busy === last) return;
      last = busy;
      report(busy);
    },
    // Recheck consent on the first edit during an install, including changes
    // to an already nonempty draft.
    invalidate() { last = undefined; },
  };
}

export function photoStack(images?: ChatImage[]) {
  return !!images && images.length > 1 && images.every(image => !image.kind);
}

// Both renderers animate the cover of a photo stack, or the last message
// for a batch that includes a video. Keep the draft intact on failure.
export function sendDraft(chat: Pick<ChatsProps, 'send' | 'sendPhotos' | 'sendAttachment' | 'canSendImages' | 'canSendVideos'>,
  peer: string, draft: Draft, preview?: Parameters<ChatsProps['send']>[5]) {
  let queued = false;
  try {
    const result = enqueueDraft(chat, peer, draft, preview);
    queued = !result.error;
    return result;
  } finally {
    if (!queued) draft.discardExport?.();
  }
}

function enqueueDraft(chat: Pick<ChatsProps, 'send' | 'sendPhotos' | 'sendAttachment' | 'canSendImages' | 'canSendVideos'>,
  peer: string, { text, images, attachment, reply, mentions }: Draft, preview?: Parameters<ChatsProps['send']>[5]) {
  // With tokens, the mailbox must trim and rebase the UTF-16 ranges together.
  const body = mentions?.length ? text : text.trim();
  if (new TextEncoder().encode(body.trim()).length > 4000) return { error: 'Write a shorter message, up to 4,000 bytes.' } as const;
  const quote = reply && { sender: reply.sender, id: reply.id };
  if (attachment) {
    if (!chat.sendAttachment) return { error: 'Update your node to send attachments.' } as const;
    return { sent: chat.sendAttachment(peer, body, quote, attachment, mentions), stack: false };
  }
  if (images?.length) {
    if (images.some(image => draftPreviews.has(image))) return { error: 'Prepare the media before sending.' } as const;
    if (!chat.canSendVideos && images.some(image => image.kind)) return { error: 'Update your node to send videos.' } as const;
    if (!chat.canSendImages || !chat.sendPhotos) return { error: 'Update your node to send photos.' } as const;
    const sent = chat.sendPhotos(peer, body, quote, images, mentions);
    const stack = photoStack(images);
    const index = stack ? 0 : sent.length - 1;
    return { sent: sent[index], stack, image: images[index] };
  }
  return { sent: chat.send(peer, body, quote, undefined, mentions, preview), stack: false };
}
