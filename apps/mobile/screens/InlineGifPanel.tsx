import { Image } from 'expo-image';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, AppState, FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeInDown, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { gifFadeMs, gifHoldMs, useGifGrids, type GifItem, type useInlineGif } from '../inlineGif';
import { conversationHeaderInset } from './ConversationHeader';
import { SymbolView } from './symbols';
import { mediaControl, themedStyles } from './theme';
import { ControlSurface, noScrollIndicators } from './ui';

const gap = 2;
const enter = FadeInDown.duration(155).withInitialValues({ opacity: 0, transform: [{ translateY: 10 }] });
const exit = FadeOut.duration(115);
const visibility = { itemVisiblePercentThreshold: 1 };
const peekIn = FadeIn.duration(gifFadeMs);
type Host = ComponentRef<typeof View>;
type Peek = (item: GifItem | null) => void;

function Tile({ item, choose, disabled, ready, targets, peek }: {
  item: GifItem; choose: (item: GifItem) => void; disabled: boolean;
  ready?: (id: string) => void;
  targets: Map<GifItem, Host>; peek: Peek;
}) {
  const { s, color, base } = useStyles();
  const reduced = useReducedMotion();
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const failed = state === 'failed';
  const view = useRef<Host>(null);
  const scrub = useRef<((x: number, y: number) => void) | null>(null);
  const enabled = !disabled && state === 'ready';
  useLayoutEffect(() => {
    if (!enabled || !view.current) return;
    targets.set(item, view.current);
    return () => {
      targets.delete(item);
      if (scrub.current) { scrub.current = null; peek(null); }
    };
  }, [enabled, item, peek, targets]);

  function activate() {
    if (enabled) choose(item);
    else if (!disabled && failed) setState('loading');
  }
  // Competing native recognizers make a scroll, preview and send mutually
  // exclusive. The pan fails on early movement and owns all drag after hold.
  const tap = useTapGesture({
    runOnJS: true, enabled: enabled || (!disabled && failed),
    maxDuration: gifHoldMs - 1, maxDistance: 10, onActivate: activate,
  });
  const hold = usePanGesture({
    runOnJS: true, enabled, activateAfterLongPress: gifHoldMs, maxPointers: 1, shouldCancelWhenOutside: false,
    onActivate: () => {
      const origin = view.current?.getBoundingClientRect();
      if (!origin || !targets.has(item)) return;
      const rects = [...targets].map(([tile, node]) => ({ tile, rect: node.getBoundingClientRect() }));
      scrub.current = (x, y) => {
        const target = rects.find(({ rect }) => x + origin.left >= rect.left && x + origin.left < rect.right &&
          y + origin.top >= rect.top && y + origin.top < rect.bottom);
        if (target && targets.has(target.tile)) peek(target.tile);
      };
      peek(item);
    },
    onUpdate: e => scrub.current?.(e.x, e.y),
    onFinalize: () => {
      if (scrub.current) { scrub.current = null; peek(null); }
    },
  });
  const gestures = useCompetingGestures(hold, tap);
  return (
    <GestureDetector gesture={gestures}>
      <View ref={view} testID={'gif-' + item.id} accessible accessibilityRole="button"
        accessibilityLabel={failed ? 'Retry GIF preview' : 'Send GIF ' + item.description}
        accessibilityState={{ disabled: disabled || state === 'loading' }}
        accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === 'activate') activate();
        }} style={[base.center, s.preview]}>
        {failed ? <SymbolView name="arrow.clockwise" size={20} tintColor={color.muted} />
          : <Image source={item.preview} style={StyleSheet.absoluteFill} accessible={false}
            onDisplay={() => { setState('ready'); ready?.(item.id); }}
            onError={() => { setState('failed'); ready?.(item.id); }}
            autoplay={!reduced} contentFit="cover" cachePolicy="memory" />}
      </View>
    </GestureDetector>
  );
}

function Grid({ grid, choose, more, peek, holding }: {
  grid: ReturnType<typeof useGifGrids>[number];
  choose: (item: GifItem) => void;
  more?: () => void;
  peek: Peek;
  holding: boolean;
}) {
  const { s } = useStyles();
  const [targets] = useState(() => new Map<GifItem, Host>());
  const [visible, setVisible] = useState(() => new Set([0, 1, 2, 3]));
  return (
    <View style={[StyleSheet.absoluteFill, grid.hidden && { opacity: 0 }]} pointerEvents={grid.hidden ? 'none' : 'auto'}
      accessibilityElementsHidden={grid.hidden} importantForAccessibility={grid.hidden ? 'no-hide-descendants' : 'auto'}>
      <FlatList {...noScrollIndicators} data={grid.rows} keyExtractor={row => row[0].item.id}
        contentContainerStyle={s.grid} initialNumToRender={4} windowSize={3} maxToRenderPerBatch={3}
        keyboardShouldPersistTaps="always" keyboardDismissMode="none" scrollsToTop={false}
        viewabilityConfig={visibility} onViewableItemsChanged={({ viewableItems }) =>
          setVisible(new Set(viewableItems.map(row => row.index!)))}
        scrollEnabled={!holding} onEndReachedThreshold={0.6} onEndReached={holding ? undefined : more}
        renderItem={({ item: row, index }) => (
          <View style={s.row}>
            {row.map(({ item, width, height }) => (
              <View key={item.id} style={[s.tile, { width, height }]}>
                {visible.has(index) && <Tile item={item} choose={choose} disabled={grid.disabled} ready={grid.ready}
                  targets={targets} peek={peek} />}
              </View>
            ))}
          </View>
        )} />
    </View>
  );
}

