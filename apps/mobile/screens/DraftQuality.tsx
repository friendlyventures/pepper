import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { colorsById } from '../appearance';
import {
  applyMediaQuality, mediaQualityScope, mediaBatchSize,
  mediaQualityDetail, mediaQualityLabel, mediaResolutionLabel, supportsMediaQuality, type MediaQualityItem,
} from '../mediaQuality';
import { qualityItems, type PreparedPick, type QualityChoice } from '../pickerSelection';
import { showAlert } from '../showAlert';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { ControlSurface, IconButton, noScrollIndicators } from './ui';

function titleFor(items: MediaQualityItem[]) {
  if (items.length !== 1) return 'Media quality';
  return items[0].kind === 'video' ? 'Video quality' : 'Photo quality';
}

export function qualityStatus(pick: PreparedPick) {
  if (!pick.source || !pick.quality || pick.image.kind === 'gif') return;
  const unavailable = !pick.asFile && !supportsMediaQuality(pick.source, pick.quality);
  const description = pick.asFile ? 'Original file' : unavailable ? 'Choose quality' : mediaQualityLabel(pick.quality) + ' quality';
  return { description, unavailable };
}

export function QualityButton({ description, open }: { description: string; open: () => void }) {
  return <IconButton name="slider.horizontal.3" testID="preview-quality" onPress={open}
    label={`Change quality, ${description}`} compact />;
}

export type ChangeQuality = (ids: string[], choice: QualityChoice) => void;

