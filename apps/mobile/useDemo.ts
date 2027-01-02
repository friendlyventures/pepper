import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { mineReactions, reactionLimit, withReaction } from './groups';
import { albumIds } from './albums';
import { createLinkPreview } from './links/preview';
import { createComposerPreviews, type PreparedPreview } from './links/composerPreview';
import { attachmentInfo } from './attachments';
import { defaultMediaQuality, type MediaQuality } from './mediaQuality';
import { trimMentions } from './mentions';
import { movePinnedBefore } from './pins';
import { editBody, mediaInfo, mediaUri } from './model';
import type { ChatAttachment, ChatImage, ChatsProps, ComposerDraft, DeleteScope, LinkPreview, Mention, Message, MessageRef } from './model';

const account = { id: 'demo', name: 'Demo' };
const echo = { id: 'echo', name: 'Echo' };

// No device credential, archive, or transport. Leaving the demo unmounts this hook.
export function useDemo(exit: () => void): ChatsProps {
  const [messages, setMessages] = useState<Message[]>(() => [{
    id: 'welcome', sender: echo.id, recipient: account.id, createdAt: Date.now(), status: 'received',
    body: 'Hi, I’m Echo. I’ll repeat what you send. This chat clears when you leave. Your device can request previews of links you paste or send.',
  }]);
  const actions = useDemoEcho(account.id, [echo], setMessages);
  return {
    account, contacts: [echo], messages, connection: 'demo', ...actions, canReply: true,
    endSession: async () => exit(), retry: () => {}, setBusy: () => {},
  };
}

