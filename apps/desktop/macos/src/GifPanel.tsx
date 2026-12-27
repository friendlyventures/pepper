import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Animated, Easing, FlatList, requireNativeComponent, StyleSheet, View, type ViewProps } from 'react-native';

import { gifFadeMs, gifHoldMs, useGifGrids, type GifItem, type useInlineGif } from '../../../mobile/inlineGif';
import { Button, MacPressable, Note, s, useColors } from './ui';

const Preview = requireNativeComponent<ViewProps & {
  uri: string; holdMs: number; fadeMs: number; onQuickPick: () => void;
  onPreviewReady: () => void; onDecodeError: () => void;
}>('PepperGifPreview');

function Tile({ item, width, height, choose, disabled, ready }: {
  item: GifItem; width: number; height: number; choose: (item: GifItem) => void; disabled: boolean;
  ready?: (id: string) => void;
}) {
  const c = useColors();
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const failed = state === 'failed';
  const [retry, setRetry] = useState(0);
  const [hover, setHover] = useState(false);
  const scale = Math.max(width / item.width, height / item.height);
  return <MacPressable accessibilityRole="button" disabled={disabled || state === 'loading'}
    accessibilityLabel={failed ? 'Retry preview' : item.description || 'Send GIF'}
    onPress={() => {
      if (failed) { setRetry(n => n + 1); setState('loading'); }
      else choose(item);
    }}
    onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    style={({ pressed }) => [s.center, { width, height, overflow: 'hidden', cursor: 'pointer',
      backgroundColor: c.surface, opacity: pressed ? 0.6 : hover ? 0.82 : 1 }]}>
    {failed ? <Note>Retry</Note> : <Preview key={retry} uri={item.preview}
      holdMs={disabled || state !== 'ready' ? 0 : gifHoldMs} fadeMs={gifFadeMs}
      onQuickPick={() => { if (!disabled) choose(item); }}
      style={{ width: Math.ceil(scale * item.width), height: Math.ceil(scale * item.height) }}
      onPreviewReady={() => { setState('ready'); ready?.(item.id); }}
      onDecodeError={() => { setState('failed'); ready?.(item.id); }} />}
  </MacPressable>;
}

export function GifPanel({ search, width, height, bottom, reduce, choose }: {
  search: ReturnType<typeof useInlineGif>; width: number; height: number; bottom: number;
  reduce: boolean; choose: (item: GifItem) => void;
}) {
  const c = useColors();
  const grids = useGifGrids(search, width - 16, 100);
  const [progress] = useState(() => new Animated.Value(reduce ? 1 : 0));
  useEffect(() => {
    if (reduce) return progress.setValue(1);
    const animation = Animated.timing(progress, {
      toValue: 1, duration: 155, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [reduce, progress]);
  const busy = search.loading || search.sending;
  return <Animated.View testID="gif-panel" style={[styles.panel, { backgroundColor: c.panel, width, height,
    bottom, opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
    <View style={s.fill}>
      {grids.map(grid => <View key={grid.key} style={[StyleSheet.absoluteFill, grid.hidden && { opacity: 0 }]}
        pointerEvents={grid.hidden ? 'none' : 'auto'} accessibilityElementsHidden={grid.hidden}>
        <FlatList data={grid.rows} keyExtractor={row => row[0].item.id}
          style={{ borderRadius: 9, overflow: 'hidden' }} contentContainerStyle={{ gap: 2, flexGrow: 1 }}
          initialNumToRender={4} windowSize={3} maxToRenderPerBatch={3}
          keyboardShouldPersistTaps="always" showsVerticalScrollIndicator={false}
          onEndReachedThreshold={0.6} onEndReached={grid.disabled || busy || search.error ? undefined : search.more}
          ListEmptyComponent={!search.error && !busy ? <View style={[s.fill, s.center]}><Note>No GIFs found</Note></View> : null}
          renderItem={({ item: row }) => <View style={{ flexDirection: 'row', gap: 2 }}>
            {row.map(tile => <Tile key={tile.item.id} {...tile} disabled={grid.disabled} choose={choose} ready={grid.ready} />)}
          </View>} />
      </View>)}
    </View>
    {(search.sending || (search.loading && !grids[0].rows.length)) && <View style={styles.pending} pointerEvents="none">
      <ActivityIndicator color="white" accessibilityLabel={search.sending ? 'Sending GIF' : 'Searching GIFs'} />
    </View>}
    {!!search.error && <View style={[s.row, { paddingTop: 6, justifyContent: 'center', flexWrap: 'wrap' }]}>
      <Note>{search.error}</Note><Button label="Try again" onPress={search.retry} />
    </View>}
  </Animated.View>;
}

const styles = StyleSheet.create({
  panel: { position: 'absolute', alignSelf: 'center', zIndex: 2, padding: 8, borderRadius: 16,
    shadowColor: 'black', shadowOpacity: 0.25, shadowRadius: 15, shadowOffset: { width: 0, height: 3 } },
  pending: { position: 'absolute', top: '50%', alignSelf: 'center', marginTop: -17, width: 34, height: 34,
    borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: '#00000099' },
});
