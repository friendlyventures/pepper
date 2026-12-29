import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { showAlert } from '../showAlert';

import { pausePlayback, playVoice, previewDocument, resumePlayback, saveAttachment, savePreviewCopy,
  stopPlayback, supportsFilePreview } from '../attachmentIO';
import { canPreviewFile, fileKind, readPreviewFile, type FilePreview } from '../filePreview';
import { useFilePreview } from '../useFilePreview';
import { useAttachmentProgress } from '../TransferProgress';
import { MediaCopyActions } from '../MessagePhoto';
import { useChat } from '../chatContext';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { CallAudio } from './CallAudio';
import { MAX_ATTACHMENT_BYTES, attachmentLabel } from '../attachments';
import type { AttachmentInfo, ChatAttachment, ChatsProps, Message } from '../model';
import { SymbolView } from './symbols';
import { MediaButton } from './ShowInChat';
import { actionSize, themedStyles } from './theme';

export function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function detail(info: AttachmentInfo) {
  if (info.kind === 'voice') return clock(Math.ceil(info.durationMs / 1000));
  if (info.size < 1024) return info.size + ' B';
  if (info.size < 1024 * 1024) return Math.ceil(info.size / 1024) + ' KB';
  if (info.size >= 1024 ** 3) return (info.size / 1024 ** 3).toFixed(1) + ' GB';
  return (info.size / (1024 * 1024)).toFixed(1) + ' MB';
}

type LabelProps = {
  info: AttachmentInfo; outgoing?: boolean; playing?: boolean; loading?: boolean; save?: boolean;
  progress?: string; preview?: FilePreview; separateSave?: boolean;
};

const fileIcons = {
  pdf: 'doc.richtext', epub: 'book.closed', text: 'doc.text', archive: 'doc.zipper', office: 'doc', other: 'doc',
} as const;

function fileDetail(info: AttachmentInfo, preview?: FilePreview) {
  if (info.kind !== 'file') return detail(info);
  if (preview?.excerpt) return detail(info) + ' · ' + preview.excerpt;
  const format = fileKind(info.name) !== 'other' && info.name.split('.').pop()?.toUpperCase();
  const pages = preview?.pages;
  return [format, pages && (pages === 1 ? '1 page' : pages + ' pages'), detail(info)].filter(Boolean).join(' · ');
}

// Only the content changes as the preview arrives. The same space is reserved
// when measuring the composer, send animation and virtualized transcript.
export function AttachmentLabel({ info, outgoing, playing, loading, save, progress, preview, separateSave }: LabelProps) {
  const { s, color } = useStyles();
  const text = outgoing ? color.onOutgoing : color.text;
  const kind = info.kind === 'file' ? fileKind(info.name) : undefined;
  const tint = outgoing ? text : kind === 'archive' ? color.warning : color.primary;
  const icon = kind ? fileIcons[kind] : playing ? 'pause.fill' : 'play.fill';
  const hero = kind === 'pdf' && supportsFilePreview && canPreviewFile(info);
  const cover = kind === 'epub' || kind === 'office';
  const source = preview?.thumbnail && 'data:image/jpeg;base64,' + preview.thumbnail;
  const glyph = <SymbolView name={icon} size={hero ? 38 : cover ? 23 : 17} tintColor={tint} />;
  return <View style={[s.card, !!kind && s.document]}>
    {hero && <View style={[s.page, { backgroundColor: tint + '0D' }]}>
      {source ? <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" contentPosition="top"
        cachePolicy="memory" accessible={false} /> : glyph}
    </View>}
    <View style={[s.row, separateSave && s.withSave]}>
      {!hero && <View style={[cover ? s.cover : s.icon, { backgroundColor: tint + '1C' }]}>
        {loading ? <ActivityIndicator color={tint} /> : cover && source
          ? <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory" accessible={false} />
          : glyph}
      </View>}
      <View style={s.content}>
        <Text style={[s.label, { color: text }]} numberOfLines={1} ellipsizeMode="middle">{attachmentLabel(info)}</Text>
        <Text numberOfLines={progress?.includes('\n') ? 2 : 1} ellipsizeMode={progress ? 'head' : 'tail'}
          adjustsFontSizeToFit={!!progress} minimumFontScale={0.8} style={[s.detail, { color: outgoing ? text : color.muted }]}>
          {progress ?? fileDetail(info, preview)}
        </Text>
      </View>
      {hero && loading && <ActivityIndicator color={tint} />}
      {save && <SymbolView name="square.and.arrow.down" size={18} tintColor={tint} />}
    </View>
  </View>;
}

