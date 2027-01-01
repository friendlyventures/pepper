import { sizeLabel } from '../../shared/fileSize';
import { documentCard as card } from '../../shared/documentCard';
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { useAttachmentProgress } from '../../../mobile/TransferProgress';
import { useChat } from '../../../mobile/chatContext';
import { memoDuration, stopVoiceMemo, useVoicePeek } from '../../../mobile/voiceMemo';
import { VoiceMemo, Waveform } from './VoiceMemo';
import { MAX_ATTACHMENT_BYTES, attachmentLabel, isAudioFile } from '../../../mobile/attachments';
import type { AttachmentInfo, ChatAttachment, ChatsProps, Message } from '../../../mobile/model';
import { canPreviewFile, fileKind, readPreviewFile, type FilePreview } from '../../../mobile/filePreview';
import { useFilePreview } from '../../../mobile/useFilePreview';
import { previewDocument, saveAttachment, supportsFilePreview } from './attachmentIO';
import { MediaInView } from './Clips';
import { Button, Glyph, MacPressable, Note, s, useColors } from './ui';

export function stopVoicePreview() {
  void stopVoiceMemo();
}

export function AttachmentContents({ info, outgoing, busy, draft, progress }: {
  info: AttachmentInfo; outgoing?: boolean; busy?: boolean; draft?: boolean; progress?: string;
}) {
  const c = useColors();
  if (info.kind === 'voice') return <View pointerEvents="none" style={[s.row, { gap: 7, width: 254, height: 34, maxWidth: '100%' }]}>
    <View style={[s.center, { width: 28, height: 28, borderRadius: 14, backgroundColor: c.primary }]}>
      <Glyph name="play.fill" color={c.onPrimary} size={13} />
    </View>
    <Waveform bars={[]} color={c.primary} />
    <Text style={{ color: c.outgoingNote, width: 42, textAlign: 'center', fontSize: 12 }}>{memoDuration(info.durationMs)}</Text>
  </View>;
  const color = outgoing ? c.onOutgoing : c.text;
  const detail = (draft && info.size > MAX_ATTACHMENT_BYTES ? 'Original file · ' : '') + sizeLabel(info.size);
  return <View pointerEvents="none" style={[s.row, { maxWidth: '100%' }]}>
    <View style={[s.center, { width: 32, height: 32, borderRadius: 16, backgroundColor: c.primary }]}>
      <Glyph name={isAudioFile(info.name) ? 'music.note' :
        fileKind(info.name) === 'archive' ? 'doc.zipper' : 'doc.fill'}
        color={c.onPrimary} size={15} />
    </View>
    <View style={{ gap: 2, flexShrink: 1 }}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ color, fontWeight: '600', fontSize: 13 }}>
        {attachmentLabel(info)}
      </Text>
      <Text numberOfLines={progress?.includes('\n') ? 2 : 1} ellipsizeMode="head"
        adjustsFontSizeToFit={!!progress} minimumFontScale={0.8} style={[s.tiny, { color, opacity: 0.8, fontVariant: ['tabular-nums'] }]}>
        {progress ?? (busy ? 'Loading…' : detail)}
      </Text>
    </View>
    {!draft && <Glyph name="arrow.down.circle" size={17} color={color} />}
  </View>;
}

function FileControl({ info, load, outgoing, progress, download }: {
  info: AttachmentInfo; load?: () => Promise<string>; download?: () => Promise<void>; outgoing?: boolean; progress?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef(false);
  useLayoutEffect(() => () => { operation.current = false; }, []);

  async function activate() {
    if ((!load && !download) || operation.current) return;
    operation.current = true;
    setError('');
    setBusy(true);
    try {
      if (download) await download();
      else if (load) {
        const bytes = await load();
        if (operation.current) await saveAttachment(info, bytes);
      }
    } catch (cause) {
      if (operation.current) setError(cause instanceof Error ? cause.message : 'Couldn’t save file.');
    } finally {
      if (operation.current) setBusy(false);
      operation.current = false;
    }
  }
  const disabled = (!load && !download) || busy;
  return <View style={{ maxWidth: '100%', flexShrink: 1 }}>
    <MacPressable accessibilityRole="button" focusable={!disabled} disabled={disabled}
      accessibilityLabel={'Save ' + attachmentLabel(info) + (progress ? ', ' + progress : '')}
      onPress={() => void activate()}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, cursor: disabled ? 'auto' : 'pointer' })}>
      <AttachmentContents info={info} busy={busy} outgoing={outgoing} progress={progress} />
    </MacPressable>
    {!!error && <Note error>{error}</Note>}
  </View>;
}

// FlatList retains rows beyond the viewport. Stop listening as soon as a
// preview has arrived, keeping its dimensions stable when it scrolls away.
function VisiblePreview({ message, show }: { message: Message; show: (value: FilePreview) => void }) {
  const preview = useFilePreview(message);
  useEffect(() => { if (preview) show(preview); }, [preview, show]);
  return null;
}

