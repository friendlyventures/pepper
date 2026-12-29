import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Linking, requireNativeComponent, StyleSheet, Text, TextInput, View, type ViewProps } from 'react-native';
import { mapPinInk } from '../../../../packages/brand/themes';
import { isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { locationMapsUrl, type SharedLocation } from '../../../mobile/location';
import type { Message } from '../../../mobile/model';
import { bubbleInsets } from '../../shared/transcript';
import { locationCardSize, locationMapSize, OpenLocation, useLocationDetails } from '../../shared/useLocationViewer';
import { MediaInView } from './Clips';
import { Button, Glyph, MacPressable, Note, s, TitleBarHeight, useColors } from './ui';

export const MapPreviewsEnabled = React.createContext(false);
const LocationPreview = requireNativeComponent<ViewProps & {
  scene: { latitude: number; longitude: number; dark: boolean };
  active: boolean;
}>('PepperLocationPreview');

const LocationMap = requireNativeComponent<ViewProps & {
  scene: { latitude: number; longitude: number; revision: number };
  pinColor: string;
  darkMap: boolean;
}>('PepperLocationMap');

export function LocationCard({ message, point, color, disabled, hasHeader }: {
  message: Message; point: SharedLocation; color: string; disabled: boolean; hasHeader: boolean;
}) {
  const open = useContext(OpenLocation);
  const c = useColors();
  const { title, coordinates, subtitle, countdown } = useLocationDetails(point);
  const enabled = useContext(MapPreviewsEnabled);
  const inView = useContext(MediaInView);
  const dark = isDarkTheme(useAppearance().active);
  const { width, height } = locationCardSize;
  const { paddingHorizontal } = bubbleInsets;
  return <MacPressable disabled={disabled} focusable={!disabled} accessibilityRole="button"
    accessibilityLabel={[title, countdown, subtitle, point.expiresAt && coordinates, 'View map'].filter(Boolean).join(', ')}
    onPress={() => open(message)}
    style={({ pressed }) => ({ cursor: 'pointer', opacity: pressed ? 0.76 : 1 })}>
    <View pointerEvents="none" style={{ height, overflow: 'hidden', alignItems: 'center', backgroundColor: c.panel,
      borderTopLeftRadius: hasHeader ? 0 : 15, borderTopRightRadius: hasHeader ? 0 : 15 }}>
      {!!point.expiresAt && <Text numberOfLines={1} style={{ color: c.text, fontSize: 12, top: height / 2 + 4 }}>{coordinates}</Text>}
      <LocationPreview style={StyleSheet.absoluteFill} active={enabled && inView}
        scene={{ latitude: point.latitude, longitude: point.longitude, dark }} />
      <View style={[s.center, { position: 'absolute', top: height / 2 - 37,
        width: 32, height: 32, borderRadius: 16, borderBottomRightRadius: 3, borderWidth: 2,
        borderColor: mapPinInk, backgroundColor: c.primary, transform: [{ rotate: '45deg' }] }]}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: mapPinInk }} />
      </View>
      <Text style={{ position: 'absolute', left: 7, bottom: 6, color: c.text, fontSize: 11, fontWeight: '600',
        backgroundColor: c.panel, borderRadius: 4, paddingHorizontal: 3 }}>Maps</Text>
    </View>
    <View style={[s.row, { gap: 6, paddingTop: 6, paddingHorizontal }]}>
      <Text numberOfLines={1} style={{ color, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>{title}</Text>
      {!!countdown && <Text style={{ color, fontSize: 12 }}>{countdown}</Text>}
      <View style={s.fill} />
      <Glyph name="chevron.right" color={color} size={11} />
    </View>
    {/* The caption sets the natural width. A wider reply or forward can still stretch the map. */}
    <Text numberOfLines={1} style={{ width: width + 2 * paddingHorizontal, maxWidth: '100%',
      paddingHorizontal, color, opacity: 0.8, fontSize: 12, paddingTop: 2 }}>{subtitle}</Text>
  </MacPressable>;
}

export function LocationViewer({ point, close }: { point: SharedLocation; close: () => void }) {
  const c = useColors();
  const darkMap = isDarkTheme(useAppearance().active);
  const [revision, recenter] = useState(0);
  const top = useContext(TitleBarHeight);
  // On macOS Dimensions can report the display rather than the chat window.
  const [size, setSize] = useState<ReturnType<typeof locationMapSize>>();
  const { title, coordinates, subtitle, countdown } = useLocationDetails(point);
  const closeButton = useRef<View>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const prior = TextInput.State.currentlyFocusedInput();
    prior?.blur();
    return () => prior?.focus();
  }, []);
  const ready = !!size;
  useLayoutEffect(() => { if (ready) closeButton.current?.focus(); }, [ready]);
  return <View accessibilityViewIsModal onLayout={({ nativeEvent: { layout } }) => {
    setSize(locationMapSize(layout.width, layout.height - top));
  }} style={[StyleSheet.absoluteFill, s.center, { paddingTop: top, backgroundColor: '#16162c47' }]}>
    <MacPressable focusable={false} accessibilityLabel="Dismiss map" style={StyleSheet.absoluteFill} onPress={close} />
    {size && <View style={{ width: size.width, backgroundColor: c.panel, borderRadius: 20, shadowColor: 'black',
      shadowOpacity: 0.2, shadowRadius: 20, shadowOffset: { width: 0, height: 8 } }}>
      <View style={[s.row, { gap: 10, paddingHorizontal: 14, paddingVertical: 10 }]}>
        <View style={s.fill}>
          <Text style={{ fontSize: 16, color: c.text, fontWeight: '600' }}>{title}</Text>
          <Note>{[subtitle, countdown].filter(Boolean).join(' · ')}</Note>
        </View>
        <MacPressable accessibilityLabel="Center on pin" accessibilityRole="button" focusable
          highlight={c.selection} onPress={() => recenter(n => n + 1)}
          style={[s.center, { width: 30, height: 30, borderRadius: 15, backgroundColor: c.surface }]}>
          <Glyph name="scope" color={c.text} size={16} />
        </MacPressable>
        <MacPressable accessibilityLabel="Close map" accessibilityRole="button" focusable ref={closeButton}
          highlight={c.selection} onPress={close} style={[s.center, { width: 30, height: 30, borderRadius: 15, backgroundColor: c.surface }]}>
          <Glyph name="xmark" color={c.text} size={13} />
        </MacPressable>
      </View>
      <LocationMap style={size} darkMap={darkMap} pinColor={c.primary}
        scene={{ latitude: point.latitude, longitude: point.longitude, revision }} />
      <View style={{ padding: 12, gap: 6 }}>
        {!!point.expiresAt && <Text selectable style={{ color: c.muted, fontSize: 12, textAlign: 'center' }}>{coordinates}</Text>}
        {failed && <Note error>Couldn’t open Maps.</Note>}
        <Button primary label="Open in Maps" onPress={() => {
          setFailed(false);
          void Linking.openURL(locationMapsUrl(point, 'apple')).catch(() => setFailed(true));
        }} />
      </View>
    </View>}
  </View>;
}
