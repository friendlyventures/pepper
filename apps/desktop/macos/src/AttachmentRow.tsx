import { sizeLabel } from '../../shared/fileSize';
import { documentCard as card } from '../../shared/documentCard';
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DeviceEventEmitter, Image, Text, View } from 'react-native';
import { useAttachmentProgress } from '../../../mobile/TransferProgress';
import { useChat } from '../../../mobile/chatContext';
import { CallAudio } from '../../shared/useCalls';
import { MAX_ATTACHMENT_BYTES, attachmentLabel, isAudioFile } from '../../../mobile/attachments';
import type { AttachmentInfo, ChatAttachment, ChatsProps, Message } from '../../../mobile/model';
import { canPreviewFile, fileKind, readPreviewFile, type FilePreview } from '../../../mobile/filePreview';
import { useFilePreview } from '../../../mobile/useFilePreview';
import { playVoice, previewDocument, saveAttachment, stopPlayback, supportsFilePreview } from './attachmentIO';
import { MediaInView } from './Clips';
import { Button, Glyph, MacPressable, Note, s, useColors } from './ui';

export function voiceTime(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

// Claim playback before fetching, so a slow download cannot interrupt a
// newer play request or start playing after the user left the conversation.
let stopCurrent: (() => void) | undefined;
export function stopVoicePreview() {
  stopCurrent?.();
}

export function AttachmentContents({ info, outgoing, playing, busy, draft, progress }: {
  info: AttachmentInfo; outgoing?: boolean; playing?: boolean; busy?: boolean; draft?: boolean; progress?: string;
}) {
  const c = useColors();
  const voice = info.kind === 'voice';
  const color = outgoing ? c.onOutgoing : c.text;
  const detail = voice ? voiceTime(Math.ceil(info.durationMs / 1000))
    : (draft && info.size > MAX_ATTACHMENT_BYTES ? 'Original file · ' : '') + sizeLabel(info.size);
  return <View pointerEvents="none" style={[s.row, { maxWidth: '100%' }]}>
    <View style={[s.center, { width: 32, height: 32, borderRadius: 16, backgroundColor: c.primary }]}>
      <Glyph name={voice ? playing ? 'stop.fill' : 'play.fill' : isAudioFile(info.name) ? 'music.note' :
        fileKind(info.name) === 'archive' ? 'doc.zipper' : 'doc.fill'}
        color={c.onPrimary} size={15} />
    </View>
    <View style={{ gap: 2, flexShrink: 1 }}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ color, fontWeight: '600', fontSize: 13 }}>
        {attachmentLabel(info)}
      </Text>
      <Text numberOfLines={progress?.includes('\n') ? 2 : 1} ellipsizeMode="head"
        adjustsFontSizeToFit={!!progress} minimumFontScale={0.8} style={[s.tiny, { color, opacity: 0.8, fontVariant: ['tabular-nums'] }]}>
        {progress ?? (busy ? 'Loading…' : playing ? 'Playing · ' + detail : detail)}
      </Text>
    </View>
    {!voice && !draft && <Glyph name="arrow.down.circle" size={17} color={color} />}
  </View>;
}

function AttachmentControl({ info, load, outgoing, draft, progress, download }: {
  info: AttachmentInfo; load?: () => Promise<string>; download?: () => Promise<void>; outgoing?: boolean; draft?: boolean; progress?: string;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState('');
  const operation = useRef<(() => void) | undefined>(undefined);
  const voice = info.kind === 'voice';
  useLayoutEffect(() => {
    const listener = voice && DeviceEventEmitter.addListener('PepperWindowKey', (focused: boolean) => {
      if (!focused) operation.current?.();
    });
    return () => {
      if (listener) listener.remove();
      operation.current?.();
    };
  }, [voice]);

  async function activate() {
    if ((!load && !download) || operation.current) return;
    if (voice) stopVoicePreview();
    const finish = () => {
      if (operation.current !== cancel) return;
      if (stopCurrent === cancel) stopCurrent = undefined;
      operation.current = undefined;
      setState('idle');
    };
    const cancel = () => {
      if (stopCurrent === cancel) void stopPlayback().catch(() => {});
      finish();
    };
    operation.current = cancel;
    if (voice) stopCurrent = cancel;
    setError('');
    setState('loading');
    try {
      if (download) {
        await download();
        finish();
        return;
      }
      if (!load) return finish();
      const bytes = await load();
      if (operation.current !== cancel) return;
      if (voice) {
        await playVoice(bytes, finish);
        if (operation.current === cancel) setState('playing');
      } else {
        await saveAttachment(info, bytes);
        finish();
      }
    } catch (cause) {
      if (operation.current !== cancel) return;
      finish();
      setError(cause instanceof Error ? cause.message : voice ? 'Couldn’t play recording.' : 'Couldn’t save file.');
    }
  }
  const stopping = voice && state !== 'idle';
  const callAudio = useContext(CallAudio);
  const disabled = (!load && !download) || (voice ? callAudio : state === 'loading');
  return <View style={{ maxWidth: '100%', flexShrink: 1 }}>
    <MacPressable accessibilityRole="button" focusable={!disabled} disabled={disabled}
      accessibilityLabel={(voice ? stopping ? 'Stop ' : 'Play ' : 'Save ') + attachmentLabel(info) + (progress ? ', ' + progress : '')}
      onPress={() => stopping ? operation.current?.() : void activate()}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, cursor: disabled ? 'auto' : 'pointer' })}>
      <AttachmentContents info={info} playing={state === 'playing'} busy={state === 'loading'}
        outgoing={outgoing} draft={draft} progress={progress} />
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

export function AttachmentRow({ message, loadAttachment, outgoing, visible = true }: {
  message: Message; loadAttachment: ChatsProps['loadAttachment']; outgoing?: boolean; visible?: boolean;
}) {
  const { label, cancel } = useAttachmentProgress(message);
  const { saveLargeFile, account } = useChat();
  const inView = useContext(MediaInView);
  if (!message.attachment) return null;
  const large = message.attachment.kind === 'file' && message.attachment.size > MAX_ATTACHMENT_BYTES;
  const available = message.status !== 'queued' && message.status !== 'failed';
  if (supportsFilePreview && message.attachment.kind === 'file' && canPreviewFile(message.attachment) &&
    available && (large ? saveLargeFile : loadAttachment)) {
    return <DocumentCard key={account.id + ':' + message.sender + ':' + message.recipient + ':' + message.id}
      message={message} info={message.attachment} visible={visible && inView} progress={label} outgoing={outgoing} />;
  }
  return <View style={[s.row, { maxWidth: '100%' }]}>
    <AttachmentControl key={message.sender + ':' + message.id} info={message.attachment} progress={label} outgoing={outgoing}
      download={large && available && saveLargeFile ? () => saveLargeFile(message) : undefined}
      load={!large && loadAttachment ? () => loadAttachment(message) : undefined} />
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
        <AttachmentControl info={attachment} load={async () => attachment.jpeg} draft /> :
        <AttachmentContents info={attachment} draft />}
    </View>
    <Button label="Remove attachment" onPress={remove} style={{ width: 30, paddingHorizontal: 0 }}>
      <Glyph name="xmark.circle.fill" color={c.muted} size={16} />
    </Button>
  </View>;
}
