import { Image } from 'expo-image';
import { useNavigation } from 'expo-router';
import { type Ref, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, ZoomIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { canForward } from '../forwarding';
import { galleryKey } from '../mediaGallery';
import { type MediaCorners, usePhotoSource } from '../MessagePhoto';
import { type Message, type Person } from '../model';
import { showAlert } from '../showAlert';
import type { MessageSelection } from '../useMessageSelection';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, mediaControl, themedStyles } from './theme';
import { ButtonFace, ControlSurface, IconButton, useLiquidGlass } from './ui';

const check = ZoomIn.duration(135);
const checkInset = 32;

// One UI-thread clock for the transcript, including cells recycled mid-slide.
// Retain only the check state for the way out. Interaction always follows the
// live selection, so cancelling immediately restores the normal row actions.
export function useSelectionMotion(selection?: MessageSelection) {
  const active = !!selection;
  const reduced = useReducedMotion();
  const progress = useSharedValue(active ? 1 : 0);
  const [marks, setMarks] = useState(() => selection?.has);
  if (selection && selection.has !== marks) setMarks(() => selection.has);

  useLayoutEffect(() => {
    let current = true;
    const clear = () => { if (current) setMarks(undefined); };
    if (reduced) {
      progress.set(active ? 1 : 0);
      if (!active) clear();
    } else {
      progress.set(withTiming(active ? 1 : 0, {
        duration: active ? 220 : 180, easing: Easing.out(Easing.cubic),
      }, done => {
        if (done && !active) scheduleOnRN(clear);
      }));
    }
    return () => { current = false; };
  }, [active, progress, reduced]);

  const incoming = useAnimatedStyle(() => ({ transform: [{ translateX: checkInset * progress.value }] }));
  const circle = useAnimatedStyle(() => ({ transform: [{ translateX: checkInset * (progress.value - 1) }] }));
  const fade = useAnimatedStyle(() => ({ opacity: progress.value }));
  const restore = useAnimatedStyle(() => ({ opacity: 1 - progress.value }));
  return useMemo(() => ({ progress, incoming, circle, fade, restore, marks }), [progress, incoming, circle, fade, restore, marks]);
}

export type SelectionMotion = ReturnType<typeof useSelectionMotion>;

function Circle({ checked, photo }: { checked: boolean; photo?: boolean }) {
  const { color, s } = useStyles();
  const reduced = useReducedMotion();
  return <View pointerEvents="none" style={[s.circle, photo && s.photoCircle, checked && s.checked]}>
    {checked && <Animated.View entering={reduced ? undefined : check}>
      <SymbolView name="checkmark" tintColor={color.onPrimary} weight="bold" size={14} />
    </Animated.View>}
  </View>;
}

// A full-row target beneath the album. Each thumbnail gets its own target
// above it. The left checkmark always operates on the whole eligible batch.
export function RowCheck({ selection, motion, row, album, label }: {
  selection?: MessageSelection; motion: SelectionMotion; row: Message; album?: readonly Message[]; label: string;
}) {
  const { base, s } = useStyles();
  if (album?.some(photo => photo.notificationPreview)) return null;
  const eligible = album?.filter(canForward);
  if (!motion.marks || (eligible ? !eligible.length : !canForward(row))) return null;
  const checked = eligible ? eligible.every(motion.marks) : motion.marks(row);
  const disabled = !selection || selection.busy;
  return <Animated.View style={[s.hit, motion.fade]} pointerEvents={selection ? 'auto' : 'none'}
    accessibilityElementsHidden={!selection} importantForAccessibility={selection ? 'auto' : 'no-hide-descendants'}>
    <Pressable testID="select-row" accessibilityRole="checkbox"
      accessibilityLabel={eligible ? `All ${eligible.length} photos` : label}
      accessibilityState={{ checked, disabled }} disabled={disabled}
      onPress={() => eligible ? selection?.toggleAlbum(eligible) : selection?.toggle(row)}
      style={({ pressed }) => [s.target, pressed && base.pressed]}>
      <Animated.View style={motion.circle}>
        <Circle checked={checked} />
      </Animated.View>
    </Pressable>
  </Animated.View>;
}