// The echo mirrors the sender's preview, even if it arrives after the reply.
// Only an explicit paste or send can fetch metadata. Seed messages never do.
export function useDemoEcho(
  local: string, contacts: ChatsProps['contacts'], setMessages: Dispatch<SetStateAction<Message[]>>,
  onEcho?: (peer: string) => void,
) {
  const sequence = useRef(0);
  const [composerPreviews] = useState(() => createComposerPreviews());
  // Messages drive rendering. Keep the byte store and loaders stable so
  // attaching a new picture doesn't blank every earlier photo in Echo.
  const media = useRef(new Map<string, string>());
  const pendingEchoes = useRef(new Set<string>());
  const [typing, setTyping] = useState<string[]>([]);
  const [pinned, setPins] = useState<string[]>([]);
  const [hideSenderByDefault, setHideSenderByDefault] = useState(false);
  const [pinsAsRows, setPinsAsRows] = useState(false);
  const [photoQuality, setPhotoQuality] = useState<MediaQuality>(defaultMediaQuality.photoQuality);
  const [videoQuality, setVideoQuality] = useState<MediaQuality>(defaultMediaQuality.videoQuality);
  const [composerDrafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  const saveComposerDraft = useCallback((peer: string, draft: ComposerDraft) => {
    setDrafts(current => {
      const next = { ...current };
      if (draft.body || draft.reply) next[peer] = draft;
      else delete next[peer];
      return next;
    });
  }, []);
  const lastPending = useRef(new Map<string, string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const loadImage = useCallback(async (message: Message) => {
    const jpeg = media.current.get(message.id);
    if (!jpeg || !message.image) throw new Error('Attachment unavailable.');
    return mediaUri(message.image, jpeg);
  }, []);
  const loadAttachment = useCallback(async (message: Message) => {
    const bytes = media.current.get(message.id);
    if (!bytes || !message.attachment) throw new Error('Attachment unavailable.');
    return bytes;
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  function schedule(delay: number, callback: () => void) {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      callback();
    }, delay);
    timers.current.add(timer);
  }

  function preview(id: string, value: LinkPreview | null) {
    setMessages(previous => previous.map(message =>
      (message.id === id || message.id === 'echo-' + id) && !message.linkPreviewRemoved
        ? { ...message, previewPending: undefined, linkPreview: value ?? undefined, linkPreviewRemoved: value ? undefined : true }
        : message));
  }

  function send(peer: string, text: string, replyTo?: MessageRef, file?: ChatImage | ChatAttachment,
    mentions?: readonly Mention[], prepared?: PreparedPreview, submissionId?: string) {
    const body = text.trim();
    if (!contacts.some(contact => contact.id === peer) || (!body && !file) || new TextEncoder().encode(body).length > 4000) {
      throw new Error('Write a shorter message, up to 4,000 bytes.');
    }
    const id = submissionId ?? String(++sequence.current);
    const message: Message = {
      id, submissionId, sender: local, recipient: peer, body, status: 'saved', createdAt: Date.now(),
      mentions: trimMentions(text, mentions).mentions,
      replyTo: replyTo && { sender: replyTo.sender, id: replyTo.id },
    };
    if (file) {
      if (file.kind === 'file' || file.kind === 'voice') message.attachment = attachmentInfo(file);
      else message.image = mediaInfo(file);
      media.current.set(id, file.jpeg);
    }
    if (!file && prepared?.pending) message.previewPending = true;
    else if (!file && prepared?.page) message.linkPreview = prepared.page;
    setMessages(previous => [...previous, message]);
    // Simulate the destination storing the message, then Echo reading it
    // before replying. A deleted message stays gone when these timers fire.
    function advance(status: 'delivered' | 'read') {
      const readAt = status === 'read' ? Date.now() : undefined;
      setMessages(previous => previous.map(item =>
        item.sender === local && item.id === id ? { ...item, status, readAt } : item));
    }
    schedule(250, () => advance('delivered'));
    schedule(800, () => advance('read'));
    if (!file) void (prepared ? prepared.pending ?? Promise.resolve(prepared.page)
      : createLinkPreview(body, true, true, true, true)).then(value => {
      if (value || prepared?.pending) preview(id, value ?? null);
    }).catch(() => {});
    // One continuous typing indicator per peer, even for a burst of photos.
    if (!lastPending.current.has(peer)) {
      schedule(400, () => setTyping(previous => [...previous, peer]));
    }
    lastPending.current.set(peer, id);
    pendingEchoes.current.add(id);
    schedule(1800, () => {
      if (lastPending.current.get(peer) === id) {
        lastPending.current.delete(peer);
        setTyping(previous => previous.filter(value => value !== peer));
      }
      if (!pendingEchoes.current.delete(id)) return;
      const reply: Message = {
        id: 'echo-' + id, sender: peer, recipient: local, body, image: message.image, status: 'received', createdAt: Date.now(),
        attachment: message.attachment, submissionId,
      };
      if (file) media.current.set(reply.id, file.jpeg);
      setMessages(previous => {
        const source = previous.find(item => item.id === id);
        return [...previous, { ...reply, body: source?.body ?? body, mentions: source?.mentions, linkPreview: source?.linkPreview,
          linkPreviewRemoved: source?.linkPreviewRemoved }];
      });
      onEcho?.(peer);
    });
    return message;
  }

  return {
    canReact: true, supportsCaptionReactions: true, supportsMultipleReactions: true,
    react(target: Message, emoji: string | null, scope?: 'caption') {
      const key = scope === 'caption' ? 'captionReactions' : 'reactions';
      setMessages(previous => previous.map(message => {
        if (message.sender !== target.sender || message.id !== target.id || message.recipient !== target.recipient) return message;
        const mine = mineReactions(message[key]);
        const selected = !!emoji && !mine.includes(emoji);
        if (selected && mine.length >= reactionLimit) return message;
        return { ...message, [key]: withReaction(message[key], emoji, emoji ? selected : undefined) };
      }));
    },
    send, composerPreviews, typing, canSendImages: true, canSendVideos: true, loadImage, sendAttachment: send, loadAttachment,
    pinned, composerDrafts, saveComposerDraft, hideSenderByDefault, setHideSenderByDefault,
    pinsAsRows, setPinsAsRows,
    photoQuality, setPhotoQuality, videoQuality, setVideoQuality,
    setPinned(peer: string, pin: boolean) {
      setPins(ids => pin === ids.includes(peer) ? ids : pin ? [...ids, peer] : ids.filter(id => id !== peer));
    },
    movePin(peer: string, before: string | null) {
      setPins(ids => movePinnedBefore(ids, peer, before));
    },
    async deleteMessage(message: Message, _scope: DeleteScope) {
      const matches = (ref: MessageRef) => ref.sender === message.sender && ref.id === message.id;
      pendingEchoes.current.delete(message.id);
      if (message.image || message.attachment) media.current.delete(message.id);
      setMessages(previous => previous.filter(item => !matches(item)).map(item =>
        item.replyTo && matches(item.replyTo) ? { ...item, replyTo: undefined } : item));
    },
    async editMessage(message: Message, text: string, ranges?: readonly Mention[]) {
      const body = editBody(local, message, text);
      const { mentions } = trimMentions(text, ranges);
      if (body === message.body && JSON.stringify(message.mentions ?? []) === JSON.stringify(mentions)) return;
      const editedAt = Math.max(Date.now(), (message.editedAt ?? 0) + 1);
      setMessages(previous => previous.map(item =>
        item.sender === local && item.id === message.id
          ? { ...item, body, mentions, editedAt, linkPreview: undefined, linkPreviewRemoved: true }
          : item));
    },
    sendPhotos(peer: string, text: string, replyTo: MessageRef | undefined, images: ChatImage[], mentions?: readonly Mention[]) {
      if (!images.length || images.length > 6) throw new Error('Choose up to six photos.');
      const ids = albumIds(images, randomUUID);
      return images.map((image, i) => send(peer, i ? '' : text, i ? undefined : replyTo, image, i ? undefined : mentions, undefined, ids?.[i]));
    },
    removeLinkPreview(message: Message) {
      if (message.sender === local && message.linkPreview) preview(message.id, null);
    },
  };
}
