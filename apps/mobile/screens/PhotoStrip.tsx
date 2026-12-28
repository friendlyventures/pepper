import { Image } from 'expo-image';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, FadeInDown, FadeOutDown, LayoutAnimationConfig, LinearTransition, useAnimatedStyle, useReducedMotion, withTiming } from 'react-native-reanimated';
import { FullWindowOverlay } from 'react-native-screens';

import type { PickSlot, PreparedPick } from '../pickerSelection';
import { type ChangeQuality, QualityButton, QualitySheet, qualityStatus } from './DraftQuality';
import { DraftGif } from './MessageClip';
import { MotionBadge } from './MotionBadge';
import { frameOf, MediaViewer } from './PhotoLightbox';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { cameraControl, mediaControl, useTheme } from './theme';
import { noScrollIndicators } from './ui';

const radius = 14;
const curve = Easing.bezier(0.2, 0, 0.2, 1);
const enter = FadeInDown.duration(220).easing(curve);
const leave = FadeOutDown.duration(150).easing(curve);
const move = LinearTransition.duration(205).easing(curve);
type Preview = { initial: string; frames: Map<string, ReturnType<typeof frameOf>> };

type QualityProps = {
  changeQuality: ChangeQuality; canSendOriginal: boolean;
  toggleMotion: (pick: PreparedPick) => void; canSendMotionPhotos: boolean;
};

