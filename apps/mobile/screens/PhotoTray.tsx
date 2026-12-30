import { requireNativeView } from 'expo';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type NativeSyntheticEvent, PanResponder, Pressable, StyleSheet, Text, View, type ViewProps } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, useEvent, withTiming } from 'react-native-reanimated';

import { libraryLabel, maxColumn } from '../conversationLayout';
import type { DraftMedia } from '../draftMedia';
import { CameraTile } from './CameraTile';
import { CallAudio } from './CallAudio';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { ButtonFace, IconButton, useLiquidGlass } from './ui';

export type OtherAttachment = 'file' | 'voice';
export type TrayAction = OtherAttachment | 'location' | 'gif';
export type PickEvent = { state: 'picking' | 'removed'; id: string } |
  { state: 'thumbnail'; id: string; uri: string } |
  { state: 'selected'; id: string; photo: DraftMedia } |
  { state: 'error' | 'videoError'; id?: string };
type PickerEvent = PickEvent | { state: 'movieCameraOpen' | 'movieCameraClosed' | 'done' | 'closed' | 'standalone' | 'libraryClosed' | 'expandGrid' | 'collapseGrid' | TrayAction };
type Selection = { capacity: number; removed: string[] };
const Grid = requireNativeView<ViewProps & Selection & {
  previewing?: boolean;
  closing?: boolean;
  expand?: number;
  gridExpanded?: boolean;
  videos?: boolean;
  keyboard?: { editor: number; height: number; dark: boolean; foreground: string; videos: boolean; attachments: boolean; gifEnabled: boolean; camera?: boolean; audioClaimed?: boolean };
  onPhotoHeight?: (event: NativeSyntheticEvent<{ height: number }>) => void;
  onPhoto: (event: NativeSyntheticEvent<PickerEvent>) => void;
}>('PepperActions', 'PhotoGrid');
const KeyboardGrid = Animated.createAnimatedComponent(Grid);