function DocumentCard({ message, info, outgoing, visible, progress }: {
  message: Message; info: Extract<AttachmentInfo, { kind: 'file' }>; outgoing?: boolean;
  visible: boolean; progress?: string;
}) {
  const chat = useChat();
  const c = useColors();
  const color = outgoing ? c.onOutgoing : c.text;
  const [preview, setPreview] = useState<FilePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const kind = fileKind(info.name);
  const url = preview?.thumbnail && 'data:image/jpeg;base64,' + preview.thumbnail;
  const cover = kind === 'epub' || kind === 'office';
  const type = info.name.slice(info.name.lastIndexOf('.') + 1).toUpperCase();
  const detail = [type, preview?.pages && preview.pages + (preview.pages === 1 ? ' page' : ' pages'),
    sizeLabel(info.size), preview?.excerpt].filter(Boolean).join(' · ');

  async function perform(action: 'preview' | 'save') {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const active = () => !controller.signal.aborted;
    setBusy(true);
    setError('');
    try {
      if (action === 'save' && info.size > MAX_ATTACHMENT_BYTES) {
        await chat.saveLargeFile!(message);
      } else {
        const data = await readPreviewFile(chat, message, active);
        if (!active()) return;
        if (action === 'save') await saveAttachment(info, data);
        else if (!await previewDocument(info, data) && active()) setError('Preview unavailable. Try saving a copy.');
      }
    } catch {
      if (active()) setError(action === 'save' ? 'Couldn’t save file.' : 'Preview unavailable. Try saving a copy.');
    } finally {
      if (active()) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <View style={{ width: card.width, maxWidth: '100%', flexShrink: 1 }}>
    {visible && chat.loadFilePreview && !preview && <VisiblePreview message={message} show={setPreview} />}
    <View>
      <MacPressable accessibilityRole="button" accessibilityLabel={'Preview ' + info.name + ', ' + detail}
        focusable disabled={busy} onPress={() => void perform('preview')}
        style={({ pressed }) => ({ cursor: 'pointer', opacity: pressed ? 0.7 : 1 })}>
        <View pointerEvents="none" style={{ gap: 8 }}>
          {kind === 'pdf' && !!url && <Image source={{ uri: url }} resizeMode="cover"
            style={{ width: '100%', height: card.heroHeight, borderRadius: 7 }} />}
          <View style={[s.row, { paddingRight: 34 }]}>
            {cover && url ? <Image source={{ uri: url }} resizeMode="cover"
              style={{ width: card.coverWidth, height: card.coverHeight, borderRadius: 4 }} /> :
              <View style={[s.center, { backgroundColor: c.primary, width: card.iconSize, height: card.iconSize, borderRadius: card.iconSize / 2 }]}>
                <Glyph name={kind === 'epub' ? 'book.fill' : kind === 'text' ? 'doc.text.fill' : 'doc.richtext.fill'}
                  size={17} color={c.onPrimary} />
              </View>}
            <View style={[s.fill, { gap: 2 }]}>
              <Text style={{ color, fontWeight: '600', fontSize: 13 }} numberOfLines={1} ellipsizeMode="middle">{info.name}</Text>
              <Text style={[s.tiny, { color, opacity: 0.8 }]} numberOfLines={progress?.includes('\n') ? 2 : 1}>
                {progress ?? (busy ? 'Loading…' : detail)}
              </Text>
            </View>
          </View>
        </View>
      </MacPressable>
      <MacPressable accessibilityRole="button" accessibilityLabel={'Save ' + info.name + ' as…'}
        focusable disabled={busy} onPress={() => void perform('save')}
        style={({ pressed }) => [s.center, { position: 'absolute', right: 0, bottom: cover && url ? 12 : 0,
          width: 34, height: 34, cursor: 'pointer', opacity: pressed ? 0.7 : 1 }]}>
        <Glyph name="arrow.down.circle" size={19} color={color} />
      </MacPressable>
    </View>
    {!!error && <Note error>{error}</Note>}
  </View>;
}

export function AttachmentRow({ message, loadAttachment, outgoing, visible = true, searchTerm }: {
  searchTerm?: string;
  message: Message; loadAttachment: ChatsProps['loadAttachment']; outgoing?: boolean; visible?: boolean;
}) {
  const { label, cancel } = useAttachmentProgress(message);
  const { saveLargeFile, account } = useChat();
  const inView = useContext(MediaInView);
  const peek = useVoicePeek(message, visible && inView);
  if (!message.attachment) return null;
  const identity = account.id + ':' + message.sender + ':' + message.recipient + ':' + message.id;
  const large = message.attachment.kind === 'file' && message.attachment.size > MAX_ATTACHMENT_BYTES;
  const available = message.status !== 'queued' && message.status !== 'failed';
  if (supportsFilePreview && message.attachment.kind === 'file' && canPreviewFile(message.attachment) &&
    available && (large ? saveLargeFile : loadAttachment)) {
    return <DocumentCard key={identity}
      message={message} info={message.attachment} visible={visible && inView} progress={label} outgoing={outgoing} />;
  }
  return <View style={[s.row, { maxWidth: '100%' }]}>
    {message.attachment.kind === 'voice' ?
      <VoiceMemo key={identity} identity={identity} durationMs={message.attachment.durationMs} outgoing={outgoing}
        voiceTranscript={message.voiceTranscript} searchTerm={searchTerm}
        progress={label} load={loadAttachment ? () => loadAttachment(message) : undefined}
        peek={peek} /> :
      <FileControl key={identity} info={message.attachment} progress={label} outgoing={outgoing}
        download={large && available && saveLargeFile ? () => saveLargeFile(message) : undefined}
        load={!large && loadAttachment ? () => loadAttachment(message) : undefined} />}
    {cancel}
  </View>;
}

export function DraftAttachment({ attachment, remove, ref }: {
  attachment: ChatAttachment; remove: () => void; ref: React.Ref<View>;
}) {
  const c = useColors();
  return <View style={[s.row, { paddingLeft: 12, paddingRight: 5, paddingTop: 8 }]}>
    <View ref={ref} collapsable={false} style={s.fill}>
      {attachment.kind === 'voice' ?
        <VoiceMemo durationMs={attachment.durationMs} load={async () => attachment.jpeg} identity={attachment.jpeg} preview /> :
        <AttachmentContents info={attachment} draft />}
    </View>
    <Button label="Remove attachment" onPress={remove} style={{ width: 30, paddingHorizontal: 0 }}>
      <Glyph name="xmark.circle.fill" color={c.muted} size={16} />
    </Button>
  </View>;
}
