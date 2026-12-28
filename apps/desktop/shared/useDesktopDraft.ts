import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatsProps, MessageRef, Person } from '../../mobile/model';
import type { MediaQuality } from '../../mobile/mediaQuality';
import { gifQuery } from '../../mobile/inlineGif';
import { inConversation } from '../../mobile/mediaGallery';
import { useDraftWriter } from '../../mobile/useDraftWriter';
import { composerDraft, saveDraft, staged, type Draft } from './composer';
import { desktopQualitySummary, discardDesktopMedia, originalDesktopMedia, prepareDesktopMedia, selectDesktopQuality } from './desktopMedia';

function lookupReply({ history, account, messages }: ChatsProps, peer: string, ref: MessageRef) {
  // Reply targets can be outside the mounted transcript. Resolve in this
  // conversation only, without changing its scroll position or paging cursor.
  const anchor = history?.locate(peer, ref);
  const rows = history && anchor
    ? history.messageWindow(peer, { anchor, before: 0, after: 1 }).messages
    : messages;
  return rows.find(row => row.sender === ref.sender && row.id === ref.id && inConversation(row, peer, account.id));
}

// Both desktop composers are keyed by peer. The map remains the synchronous
// source for Return, paste and drop callbacks between React commits.
export function useDesktopDraft(chat: ChatsProps, person: Person, drafts: Map<string, Draft>, focused: boolean) {
  const peer = person.id;
  const allowGifs = !person.bot;
  const stored = chat.composerDrafts?.[peer];
  const writer = useDraftWriter(peer, chat.saveComposerDraft);
  const synced = !!chat.saveComposerDraft && !!chat.composerDrafts;
  const reply = useMemo(() => stored?.reply && lookupReply(chat, peer, stored.reply),
    [chat.history, chat.account.id, chat.messages, peer, stored?.reply?.id, stored?.reply?.sender]);
  const restored = useMemo<Draft>(() => ({
    text: stored?.body ?? '', mentions: stored?.mentions, reply,
  }), [stored, reply]);
  const [draft, setDraft] = useState(() => drafts.get(peer) ?? restored);

  useLayoutEffect(() => {
    // Until the writer flushes, the field owns the newest text. After that
    // the mailbox protects pending saves and accepts edits/clears from
    // other devices, including while this chat is open but idle.
    const current = drafts.get(peer);
    if (!synced || writer.pending() || staged(current) || (allowGifs && gifQuery(current?.text ?? '') !== null)) return;
    if (current?.text === restored.text && current.mentions === restored.mentions && current.reply === restored.reply) return;
    saveDraft(drafts, peer, restored);
    setDraft(restored);
  }, [drafts, peer, restored, synced, writer, allowGifs]);

  useLayoutEffect(() => {
    if (!focused) writer.flush();
  }, [focused, writer]);

  useLayoutEffect(() => () => {
    // A future visit must hydrate the latest account state. Keep unsent
    // local media paired with its own caption until explicitly removed.
    if (synced && !staged(drafts.get(peer))) drafts.delete(peer);
  }, [drafts, peer, synced]);

  const update = useCallback((next: Draft) => {
    const previous = drafts.get(peer);
    if (previous?.images !== next.images) discardDesktopMedia(previous?.images, next.images);
    saveDraft(drafts, peer, next);
    setDraft(next);
    if (previous?.text === next.text && previous.mentions === next.mentions && previous.reply === next.reply) return;
    const portable = allowGifs && !next.attachment && gifQuery(next.text) !== null
      ? composerDraft({ text: '', reply: next.reply }) : composerDraft(next);
    if (next.text || next.reply) writer.edit(portable);
    else writer.commit(portable);
  }, [drafts, peer, writer, allowGifs]);

  const media = useDesktopMedia(chat, person, drafts, draft, update);
  return { draft, update, flush: writer.flush, media };
}

function useDesktopMedia(chat: ChatsProps, person: Person, drafts: Map<string, Draft>,
  draft: Draft, update: (next: Draft) => void) {
  const peer = person.id;
  const allowFile = !person.bot && !!chat.sendAttachment;
  const extended = !person.bot && !!chat.canSendExtendedMedia;
  const summary = useMemo(() => desktopQualitySummary(draft.images, allowFile), [draft.images, allowFile]);
  const operation = useRef<AbortController | null>(null);
  const [preparing, setPreparing] = useState(false);
  const cancel = useCallback(() => operation.current?.abort(), []);
  // A caption can address a bot even in a group. A change of audience
  // during encoding invalidates the original consent.
  useLayoutEffect(() => cancel, [cancel, chat.account.id, peer, person.bot?.accessRevision,
    person.group?.botAccessRevision, person.deleted, extended, chat.canSendHdrVideo, chat.canSendLargeVideo, allowFile]);

  const select = useCallback((quality: MediaQuality, id?: string) => {
    const current = drafts.get(peer);
    if (!current || current.images !== draft.images || operation.current) return;
    const next = selectDesktopQuality(current, quality, id);
    if (next) update(next);
  }, [draft.images, drafts, peer, update]);

  async function run(snapshot: Draft, originalId?: string) {
    // A repeated Return can arrive before React commits the busy state.
    if (person.deleted || operation.current || drafts.get(peer) !== snapshot) return;
    const controller = new AbortController();
    operation.current = controller;
    setPreparing(true);
    const current = () => drafts.get(peer) === snapshot;
    try {
      if (originalId !== undefined) {
        if (!allowFile) return;
        return await originalDesktopMedia(snapshot, originalId, controller.signal, current);
      }
      return await prepareDesktopMedia(snapshot, person.bot ? {} : chat, controller.signal, current);
    } catch (error) {
      if (!controller.signal.aborted && current()) throw error;
    } finally {
      operation.current = null;
      setPreparing(false);
    }
  }

  return { ...summary, select, preparing, cancel, prepare: (snapshot: Draft) => run(snapshot), original: (id: string) => run(draft, id) };
}
