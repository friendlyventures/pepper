import React, { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Animated, DeviceEventEmitter, NativeModules, Pressable, requireNativeComponent, StyleSheet, Text, View, type ViewProps } from 'react-native';
import type { pendingAlbum } from '../../../mobile/albums';
import { canForward } from '../../../mobile/forwarding';
import { photoJoinRadius, usePhotoSource } from '../../../mobile/MessagePhoto';
import { DownloadProgress } from '../../../mobile/TransferProgress';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { stackDrag, stackDuration, stackPose } from '../../../mobile/stackMotion';
import { useStackWindow } from '../../../mobile/useStackWindow';
import { Glyph, MacPressable, s, useColors } from './ui';
import { LivePhotoBadge, renderPhoto } from './PhotoGallery';
import { stillPhotoURI } from '../../shared/livePhoto';
import { Selection, SelectionCheck } from './SelectionBar';

import { stackSize, stackWidth } from '../../shared/transcript';
export { stackSize, stackWidth };

// Sample the shared curves once. The Mac can scrub and settle the whole
// deck on its own display clock, including while JS is busy.
let motion: string;
function motionTable() {
  if (motion) return motion;
  const samples = stackDuration / 5;
  const frames = Array.from({ length: samples * 2 + 1 }, (_, t) =>
    Array.from({ length: 7 }, (_, i) => stackPose(i - 3, (t - samples) / samples)));
  const drag = Array.from({ length: 101 }, (_, i) => stackDrag(-i, 100));
  return motion = JSON.stringify({ frames, drag, duration: stackDuration / 1000, joinRadius: photoJoinRadius });
}

type CardSource = { uri?: string; thumbnail?: string };
const Deck = requireNativeComponent<ViewProps & {
  motion: string;
  joinColor: string;
  cardColor: string;
  selection: { keys: string[]; index: number; direction: number; gallery: string; header: boolean; caption: boolean };
  sources: Record<string, CardSource>;
  onDecodeError: (event: { nativeEvent: { key: string } }) => void;
}>('PepperPhotoDeck');

type Resource = ReturnType<typeof usePhotoSource> & { still?: string };
type Report = (id: string, resource?: Resource) => void;
// Keep the same download, retry state and native bitmap when a card moves
// between the fanned edges and the foreground.
function PhotoResource({ item, report }: { item: Message; report: Report }) {
  const key = galleryKey(item);
  const resource = usePhotoSource(item);
  useLayoutEffect(() => {
    let still: string | undefined;
    if (resource.source) {
      try { still = stillPhotoURI(resource.source, item.image?.motionSize); }
      catch { resource.failed(); return; }
    }
    report(key, { ...resource, still });
    return () => report(key);
  }, [key, resource.source, resource.notificationThumbnail, item.image?.motionSize, report]);
  return null;
}

function PhotoGrid({ items, gallery, resources, header, caption }: {
  items: readonly Message[]; gallery: string; resources: Record<string, Resource>;
  header: boolean; caption: boolean;
}) {
  const { shown: selection, active, grid } = React.useContext(Selection)!;
  const c = useColors();
  const columns = items.length > 4 ? 3 : 2;
  const rows = Math.ceil(items.length / columns);
  const tiles = items.map((item, i) => {
    const key = galleryKey(item);
    const resource = resources[key];
    const checked = selection.has(item);
    const disabled = !active || selection.busy || !canForward(item);
    return <MacPressable key={key} focusable={!disabled} disabled={disabled} accessibilityRole="checkbox"
      accessibilityLabel={[`${item.image?.motionSize ? 'Live Photo' : 'Photo'} ${i + 1} of ${items.length}`, item.body].filter(Boolean).join(', ')}
      accessibilityState={{ checked, disabled }} onPress={() => selection.toggle(item)}
      style={({ pressed }) => [s.fill, { opacity: pressed || !canForward(item) ? 0.6 : 1, cursor: disabled ? 'auto' : 'pointer' }]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.center, { overflow: 'hidden' }]}>
        {resource?.still ? renderPhoto(gallery, key, resource.still, resource.failed) : resource?.source === null
          ? <Glyph name="photo" color={c.muted} /> : <ActivityIndicator color={c.muted} />}
        {!!resource?.still && !!item.image?.motionSize && <LivePhotoBadge />}
        {checked && <View style={[StyleSheet.absoluteFill, { backgroundColor: c.primary + '33' }]} />}
        {canForward(item) && <View style={{ position: 'absolute', top: 5, right: 5 }}>
          <SelectionCheck photo checked={checked} />
        </View>}
      </View>
    </MacPressable>;
  });
  return <Animated.View accessibilityElementsHidden={!active} pointerEvents={active ? 'auto' : 'none'}
    style={[StyleSheet.absoluteFill, grid, { gap: 2, overflow: 'hidden',
    backgroundColor: c.surface, borderTopLeftRadius: header ? 0 : 15, borderTopRightRadius: header ? 0 : 15,
    borderBottomLeftRadius: caption ? 0 : 15, borderBottomRightRadius: caption ? 0 : 15 }]}>
    {Array.from({ length: rows }, (_, i) => <View key={i} style={[s.fill, { flexDirection: 'row', gap: 2 }]}>
      {tiles.slice(i * columns, (i + 1) * columns)}
    </View>)}
  </Animated.View>;
}