function Tile({ item, index, count, selection, checked }: {
  item: Message; index: number; count: number; selection?: MessageSelection; checked: boolean;
}) {
  const { s, color } = useStyles();
  const { source, failed } = usePhotoSource(item);
  const disabled = !selection || selection.busy || !canForward(item);
  return <Pressable testID={`select-photo-${index + 1}`} accessibilityRole="checkbox"
    accessibilityLabel={[`Photo ${index + 1} of ${count}`, item.body].filter(Boolean).join(', ')}
    accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => selection?.toggle(item)}
    style={({ pressed }) => [s.tile, !source && { backgroundColor: color.panel }, pressed && { opacity: 0.8 }]}>
    {source ? <Image source={source} contentFit="cover" cachePolicy="memory" style={StyleSheet.absoluteFill}
      accessible={false} onError={failed} /> : source === null
      ? <SymbolView name="photo.on.rectangle" tintColor={color.muted} size={22} />
      : <ActivityIndicator color={color.muted} />}
    {checked && <View pointerEvents="none" style={s.shade} />}
    {canForward(item) && <Circle photo checked={checked} />}
  </Pressable>;
}

// Keep the carousel's measured footprint so expanding albums above or below
// the selection doesn't change the scroll anchor. Always use album slot order.
export function SelectionGrid({ photos, size, corners, selection, motion }: {
  photos: readonly Message[]; size: { width: number; height: number }; corners: MediaCorners; selection?: MessageSelection; motion: SelectionMotion;
}) {
  const { s } = useStyles();
  const { progress } = motion;
  const hero = photos.length === 3 || (photos.length === 4 && size.height >= 144 && size.height >= size.width);
  const columns = hero || photos.length === 2;
  const first = useAnimatedStyle(() => ({ transform: columns
    ? [{ translateX: 12 * (1 - progress.value) }] : [{ translateY: 12 * (1 - progress.value) }] }));
  const second = useAnimatedStyle(() => ({ transform: columns
    ? [{ translateX: -12 * (1 - progress.value) }] : [{ translateY: -12 * (1 - progress.value) }] }));
  const tiles = photos.map((item, index) => <Tile key={galleryKey(item)} item={item} index={index}
    count={photos.length} selection={selection} checked={!!motion.marks?.(item)} />);
  const split = columns ? 1 : Math.floor(photos.length / 2);
  return <Animated.View pointerEvents={selection ? 'auto' : 'none'} accessibilityElementsHidden={!selection}
    importantForAccessibility={selection ? 'auto' : 'no-hide-descendants'}
    style={[StyleSheet.absoluteFill, size, motion.fade, s.grid, columns && s.horizontal, {
    borderTopLeftRadius: corners.top, borderTopRightRadius: corners.top,
    borderBottomLeftRadius: corners.left, borderBottomRightRadius: corners.right,
  }]}>
    <Animated.View style={[s.strip, first, !columns && s.horizontal, hero && { flex: 1.5 }]}>{tiles.slice(0, split)}</Animated.View>
    <Animated.View style={[s.strip, second, !columns && s.horizontal]}>{tiles.slice(split)}</Animated.View>
  </Animated.View>;
}

export function SelectionHeader({ selection, vertical, ref, cancel, sharing }: {
  selection: MessageSelection; vertical: boolean; ref: Ref<React.ComponentRef<typeof View>>; cancel: () => void; sharing: boolean;
}) {
  const { s, base, color } = useStyles();
  const glass = useLiquidGlass();
  const count = selection.messages.length;
  const { chatBar } = useScreen();
  const locked = selection.busy && !sharing;
  return <View ref={ref} collapsable={false} pointerEvents="box-none" style={[s.header, { top: vertical ? 24 : 8 }, chatBar]}>
    <View style={[s.pill, s.counter]}>
      <ControlSurface radius={actionSize / 2} fallback={color.surface} />
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" numberOfLines={1}
        adjustsFontSizeToFit maxFontSizeMultiplier={1.4} style={s.title}>
        {count ? `${count} Selected` : 'Select Messages'}
      </Text>
    </View>
    <Pressable testID="cancel-selection" accessibilityRole="button" accessibilityLabel={sharing ? 'Cancel sharing' : 'Cancel selection'}
      disabled={locked} onPress={cancel} style={({ pressed }) => (locked || (!glass && pressed)) && base.pressed}>
      <ButtonFace style={s.pill} radius={actionSize / 2} fallback={color.surface} disabled={locked}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={s.cancel}>Cancel</Text>
      </ButtonFace>
    </Pressable>
  </View>;
}

