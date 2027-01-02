import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Clipboard, I18nManager, Platform, Pressable, Share, Text, View } from 'react-native';

import type { colorsById } from '../appearance';
import type { BotBlock } from '../botBlock';
import { drawingFrame, rangeLabel, rangeValue, type PanelBlock, type RangeBlock, type IntentBlock, type ShareText } from '../botLayout';
import { useBotIntent } from '../useBotIntent';
import type { BotForm } from '../useBotBlocks';

type Colors = (typeof colorsById)[keyof typeof colorsById];

export function Panel({ block, c, children }: { block: PanelBlock; c: Colors; children: React.ReactNode }) {
  const [progress] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const motion = block.motion;
    if (!motion) return;
    let active = true;
    const stop = () => {
      active = false;
      progress.stopAnimation();
      progress.setValue(1);
    };
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', reduced => { if (reduced) stop(); });
    void AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (!active || reduced) return;
      progress.setValue(0);
      // The macOS native driver can leave this view at the initial zero opacity.
      Animated.timing(progress, { toValue: 1, duration: 180, useNativeDriver: String(Platform.OS) !== 'macos' }).start();
    }).catch(() => {});
    return () => { sub.remove(); stop(); };
  }, [block.motion, progress]);
  const horizontal = block.direction === 'row' || block.direction === 'wrap';
  return <Animated.View style={{
    flexDirection: horizontal ? 'row' : 'column', flexWrap: horizontal ? 'wrap' : 'nowrap',
    padding: block.padding ?? (block.tone && block.tone !== 'plain' ? 12 : 0),
    gap: block.gap ?? 10, borderRadius: block.radius ?? 12,
    backgroundColor: block.tone === 'accent' ? c.selection : block.tone === 'card' ? c.surface : undefined,
    opacity: progress, transform: block.motion === 'rise'
      ? [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] : undefined,
  }}>{children}</Animated.View>;
}

export function Drawing({ block, c }: { block: Extract<BotBlock, { type: 'drawing' }>; c: Colors }) {
  const [width, setWidth] = useState(0);
  const colors = { accent: c.primary, muted: c.muted, surface: c.surface, ink: c.text, danger: c.error, success: c.online };
  return <View accessible accessibilityRole="image" accessibilityLabel={block.label}
    onLayout={e => setWidth(e.nativeEvent.layout.width)}
    style={{ height: block.height, overflow: 'hidden', direction: 'ltr' }}>
    {width > 0 && block.shapes.map((shape, i) => {
      const { angle, ...frame } = drawingFrame(shape, width, block.height);
      if (!frame.width || !frame.height) return null;
      const oval = shape.kind === 'oval';
      // A circular layer scaled around its centre is an ellipse on every
      // native target, including views with a single corner radius.
      const size = Math.max(frame.width, frame.height);
      return <View key={i} pointerEvents="none" style={{
        position: 'absolute', backgroundColor: colors[shape.color],
        ...frame, transform: [{ rotate: angle + 'rad' }],
        ...(oval && { left: frame.left + (frame.width - size) / 2, top: frame.top + (frame.height - size) / 2,
          width: size, height: size, borderRadius: size / 2,
          transform: [{ scaleX: frame.width / size }, { scaleY: frame.height / size }] }),
      }} />;
    })}
  </View>;
}

function Control({ text, label, disabled, onPress, c }: {
  text: string; label?: string; disabled: boolean; onPress: () => void; c: Colors;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? text} disabled={disabled}
    accessibilityState={{ disabled }} focusable={!disabled} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, paddingHorizontal: 10, borderRadius: 12,
      maxWidth: '100%', alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.45 : 1,
      backgroundColor: pressed ? c.selection : c.panel, cursor: disabled ? 'auto' : 'pointer' })}>
    <Text style={{ color: c.primary, fontWeight: '600', fontSize: 16 }}>{text}</Text>
  </Pressable>;
}

export function Range({ block, form, c }: { block: RangeBlock; form: BotForm; c: Colors }) {
  const { min, max, step = 1, id, label } = block;
  const value = Number(form.values.get(id) ?? block.value);
  const width = useRef(0);
  const adjust = (delta: number) => form.set(id, String(Math.min(max, Math.max(min, value + delta))));
  const move = (x: number) => {
    if (form.blocked || width.current <= 20 || !Number.isFinite(x)) return;
    const progress = (x - 10) / (width.current - 20);
    form.set(id, String(rangeValue(block, I18nManager.isRTL ? 1 - progress : progress)));
  };
  const text = rangeLabel(block, value);
  const position = (value - min) / (max - min) * 100;
  const canDrag = useRef(false);
  return <View>
    <Text style={{ color: c.text }}>{label} · {text}</Text>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Control text="−" label={'Decrease ' + label} c={c} disabled={form.blocked || value <= min} onPress={() => adjust(-step)} />
      <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value, text }} accessibilityState={{ disabled: form.blocked }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e => {
          if (!form.blocked && e.nativeEvent.actionName === 'increment') adjust(step);
          if (!form.blocked && e.nativeEvent.actionName === 'decrement') adjust(-step);
        }}
        onLayout={e => { width.current = e.nativeEvent.layout.width; }}
        onStartShouldSetResponder={() => !form.blocked}
        onResponderGrant={() => { canDrag.current = false; }}
        onResponderMove={e => {
          const { locationX, locationY } = e.nativeEvent;
          if (!canDrag.current && (locationY < 0 || locationY > 44)) return;
          canDrag.current = true;
          move(locationX);
        }}
        onResponderTerminationRequest={() => true}
        onResponderRelease={e => move(e.nativeEvent.locationX)}
        style={{ flex: 1, height: 44, justifyContent: 'center', paddingHorizontal: 10 }}>
        <View pointerEvents="none" style={{ height: 6, backgroundColor: c.line, borderRadius: 3 }}>
          <View style={{ width: `${position}%`, height: 6, backgroundColor: c.primary, borderRadius: 3 }} />
          <View style={{ position: 'absolute', top: -7, start: `${position}%`, marginStart: -10,
            width: 20, height: 20, borderRadius: 10, backgroundColor: c.primary }} />
        </View>
      </View>
      <Control text="+" label={'Increase ' + label} c={c} disabled={form.blocked || value >= max} onPress={() => adjust(step)} />
    </View>
  </View>;
}

const share: ShareText = async message => Share.share({ message });
const copy: ShareText = async text => Clipboard.setString(text);
export const AppShare = React.createContext<ShareText>(share);

export function Intent({ block, disabled, c }: { block: IntentBlock; disabled: boolean; c: Colors }) {
  const integration = React.useContext(AppShare);
  const state = useBotIntent(block, disabled, integration, copy);
  return <View style={{ gap: 8 }}>
    {state.reviewing ? <>
      <Text accessibilityRole="header" style={{ color: c.text, fontWeight: '600' }}>{state.verb} this text?</Text>
      <Text selectable style={{ color: c.text }}>{block.text}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Control c={c} text="Cancel" disabled={false} onPress={state.cancel} />
        <Control c={c} text={state.verb} disabled={disabled} onPress={state.confirm} />
      </View>
    </> : <Control c={c} text={block.label} label={state.verb + ', ' + block.label}
      disabled={disabled || state.busy} onPress={state.review} />}
    {state.status && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{state.status}</Text>}
  </View>;
}