function VisibleFileLabel({ message, ...props }: LabelProps & { message: Message }) {
  const preview = useFilePreview(message);
  return <AttachmentLabel {...props} preview={preview} />;
}

function offerSave() {
  return new Promise<boolean>(resolve => {
    showAlert('Preview unavailable', 'Save a copy to open it in another app.', [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Save a copy', onPress: () => resolve(true) },
    ], { onDismiss: () => resolve(false) });
  });
}

// Reserve playback *before* fetching. A slow first download must not replace
// a newer selection or play over a recording that started while it loaded.
let selected: object | undefined;
export function clearPlayback() {
  selected = undefined;
  void stopPlayback().catch(() => {});
}

function AttachmentButton({ info, load, saveLarge, outgoing, progress, message, visible, onShowInChat }: {
  onShowInChat?: () => void;
  saveLarge?: () => Promise<void>;
  message?: Message; visible?: boolean;
  info: AttachmentInfo; load?: () => Promise<string>; outgoing?: boolean; progress?: string;
}) {
  const { base, color, s } = useStyles();
  const chat = useChat();
  const mediaActions = useContext(MediaCopyActions);
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const request = useRef<object | undefined>(undefined);
  const voice = info.kind === 'voice';
  const blocked = useContext(CallAudio) && voice;
  useLayoutEffect(() => {
    if (voice) return onPrepareCallAudio(() => {
      if (!selected || selected !== request.current) return;
      selected = undefined;
      request.current = undefined;
      setState('idle');
      return stopPlayback();
    });
  }, [voice]);
  useFocusEffect(useCallback(() => {
    function release() {
      if (!request.current) return;
      if (selected === request.current) clearPlayback();
      request.current = undefined;
      setState('idle');
    }
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'background') release();
    });
    return () => { subscription.remove(); release(); };
  }, []));

  const playing = state === 'playing';
  async function press(preview = false) {
    if (blocked || (!load && !saveLarge) || state === 'loading') return;
    if (playing || state === 'paused') {
      const token = request.current;
      if (!token || selected !== token) return;
      try {
        if (playing) await pausePlayback();
        else await resumePlayback();
        if (selected === token) setState(playing ? 'paused' : 'playing');
      } catch {
        if (selected === token) clearPlayback();
      }
      return;
    }
    if (request.current) return;
    const token = {};
    request.current = token;
    if (voice) {
      clearPlayback();
      selected = token;
    }
    setState('loading');
    function finish() {
      if (selected === token) selected = undefined;
      if (request.current !== token) return;
      request.current = undefined;
      setState('idle');
    }
    let previewing = preview;
    try {
      if (preview && message && info.kind === 'file') {
        const active = () => request.current === token;
        const data = await readPreviewFile(chat, message, active);
        if (!active()) return;
        const opened = await previewDocument(info.name, data).catch(() => false);
        if (opened || !active()) return finish();
        // A dismissed alert or a switch to another chat must not export a file.
        if (!await offerSave() || !active()) return finish();
        previewing = false;
        await savePreviewCopy(info, data, active);
        return finish();
      }
      if (saveLarge) {
        await saveLarge();
        return finish();
      }
      const data = await load!();
      if (request.current !== token || (voice && selected !== token)) return finish();
      if (voice) {
        await playVoice(data, finish);
        if (selected === token) setState('playing');
      } else {
        await saveAttachment(info, data);
        finish();
      }
    } catch (error) {
      if (request.current === token || (voice && !request.current && !selected)) {
        showAlert(voice ? 'Couldn’t play recording' : previewing ? 'Couldn’t preview file' : 'Couldn’t save file',
          error instanceof Error ? error.message : 'Try again.');
      }
      finish();
    }
  }
  const available = !!(load || saveLarge);
  const preview = !!message && available && supportsFilePreview && canPreviewFile(info);
  const loading = state === 'loading';
  const action = voice ? playing ? 'Pause' : state === 'paused' ? 'Resume' : 'Play' : preview ? 'Preview' : 'Save';
  const label = { info, outgoing, progress, playing, loading, separateSave: preview, save: !voice && available && !preview };
  return <>
    <MediaButton accessibilityRole="button" {...mediaActions} onShowInChat={onShowInChat}
      accessibilityLabel={action + ' ' + attachmentLabel(info) + ', ' + (progress ?? detail(info))}
      disabled={!available || loading || blocked} onPress={() => press(preview)} style={({ pressed }) => (pressed || blocked) && base.pressed}>
      {visible && message && preview
        ? <VisibleFileLabel {...label} message={message} /> : <AttachmentLabel {...label} />}
    </MediaButton>
    {preview && <Pressable accessibilityRole="button" accessibilityLabel={'Save ' + attachmentLabel(info)}
      disabled={loading} onPress={() => press()} style={({ pressed }) =>
        [s.save, info.kind === 'file' && fileKind(info.name) === 'pdf' && s.belowPage, (pressed || loading) && base.pressed]}>
      <SymbolView name="square.and.arrow.down" size={18} tintColor={outgoing ? color.onOutgoing : color.primary} />
    </Pressable>}
  </>;
}

