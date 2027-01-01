import { requireNativeView } from 'expo';
import { useFocusEffect } from 'expo-router';
import { type ComponentRef, type ReactNode, type RefObject, useCallback, useRef, useState } from 'react';
import { FlatList, type FlatListProps, type NativeScrollEvent, type NativeSyntheticEvent, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { chatListPosition } from '../chatPanes';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';
import { noScrollIndicators } from './ui';

const height = actionSize + 12;
const collapsedOffset = { x: 0, y: height };
const stops = [0, height];
// snapToOffsets clamps iOS flicks crossing the final stop, even with snapToEnd off.
const SearchSnap = Platform.OS === 'ios' ? requireNativeView<{ distance: number }>('PepperActions', 'SearchSnapView') : null;

export function useContactSearch<Item>(rows: Item[], label = 'Search contacts') {
  const [query, setQuery] = useState('');
  const list = useAnimatedRef<FlatList<Item>>();
  const enabled = rows.length > 0;
  const titleProps = enabled ? {
    accessibilityActions: [{ name: 'search', label }],
    onAccessibilityAction: () => list.current?.scrollToOffset({ offset: 0 }),
  } : {};
  return { enabled, query, setQuery, list, titleProps };
}

type Position = ReturnType<typeof chatListPosition>;

// Keep the native offset fixed for the lifetime of a mount. A hidden
// route may still receive scroll events as the keyboard changes size.
function useListPosition<Item>(position: Position, listRef: RefObject<FlatList<Item> | null>, fallback?: { x: number; y: number }) {
  const [contentOffset] = useState(() => {
    const y = position.read();
    return y === undefined ? fallback : { x: 0, y };
  });
  const positioned = useRef(false);
  const local = useRef(contentOffset?.y ?? 0);
  useFocusEffect(useCallback(() => {
    const saved = position.read();
    if (saved !== undefined && local.current !== saved) {
      local.current = saved;
      listRef.current?.scrollToOffset({ offset: saved, animated: false });
    }
    return position.focus(listRef);
  }, [position, listRef]));
  return {
    contentOffset,
    onContentSizeChange() {
      if (positioned.current) return;
      positioned.current = true;
      if (local.current > 0) listRef.current?.scrollToOffset({ offset: local.current, animated: false });
    },
    onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
      if (!positioned.current) return;
      local.current = Math.max(0, event.nativeEvent.contentOffset.y);
      position.scroll(listRef, local.current);
    },
  };
}

export function PositionedList<Item>({ position, ...props }: FlatListProps<Item> & { position: Position }) {
  const list = useRef<FlatList<Item>>(null);
  const scroll = useListPosition(position, list);
  return <FlatList {...props} {...noScrollIndicators} ref={list} {...scroll} scrollEventThrottle={16} />;
}

export type ChatsSearch = { field: ReactNode; open: boolean; progress: SharedValue<number>; results?: ReactNode };