export function SelectionDock({ selection, contact, forward, share, sharing }: {
  selection: MessageSelection; contact?: Person; forward: () => void; share: () => void; sharing: boolean;
}) {
  const { color, s } = useStyles();
  const live = useRef<MessageSelection | undefined>(undefined);
  const navigation = useNavigation();
  useLayoutEffect(() => {
    live.current = selection;
    return () => { live.current = undefined; };
  }, [selection]);
  const { messages, busy, deleteChoices } = selection;
  function confirm() {
    const explanation = contact?.saved ? 'This removes the selection from all your devices.'
      : contact?.group ? deleteChoices[0]?.scope === 'everyone'
        ? 'Everyone in the group will lose these messages.' : 'Other members keep their copies.'
      : 'You can’t undo this.';
    showAlert(messages.length === 1 ? 'Delete message?' : `Delete ${messages.length} messages?`, explanation, [
      { text: 'Cancel', style: 'cancel' },
      ...deleteChoices.map(({ label, scope }) => ({ text: label, style: 'destructive' as const, onPress() {
        // The native prompt can outlive the screen, permission or selection.
        const current = live.current;
        if (!navigation.isFocused() || !current || current.busy || !current.canDelete) return;
        if (current.messages !== messages || !current.deleteChoices.some(c => c.scope === scope)) {
          showAlert('Selection changed', 'Check your selection and try again.');
          return;
        }
        void current.remove(scope);
      } })),
    ]);
  }
  return <View>
    {selection.error && <Text style={s.error} accessibilityRole="alert">{selection.error}</Text>}
    <View style={s.toolbar}>
      <IconButton name="trash" testID="delete-selection" label="Delete selected messages" onPress={confirm}
        disabled={busy || !selection.canDelete} />
      {busy ? <View style={s.progress}>
        <ControlSurface radius={actionSize / 2} fallback={color.surface} />
        <ActivityIndicator color={color.primary} accessibilityLabel={sharing ? 'Preparing to share' : 'Deleting messages'} />
      </View>
        : <IconButton name="square.and.arrow.up" testID="share-selection" label="Share selected messages" onPress={share}
          disabled={!messages.length} />}
      <IconButton name="arrowshape.turn.up.right.fill" testID="forward-selection" label="Forward selected messages"
        disabled={busy || !selection.canForward} onPress={forward} />
    </View>
  </View>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  circle: { ...base.center, width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: color.muted },
  photoCircle: { position: 'absolute', top: 5, right: 5, width: 22, height: 22, borderRadius: 11, borderColor: mediaControl.ink, backgroundColor: mediaControl.fill },
  checked: { borderColor: color.onPrimary, backgroundColor: color.primary },
  hit: { ...StyleSheet.absoluteFill, left: -14, right: -14, top: -2, bottom: -2 },
  target: { flex: 1, paddingLeft: 8, justifyContent: 'center' },
  grid: { overflow: 'hidden', gap: 2, backgroundColor: color.background },
  strip: { flex: 1, gap: 2 },
  horizontal: { flexDirection: 'row' },
  tile: { ...base.center, flex: 1, overflow: 'hidden' },
  shade: { ...StyleSheet.absoluteFill, backgroundColor: color.primary + '30' },
  header: { position: 'absolute', left: 14, right: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pill: { ...base.center, height: actionSize, paddingHorizontal: 16,
    ...(Platform.OS === 'android' && { backgroundColor: color.surface, borderRadius: actionSize / 2, elevation: 3 }) },
  counter: { flexShrink: 1 },
  title: { ...base.title, fontVariant: ['tabular-nums'] },
  progress: base.action,
  cancel: { ...base.title, color: color.primary, fontWeight: Platform.OS === 'ios' ? '500' : '600' },
  toolbar: { ...base.bar, justifyContent: 'space-between' },
  error: { ...base.copy, textAlign: 'center', color: color.error, backgroundColor: color.panel, padding: 8 },
}));
