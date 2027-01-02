import { useCallback, useContext, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ArrowUp, Check, FileText, Images, LoaderCircle, Mic, Pencil, Plus, X } from 'lucide-react';
import { useComposerPreview } from '../../../mobile/links/useComposerPreview';
import { DraftLink } from './DraftLink';
import { Glass } from './Glass';
import { useBotKeyboard, type BotApp } from '../../shared/useBotApp';
import { KeyboardButton, BotKeys } from './BotApp';
import { canSendBotPhoto, canSendBotVoice } from '../../../mobile/bots';
import { botAudience, botMediaError, botVoiceComposer, botVoiceEditorSize } from '../../shared/botContacts';
import { isDocumentDrop } from '../../shared/documentDrop';
import { voiceRecordBars } from '../../../mobile/voiceMemo';
import { useVoiceTranscriptChoice } from '../../../mobile/voiceTranscriptSettings';
import { useChat } from '../../../mobile/chatContext';
import { messagePreview } from '../../../mobile/chatPreview';
import { groupAuthor } from '../../../mobile/groups';
import type { ChatImage, Mention, Message, Person } from '../../../mobile/model';
import { canSaveRevision, gifShortcut, hasContent, hasUpdateDraft, maxPhotos, photoStack, sendDraft, type Draft } from '../../shared/composer';
import { rememberSelection, restoredSelection } from '../../shared/draftSelection';
import { useDesktopDraft } from '../../shared/useDesktopDraft';
import { discardDesktopMedia } from '../../shared/desktopMedia';
import { avatarGutter, bubbleInsets, bubbleTimeGap, stackSpan, chatToolbar, compactChat, composerHeight, gifPanel, maxPhotoWidth, maxTextBubble, sendSlot, textMetrics, wideChat } from '../../shared/transcript';
import { gifQuery, useInlineGif, type GifItem } from '../../../mobile/inlineGif';
import { useComposerTyping } from '../../../mobile/useComposerTyping';
import { prepareAttachment, QuoteThumbnail } from './chatPhotos';
import { photoBadge, photoQuote } from '../../shared/photoReply';
import { DraftQuality, DraftStrip } from './DraftQuality';
import { AttachmentControl } from './AttachmentRow';
import { MAX_ATTACHMENT_BYTES } from '../../../mobile/attachments';
import { discardDraftFile, pickFile, prepareFile } from './attachmentIO';
import { VoiceRecorder } from './VoiceRecorder';
import { CallAudio } from '../../shared/useCalls';
import { pastedClip } from './shell';
import { useComposerSuggestions } from './Mentions';
import { GifPanel } from './chatGifs';
import { GifPosterContext, posterKey } from './gifPosters';
import { setUpdateBusy } from './updates';

export type { Draft };

// Keep both ends of the send animation on the same CSS layout pass.
export const desktopChatStyle = {
  fontSize: textMetrics.fontSize,
  lineHeight: textMetrics.lineHeight + 'px',
  '--time-gap': bubbleTimeGap + 'px',
  '--stack-span': stackSpan,
  '--avatar-gutter': avatarGutter + 'px',
  '--bubble-x': bubbleInsets.paddingHorizontal + 'px',
  '--bubble-y': bubbleInsets.paddingVertical + 'px',
  '--bubble-limit': maxTextBubble + 'px',
  '--photo-limit': maxPhotoWidth + 'px',
  '--photo-badge-width': photoBadge.width + 'px',
  '--photo-badge-height': photoBadge.height + 'px',
  '--photo-badge-emoji': photoBadge.emoji + 'px',
  '--photo-badge-count': photoBadge.count + 'px',
  '--composer-height': composerHeight + 'px',
  '--action-slot': sendSlot + 'px',
  '--chat-top': chatToolbar.top + 'px',
  '--chat-tool': chatToolbar.size + 'px',
  '--chat-tool-gap': chatToolbar.gap + 'px',
  '--profile-width': chatToolbar.contentWidth + 'px',
  '--wide-inset': wideChat.inset + 'px',
  '--compact-inset': compactChat.inset + 'px',
  '--wide-editor': wideChat.editorHeight + 'px',
  '--compact-editor': compactChat.editorHeight + 'px',
  '--gif-width': gifPanel.width + 'px',
  '--gif-height': gifPanel.height + 'px',
};
export type Action = { edit: Message } | { reply: Message };
export type Launch = { sent: Message; source: DOMRect; reply?: DOMRect; link?: DOMRect; image: boolean; singlePhoto?: boolean; poster?: string; offset: number };

