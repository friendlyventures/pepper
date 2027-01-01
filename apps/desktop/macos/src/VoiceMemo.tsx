import React, { useContext, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, findNodeHandle, Text, View } from 'react-native';
import { messageMatch } from '../../../mobile/links/MessageText';
import { useVoiceExcerpt, type VoiceText } from '../../../mobile/useVoiceExcerpt';
import { type VoicePeek, memoDuration, memoRates, memoTime, useVoiceMemo } from '../../../mobile/voiceMemo';
import { CallAudio } from '../../shared/useCalls';
import * as io from './attachmentIO';
import { Glyph, MacPressable, Note, s, useColors } from './ui';

// Keep the bar spacing legible in a narrow message, draft or shared-file list.
// Until audio has actually been fetched, draw a quiet dotted track.
export function Waveform({ bars, progress = 1, color }: {
  bars: number[]; progress?: number; color: string;
}) {
  const [width, setWidth] = useState(0);
  const count = Math.max(1, Math.min(48, Math.floor(width / 2.8)));
  return <View pointerEvents="none" onLayout={event => setWidth(event.nativeEvent.layout.width)}
    style={[s.row, s.fill, { height: 30, gap: 0, justifyContent: 'space-between', overflow: 'hidden' }]}>
    {Array.from({ length: count }, (_, index) => {
      // Partition once, so a peak never bleeds into the adjacent quiet bar.
      const from = Math.round(index * bars.length / count);
      const to = Math.round((index + 1) * bars.length / count);
      const level = bars.length === count ? bars[index] : Math.max(0, ...bars.slice(from, to));
      return <View key={index} style={{ width: 2, borderRadius: 1, height: 2 + Math.round(level * 24),
        backgroundColor: color, opacity: index + 0.5 <= progress * count ? 1 : 0.32 }} />;
    })}
  </View>;
}

function Transcript(props: VoiceText & { color: string }) {
  const { text, color, label } = props;
  const c = useColors();
  const { expanded, toggle, excerpt, lines } = useVoiceExcerpt(props);
  const [truncated, setTruncated] = useState(false);
  const style = { color, fontSize: 13, lineHeight: 17 };
  return <View style={{ marginTop: 5 }}>
    <Text style={{ color, fontSize: 11, fontWeight: '600', marginBottom: 3 }}>{label}</Text>
    {/* Measure once per width, including when an expanded message is resized. */}
    <Text key={lines} pointerEvents="none" accessible={false} accessibilityElementsHidden
      onLayout={event => setTruncated(event.nativeEvent.layout.height > style.lineHeight * lines + 1)}
      style={[style, { position: 'absolute', left: 0, right: 0, opacity: 0 }]}>{text}</Text>
    <Text selectable numberOfLines={expanded ? undefined : lines} style={style}>
      {excerpt ? <>{excerpt.before}<Text style={messageMatch}>{excerpt.match}</Text>{excerpt.after}</> : text}
    </Text>
    {(truncated || excerpt?.clipped) && <MacPressable focusable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={expanded ? 'Show less transcript' : 'Show more transcript'}
      onPress={toggle} style={{ cursor: 'pointer', alignSelf: 'flex-start', paddingVertical: 3 }}>
      <Text style={{ color: c.primary, fontSize: 12, fontWeight: '600' }}>{expanded ? 'Show Less' : 'Show More'}</Text>
    </MacPressable>}
  </View>;
}

type Props = {
  voiceTranscript?: string; searchTerm?: string;
  durationMs: number; peek?: VoicePeek; load?: () => Promise<string>; outgoing?: boolean; preview?: boolean; progress?: string; identity?: string;
};

