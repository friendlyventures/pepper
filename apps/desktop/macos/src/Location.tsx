import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Linking, requireNativeComponent, StyleSheet, Text, TextInput, View, type ViewProps } from 'react-native';
import { mapPinInk } from '../../../../packages/brand/themes';
import { isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { locationMapsUrl, type SharedLocation } from '../../../mobile/location';
import type { Message, Person } from '../../../mobile/model';
import { bubbleInsets } from '../../shared/transcript';
import { locationCardSize, locationMapSize, OpenLocation, useLocationDetails } from '../../shared/useLocationViewer';
import { MediaInView } from './Clips';
import { Avatar, Button, focusMacControl, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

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

// The tip floats above a dot at the exact map center. Keep faces in Pepper,
// outside the map provider, including when a live share has ended.
function Pin({ person }: { person?: Person }) {
  const c = useColors();
  return <View style={{ position: 'absolute', top: '50%', alignItems: 'center', width: 40 }}>
    <View style={{ top: -5, width: 10, height: 10, borderRadius: 5, backgroundColor: c.primary,
      borderColor: mapPinInk, borderWidth: 1.5 }} />
    <View style={[s.center, { position: 'absolute', top: -52, width: 38, height: 38,
      borderRadius: 19, borderBottomRightRadius: 4, transform: [{ rotate: '45deg' }],
      backgroundColor: person ? mapPinInk : c.primary, shadowColor: 'black', shadowOpacity: 0.25,
      shadowRadius: 3, shadowOffset: { width: 1, height: 1 } }]}>
      <View style={{ transform: [{ rotate: '-45deg' }] }}>
        {person ? <Avatar person={person} size={34}/> : <Glyph name="mappin" color={mapPinInk} size={25}/>}
      </View>
    </View>
  </View>;
}

export function LocationCard({ message, point, color, disabled, hasHeader, mine, end, hasFooter }: {
  message: Message; point: SharedLocation; color: string; disabled: boolean; hasHeader: boolean;
  mine: boolean; end: boolean; hasFooter: boolean;
}) {
  const open = useContext(OpenLocation);
  const c = useColors();
  const { title, coordinates, subtitle, countdown, person } = useLocationDetails(point, message.sender);
  const enabled = useContext(MapPreviewsEnabled);
  const inView = useContext(MediaInView);
  const dark = isDarkTheme(useAppearance().active);
  const { width, height } = locationCardSize;
  const bottom = !point.expiresAt && !hasFooter;
  return <MacPressable disabled={disabled} focusable={!disabled} accessibilityRole="button"
    accessibilityLabel={[title, countdown, subtitle, point.expiresAt && coordinates, 'View map'].filter(Boolean).join(', ')}
    onPress={() => open(message)}
    style={({ pressed }) => ({ width, maxWidth: '100%', padding: 2,
      marginBottom: bottom ? -bubbleInsets.paddingVertical : 0, cursor: 'pointer', opacity: pressed ? 0.76 : 1 })}>
    <View pointerEvents="none" style={{ height, overflow: 'hidden', alignItems: 'center', backgroundColor: c.panel,
      borderTopLeftRadius: hasHeader ? 0 : 13, borderTopRightRadius: hasHeader ? 0 : 13,
      borderBottomLeftRadius: !bottom ? 0 : !mine && end ? 3 : 13,
      borderBottomRightRadius: !bottom ? 0 : mine && end ? 3 : 13 }}>
      <Text numberOfLines={1} style={{ color: c.text, fontSize: 12, top: height / 2 + 11 }}>{coordinates}</Text>
      <LocationPreview style={StyleSheet.absoluteFill} active={enabled && inView}
        scene={{ latitude: point.latitude, longitude: point.longitude, dark }} />
      <Pin person={person}/>
      <Text style={{ position: 'absolute', left: 7, bottom: 6, color: c.text, fontSize: 11, fontWeight: '600',
        backgroundColor: c.panel, borderRadius: 4, paddingHorizontal: 3 }}>Maps</Text>
    </View>
    {!!point.expiresAt && <View style={[s.row, { gap: 7, paddingTop: 7, paddingHorizontal: 9 }]}>
      <Text numberOfLines={1} style={{ color, fontSize: 13, fontWeight: '600', flexShrink: 1 }}>{title}</Text>
      <View style={s.fill} />
      {!!countdown && <Text style={{ color, opacity: 0.85, fontSize: 12 }}>{countdown}</Text>}
    </View>}
  </MacPressable>;
}

export function LocationViewer({ point, close, sender, reduceMotion }: {
  point: SharedLocation; close: () => void; sender?: string; reduceMotion: boolean;
}) {
  const c = useColors();
  const darkMap = isDarkTheme(useAppearance().active);
  const [revision, recenter] = useState(0);
  const top = useContext(TitleBarHeight);
  // On macOS Dimensions can report the display rather than the chat window.
  const [size, setSize] = useState<ReturnType<typeof locationMapSize>>();
  const { title, coordinates, subtitle, countdown, person } = useLocationDetails(point, sender);
  const closeButton = useRef<View>(null);
  const [failed, setFailed] = useState(false);
  const [progress] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));
  useLayoutEffect(() => {
    const prior = TextInput.State.currentlyFocusedInput();
    prior?.blur();
    return () => prior?.focus();
  }, []);
  const ready = !!size;
  useLayoutEffect(() => {
    if (!ready) return;
    focusMacControl(closeButton.current);
    if (reduceMotion) return progress.setValue(1);
    const motion = Animated.timing(progress, { toValue: 1, duration: 190, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    motion.start();
    return () => motion.stop();
  }, [ready, reduceMotion, progress]);
  const detail = { color: c.muted, fontSize: 12, lineHeight: 16 };
  const circle = { width: 34, height: 34, borderRadius: 17, backgroundColor: c.surface };
  return <View accessibilityViewIsModal testID="location-sheet" onLayout={({ nativeEvent: { layout } }) => {
    setSize(locationMapSize(layout.width, layout.height - top));
  }} style={[StyleSheet.absoluteFill, s.center, { paddingTop: top, backgroundColor: '#16162c47' }]}>
    <MacPressable focusable={false} accessibilityLabel="Dismiss map" style={StyleSheet.absoluteFill} onPress={close} />
    {size && <Animated.View style={{ width: size.width, shadowColor: 'black', shadowOpacity: 0.2,
      shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }),
      transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }}>
      <View style={{ overflow: 'hidden', borderRadius: 20, backgroundColor: c.panel }}>
        <LocationMap style={size} darkMap={darkMap} pinColor={c.primary}
          scene={{ latitude: point.latitude, longitude: point.longitude, revision }} />
        <MacPressable accessibilityLabel="Close map" accessibilityRole="button" focusable ref={closeButton}
          highlight={c.selection} onPress={close} style={[s.center, circle, { position: 'absolute', left: 12, top: 12,
            backgroundColor: c.panel, shadowColor: 'black', shadowOpacity: 0.18, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } }]}>
          <Glyph name="xmark" color={c.text} size={14} />
        </MacPressable>
        <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, gap: 7 }}>
          <View style={[s.row, { gap: 10 }]}>
            {person ? <Avatar person={person} size={36}/> : <View style={[s.center, circle]}>
              <Glyph name="mappin" color={c.primary} size={20}/>
            </View>}
            <View style={s.fill}>
              <Text numberOfLines={1} style={{ fontSize: 15, lineHeight: 18, color: c.text, fontWeight: '600' }}>{person?.name || title}</Text>
              {!!point.expiresAt && <Text numberOfLines={1} style={detail}>{[title, countdown].filter(Boolean).join(' · ')}</Text>}
              {!!point.expiresAt && <Text numberOfLines={1} style={detail}>{subtitle}</Text>}
              <Text selectable style={detail}>{coordinates}</Text>
            </View>
            <MacPressable accessibilityLabel="Center on pin" accessibilityRole="button" focusable
              highlight={c.selection} onPress={() => recenter(n => n + 1)} style={[s.center, circle]}>
              <Glyph name="scope" color={c.primary} size={18} />
            </MacPressable>
          </View>
          {failed && <Text style={[detail, { color: c.error }]}>Couldn’t open Maps.</Text>}
          <Button primary label="Open in Maps" style={{ borderRadius: 17, minHeight: 34 }} onPress={() => {
            setFailed(false);
            void Linking.openURL(locationMapsUrl(point, 'apple')).catch(() => setFailed(true));
          }} />
        </View>
      </View>
    </Animated.View>}
  </View>;
}