export function SearchableContacts<Item>({ position, search, chats, contentContainerStyle, header, bottomClearance = 0, persistent = false, ...props }:
  Omit<FlatListProps<Item>, 'ListHeaderComponent'> & {
    position: Position;
    header: ReactNode;
    bottomClearance?: number;
    persistent?: boolean;
    chats?: ChatsSearch;
    search: ReturnType<typeof useContactSearch<Item>>;
  }) {
  const { base, color, s } = useStyles();
  const { enabled, query, setQuery, list } = search;
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const filtering = query.length > 0;
  const searching = !!chats?.open;
  const covered = !!chats?.results;
  const scroll = useListPosition(position, list, filtering || persistent ? undefined : collapsedOffset);
  const [hidden, setHidden] = useState(!filtering && !persistent);
  const collapsible = enabled && !filtering && !persistent;
  // Keep clearance out of the measured content. Otherwise a list that fits
  // by a few points can scroll past Search solely to reveal empty space.
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const available = viewport - (enabled && persistent ? height : 0);
  const overflows = available > 0 && content > available + (collapsible ? height : 0) + 0.5;
  const offset = useSharedValue(scroll.contentOffset?.y ?? 0);
  useScrollOffset(list, offset);
  // Keep the field in the viewport's hit-test tree even when the first rows
  // are recycled. An empty field follows the list's leading space exactly.
  // Preserve negative offsets. The native scroll view supplies the rubber
  // band and spring, and the field travels with the first row through both.
  // Ease out the scroll displacement as search docks, even if tapped
  // during a partial reveal. Cancel returns it to the current list offset.
  const progress = chats?.progress;
  const pin = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.min(filtering ? 0 : height, offset.value) * (1 - (progress?.value ?? 0)) }],
  }));
  useAnimatedReaction(
    () => collapsible && offset.value >= height - 0.5,
    (next, previous) => { if (next !== previous) scheduleOnRN(setHidden, next); },
  );

  function cancel() {
    input.current?.blur();
    input.current?.clear();
    setQuery('');
    // Let the unfiltered list restore its extra scroll range first.
    requestAnimationFrame(() => list.current?.scrollToOffset({ offset: persistent ? 0 : height }));
  }

  return (
    <View style={[base.screen, s.clip]} onLayout={bottomClearance ? event => setViewport(event.nativeEvent.layout.height) : undefined}>
      {/* Keep tablet sidebar search outside the list's keyboard-adjusted scroll range. */}
      {(enabled || searching) && <Animated.View style={[s.row, chats && s.chats, persistent ? s.fixed : pin]}
        pointerEvents={hidden && !searching ? 'none' : 'auto'} aria-hidden={hidden && !searching}>
        {chats?.field ?? <View style={s.field}>
          <SymbolView name="magnifyingglass" size={18} tintColor={color.muted} />
          <TextInput ref={input} defaultValue={query} onChangeText={text => {
            list.current?.scrollToOffset({ offset: 0, animated: false });
            setQuery(text);
          }} accessibilityLabel="Search contacts" placeholder="Search" style={s.input}
            placeholderTextColor={color.muted} returnKeyType="search" autoCorrect={false} />
          {filtering && <Pressable accessibilityLabel="Clear search" accessibilityRole="button"
            style={s.clear} onPress={cancel}>
            <SymbolView name="xmark" size={16} weight="semibold" tintColor={color.muted} />
          </Pressable>}
        </View>}
      </Animated.View>}
      {chats?.results && <View style={[StyleSheet.absoluteFill, s.space, s.results]}>
        {chats.results}
      </View>}
      <FlatList {...props} {...noScrollIndicators} ref={list}
        aria-hidden={covered} pointerEvents={covered ? 'none' : 'auto'}
        automaticallyAdjustKeyboardInsets={!covered && props.automaticallyAdjustKeyboardInsets}
        contentOffset={enabled ? scroll.contentOffset : undefined} onScroll={scroll.onScroll}
        contentInset={bottomClearance ? { bottom: overflows ? bottomClearance : 0 } : props.contentInset}
        onContentSizeChange={(_, size) => {
          if (bottomClearance) setContent(size);
          if (enabled) scroll.onContentSizeChange();
        }}
        ListHeaderComponent={<>
          {SearchSnap && collapsible && <SearchSnap distance={height} />}
          {header}
        </>}
        snapToOffsets={collapsible && !SearchSnap ? stops : undefined} snapToEnd={false}
        bounces alwaysBounceVertical overScrollMode="always" scrollEventThrottle={16}
        onScrollBeginDrag={() => input.current?.blur()}
        contentContainerStyle={[contentContainerStyle, enabled && !persistent && s.space, collapsible && s.scrollRange]}
      />
    </View>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  // Grow a short list one field taller than its viewport, in the same native
  // layout pass as safe-area changes. Long lists retain their natural height.
  scrollRange: { flexGrow: 1, marginBottom: -height, ...Platform.select({ android: { paddingBottom: height } }) },
  chats: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 10, zIndex: 2, alignItems: 'center' },
  results: { zIndex: 1, backgroundColor: color.background },
  clip: { overflow: 'hidden' },
  fixed: { position: 'relative' },
  space: { paddingTop: height },
  row: { position: 'absolute', left: 0, right: 0, top: 0,
    height, paddingTop: 8, paddingBottom: 4, paddingHorizontal: 20, flexDirection: 'row',
    gap: 8, backgroundColor: color.background, zIndex: 1 },
  field: { flex: 1, flexDirection: 'row', paddingLeft: 14, gap: 8, alignItems: 'center',
    borderRadius: actionSize / 2, backgroundColor: color.surface },
  input: { height: actionSize, flex: 1, paddingRight: 10, fontSize: 16, color: color.text },
  clear: { width: actionSize, height: actionSize, alignItems: 'center', justifyContent: 'center' },
}));