export function PhotoTray({ onPick, onDone, onClose, onAttach, gifEnabled = false, onGridExpanded, bottomInset = 0, keyboard, rise, capacity, removed, previewing, closing, count, limit, videos }: Selection & {
  onPick: (event: PickEvent) => void;
  onDone: () => void;
  previewing: boolean;
  closing: boolean;
  count: number;
  limit: number;
  videos: boolean;
  gifEnabled?: boolean;
  onAttach?: (kind: TrayAction) => void;
  onClose: () => void;
  onGridExpanded?: (expanded: boolean) => void;
  bottomInset?: number;
  keyboard?: { editor: number; height: number; camera?: boolean };
  rise?: SharedValue<number>;
}) {
  const glass = useLiquidGlass();
  const { base, color, s, navigation } = useStyles();
  const full = count >= limit;
  const hasMedia = count > 0;
  const claimed = useContext(CallAudio);
  const movieCamera = useRef(false);
  useLayoutEffect(() => onPrepareCallAudio(() => {
    if (movieCamera.current) throw new Error('Close the camera before starting a call.');
  }), []);
  const label = videos ? 'Photos & videos' : 'Photos';
  // The sidebar can resize without a window change. Decide which labels fit
  // from the tray's layout, keeping the icon targets intact at 320dp.
  const [width, setWidth] = useState(0);
  const [short, setShort] = useState(false);
  const [expand, setExpand] = useState(0);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const library = onAttach ? libraryLabel(width, expanded, gifEnabled, label) : label;
  const resize = useCallback((next: boolean) => {
    if (next === expanded || closing || (next && (standalone || libraryOpen || previewing))) return;
    setExpanded(next);
    onGridExpanded?.(next);
  }, [closing, expanded, libraryOpen, onGridExpanded, previewing, standalone]);
  // Android transfers gallery swipes from its embedded window. Dragging
  // the adjacent camera tile should reveal the same full-width picker.
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => dy < -12 && -dy > Math.abs(dx),
    onPanResponderGrant: () => resize(true),
  }), [resize]);
  const tileStyle = useAnimatedStyle(() => ({
    width: withTiming(expanded ? '0%' : '33%', { duration: 220 }),
    opacity: withTiming(expanded ? 0 : 1, { duration: 150 }),
  }));
  function openLibrary() {
    // Android's translucent picker can keep the underlying camera alive.
    // Unmount the lens in the same commit that launches the picker.
    setLibraryOpen(true);
    setExpand(n => n + 1);
  }
  function receive({ nativeEvent: event }: NativeSyntheticEvent<PickerEvent>) {
    if (event.state === 'voice' && claimed) return;
    if (event.state === 'movieCameraOpen' || event.state === 'movieCameraClosed') {
      movieCamera.current = event.state === 'movieCameraOpen';
      return;
    }
    if (event.state === 'picking' || event.state === 'removed' || event.state === 'selected' ||
        event.state === 'thumbnail' || event.state === 'error' || event.state === 'videoError') onPick(event);
    else if (event.state === 'standalone') { resize(false); setStandalone(true); }
    else if (event.state === 'expandGrid' || event.state === 'collapseGrid') resize(event.state === 'expandGrid');
    else if (event.state === 'libraryClosed') setLibraryOpen(false);
    else if (event.state === 'file' || event.state === 'voice' || event.state === 'location' || event.state === 'gif') onAttach?.(event.state);
    else if (event.state === 'done') onDone();
    else if (event.state === 'closed') onClose();
  }
  const track = useEvent<NativeSyntheticEvent<{ height: number }>>(event => {
    'worklet';
    rise?.set(event.height);
  }, ['onPhotoHeight']);
  if (keyboard) {
    return <KeyboardGrid pointerEvents="none" style={StyleSheet.absoluteFill} onPhotoHeight={track}
      keyboard={{ ...keyboard, dark: navigation.dark, foreground: color.text, videos, gifEnabled, audioClaimed: claimed, attachments: !!onAttach && !hasMedia }}
      capacity={capacity} removed={removed} previewing={previewing} onPhoto={receive} />;
  }
  const gif = onAttach && gifEnabled && (
    <Pressable testID="attach-gif" accessibilityRole="button" accessibilityLabel="Search GIFs"
      disabled={hasMedia} accessibilityState={{ disabled: hasMedia }} onPress={() => onAttach('gif')}
      android_ripple={{ foreground: true }}
      style={({ pressed }) => [base.action, s.gif, standalone && s.gifChoice, pressed && base.pressed, hasMedia && s.disabled]}>
      <View style={s.gifFrame}><Text allowFontScaling={false} style={s.gifText}>GIF</Text></View>
    </Pressable>
  );
  return (
    <View style={[s.panel, { paddingBottom: bottomInset + inset }]} testID="photo-tray" onAccessibilityEscape={onClose}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <View style={s.media}>
        <Animated.View style={tileStyle} {...(!standalone && drag.panHandlers)} pointerEvents={expanded ? 'none' : 'auto'}
          accessibilityElementsHidden={expanded} importantForAccessibility={expanded ? 'no-hide-descendants' : 'auto'}>
          <CameraTile enabled={!closing && !previewing && !full && !libraryOpen && !expanded} videos={videos && !claimed} onPick={onPick} onDone={onDone} />
        </Animated.View>
        <Grid testID="photo-grid" style={standalone ? s.launcher : s.grid} expand={expand} videos={videos} gridExpanded={expanded}
          capacity={capacity} removed={removed} closing={closing} onPhoto={receive} />
        {standalone && <View style={s.choices}
          onLayout={event => setShort(event.nativeEvent.layout.height < 4 * 48 + 3 * 4)}>
          <View style={s.mediaChoices}>
            <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={full}
              style={({ pressed }) => [s.choice, (pressed || full) && base.pressed]} onPress={openLibrary}>
              <SymbolView name="photo.on.rectangle" size={26} tintColor={color.primary} />
              <Text style={s.label} numberOfLines={1}>Photos</Text>
            </Pressable>
            {gif}
          </View>
          {onAttach && <View style={short ? s.mediaChoices : s.otherChoices}>
            <Pressable accessibilityRole="button" accessibilityLabel="Attach file" disabled={hasMedia}
              style={({ pressed }) => [s.choice, (pressed || hasMedia) && base.pressed]} onPress={() => onAttach('file')}>
              <SymbolView name="doc" size={26} tintColor={color.primary} />
              {!short && <Text style={s.label}>File</Text>}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Record voice message" disabled={hasMedia || claimed}
              style={({ pressed }) => [s.choice, (pressed || hasMedia || claimed) && base.pressed]} onPress={() => onAttach('voice')}>
              <SymbolView name="mic" size={26} tintColor={color.primary} />
              {!short && <Text style={s.label}>Voice</Text>}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Share location" disabled={hasMedia}
              style={({ pressed }) => [s.choice, (pressed || hasMedia) && base.pressed]} onPress={() => onAttach('location')}>
              <SymbolView name="mappin.and.ellipse" size={26} tintColor={color.primary} />
              {!short && <Text style={s.label}>Location</Text>}
            </Pressable>
          </View>}
        </View>}
      </View>
      {!standalone && <View style={[s.actions, !!onAttach && s.compact, expanded && gifEnabled && s.tight]}>
        {expanded && <IconButton name="camera.fill" label="Show camera" onPress={() => resize(false)} />}
        <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={full}
          style={({ pressed }) => [{ flexShrink: 1 }, (full || (!glass && pressed)) && base.pressed]} onPress={openLibrary}>
          <ButtonFace style={[s.action, !!onAttach && s.library]} radius={24} fallback={color.panel} disabled={full}>
            <SymbolView name="photo.on.rectangle" size={20} tintColor={color.text} />
            {library && <Text style={s.label} numberOfLines={1}>{library}</Text>}
          </ButtonFace>
        </Pressable>
        {onAttach && <>
          {gif}
          <IconButton name="doc" label="Attach file" disabled={hasMedia} onPress={() => onAttach('file')} />
          <IconButton name="mic" label="Record voice message" disabled={hasMedia || claimed} onPress={() => onAttach('voice')} />
          <IconButton name="mappin.and.ellipse" label="Share location" disabled={hasMedia} onPress={() => onAttach('location')} />
        </>}
      </View>}
    </View>
  );
}