export function VoiceMemo({ durationMs, peek, load, outgoing, preview, progress, identity, voiceTranscript, searchTerm }: Props) {
  const c = useColors();
  const blocked = useContext(CallAudio);
  const memo = useVoiceMemo({ io, durationMs, peek, load, blocked, preview, identity, voiceTranscript });
  const disabled = blocked || !load;
  const loading = memo.state === 'loading';
  const playing = memo.state === 'playing';
  const started = playing || memo.state === 'paused';
  const [drag, setDrag] = useState<number>();
  const width = useRef(0);
  const fraction = (x: number) => Math.max(0, Math.min(1, x / Math.max(1, width.current)));
  const position = drag == null ? memo.positionMs : durationMs * drag;
  const time = memoTime(position);
  const total = memoDuration(durationMs);
  const speed = useRef<View>(null);
  const color = outgoing ? c.outgoingNote : c.muted;
  const rate = memo.rate + '×';

  function chooseSpeed() {
    ActionSheetIOS.showActionSheetWithOptions({
      options: memoRates.map(value => (value === memo.rate ? '✓ ' : '') + value + '×'),
      anchor: findNodeHandle(speed.current) ?? undefined,
    }, index => {
      if (speed.current && memoRates[index]) memo.setRate(memoRates[index]);
    });
  }

  function step(direction: number) {
    if (!disabled && !loading) memo.seek(Math.max(0, Math.min(1, (position + 5000 * direction) / durationMs)));
  }

  return <View style={{ width: 254, maxWidth: '100%', flexShrink: 1 }}>
    <View style={[s.row, { gap: 7, height: 34 }]}>
      <MacPressable accessibilityRole="button" focusable={!disabled} disabled={disabled}
        accessibilityLabel={(loading ? 'Cancel loading' : playing ? 'Pause' : started ? 'Resume' : 'Play') + ' voice message, ' + total}
        onPress={loading ? () => void memo.stop() : memo.toggle}
        style={({ pressed }) => [s.center, { backgroundColor: c.primary, width: 28, height: 28, borderRadius: 14,
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1, cursor: disabled ? 'auto' : 'pointer' }]}>
        {loading ? <ActivityIndicator pointerEvents="none" color={c.onPrimary} size="small" /> :
          <Glyph name={playing ? 'pause.fill' : 'play.fill'} color={c.onPrimary} size={13} />}
      </MacPressable>
      <View accessible focusable={!disabled && !loading} enableFocusRing mouseDownCanMoveWindow={false}
        accessibilityRole="adjustable" accessibilityLabel="Voice message position"
        accessibilityValue={{ min: 0, max: durationMs, now: Math.round(position), text: time + ' of ' + total }}
        accessibilityState={{ disabled: disabled || loading }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        keyDownEvents={['ArrowLeft', 'ArrowRight', 'Enter', ' '].map(key => ({ key }))}
        onKeyDown={event => {
          const e = event.nativeEvent;
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          if (e.key === 'Enter' || e.key === ' ') memo.toggle();
          else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') step(e.key === 'ArrowRight' ? 1 : -1);
          else return;
          event.stopPropagation();
        }}
        onLayout={event => { width.current = event.nativeEvent.layout.width; }}
        onStartShouldSetResponder={() => !disabled && !loading}
        onResponderGrant={event => setDrag(fraction(event.nativeEvent.locationX))}
        onResponderMove={event => setDrag(fraction(event.nativeEvent.locationX))}
        onResponderRelease={event => {
          setDrag(undefined);
          if (!disabled) memo.seek(fraction(event.nativeEvent.locationX));
        }}
        onResponderTerminate={() => setDrag(undefined)}
        style={[s.fill, s.row, { cursor: disabled || loading ? 'auto' : 'pointer', height: 34 }]}>
        <Waveform bars={memo.bars} color={c.primary} progress={drag ?? (started ? memo.progress : 1)} />
      </View>
      <View style={[s.center, { width: 42 }]}>
        {started && <MacPressable ref={speed} focusable accessibilityRole="button" accessibilityLabel={'Playback speed, ' + rate}
          onPress={chooseSpeed} style={[s.center, { backgroundColor: color + '1A', borderRadius: 10,
            height: 19, width: 42, cursor: 'pointer' }]}>
          <Text pointerEvents="none" style={{ color: outgoing ? c.onOutgoing : c.text, fontSize: 12, fontWeight: '600' }}>{rate}</Text>
        </MacPressable>}
        <Text style={{ color, fontSize: 12, lineHeight: 15, fontVariant: ['tabular-nums'] }}>
          {started || drag != null ? time : total}
        </Text>
      </View>
      {!preview && memo.canTranscribe && !memo.transcript && <MacPressable focusable={!disabled && !memo.transcribing}
        accessibilityRole="button" accessibilityLabel={memo.transcribing ? 'Transcribing' : 'Transcribe on this Mac'}
        onPress={memo.transcribe} disabled={disabled || memo.transcribing}
        style={[s.center, { width: 23, height: 30, cursor: 'pointer' }]}>
        {memo.transcribing ? <ActivityIndicator color={c.primary} size="small" /> :
          <Glyph name="text.bubble" color={c.primary} size={17} />}
      </MacPressable>}
    </View>
    {!!progress && <Note>{progress}</Note>}
    {!!memo.error && <Note error>{memo.error}</Note>}
    {!!memo.transcript && <Transcript text={memo.transcript} label={memo.transcriptLabel} searchTerm={searchTerm} color={color} />}
  </View>;
}