export function InlineGifPanel({ gif, left, right, bottom, choose, cancel }: {
  gif: ReturnType<typeof useInlineGif>;
  left: number;
  right: number;
  bottom: number;
  choose: (item: GifItem) => void;
  cancel: () => void;
}) {
  const { s, color, base } = useStyles();
  const [width, setWidth] = useState(0);
  const reduced = useReducedMotion();
  const grids = useGifGrids(gif, width, 106, gap);
  const [preview, peek] = useState<GifItem | null>(null);
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const state = AppState.addEventListener('change', value => setFocused(value === 'active'));
    const blur = Platform.OS === 'android' && AppState.addEventListener('blur', () => setFocused(false));
    const focus = Platform.OS === 'android' && AppState.addEventListener('focus', () => setFocused(true));
    return () => { state.remove(); if (blur) blur.remove(); if (focus) focus.remove(); };
  }, []);
  if (preview && (!focused || grids[0].disabled || !gif.items.includes(preview))) peek(null);
  const pending = <ActivityIndicator accessibilityLabel={gif.sending ? 'Sending GIF' : 'Finding GIFs'} color={color.primary} />;
  const retry = gif.error ? (
    <Pressable accessibilityRole="button" onPress={gif.retry} style={s.retry}>
      <Text style={base.copy}>{gif.error}</Text>
      {gif.query.length <= 128 && <Text style={s.retryText}>Try again</Text>}
    </Pressable>
  ) : null;

  return (
    <>
      <View pointerEvents="box-none" style={[s.bounds, { left, right, bottom }]}>
        <Animated.View testID="gif-panel" style={s.panel} entering={reduced ? undefined : enter}
          exiting={reduced ? undefined : exit} onAccessibilityEscape={cancel}>
          <ControlSurface radius={22} fallback={color.panel} />
          <View style={s.clip} onLayout={event => setWidth(Math.floor(event.nativeEvent.layout.width))}>
            {grids[0].rows.length ? <>
              {grids.map(grid => <Grid key={grid.key} grid={focused ? grid : { ...grid, disabled: true }}
                choose={choose} peek={peek} holding={!!preview}
                more={grid.disabled || gif.loading || gif.error ? undefined : gif.more} />)}
              {(gif.sending || retry) && <View style={[base.center, s.busy]}>{gif.sending ? pending : retry}</View>}
            </> : <View style={[base.center, s.empty]}>
              {retry || (gif.loading ? pending : width > 0 && <Text style={base.copy}>No GIFs found</Text>)}
            </View>}
          </View>
        </Animated.View>
      </View>
      {preview && <Animated.View pointerEvents="none" testID="gif-preview" style={s.overlay}
        entering={reduced ? undefined : peekIn} exiting={reduced ? undefined : exit}>
        <Image testID={'gif-preview-' + preview.id} source={preview.preview} style={[StyleSheet.absoluteFill, { left, right }]}
          accessible={false} autoplay={!reduced} contentFit="contain" cachePolicy="memory" />
      </Animated.View>}
    </>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  // The viewport already tracks keyboard travel. Anchor above the entire
  // dock, including replies, without adding any height to the transcript.
  bounds: { position: 'absolute', top: conversationHeaderInset, justifyContent: 'flex-end', alignItems: 'center', zIndex: 1 },
  overlay: { ...StyleSheet.absoluteFill, zIndex: 4, backgroundColor: mediaControl.fill },
  panel: { flex: 1, width: '100%', maxWidth: 560, maxHeight: 424, padding: 7, borderRadius: 22,
    boxShadow: `0 3px 14px ${color.onlineRing}24` },
  clip: { flex: 1, borderRadius: 16, overflow: 'hidden' },
  grid: { flexGrow: 1, gap },
  row: { flexDirection: 'row', gap },
  tile: { backgroundColor: color.surface },
  preview: { flex: 1 },
  empty: { flex: 1 },
  busy: { ...StyleSheet.absoluteFill, backgroundColor: color.panel + 'aa' },
  retry: { alignItems: 'center', gap: 4, padding: 12 },
  retryText: { fontWeight: '600', color: color.primary },
}));