export function Quote({ message, peer }: { message?: Message; peer: Person }) {
  const { account } = useChat();
  const photo = photoQuote(message);
  return <span className="chat-quote">
    {photo && message && <QuoteThumbnail key={photo.key} message={message}/>}
    <strong>{!message ? 'Message unavailable' : message.sender === account.id ? 'You' : groupAuthor(peer, message.sender).name}</strong>
    {message && <span>{photo?.label ?? messagePreview(message)}</span>}
  </span>;
}

export function Composer({ bot, drafts, peer, focused, obscured, pending, present, launch, end, fileDrop, error, report, setPickerOpen, editLatest, openQuote }: {
  openQuote: (message: Message) => void;
  editLatest?: () => void;
  present: (message: Message) => boolean;
  bot: BotApp;
  // A closing switcher may still cover a focused editor. Only the microphone must wait.
  obscured: boolean;
  drafts: Map<string, Draft>; peer: Person; focused: boolean; pending?: Action; launch: (motion: Launch) => void;
  end: () => void; fileDrop: Ref<(files: File[]) => void>; error: string; report: (reason: string) => void;
  setPickerOpen: (active: boolean) => void;
}) {
  const chat = useChat();
  const { send, sendPhotos, sendAttachment, canSendImages, canSendVideos, editMessage, setTyping } = chat;
  const { draft, update: setDraft, flush, media } = useDesktopDraft(chat, peer, drafts, focused);
  const [revision, setRevision] = useState<{ text: string; mentions: Mention[] }>();
  const [saving, setSaving] = useState(false);
  const [picking, setPreparing] = useState(false);
  const [quality, setQuality] = useState<{ id: string; images: ChatImage[] }>();
  const pickingMedia = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pickingMedia.current?.abort(), []);
  const preparing = picking || media.preparing;
  const [recording, setRecording] = useState(false);
  const recordingRevision = useRef<string | undefined>(undefined);
  const callAudio = useContext(CallAudio);
  const options = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const applied = useRef<Action | undefined>(undefined);
  const editing = pending && 'edit' in pending ? pending.edit : undefined;
  const value = editing ? revision?.text ?? editing.body : draft.text;
  const mentions = editing ? revision?.mentions ?? editing.mentions : draft.mentions;
  const caption = !!(editing?.image || editing?.attachment);
  const editLabel = caption ? 'Edit caption' : 'Edit message';
  const images = editing ? undefined : draft.images;
  const preview = quality && quality.images === images && media.items.find(item => item.id === quality.id);
  useLayoutEffect(() => {
    if (quality && !preview) setQuality(undefined);
  }, [quality, preview]);
  const attachment = editing ? undefined : draft.attachment;
  const transcriptChoice = useVoiceTranscriptChoice(chat, peer, attachment);
  const supports = (!peer.bot || canSendBotPhoto(peer)) && canSendImages && sendPhotos;
  const attachments = supports || (!peer.bot && sendAttachment);
  const audience = !editing && botAudience(peer, draft);
  const command = !peer.bot && !editing && !attachment && !recording && gifQuery(value) !== null;
  const previewEnabled = !peer.bot && !peer.deleted && !command && !editing && !preparing &&
    !recording && !images?.length && !attachment;
  const linkPreview = useComposerPreview(chat, peer.id, value, previewEnabled);
  const pasteText = useRef('');
  const posters = useContext(GifPosterContext);
  const allowGif = !!(!peer.bot && supports && canSendVideos && !editing && !attachment && !images?.length);
  const gifs = useInlineGif(value, allowGif && focused && command && !preparing, peer.id);
  const chooseAttachment = !peer.bot && sendAttachment && !images?.length;
  const attachLabel = peer.bot ? 'Attach photo' : chooseAttachment ? 'Attach' : canSendVideos ? 'Attach photos and videos' : 'Attach photos';
  const suggestions = useComposerSuggestions(input, peer, value, mentions, focused && !command && !saving && !preparing && !recording,
    allowGif, change, editing?.id);
  const keys = useBotKeyboard(bot, !value && !pending && !draft.reply && !attachment && !images?.length &&
    !recording && !preparing && !suggestions.composing && !picking && !quality, focused);
  function closeKeys() {
    if (keys.pending) return;
    keys.pick(undefined);
    input.current?.focus({ preventScroll: true });
  }
  const panelOpen = gifs.active || suggestions.visible || !!quality;
  useLayoutEffect(() => { setPickerOpen(panelOpen); }, [panelOpen, setPickerOpen]);
  const changed = !!editing && canSaveRevision(editing, value, mentions);
  useLayoutEffect(() => {
    setUpdateBusy(hasUpdateDraft(drafts), changed || preparing || saving || recording || gifs.sending);
  }, [drafts, draft, revision, changed, preparing, saving, recording, gifs.sending]);
  useLayoutEffect(() => () => setUpdateBusy(hasUpdateDraft(drafts), false), [drafts]);
  const { botRecording, invalidVoice } = botVoiceComposer(peer, draft, recording, !!editing);
  const enabled = !invalidVoice && !peer.deleted && !command && !recording && !saving && !preparing && !quality &&
    (editing ? !!editMessage && changed : media.available && hasContent(draft));

  const { change: typingChanged, stop } = useComposerTyping(peer, !peer.bot && focused && !editing, setTyping);

  const update = useCallback((changes: Partial<Draft>) => {
    const next = { text: '', ...drafts.get(peer.id), ...changes };
    setDraft(next);
    report('');
  }, [drafts, peer.id, report, setDraft]);

  const rememberCursor = useEffectEvent((field: HTMLTextAreaElement) => {
    if (!editing) rememberSelection(drafts, peer.id, field.value, { start: field.selectionStart, end: field.selectionEnd });
  });
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    if (field.value) {
      const { start, end } = restoredSelection(drafts, peer.id, field.value);
      field.setSelectionRange(start, end);
    }
    return () => rememberCursor(field);
  }, [drafts, peer.id]);

  useLayoutEffect(() => {
    if (draft.reply && !present(draft.reply)) update({ reply: undefined });
  }, [draft.reply, present, update]);

  useLayoutEffect(() => {
    const previous = applied.current;
    if (previous === pending) return;
    applied.current = pending;
    if (pending && 'reply' in pending) {
      update({ reply: pending.reply });
      end();
      input.current?.focus({ preventScroll: true });
      return;
    }
    if (!pending && previous && 'reply' in previous) return;
    if (pending) stop();
    else setRevision(undefined);
    report('');
    // The same field now contains the original message or the restored draft.
    const field = input.current!;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  }, [pending, update, end, stop, report]);

  function removeAttachment() {
    discardDraftFile(draft.attachment);
    update({ attachment: undefined, botVoiceRevision: undefined });
  }

  function closeQuality() {
    setQuality(undefined);
    // Wait for the native modal to release focus and preserve the caption caret.
    queueMicrotask(() => input.current?.focus({ preventScroll: true }));
  }

  async function stageOriginal(id: string) {
    closeQuality();
    report('');
    try {
      const next = await media.original(id);
      if (next) update(next);
    } catch (cause) {
      if (input.current) report(cause instanceof Error ? cause.message : 'Couldn’t attach the original.');
    }
  }

  function cancel() {
    if (saving) return;
    if (editing) end();
    else update({ reply: undefined });
    report('');
    input.current?.focus({ preventScroll: true });
  }
  function searchGifs() {
    options.current?.close();
    const next = gifShortcut(drafts.get(peer.id));
    if (next) change(next.text, next.mentions);
    input.current?.focus({ preventScroll: true });
  }
  function closeGifs() {
    update({ text: '', mentions: undefined });
    stop();
    input.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!focused || picking || suggestions.visible ||
        (!media.preparing && !editing && !draft.reply && !command && !recording && !attachment)) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]') ||
          (e.target instanceof Element && e.target.closest('.win-sidebar'))) return;
      e.preventDefault();
      e.stopPropagation();
      if (media.preparing) media.cancel();
      else if (recording) setRecording(false);
      else if (attachment) removeAttachment();
      else if (command) closeGifs();
      else cancel();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  });

  const supportsVoice = !!sendAttachment && (!peer.bot || canSendBotVoice(peer));
  useLayoutEffect(() => {
    if (recording && (!supportsVoice || recordingRevision.current !== peer.bot?.accessRevision)) setRecording(false);
  }, [recording, supportsVoice, peer.bot?.accessRevision]);
  const mic = supportsVoice && !images?.length && !value && !callAudio && !attachment && !recording && !editing &&
    !preparing && !saving && !quality && !suggestions.composing && !peer.deleted;
  function record() {
    options.current?.close();
    stop();
    report('');
    recordingRevision.current = peer.bot?.accessRevision;
    setRecording(true);
  }

  async function addFile(file?: File) {
    if (peer.bot) return report('Choose one still photo.');
    if (!sendAttachment) return report('Update your node to send files.');
    if (images?.length) return report('Send the photos or videos before attaching a file.');
    setPreparing(true);
    report('');
    try {
      const active = () => !!input.current;
      const originals = !!chat.canSendLargeFiles;
      const item = await (file ? prepareFile(file, originals, active, true) : pickFile(originals, active));
      if (item && active()) update({ attachment: item });
      else if (item) discardDraftFile(item);
      input.current?.focus({ preventScroll: true });
    } catch (cause) {
      if (input.current) report(cause instanceof Error && !(cause instanceof DOMException) ? cause.message : 'Couldn’t open this file.');
    } finally { setPreparing(false); }
  }

  const attach = async (files: File[], source: 'picker' | 'paste' | 'drop') => {
    const paste = source === 'paste';
    if ((!files.length && !paste) || preparing || quality || pickingMedia.current) return;
    if (peer.bot && !canSendBotPhoto(peer)) return report('Photos aren’t available in this chat.');
    if (peer.bot && (files.length > 1 || images?.length)) return report('Choose one still photo.');
    if (command) return report('Close GIF search before attaching a file.');
    if (editing || recording || attachment) return report('Attach files to a new message.');
    if (source !== 'picker' && files.some(file => isDocumentDrop(file.name, file.type))) {
      if (files.length > 1) return report('Attach files one at a time, separately from photos and videos.');
      return addFile(files[0]);
    }
    if (!supports) return report('Update your node to send photos.');
    setPreparing(true);
    report('');
    const controller = new AbortController();
    pickingMedia.current = controller;
    const added: ChatImage[] = [];
    let staged = false;
    try {
      if (paste && (!files.length || (files.length === 1 && files[0].type === 'image/png'))) {
        const source = await pastedClip?.()?.catch(() => null);
        if (source && 'tooLarge' in source) throw new Error('Choose a smaller GIF or video.');
        if (source) files = [new File([source.bytes], 'Pasted clip', { type: source.type })];
      }
      if (!files.length) return;
      if (files.length + (images?.length ?? 0) > maxPhotos) throw new Error('Choose up to six attachments.');
      for (const file of files) {
        if (controller.signal.aborted) return;
        added.push(await prepareAttachment(file, !!canSendVideos, !!peer.bot, {
          defaults: { photoQuality: chat.photoQuality, videoQuality: chat.videoQuality },
          extended: !!chat.canSendExtendedMedia && !peer.bot,
          originals: !!sendAttachment && !paste && !peer.bot && (file.size <= MAX_ATTACHMENT_BYTES || !!chat.canSendLargeFiles),
          signal: controller.signal,
        }));
      }
      if (!input.current || controller.signal.aborted) return;
      const next = { images: [...(drafts.get(peer.id)?.images ?? []), ...added], botPhotoRevision: peer.bot?.accessRevision };
      const mediaError = botMediaError(peer, next);
      if (mediaError) return report(mediaError);
      update(next);
      staged = true;
      input.current?.focus({ preventScroll: true });
    } catch (cause) {
      if (!controller.signal.aborted && input.current) report(cause instanceof Error && !(cause instanceof DOMException) ? cause.message : 'Couldn’t open this file.');
    } finally {
      if (!staged) discardDesktopMedia(added);
      pickingMedia.current = null;
      setPreparing(false);
    }
  };
  // Consume the event once. Retaining dropped File objects in conversation
  // state could replay the same drop when a paused bot becomes available.
  useImperativeHandle(fileDrop, () => files => { void attach(files, 'drop'); });
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [images?.length]);

  function change(text: string, mentions: Mention[]) {
    if (editing) {
      setRevision({ text, mentions });
      report('');
      return;
    }
    update({ text, mentions });
    typingChanged(text);
  }

  const replyingTo = draft.reply;
  const reply = replyingTo && { sender: replyingTo.sender, id: replyingTo.id };
  function selectGif(item: GifItem, origin: DOMRect) {
    void gifs.choose(item, file => {
      const sent = send(peer.id, '', reply, file);
      posters?.messages.put(posterKey(sent), posters.previews.get(item.id));
      launch({ sent, source: origin, image: true, offset: 0 });
      update({ text: '', mentions: undefined, reply: undefined });
      stop();
      input.current?.focus({ preventScroll: true });
    });
  }

  async function submit() {
    if (!enabled) return;
    const text = suggestions.sendText();
    const field = input.current!;
    field.focus({ preventScroll: true });
    if (editing && editMessage) {
      const body = text.trim();
      if (new TextEncoder().encode(body).length > 4000) return report('Write a shorter message, up to 4,000 bytes.');
      setSaving(true);
      try {
        await editMessage(editing, text, mentions);
        end();
        report('');
      } catch (cause) {
        report(cause instanceof Error ? cause.message : 'Couldn’t save this edit.');
      } finally { setSaving(false); }
      return;
    }
    try {
      const mediaError = botMediaError(peer, draft);
      if (mediaError) return report(mediaError);
      const outgoing = media.items.length ? await media.prepare(draft) : draft;
      if (!outgoing) return;
      const preview = linkPreview.submission(text);
      const card = preview && linkPreview.card?.href === preview.href
        ? field.closest('.chat-field')?.querySelector('.draft-link') : undefined;
      const link = card?.getBoundingClientRect();
      if (link && card?.parentElement) {
        // Return may arrive while the slot is still expanding.
        const bottom = link.bottom;
        link.y = Math.max(link.top, card.parentElement.getBoundingClientRect().top);
        link.height = Math.max(0, bottom - link.y);
      }
      const result = sendDraft(chat, peer.id, { ...outgoing, text }, preview);
      if (result.error) return report(result.error);
      linkPreview.clear();
      const { sent, stack } = result;
      const stripView = strip.current;
      const first = stripView?.firstElementChild;
      // A stack always sends its cover, even when scrolled out of view.
      // Reuse only the bounded still rendered for the staged item.
      const thumbnail = (stack ? first : stripView?.lastElementChild)?.querySelector('img');
      const poster = thumbnail?.naturalWidth && Math.max(thumbnail.naturalWidth, thumbnail.naturalHeight) <= 640
        ? thumbnail.currentSrc : undefined;
      const origin = stack && first && first.getBoundingClientRect().left >= stripView.getBoundingClientRect().left
        ? first : stripView?.lastElementChild ?? field;
      const reply = sent.replyTo && field.closest('.chat-field')?.querySelector('.chat-intent .chat-quote')?.getBoundingClientRect();
      const singlePhoto = images?.length === 1 && !images[0].kind && !sent.replyTo && !!stripView;
      launch({ sent, source: origin.getBoundingClientRect(), reply, link, image: !!images?.length, singlePhoto, poster,
        offset: attachment ? 0 : field.scrollTop });
      update({ text: '', mentions: undefined, reply: undefined, images: undefined, botPhotoRevision: undefined, botVoiceRevision: undefined, attachment: undefined });
      stop();
    } catch (cause) {
      if (input.current) report(media.items.length && cause instanceof Error ? cause.message : 'Couldn’t send this message. Your draft is still here.');
    }
  }

  return <>
  <BotKeys bot={bot} keys={keys} close={closeKeys} focused={focused}/>
  <div className="chat-compose" data-switch-blocked={!!(editing || saving || preparing || recording || gifs.sending) || undefined}
    data-recording={recording || undefined} data-attachments={attachments ? '' : undefined}>
    {suggestions.panel}
    {gifs.active && <GifPanel search={gifs} select={selectGif}/>}
    {attachments && !editing && <>
      <button className="chat-round chat-glass chat-attach" aria-label={attachLabel} title={attachLabel}
        aria-haspopup={chooseAttachment ? 'dialog' : undefined}
        disabled={command || preparing || recording || !!attachment || images?.length === (peer.bot ? 1 : maxPhotos)}
        onClick={event => {
          keys.pick(undefined);
          if (!chooseAttachment) return picker.current?.click();
          options.current?.showModal();
          if (event.detail) options.current?.focus({ preventScroll: true });
        }}><Glass/><Plus size={20} strokeWidth={2.5}/></button>
      {chooseAttachment && <dialog className="chat-menu chat-attach-choices" aria-label="Attach" ref={options} closedby="any">
        <div className="chat-actions chat-glass">
          <Glass/>
          {supports && <button onClick={() => { options.current?.close(); picker.current?.click(); }}>
            <Images size={16}/>{canSendVideos ? 'Photos or Videos…' : 'Photos…'}
          </button>}
          {allowGif && !value && <button onClick={searchGifs}>
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
              <rect x="1" y="3" width="18" height="14" rx="3" stroke="currentColor" strokeWidth="1.5" fill="none"/>
              <text x="10" y="13" textAnchor="middle" fill="currentColor" fontSize="8" fontWeight="700">GIF</text>
            </svg>Search GIFs…
          </button>}
          <button onClick={() => { options.current?.close(); void addFile(); }}><FileText size={16}/>Choose File…</button>
          {!callAudio && <button onClick={record}><Mic size={16}/>Record Voice Message</button>}
        </div>
      </dialog>}
      <input hidden ref={picker} type="file" multiple={!peer.bot}
        accept={peer.bot ? 'image/png,image/jpeg,image/webp,image/bmp,image/avif' : 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif' + (canSendVideos ? ',video/mp4,video/quicktime,.m4v' : '')}
        onChange={e => { void attach(Array.from(e.target.files ?? []), 'picker'); e.target.value = ''; }}/>
    </>}
    <div className="chat-field chat-glass" onClick={() => input.current?.focus({ preventScroll: true })}>
      <Glass/>
      {audience && <div className="chat-notice chat-audience" role="status">{audience}</div>}
      {(editing || draft.reply) && <div className="chat-intent">
        {editing ? <div className="chat-edit">
          <Pencil size={15} aria-hidden />
          <strong>{editLabel}</strong>
          <span dir="auto">{messagePreview(editing)}</span>
        </div> : replyingTo && photoQuote(replyingTo) ?
          <button className="chat-preview-photo" onClick={() => openQuote(replyingTo)}>
            <Quote message={replyingTo} peer={peer}/>
          </button> :
          <Quote message={draft.reply} peer={peer}/>}
        <button aria-label={editing ? 'Cancel edit' : 'Cancel reply'} onClick={cancel} disabled={saving || preparing || gifs.sending}><X size={14} strokeWidth={3}/></button>
      </div>}
      {linkPreview.href && <DraftLink key={linkPreview.href} card={linkPreview.card} reply={!!draft.reply}
        dismiss={() => { linkPreview.dismiss(); input.current?.focus({ preventScroll: true }); }} />}
      {!!images?.length && <DraftStrip images={images} strip={strip} media={media} disabled={preparing}
        open={id => setQuality({ id, images })}
        remove={i => update({ botPhotoRevision: undefined, images: images.filter((_, index) => i !== index) })}/>}
      {recording && <VoiceRecorder focused={focused && !obscured} finish={(clip, reason) => {
        setRecording(false);
        if (clip) update({ attachment: clip, botVoiceRevision: recordingRevision.current });
        if (reason) report(reason);
        if (focused && !obscured) input.current?.focus({ preventScroll: true });
      }}/>}
      {transcriptChoice && <button className="chat-transcript-choice" data-testid="voice-transcript-choice"
        onClick={event => { event.stopPropagation(); transcriptChoice.open(); }}>{transcriptChoice.label}</button>}
      {attachment && <div className="chat-draft-file" ref={strip}>
        <button className="chat-round" aria-label="Remove attachment" onClick={removeAttachment}><X size={16}/></button>
        <AttachmentControl info={attachment} identity={attachment.kind === 'voice' ? attachment.jpeg : undefined} preview load={async () => attachment.jpeg}/>
      </div>}
      {(picking || error) && <div className="chat-notice" role="status" data-preparing={!error || undefined}>
        {error || 'Preparing media…'}
        {pickingMedia.current && <button className="draft-media-cancel" onClick={() => pickingMedia.current?.abort()}>Cancel</button>}
      </div>}
      {command && !gifs.active && !preparing && focused && <div className="chat-notice" role="status">
        {images?.length ? 'Remove attachments to search GIFs.' : 'Update your node to send GIFs.'}
      </div>}
      <div className={'chat-entry' + (images?.length ? ' chat-caption' : '')} data-stack={photoStack(images) || undefined}>
        {suggestions.mirror}
        {gifs.active && value.length === 5 && <div aria-hidden className="chat-gif-hint"><span>{value}</span>Search GIFs</div>}
        <textarea ref={input} rows={1} autoFocus={!bot.panel}
          onPointerDown={() => keys.pick(undefined)} aria-label={editing ? editLabel : 'Message'} data-media-paste=""
          readOnly={saving || media.preparing || gifs.sending || botRecording} value={value}
          style={botRecording ? { ...botVoiceEditorSize, paddingBlock: 0 } : undefined}
          placeholder={botRecording ? '' : caption || attachment || recording || (peer.bot && images?.length) ? 'Caption' : 'Message'}
          {...suggestions.field} onBlur={() => { flush(); suggestions.field.onBlur(); stop(); }}
          onInput={e => {
            const event = e.nativeEvent as InputEvent;
            const text = event.data || pasteText.current;
            pasteText.current = '';
            if (event.isTrusted && event.inputType === 'insertFromPaste' && !event.isComposing && text) {
              linkPreview.paste(text);
            }
          }}
          onPaste={e => {
            pasteText.current = '';
            const files = Array.from(e.clipboardData.files);
            if (!files.length && e.clipboardData.types.includes('text/plain')) {
              // InputEvent.data can be null. Keep the text only until this
              // insertion or the end of the task if the paste is cancelled.
              if (previewEnabled && e.nativeEvent.isTrusted && !e.defaultPrevented) {
                const text = e.clipboardData.getData('text/plain');
                if (text.length <= 4000) {
                  pasteText.current = text.replace(/\r\n?/g, '\n');
                  setTimeout(() => { pasteText.current = ''; }, 0);
                }
              }
              return;
            }
            e.preventDefault();
            void attach(files, 'paste');
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
            if (suggestions.key(e)) return;
            if (e.key === 'ArrowUp' && !e.repeat &&
                editLatest && focused && !pending && !preparing && !saving && !gifs.sending &&
                !draft.text && !draft.reply && !images?.length && !recording && !attachment && !e.currentTarget.value) {
              e.preventDefault();
              editLatest();
              return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (!e.repeat) void submit();
          }} />
        <KeyboardButton keys={keys} close={closeKeys}/>
      </div>
    </div>
    {preview && images && <DraftQuality images={images} media={media} item={preview}
      apply={(value, id) => { media.select(value, id); report(''); closeQuality(); }}
      attachOriginal={stageOriginal} dismiss={closeQuality}/>}
    {media.preparing ? <button className="chat-round chat-glass draft-cancel" aria-label="Cancel preparing media"
      title="Cancel preparing media" aria-keyshortcuts="Escape" onClick={media.cancel}>
      <Glass/><X size={16}/><LoaderCircle className="chat-spinner" size={28} strokeWidth={1.5} aria-hidden/>
    </button>
    : command ? <button className="chat-round chat-glass" aria-label="Close GIF search" onClick={closeGifs}><Glass/><X size={18}/></button>
    : mic ? <button key="record" className="chat-round chat-glass" title="Record voice message"
      aria-label="Record voice message" onClick={event => { if (event.detail < 2) record(); }}>
      <Glass/>
      <svg aria-hidden width={18} height={16} fill="var(--muted)">
        {voiceRecordBars.map((height, index) =>
          <rect key={index} x={index * 4} y={(16 - height) / 2} width={2} height={height} rx={1}/>)}
      </svg>
    </button>
    : <button className="chat-round chat-send" data-glass="primary" aria-label={editing ? 'Save changes' : 'Send'} disabled={!enabled}
      onMouseDown={e => e.preventDefault()} onClick={submit}><Glass/>{editing ? <Check size={18}/> : <ArrowUp size={20} strokeWidth={2.6}/>}</button>}
  </div>
  </>;
}
