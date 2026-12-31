import React, { useContext, useEffect, useLayoutEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { isLightPalette } from '../../../mobile/appearance';
import { useChat } from '../../../mobile/chatContext';
import { historyLabel } from '../../shared/useCalls';
import { Avatar, focusMacControl, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

export type MenuPanel = 'profile' | 'settings' | 'contacts' | 'newGroup';
export type MenuDestination = MenuPanel | 'saved' | 'calls';
const width = 274;
const easeOutCirc = Easing.out(Easing.circle);

export function MenuButton({ expanded, show }: { expanded: boolean; show: () => void }) {
  const c = useColors();
  return <MacPressable accessibilityRole="button" accessibilityLabel="Menu" accessibilityState={{ expanded }}
    focusable highlight={c.surface} idleOpacity={0.7} onPress={show}
    style={[s.center, { width: 32, height: 32, borderRadius: 16, cursor: 'pointer' }]}>
    <View pointerEvents="none" style={{ gap: 3.5 }}>
      {[0, 1, 2].map(i => <View key={i} style={{ width: 18, height: 1.5, borderRadius: 0.75, backgroundColor: c.muted }} />)}
    </View>
  </MacPressable>;
}

export function SidebarMenu({ close, afterClose, covered, split, available }: {
  covered: boolean; split: boolean; available: number;
  close: (target?: MenuDestination) => void; afterClose?: () => void;
}) {
  const c = useColors();
  const titleBar = useContext(TitleBarHeight);
  const { account, contacts, requests, groups, calls, connection } = useChat();
  const saved = contacts.find(p => p.saved);
  const [reduce, setReduce] = useState<boolean>();
  const [offset] = useState(() => new Animated.Value(-width));
  const callsRow = React.useRef<View>(null);
  const wasCovered = React.useRef(false);
  useLayoutEffect(() => {
    if (wasCovered.current && !covered) focusMacControl(callsRow.current);
    wasCovered.current = covered;
  }, [covered]);
  const [shade] = useState(() => new Animated.Value(0));

  useEffect(() => {
    let live = true;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduce(value); },
      () => { if (live) setReduce(true); });
    return () => { live = false; sub.remove(); };
  }, []);

  useLayoutEffect(() => {
    if (reduce === undefined) return;
    if (reduce) {
      offset.setValue(0);
      shade.setValue(1);
      afterClose?.();
      return;
    }
    // Reverse from the current position even when dismissed during entry.
    const timing = { duration: 200, useNativeDriver: false, easing: easeOutCirc };
    const animation = Animated.parallel([
      Animated.timing(offset, { ...timing, toValue: afterClose ? -width : 0 }),
      Animated.timing(shade, { ...timing, toValue: afterClose ? 0 : 1, easing: afterClose ? Easing.linear : easeOutCirc }),
    ]);
    animation.start(({ finished }) => { if (finished) afterClose?.(); });
    return () => animation.stop();
  }, [offset, shade, reduce, afterClose]);

  // The menu stays beneath the sliding history. On wide windows its
  // backdrop must release the neighboring conversation while Calls is open.
  const [visibility] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    const toValue = covered && split ? 0 : 1;
    if (reduce) return visibility.setValue(toValue);
    const animation = Animated.timing(visibility, { toValue, duration: 185, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [visibility, covered, split, reduce]);

  function item(panel: MenuDestination, title: string, icon: string) {
    return <MacPressable ref={panel === 'calls' ? callsRow : undefined} accessibilityRole="button" accessibilityLabel={title} focusable={!covered}
      highlight={c.surface} onPress={() => close(panel)}
      style={({ pressed }) => ({ cursor: 'pointer', backgroundColor: pressed ? c.selection : undefined })}>
      <View pointerEvents="none" style={[s.row, { height: 42, paddingHorizontal: 20, gap: 16 }]}>
        <Glyph name={icon} size={20} color={c.muted} />
        <Text style={{ fontSize: 14, fontWeight: '500', color: c.text }}>{title}</Text>
      </View>
    </MacPressable>;
  }
  return <Animated.View pointerEvents={covered ? 'none' : 'auto'} accessibilityElementsHidden={covered}
    style={[StyleSheet.absoluteFill, { top: titleBar, paddingRight: 48, overflow: 'hidden' }]}
    accessibilityViewIsModal={!covered}>
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill,
      { opacity: Animated.multiply(shade, visibility), backgroundColor: isLightPalette(c) ? '#00000066' : '#0000008a' }]} />
    <MacPressable focusable={false} accessibilityLabel="Dismiss menu" onPress={() => close()} style={StyleSheet.absoluteFill} />
    <Animated.View style={{ flex: 1, width: '100%', maxWidth: split ? Math.min(width, available) : width, backgroundColor: c.panel,
      transform: [{ translateX: offset }], shadowColor: 'black', shadowOffset: { width: 3, height: 0 },
      shadowOpacity: covered && split ? 0 : 0.18, shadowRadius: 10 }}>
      <MacPressable accessibilityRole="button" accessibilityLabel={'My Profile, ' + account.name} focusable={!covered}
        highlight={c.surface} onPress={() => close('profile')} style={{ cursor: 'pointer' }}>
        <View pointerEvents="none" style={[s.row, { padding: 18, gap: 12 }]}>
          <Avatar person={account} size={48} />
          <View style={[s.fill, { gap: 4 }]}>
            <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600', color: c.text }}>{account.name}</Text>
            <Text style={[s.note, { color: c.muted }]}>My Profile</Text>
          </View>
          <Glyph name="chevron.right" size={13} color={c.muted} />
        </View>
      </MacPressable>
      <View style={{ marginBottom: 8, height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />
      {saved && item('saved', saved.name, 'bookmark')}
      {connection !== 'revoked' && calls && item('calls', historyLabel(calls.missed), 'phone')}
      {requests && item('contacts', 'Contacts', 'person.2')}
      {groups && item('newGroup', 'New group', 'person.2.badge.plus')}
      {item('settings', 'Settings', 'gearshape')}
    </Animated.View>
  </Animated.View>;
}