export function AttachmentRow({ message, loadAttachment, outgoing, visible, onShowInChat }: {
  onShowInChat?: () => void;
  message: Message; loadAttachment: ChatsProps['loadAttachment']; outgoing?: boolean; visible: boolean;
}) {
  const { label, cancel } = useAttachmentProgress(message);
  const { saveLargeFile } = useChat();
  if (!message.attachment) return null;
  const large = message.attachment.kind === 'file' && message.attachment.size > MAX_ATTACHMENT_BYTES;
  const available = message.status !== 'queued' && message.status !== 'failed';
  return <View style={[styles.actions, message.attachment.kind === 'file' && styles.document]}>
    <View style={styles.main}>
      <AttachmentButton key={message.attachment.kind === 'file' ? message.id : undefined}
        message={message} visible={visible} info={message.attachment} onShowInChat={onShowInChat}
        progress={label ?? (large && !saveLargeFile ? 'Update required' : undefined)}
        outgoing={outgoing} saveLarge={large && available && saveLargeFile ? () => saveLargeFile(message) : undefined}
        load={!large && loadAttachment ? () => loadAttachment(message) : undefined} />
    </View>
    {cancel && <View style={styles.cancel}>{cancel}</View>}
  </View>;
}

// Keep cancel a sibling of play/save, with its own uninterrupted hit area.
const styles = StyleSheet.create({
  actions: { flexDirection: 'row', alignItems: 'center', width: 245, maxWidth: '100%' },
  document: { width: 268 },
  main: { flex: 1 },
  cancel: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
});

export function DraftAttachment({ attachment }: { attachment: ChatAttachment }) {
  return attachment.kind === 'voice'
    ? <AttachmentButton info={attachment} load={async () => attachment.jpeg} />
    : <AttachmentLabel info={attachment} />;
}

export function RecordingTime({ started }: { started: number }) {
  const { color, s } = useStyles();
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [started]);
  return <View accessibilityRole="timer" style={s.recording}>
    <SymbolView name="mic" size={18} tintColor={color.error} />
    <Text style={s.time}>{clock(Math.min(120, elapsed))} / 2:00</Text>
  </View>;
}

const pageHeight = 118;
const useStyles = themedStyles(({ color }) => StyleSheet.create({
  card: { width: 245, maxWidth: '100%' },
  document: styles.document,
  page: { height: pageHeight, overflow: 'hidden', borderTopLeftRadius: 16, borderTopRightRadius: 16,
    alignItems: 'center', justifyContent: 'center' },
  cover: { width: 44, height: 58, overflow: 'hidden', borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  withSave: { paddingRight: actionSize },
  save: { position: 'absolute', bottom: 0, right: 0, width: actionSize, top: 0, justifyContent: 'center', alignItems: 'center' },
  belowPage: { top: pageHeight },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, minHeight: 56,
    paddingVertical: 8, gap: 9 },
  icon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  content: { flex: 1 },
  label: { fontSize: 15, fontWeight: '600' },
  detail: { fontSize: 13, fontVariant: ['tabular-nums'], opacity: 0.86 },
  recording: { height: 39, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 8 },
  time: { fontSize: 15, fontWeight: '500', fontVariant: ['tabular-nums'], color: color.text },
}));
