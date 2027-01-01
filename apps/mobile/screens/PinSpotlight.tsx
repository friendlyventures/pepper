import { SymbolView } from 'expo-symbols';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';

import { colorsById } from '../appearance';
import type { ChatMuteMenu } from '../chatMuteMenu';
import { pinActionLayout, type PinFrame } from '../pinActionLayout';
import { darkPinShade } from '../pinShadow';
import { useScreen } from './Screen';
import { chooseChatMute } from './chooseChatMute';
import { themedStyles } from './theme';
import { ControlSurface } from './ui';

const reveal = FadeIn.duration(140);
const release = FadeOut.duration(140);
const unfold = ZoomIn.withInitialValues({ transform: [{ scale: 0.88 }] }).springify().damping(23).stiffness(330);

export function PinShade({ band, reduced }: { band: PinFrame; reduced: boolean }) {
  const { navigation } = useStyles();
  // Keep the whole grid illuminated, including the slot being dragged toward.
  // Size once at pickup so the gradient never tracks individual pointer events.
  const x = Math.round(band.left + band.width / 2);
  const y = Math.round(band.top + band.height / 2);
  const rx = Math.round(band.width * 0.93 + 42);
  const ry = Math.round(band.height * 0.76 + 64);
  const shade = navigation.dark ? darkPinShade : ink;
  // FadeIn animates view opacity to 1. Keep the tint in the color stops.
  const [soft, mid, full] = navigation.dark ? ['0F', '5B', '78'] : ['07', '2E', '3D'];
  const backgroundImage = `radial-gradient(ellipse ${rx}px ${ry}px at ${x}px ${y}px, ${shade}00 48%, ${shade}${soft} 66%, ${shade}${mid} 90%, ${shade}${full} 100%)`;
  return <Animated.View style={[StyleSheet.absoluteFill, { backgroundImage }]}
    pointerEvents="none" entering={reduced ? undefined : reveal} exiting={reduced ? undefined : release} />;
}

type Actions = {
  frame: PinFrame; reduced: boolean; group: boolean; mute?: ChatMuteMenu;
  onDismiss: () => void; onProfile: () => void; onUnpin: () => void;
};

// Mount beside the list and conversation. Creating a new native window here
// would cancel the hold before it could turn into a drag.
export function PinActions({ frame, reduced, group, mute, onDismiss, onProfile, onUnpin }: Actions) {
  const { s, color } = useStyles();
  const screen = useScreen();
  const window = useWindowDimensions();
  const host = useRef<ComponentRef<typeof View>>(null);
  const [bounds, setBounds] = useState<PinFrame>();
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => { onDismiss(); return true; });
    return () => back.remove();
  }, [onDismiss]);
  const menu = bounds && pinActionLayout(frame, bounds, screen, window, mute ? 3 : 2);
  return <View ref={host} collapsable={false} style={s.overlay} accessibilityViewIsModal
    onAccessibilityEscape={onDismiss} onLayout={() => setBounds(host.current?.getBoundingClientRect())}>
    <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onDismiss} />
    {menu && <Animated.View entering={reduced ? undefined : reveal}
      style={{ position: 'absolute', left: menu.left, top: menu.top, width: menu.width }}>
      <Animated.View entering={reduced ? undefined : unfold}
        style={[s.menu, { transformOrigin: menu.origin }]} testID="pin-actions">
        <ControlSurface radius={22} fallback={color.panel} />
        <Pressable accessibilityRole="button" onPress={onProfile} testID="pin-view-profile"
          style={({ pressed }) => [s.row, { height: menu.rowHeight }, pressed && s.pressed]}>
          <Text style={s.label} maxFontSizeMultiplier={1.5}>{group ? 'View group' : 'View profile'}</Text>
          <SymbolView name={group ? { ios: 'person.2.fill', android: 'group' }
            : { ios: 'person.crop.circle', android: 'account_circle' }} size={20} tintColor={color.text} />
        </Pressable>
        <View style={[s.line, { top: 4 + menu.rowHeight }]} />
        <Pressable accessibilityRole="button" onPress={onUnpin} testID="pin-unpin"
          style={({ pressed }) => [s.row, { height: menu.rowHeight }, pressed && s.pressed]}>
          <Text style={s.label} maxFontSizeMultiplier={1.5}>Unpin</Text>
          <SymbolView name={{ ios: 'pin.slash', android: 'keep_off' }} size={20} tintColor={color.text} />
        </Pressable>
        {mute && <>
          <View style={[s.line, { top: 4 + 2 * menu.rowHeight }]} />
          <Pressable accessibilityRole="button" testID="pin-mute"
            onPress={() => {
              onDismiss();
              if (mute.muted) mute.choices[0].run();
              else chooseChatMute(mute);
            }}
            style={({ pressed }) => [s.row, { height: menu.rowHeight }, pressed && s.pressed]}>
            <Text style={s.label} maxFontSizeMultiplier={1.5}>{mute.muted ? 'Unmute' : 'Mute…'}</Text>
            <SymbolView name={{ android: mute.muted ? 'notifications' : 'notifications_off' }} size={20} tintColor={color.text} />
          </Pressable>
        </>}
      </Animated.View>
    </Animated.View>}
  </View>;
}

const ink = colorsById.ember.background;
const useStyles = themedStyles(({ color }) => {
  return StyleSheet.create({
    overlay: { ...StyleSheet.absoluteFill, zIndex: 10 },
    menu: { padding: 4, borderRadius: 22, boxShadow: `0 6px 24px ${ink}38` },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
      borderRadius: 18, paddingHorizontal: 14, gap: 10 },
    label: { color: color.text, fontSize: 16, flexShrink: 1 },
    pressed: { backgroundColor: color.primary + '1A' },
    line: { position: 'absolute', left: 18, right: 18, height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  });
});