const inset = 8;
const useStyles = themedStyles(({ color }) => StyleSheet.create({
  panel: { flex: 1, width: '100%', maxWidth: maxColumn, alignSelf: 'center', borderTopLeftRadius: 26, borderTopRightRadius: 26, overflow: 'hidden',
    backgroundColor: color.surface, paddingTop: inset, gap: 14, justifyContent: 'center' },
  media: { flex: 1, flexDirection: 'row', marginHorizontal: 16, gap: 3 },
  grid: { flex: 1 },
  launcher: { position: 'absolute', width: 1, height: 1 },
  choices: { flex: 1, gap: 4 },
  mediaChoices: { flex: 1, flexDirection: 'row', gap: 4 },
  otherChoices: { flexGrow: 3, flexBasis: 8, gap: 4 },
  choice: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    borderRadius: 16, backgroundColor: color.panel, gap: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, gap: 14 },
  compact: { paddingHorizontal: 10, gap: 6, justifyContent: 'space-evenly' },
  tight: { paddingHorizontal: 6, gap: 4 },
  gif: { backgroundColor: color.selection, overflow: 'hidden' },
  gifChoice: { height: '100%', width: '32%', minWidth: 48, borderRadius: 16, backgroundColor: color.panel },
  disabled: { opacity: 0.5 },
  gifFrame: { borderRadius: 5, borderWidth: 1.8, borderColor: color.primary, paddingHorizontal: 2, paddingVertical: 1 },
  gifText: { fontSize: 11, fontWeight: '700', color: color.primary, includeFontPadding: false },
  library: { paddingHorizontal: 14, minWidth: 48 },
  action: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 18, gap: 8 },
  label: { fontSize: 15, fontWeight: '600', color: color.text, flexShrink: 1 },
}));