export function PhotoStack({ items, index, waiting, gallery, direction, width, select, header, caption, joinColor, reactions }: {
  waiting: ReturnType<typeof pendingAlbum>;
  items: readonly Message[]; index: number; gallery: string; width: number; direction: number;
  select: (message: Message, direction: number) => void; header: boolean; caption: boolean; joinColor: string;
  reactions: (photo: Message) => React.ReactNode;
}) {
  const selectionMotion = React.useContext(Selection);
  const motion = waiting ? undefined : selectionMotion;
  const selection = motion?.active;
  const key = galleryKey(items[index]);
  const [resources, update] = useState<Record<string, Resource>>({});
  const report = React.useCallback<Report>((id, resource) => {
    update(previous => {
      const next = { ...previous };
      if (resource) next[id] = resource;
      else delete next[id];
      return next;
    });
  }, []);
  const sources = useMemo(() => {
    const result: Record<string, CardSource> = {};
    for (const [id, { still, source, notificationThumbnail }] of Object.entries(resources)) {
      if (source !== null && (still || notificationThumbnail)) {
        result[id] = { ...(still && { uri: still }), ...(notificationThumbnail && { thumbnail: notificationThumbnail }) };
      }
    }
    return result;
  }, [resources]);
  // Empty native layers give the real fan its shape even when only one
  // push arrived. No missing slot gets a message, gallery entry or loader.
  const position = waiting?.index ?? index;
  const keys = waiting && waiting.count > items.length
    ? Array.from({ length: waiting.count }, (_, slot) => slot === position ? key : 'placeholder-' + slot)
    : items.map(galleryKey);
  const source = waiting ? undefined : resources[key]?.source;
  const isWarm = useStackWindow(keys.join('/'), index);
  const disabled = !!selection || !!waiting;
  const id = 'photo-stack:' + useId();
  const [hover, setHover] = useState(false);
  const c = useColors();
  function move(step: number) {
    const target = items[index + step];
    if (target && !disabled) select(target, step);
  }
  const step = useEffectEvent(move);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PepperAlbumStep', event => {
      if (event.id === id) step(event.step);
    });
    return () => sub.remove();
  }, [id]);
  function arrow(delta: number) {
    if (!items[index + delta]) return null;
    return <MacPressable accessibilityRole="button" focusable accessibilityLabel={delta < 0 ? 'Previous photo' : 'Next photo'}
      onPress={() => move(delta)} idleOpacity={hover ? 1 : 0}
      style={[styles.arrow, delta < 0 ? { left: 8 } : { right: 8 }, s.center]}>
      <Glyph name={delta < 0 ? 'chevron.left' : 'chevron.right'} color="white" size={14} />
    </MacPressable>;
  }
  return <View onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    style={[s.center, stackSize(items[0], width)]}>
    {items.map((photo, i) => (motion || isWarm(i)) &&
      <PhotoResource key={galleryKey(photo)} item={photo} report={report} />)}
    {/* PhotoDeck looks up its reaction trays among the direct children
        of the photo-stack view. Fade that whole surface under the grid. */}
    <Animated.View testID={disabled ? undefined : id} pointerEvents={disabled ? 'none' : 'auto'}
      accessibilityElementsHidden={disabled} style={[StyleSheet.absoluteFill, s.center, { opacity: motion?.resting }]}>
      <Pressable testID={!disabled && source ? 'message-photo' : undefined}
        accessible={!disabled && source !== undefined} accessibilityRole="button" focusable={!disabled}
        accessibilityLabel={(source === null ? 'Retry loading photo ' : !source ? 'Loading photo ' :
          items[index].image?.motionSize ? 'Open Live Photo ' : 'Open photo ') +
          (position + 1) + ' of ' + keys.length}
        disabled={disabled || source === undefined} onPress={() => source ? NativeModules.MacWindow.showPhoto(gallery, key) : resources[key]?.retry()}
        style={[StyleSheet.absoluteFill, s.center, { cursor: waiting ? 'auto' : 'pointer' }]}>
        <Deck motion={motionTable()} sources={sources} joinColor={joinColor} cardColor={waiting ? c.panel : c.background}
          selection={{ keys, gallery: source ? gallery : '', index: position, direction, header, caption }}
          onDecodeError={({ nativeEvent }) => {
            const resource = resources[nativeEvent.key];
            if (resource?.still) resource.failed();
          }} style={StyleSheet.absoluteFill} />
        {source === null && <Text style={{ color: c.primary, fontWeight: '600' }}>Retry</Text>}
        {source === undefined && <DownloadProgress key={key} message={items[index]} width={stackWidth(width)}
          immediate={!!waiting || !!resources[key]?.notificationThumbnail} />}
      </Pressable>
      {/* Keep both sides of a swipe mounted. AppKit moves the front tray with
          its bitmap. Only the selected card accepts presses or accessibility. */}
      {!waiting && items.map((photo, i) => (photo.reactions || photo.image?.motionSize || i === index) && <View key={galleryKey(photo)}
        testID={'photo-reactions:' + galleryKey(photo)} pointerEvents={i === index ? 'box-none' : 'none'}
        accessibilityElementsHidden={i !== index}
        style={[StyleSheet.absoluteFill, { opacity: i === index ? 1 : 0 }]}>
        {!!photo.image?.motionSize && !!resources[galleryKey(photo)]?.still && <LivePhotoBadge />}
        {reactions(photo)}
      </View>)}
      <View pointerEvents="none" style={styles.counter}>
        <Text style={styles.number}>{position + 1} / {keys.length}</Text>
      </View>
      {!disabled && arrow(-1)}
      {!disabled && arrow(1)}
    </Animated.View>
    {motion && <PhotoGrid items={items} resources={resources} gallery={gallery} header={header} caption={caption} />}
  </View>;
}

const styles = StyleSheet.create({
  counter: { position: 'absolute', top: 8, right: 8, backgroundColor: '#12131AC2', borderRadius: 11,
    paddingHorizontal: 8, paddingVertical: 3 },
  number: { color: 'white', fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  arrow: { position: 'absolute', cursor: 'pointer', backgroundColor: '#12131AA6',
    width: 30, height: 30, borderRadius: 15 },
});
