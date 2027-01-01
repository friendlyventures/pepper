import { requireNativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ActionSheetIOS, ActivityIndicator, AppState, findNodeHandle, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';

import * as io from '../attachmentIO';
import { messageMatch } from '../links/MessageText';
import { MediaCopyActions } from '../MessagePhoto';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { useVoiceExcerpt, type VoiceText } from '../useVoiceExcerpt';
import { type VoicePeek, memoDuration, memoRates, memoTime, useVoiceMemo, useVoiceMeter } from '../voiceMemo';
import { CallAudio } from './CallAudio';
import { MediaButton } from './ShowInChat';
import { ReplyPan } from './SwipeReply';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';

const slots = Array.from({ length: 48 }, (_, i) => i);
function Wave({ bars, tint, progress = 1, live }: {
  bars: readonly number[]; tint: string; progress?: number; live?: boolean;
}) {
  return <View pointerEvents="none" style={styles.wave}>
    {slots.map(i => {
      const height = bars[live ? i + bars.length - slots.length : i];
      const opacity = height === undefined ? 0.42 : i < progress * slots.length ? 1 : 0.32;
      return <View key={i} style={styles.slot}>
        <View style={[styles.bar, { backgroundColor: tint, opacity, height: 3 + Math.round(27 * (height ?? 0)) }]} />
      </View>;
    })}
  </View>;
}

type Pan = ReturnType<typeof usePanGesture>;
type Memo = ReturnType<typeof useVoiceMemo>;

function Seek({ memo, duration, tint, disabled, drag, setDrag, timestamps }: {
  memo: Memo; duration: number; tint: string; disabled: boolean; drag?: number;
  setDrag: (value?: number) => void; timestamps?: Pan;
}) {
  const reply = useContext(ReplyPan);
  const width = useRef(0);
  const fraction = (x: number) => Math.min(1, Math.max(0, x / width.current));
  const preview = ({ x }: { x: number }) => { if (width.current) setDrag(fraction(x)); };
  const commit = ({ x }: { x: number }) => { if (width.current && !disabled) memo.seek(fraction(x)); };
  // Own horizontal motion only inside the track. Vertical scroll and the
  // parent menu's stationary long press should never start playback.
  const pan = usePanGesture({
    enabled: !disabled, runOnJS: true, block: timestamps && reply ? [timestamps, reply] : timestamps ?? reply,
    maxPointers: 1, activeOffsetX: [-5, 5], failOffsetY: [-7, 7], shouldCancelWhenOutside: false,
    onActivate: preview, onUpdate: preview,
    onDeactivate: event => { if (!event.canceled) commit(event); },
    onFinalize: () => setDrag(undefined),
  });
  const tap = useTapGesture({ enabled: !disabled, runOnJS: true, maxDuration: 250, maxDistance: 7, onActivate: commit });
  const gesture = useCompetingGestures(pan, tap);
  const current = drag === undefined ? memo.positionMs : drag * duration;
  return <GestureDetector gesture={gesture}>
    <View testID="voice-seek" style={styles.seek} accessible accessibilityRole="adjustable"
      accessibilityLabel="Voice message position" accessibilityState={{ disabled }}
      accessibilityValue={{ text: memoTime(current) + ' of ' + memoDuration(duration) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const step = Math.min(5000, duration / 10);
        if (disabled || duration <= 0) return;
        if (nativeEvent.actionName === 'increment') memo.seek(Math.min(1, (current + step) / duration));
        if (nativeEvent.actionName === 'decrement') memo.seek(Math.max(0, (current - step) / duration));
      }}
      onLayout={event => { width.current = event.nativeEvent.layout.width; }}>
      <Wave bars={memo.bars} tint={tint} progress={drag ?? (memo.state === 'idle' ? 1 : memo.progress)} />
    </View>
  </GestureDetector>;
}

function Speed({ memo, time, tint }: { memo: Memo; time: string; tint: string }) {
  const { base } = useStyles();
  const button = useRef<ComponentRef<typeof Pressable>>(null);
  function choose() {
    const tag = findNodeHandle(button.current);
    if (tag == null) return;
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        title: 'Playback speed', anchor: tag,
        options: [...memoRates.map(rate => rate + '×'), 'Cancel'], cancelButtonIndex: memoRates.length,
      }, index => { if (button.current && memoRates[index]) memo.setRate(memoRates[index]); });
    } else {
      const actions = requireNativeModule<{ showVoiceRates(tag: number, rate: number): Promise<number> }>('PepperActions');
      void actions.showVoiceRates(tag, memo.rate).then(rate => {
        if (button.current && rate) memo.setRate(rate);
      }).catch(() => {});
    }
  }
  return <Pressable testID="voice-rate" ref={button} collapsable={false} accessibilityRole="button"
    accessibilityLabel={'Playback speed, ' + memo.rate + '×'} onPress={choose}
    style={({ pressed }) => [styles.clock, pressed && base.pressed]}>
    <View style={[styles.pill, { backgroundColor: tint + '16' }]}>
      <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={[styles.speed, { color: tint }]}>{memo.rate}×</Text>
    </View>
    <Time time={time} tint={tint} />
  </Pressable>;
}