export function PhotoStrip({ slots, photos, remove, flightIndex, thumbnail, setPreviewing, exporting, ...qualityProps }: QualityProps & {
  slots: PickSlot[]; photos: PreparedPick[];
  exporting: boolean;
  remove: (id: string) => void; flightIndex: number;
  thumbnail: RefObject<React.ComponentRef<typeof View> | null>; setPreviewing: (value: boolean) => void;
}) {
  const container = useRef<React.ComponentRef<typeof View>>(null);
  const strip = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const tiles = useRef(new Map<string, React.ComponentRef<typeof View>>());
  const [preview, setPreview] = useState<Preview>();
  const { color } = useTheme();
  const { height } = useWindowDimensions();
  const [width, setWidth] = useState(270);
  const size = Math.max(72, Math.min(124, Math.round(height * 0.165), Math.floor((width - 18) / 2)));
  const reduced = useReducedMotion();
  const expanded = slots.length > 0;
  const growth = useAnimatedStyle(() => ({
    height: reduced ? (expanded ? size + 6 : 0) : withTiming(expanded ? size + 6 : 0, { duration: expanded ? 255 : 200, easing: curve }),
  }));
  function open(id: string) {
    // The system may move the keyboard while presenting the modal. Measure
    // the strip before the first responder changes, including after swipes.
    const frames = new Map<string, ReturnType<typeof frameOf>>();
    const viewport = container.current?.getBoundingClientRect();
    for (const [key, tile] of tiles.current) {
      const frame = frameOf({ thumbnail: { current: tile }, corners: { top: radius, left: radius, right: radius } });
      if (frame && viewport && frame.x >= viewport.left && frame.x <= viewport.right) frames.set(key, frame);
    }
    setPreview({ initial: id, frames });
    setPreviewing(true);
  }

  return (
    // Sending resets the entire strip. The flight owns the thumbnail then,
    // while removing an individual item still plays its normal exit.
    <LayoutAnimationConfig skipExiting>
      <Animated.View ref={container} style={[s.crop, growth]} pointerEvents={expanded ? 'auto' : 'none'}
        onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        <ScrollView {...noScrollIndicators} ref={strip} horizontal style={[s.strip, { height: size + 6 }]}
          contentContainerStyle={s.content} keyboardShouldPersistTaps="always" nestedScrollEnabled
          onContentSizeChange={() => strip.current?.scrollToEnd({ animated: !reduced })}>
          {slots.map((slot, index) => {
            const { id, uri, image } = slot;
            const status = slot.image && qualityStatus(slot);
            const motion = slot.image && slot.includeMotion;
            const label = image?.kind === 'gif' ? 'GIF' : image?.kind ?? 'photo';
            return (
              <Animated.View key={id} entering={enter} exiting={leave} layout={move}>
                <View collapsable={false} ref={view => {
                  if (view) tiles.current.set(id, view);
                  else tiles.current.delete(id);
                  if (index === flightIndex) thumbnail.current = view;
                }} style={{ width: size, height: size }}>
                  <Pressable accessibilityRole="button" disabled={!image || exporting}
                    accessibilityLabel={image ? `Preview ${label} ${index + 1}` : `Preparing attachment ${index + 1}`}
                    accessibilityValue={status && { text: status.description + (motion ? ', including motion and sound' : '') }}
                    accessibilityState={{ busy: exporting || !image }}
                    testID={`preview-draft-${index}`} onPress={() => open(id)}
                    style={[s.thumb, !uri && { backgroundColor: color.panel }]}>
                    {uri && (image?.kind === 'gif' && !preview ? <DraftGif data={image.jpeg} poster={uri} />
                      : <Image style={StyleSheet.absoluteFill} source={uri} contentFit="cover" cachePolicy="memory"
                          transition={reduced ? 0 : 100} />)}
                    {motion && <MotionBadge />}
                    <View style={[s.order, motion ? s.lowerOrder : s.upperOrder, { backgroundColor: image ? color.primary : color.muted }]}>
                      <Text style={[s.number, { color: color.onPrimary }]}>{index + 1}</Text>
                    </View>
                    {(image?.kind === 'video' || status?.unavailable) && <View style={s.video}>
                      {image?.kind === 'video' && <SymbolView name="play.fill" size={12} tintColor={mediaControl.ink} />}
                      {status?.unavailable && <Text numberOfLines={1} style={s.badge}>Choose</Text>}
                    </View>}
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${label} ${index + 1}`}
                    style={s.hit} onPress={() => remove(id)}>
                    <View style={s.remove}><SymbolView name="xmark" tintColor={mediaControl.ink} size={12} weight="bold" /></View>
                  </Pressable>
                </View>
              </Animated.View>
            );
          })}
        </ScrollView>
        {preview && <DraftPreview preview={preview} photos={photos} {...qualityProps} restoreInput={() => setPreviewing(false)} finish={id => {
          setPreview(undefined);
          setPreviewing(false);
          if (id) remove(id);
        }} />}
      </Animated.View>
    </LayoutAnimationConfig>
  );
}

function MotionButton({ enabled, toggle }: { enabled: boolean; toggle: () => void }) {
  const { paddingTop, paddingLeft } = useScreen();
  const { base } = useTheme();
  return <Pressable testID="preview-motion" accessibilityRole="switch" accessibilityState={{ checked: enabled }}
    accessibilityLabel="Include motion and sound" onPress={toggle}
    style={({ pressed }) => [base.action, s.motion, { left: paddingLeft + 14, top: paddingTop + 8 }, pressed && base.pressed]}>
    <SymbolView name={enabled ? 'livephoto' : 'livephoto.slash'} type="hierarchical" size={24} tintColor={cameraControl.ink} />
  </Pressable>;
}

function DraftPreview({ preview, photos, finish, restoreInput, toggleMotion, canSendMotionPhotos, ...qualityProps }: QualityProps & {
  preview: Preview; photos: PreparedPick[]; restoreInput: () => void; finish: (remove?: string) => void;
}) {
  const [page, select] = useState({ key: preview.initial, slot: 0 });
  const [controls, show] = useState(true);
  const [ready, setReady] = useState(false);
  const reveal = useCallback(() => setReady(true), []);
  const destination = useCallback((id: string) => preview.frames.get(id) ?? null, [preview]);
  const requestClose = useRef<(() => void) | null>(null);
  const removing = useRef<string | undefined>(undefined);
  const [editor, setEditor] = useState<{ current: PreparedPick; photos: PreparedPick[] }>();
  const closeEditor = () => setEditor(undefined);
  const index = photos.findIndex(item => item.id === page.key);
  // A changed selection or a completed swipe invalidates this editor. Never
  // transfer a staged choice to a new page or to a late picker result.
  const choosing = !!editor && editor.current === photos[index] && editor.photos.length === photos.length
    && editor.photos.every((photo, i) => photo === photos[i]);
  if (editor && !choosing) setEditor(undefined);
  useEffect(() => {
    if (index < 0) finish();
  }, [index, finish]);
  if (index < 0) return null;
  const current = photos[index];
  const status = qualityStatus(current);
  const quality = status && <QualityButton description={status.description} open={() => setEditor({ current, photos })} />;
  // Keep the off action available if a node capability is lost mid-draft.
  const motion = current.source?.motionAvailable && !current.asFile && !current.botPhotoRevision &&
    (canSendMotionPhotos || current.includeMotion) && <MotionButton enabled={!!current.includeMotion} toggle={() => toggleMotion(current)} />;
  return (
    <DraftOverlay close={() => choosing ? closeEditor() : requestClose.current?.()}>
      <View style={s.root} accessibilityElementsHidden={choosing}
        importantForAccessibility={choosing ? 'no-hide-descendants' : 'auto'}>
        <MediaViewer ready={ready} revealMedia={reveal} destination={destination} page={page} select={select}
        finish={() => finish(removing.current)} controls={controls} show={show}
        count={photos.length} index={index} image={photos[index].image}
        entries={[photos[index - 1], photos[index], photos[index + 1]].map(pick => pick && { key: pick.id, pick })}
        draft={{ requestClose, quality, motion, choosing, remove: id => { removing.current = id; }, restoreInput: Platform.OS === 'ios' ? restoreInput : undefined }} />
      </View>
      {choosing && <QualitySheet photos={photos} current={current} close={closeEditor} {...qualityProps} />}
    </DraftOverlay>
  );
}

function DraftOverlay({ children, close }: { children: React.ReactNode; close: () => void }) {
  // Keep UIKit's first responder in the same presentation so the input
  // controller can rise in step with the preview returning to its thumbnail.
  const content = <GestureHandlerRootView style={s.root}>{children}</GestureHandlerRootView>;
  if (Platform.OS === 'ios') return <FullWindowOverlay>{content}</FullWindowOverlay>;
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      {content}
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  motion: { position: 'absolute',
    ...Platform.select({
      ios: { shadowOpacity: 0.5, shadowRadius: 1, shadowOffset: { width: 0, height: 0 }, shadowColor: cameraControl.backdrop },
      android: { backgroundColor: mediaControl.fill },
    }) },
  crop: { overflow: 'hidden' },
  strip: { position: 'absolute', top: 0, left: 0, right: 0 },
  content: { paddingTop: 6, paddingHorizontal: 6, gap: 6 },
  thumb: { flex: 1, borderRadius: radius, overflow: 'hidden' },
  upperOrder: { top: 6 },
  lowerOrder: { bottom: 6 },
  order: { position: 'absolute', left: 6, width: 21, height: 21, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: mediaControl.ink },
  number: { fontSize: 12, fontWeight: '700' },
  video: { position: 'absolute', bottom: 6, right: 6, borderRadius: 11, backgroundColor: mediaControl.fill, maxWidth: '94%',
    minWidth: 22, height: 22, paddingHorizontal: 5, flexDirection: 'row', gap: 2, alignItems: 'center', justifyContent: 'center' },
  badge: { color: mediaControl.ink, fontSize: 11, fontWeight: '600', flexShrink: 1 },
  hit: { position: 'absolute', right: 0, top: 0, width: 44, height: 44, padding: 6, alignItems: 'flex-end' },
  remove: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: mediaControl.fill },
});