export function QualitySheet({ photos, current, close, changeQuality, canSendOriginal }: {
  photos: PreparedPick[]; current: PreparedPick; close: () => void; changeQuality: ChangeQuality; canSendOriginal: boolean;
}) {
  const { paddingLeft, paddingRight, paddingTop, bottom } = useScreen();
  const { s, base, color } = useStyles();
  const reduced = useReducedMotion();
  const drag = useSharedValue(0);
  const position = useAnimatedStyle(() => ({ transform: [{ translateY: drag.get() }] }));
  // Only the header owns the dismissal gesture. The list remains scrollable
  // when large type or the landscape safe area leaves little vertical room.
  const dismiss = usePanGesture({
    maxPointers: 1, minDistance: 10,
    onUpdate: event => {
      'worklet';
      if (!reduced) drag.set(Math.max(0, event.translationY));
    },
    onDeactivate: event => {
      'worklet';
      if (!event.canceled && (event.translationY > 76 || (event.translationY > 16 && event.velocityY > 800))) {
        scheduleOnRN(close);
      } else drag.set(withTiming(0, { duration: 160 }));
    },
  });
  const [all, setAll] = useState(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [choice, choose] = useState<QualityChoice | undefined>(current.asFile ? 'original' : current.quality);
  const eligible = qualityItems(photos.filter(photo => !photo.asFile || photo === current));
  const scope = mediaQualityScope(eligible, current.id, all, choice === 'original' ? undefined : choice);
  const { items, choices: options } = scope;
  const single = items.length === 1;
  const hasPhoto = items.some(item => item.kind !== 'video');
  const hasVideo = items.some(item => item.kind === 'video');
  const allowOriginal = canSendOriginal && photos.length === 1 && items[0]?.originalAvailable;
  const canApply = choice === 'original' ? !!allowOriginal : scope.canConfirm;
  const confirm = () => {
    if (!choice || !canApply) return;
    if (choice !== 'original') {
      changeQuality(items.map(item => item.id), choice);
      close();
      return;
    }
    showAlert('Send original as a file?', 'The file may include your location, camera details, embedded motion and sound.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Use original', onPress: () => {
        // A native alert can outlive the preview that requested it.
        if (!active.current) return;
        changeQuality([current.id], 'original');
        close();
      } },
    ]);
  };
  return <View style={[s.overlay, { paddingLeft: paddingLeft + 10, paddingRight: paddingRight + 10,
    paddingTop: paddingTop + 8, paddingBottom: Platform.OS === 'android' ? bottom + 10 : Math.max(10, bottom) }]}
    accessibilityViewIsModal onAccessibilityEscape={close}>
    <Animated.View entering={reduced ? undefined : FadeIn.duration(145)} style={s.scrim}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
    </Animated.View>
    <Animated.View style={[s.sheet, position]} entering={reduced ? undefined : FadeIn.duration(145)}>
      <ControlSurface radius={28} fallback={color.panel} tint={color.panel + 'D9'} />
      <GestureDetector gesture={dismiss}>
        <View style={s.header}>
          <IconButton name="xmark" label="Cancel" testID="quality-cancel" onPress={close} compact />
          <Text style={s.title} accessibilityRole="header" numberOfLines={1}>{titleFor(items)}</Text>
          <IconButton name="checkmark" label="Apply quality" testID="quality-apply" filled compact onPress={confirm}
            disabled={!canApply} />
        </View>
      </GestureDetector>
      <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" style={s.body}>
        {!canApply && <Text style={[base.note, s.warning]} accessibilityLiveRegion="polite">
          {options.length ? 'Choose an available quality.' : 'No quality options available for this item.'}
        </Text>}
        <View style={s.card}>
          {options.map(quality => {
            const selected = choice === quality;
            const detail = single ? mediaResolutionLabel(items[0], quality) : [
              hasPhoto && mediaQualityDetail('photo', quality), hasVideo && mediaQualityDetail('video', quality),
            ].filter(Boolean).join(' · ');
            const bytes = mediaBatchSize(applyMediaQuality(items, quality));
            return <Pressable key={quality} accessibilityRole="radio" accessibilityState={{ checked: selected }}
              testID={'quality-' + quality} onPress={() => choose(quality)}
              style={({ pressed }) => [s.option, selected && s.active, pressed && base.pressed]}>
              <View style={[s.radio, selected && s.selected]}>
                {selected && <SymbolView name="checkmark" size={13} weight="bold" tintColor={color.onPrimary} />}
              </View>
              <View style={s.labels}>
                <Text style={[s.label, selected && s.highlight]}>{mediaQualityLabel(quality)}</Text>
                {!!detail && <Text style={base.note}>{detail}</Text>}
              </View>
              {!!bytes && <Text style={[s.bytes, selected && s.highlight]}>{bytes}</Text>}
            </Pressable>;
          })}
        </View>
        {scope.canApplyAll && <Pressable testID="quality-all" accessibilityRole="checkbox"
          accessibilityState={{ checked: scope.all }} onPress={() => setAll(!scope.all)}
          style={({ pressed }) => [s.scope, pressed && base.pressed]}>
          <View style={[s.radio, s.checkbox, scope.all && s.selected]}>
            {scope.all && <SymbolView name="checkmark" size={13} weight="bold" tintColor={color.onPrimary} />}
          </View>
          <Text style={[s.labels, s.scopeLabel]}>Apply to all {scope.count}</Text>
        </Pressable>}
        {allowOriginal && <Pressable testID="quality-original" accessibilityRole="radio"
          accessibilityState={{ checked: choice === 'original' }} onPress={() => choose('original')}
          style={({ pressed }) => [s.original, choice === 'original' && s.active, pressed && base.pressed]}>
          <SymbolView name={choice === 'original' ? 'checkmark' : 'doc'} size={20} tintColor={color.primary} />
          <Text style={[s.labels, s.label, s.highlight]}>Send original as file</Text>
        </Pressable>}
      </ScrollView>
    </Animated.View>
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  scope: { flexDirection: 'row', gap: 12, minHeight: 48, alignItems: 'center', paddingHorizontal: 14, paddingTop: 6 },
  checkbox: { borderRadius: 6 },
  scopeLabel: { fontSize: 15, color: color.text },
  warning: { paddingHorizontal: 14, marginBottom: 8 },
  bytes: { color: color.muted, fontSize: 13, fontVariant: ['tabular-nums'], flexShrink: 1 },
  overlay: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end', alignItems: 'center' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colorsById.mocha.panel + '66' },
  sheet: { width: '100%', maxWidth: 500, maxHeight: '100%', padding: 12, paddingTop: 8, borderRadius: 28,
    backgroundColor: Platform.OS === 'ios' ? 'transparent' : color.panel },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 4 },
  title: { color: color.text, fontSize: 17, textAlign: 'center', fontWeight: '600', flex: 1 },
  body: { flexGrow: 0, flexShrink: 1 },
  card: { backgroundColor: color.background, borderRadius: 18, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 14, paddingVertical: 10 },
  radio: { width: 21, height: 21, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, borderColor: color.muted,
    justifyContent: 'center', alignItems: 'center' },
  selected: { backgroundColor: color.primary, borderColor: color.primary },
  labels: { flex: 1, gap: 2 },
  label: { color: color.text, fontSize: 16, fontWeight: '600' },
  active: { backgroundColor: color.selection },
  highlight: { color: color.primary },
  original: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 14,
    backgroundColor: color.background, borderRadius: 18, marginTop: 10 },
}));