function Time({ time, tint }: { time: string; tint: string }) {
  return <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.25} style={[styles.time, { color: tint }]}>{time}</Text>;
}

function Face({ tint, ink, playing, loading }: { tint: string; ink: string; playing?: boolean; loading?: boolean }) {
  return <View pointerEvents="none" style={[styles.play, { backgroundColor: tint }]}>
    {loading ? <>
      <ActivityIndicator style={StyleSheet.absoluteFill} size="small" color={ink} />
      <SymbolView name="stop.fill" tintColor={ink} size={8} />
    </>
      : <SymbolView name={playing ? 'pause.fill' : 'play.fill'} tintColor={ink} size={15} />}
  </View>;
}

// The flying bubble has the same shape but never competes for playback.
export function VoiceLabel({ duration }: { duration: number }) {
  const { color } = useStyles();
  return <View style={[styles.row, styles.label]}>
    <View style={styles.button}><Face tint={color.onOutgoing} ink={color.outgoing} /></View>
    <Wave tint={color.onOutgoing} bars={[]} />
    <View style={styles.clock}><Time time={memoDuration(duration)} tint={color.outgoingNote} /></View>
  </View>;
}

function Transcript(props: VoiceText & { tint: string; detail: string }) {
  const { text, tint, detail, label } = props;
  const { expanded, toggle, excerpt, lines } = useVoiceExcerpt(props);
  const [long, setLong] = useState(false);
  return <View style={styles.transcript}>
    <Text style={[styles.heading, { color: detail }]}>{label}</Text>
    {/* UIKit returns the unabridged source string for its truncated last
        line. Measure one extra line without changing the bubble’s height. */}
    <View style={styles.measure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text key={lines} accessible={false} style={styles.copy} numberOfLines={lines + 1}
        onTextLayout={({ nativeEvent }) => setLong(nativeEvent.lines.length > lines)}>{text}</Text>
    </View>
    <Text testID="voice-transcript" selectable style={[styles.copy, { color: detail }]}
      numberOfLines={expanded ? undefined : lines}>
      {excerpt ? <>{excerpt.before}<Text style={messageMatch}>{excerpt.match}</Text>{excerpt.after}</> : text}
    </Text>
    {(long || excerpt?.clipped) && <Pressable testID="voice-expand" accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={expanded ? 'Show less transcript' : 'Show more transcript'}
      onPress={toggle} style={styles.more}>
      <Text style={[styles.copy, { color: tint, fontWeight: '600' }]}>{expanded ? 'Show Less' : 'Show More'}</Text>
    </Pressable>}
  </View>;
}

export function VoiceMessage({ durationMs, load, peek, outgoing, preview, progress, identity, onShowInChat, timestamps,
  voiceTranscript, searchTerm }: {
  voiceTranscript?: string; searchTerm?: string;
  durationMs: number; load?: () => Promise<string>; outgoing?: boolean; preview?: boolean; identity?: string;
  peek?: VoicePeek; progress?: string; onShowInChat?: () => void; timestamps?: Pan;
}) {
  const { base, color } = useStyles();
  const blocked = useContext(CallAudio);
  const mediaActions = useContext(MediaCopyActions);
  const [drag, setDrag] = useState<number>();
  const memo = useVoiceMemo({ io, durationMs, load, peek, blocked, preview, identity, voiceTranscript });
  const { stop, state } = memo;
  useLayoutEffect(() => onPrepareCallAudio(stop), [stop]);
  useFocusEffect(useCallback(() => {
    const release = () => { void stop().catch(() => {}); };
    const subscription = AppState.addEventListener('change', status => { if (status === 'background') release(); });
    return () => { subscription.remove(); release(); };
  }, [stop]));

  const active = state === 'playing' || state === 'paused';
  const disabled = !load || blocked || state === 'loading';
  const tint = outgoing ? color.onOutgoing : color.primary;
  const detail = outgoing ? color.outgoingNote : color.muted;
  const time = drag !== undefined ? memoDuration(durationMs * drag)
    : active ? memoTime(memo.positionMs) : memoDuration(durationMs);
  const action = state === 'playing' ? 'Pause' : state === 'paused' ? 'Resume' : state === 'loading' ? 'Cancel loading' : 'Play';
  return <View>
    <View style={[styles.row, blocked && base.pressed]}>
      <MediaButton testID="voice-play" accessibilityRole="button" {...mediaActions} onShowInChat={onShowInChat}
        accessibilityLabel={action + ' voice message, ' + memoDuration(durationMs)}
        disabled={!load || blocked} onPress={memo.toggle} style={({ pressed }) => [styles.button, pressed && base.pressed]}>
        <Face tint={tint} ink={outgoing ? color.outgoing : color.onPrimary} playing={state === 'playing'} loading={state === 'loading'} />
      </MediaButton>
      <Seek memo={memo} duration={durationMs} tint={tint} disabled={disabled} drag={drag} setDrag={setDrag} timestamps={timestamps} />
      {active ? <Speed memo={memo} time={time} tint={tint} /> : <View style={styles.clock}><Time time={time} tint={detail} /></View>}
      {!preview && (memo.canTranscribe || memo.transcribing) && !memo.transcript &&
        <Pressable testID="voice-transcribe" accessibilityRole="button" accessibilityLabel="Transcribe voice message on this device"
          disabled={disabled || memo.transcribing} onPress={memo.transcribe}
          style={({ pressed }) => [styles.button, pressed && base.pressed]}>
          {memo.transcribing ? <ActivityIndicator size="small" color={tint} />
            : <SymbolView name="text.bubble" size={19} tintColor={tint} />}
        </Pressable>}
    </View>
    {!!(progress || memo.error) && <Text accessibilityLiveRegion="polite" style={[styles.note, { color: detail }]}>{progress || memo.error}</Text>}
    {!!memo.transcript && <Transcript text={memo.transcript} label={memo.transcriptLabel}
      searchTerm={searchTerm} tint={tint} detail={detail} />}
  </View>;
}

function RunningTime({ started, tint }: { started: number; tint: string }) {
  // Mount a fresh clock on every resume. A pre-pause timestamp belongs to
  // the old start offset and would momentarily rewind the display.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return <Time time={memoTime(Math.min(120000, now - started))} tint={tint} />;
}

export function RecordingBar({ started, pausedAt, busy, toggle }: {
  started: number; pausedAt?: number; busy: boolean; toggle: () => void;
}) {
  const { base, color } = useStyles();
  const paused = pausedAt !== undefined;
  const bars = useVoiceMeter(io, true, paused || busy);
  return <View style={styles.recorder}>
    <View style={[styles.dot, { backgroundColor: paused ? color.muted : color.error }]} />
    <View accessibilityRole="timer">
      {paused ? <Time time={memoTime(Math.min(120000, pausedAt - started))} tint={color.text} />
        : <RunningTime started={started} tint={color.text} />}
    </View>
    <Wave bars={bars} tint={paused ? color.muted : color.error} live />
    <Pressable testID="voice-pause" accessibilityRole="button" disabled={busy}
      accessibilityLabel={paused ? 'Resume recording' : 'Pause recording'} onPress={toggle}
      style={({ pressed }) => [styles.button, pressed && base.pressed]}>
      <SymbolView name={paused ? 'mic' : 'pause.fill'} size={18} tintColor={color.primary} />
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  label: { width: 245, maxWidth: '100%' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 6, gap: 2 },
  button: { width: actionSize, height: actionSize, alignItems: 'center', justifyContent: 'center' },
  play: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  seek: { flex: 1, height: actionSize, justifyContent: 'center' },
  wave: { flex: 1, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  slot: { flex: 1, alignItems: 'center' },
  bar: { width: '65%', maxWidth: 3, borderRadius: 2 },
  clock: { width: 47, minHeight: actionSize, alignItems: 'center', justifyContent: 'center', gap: 2 },
  pill: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 11 },
  speed: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  time: { fontSize: 13, fontWeight: '500', fontVariant: ['tabular-nums'] },
  note: { paddingHorizontal: 12, paddingBottom: 9, fontSize: 13 },
  transcript: { paddingHorizontal: 12, paddingBottom: 10 },
  heading: { fontSize: 12, fontWeight: '600', marginBottom: 3 },
  measure: { height: 0, overflow: 'hidden' },
  copy: { fontSize: 15, lineHeight: 20 },
  more: { alignSelf: 'flex-start', paddingTop: 7, paddingBottom: 2 },
  recorder: { flexDirection: 'row', alignItems: 'center', paddingLeft: 13, gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
});

const useStyles = themedStyles(() => styles);
