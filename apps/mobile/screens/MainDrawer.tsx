import { useRouter } from 'expo-router';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { BackHandler, FlatList, I18nManager, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { clamp, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { avatarRail } from '../chatPanes';
import { useChat } from '../chatContext';
import type { Person } from '../model';
import { useCover } from './CallMenu';
import { useScreen } from './Screen';
import { type SFSymbol, SymbolView } from './symbols';
import { mediaControl, themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

type Props = {
  close: () => void; open: (person: Person) => void; share: () => void; newGroup: () => void;
};

const direction = I18nManager.isRTL ? -1 : 1;

// The list stays mounted in its original pane. A collapsed avatar rail
// cannot contain the menu, so only then does the detail move with it.
export function MainDrawer({ visible, listWidth, children, detail, style, ...actions }: Props & {
  visible: boolean; listWidth: number; children: ReactNode; detail: ReactNode; style?: ViewStyle;
}) {
  const { s, base } = useStyles();
  const { fold } = useScreen();
  const [width, setWidth] = useState(listWidth);
  const [retained, setRetained] = useState(false);
  const shown = visible || retained;
  if (visible && !retained) setRetained(true);
  const progress = useSharedValue(0);
  const reduced = useReducedMotion();
  const compact = !!listWidth && width === avatarRail;
  const distance = Math.max(0, Math.min(300, (compact || (listWidth && fold) ? listWidth : width) - 48));
  const duration = reduced ? 0 : 220;
  useLayoutEffect(() => {
    if (!shown) return;
    progress.set(withTiming(visible ? 1 : 0, { duration }, finished => {
      if (finished && !visible) scheduleOnRN(setRetained, false);
    }));
  }, [visible, shown, duration, progress]);
  const listMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: compact ? 0 : direction * distance * progress.get() }],
  }));
  const rowMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: compact ? direction * distance * progress.get() : 0 }],
  }));
  const close = actions.close;
  const swipe = usePanGesture({
    enabled: visible && distance > 0, maxPointers: 1, activeOffsetX: -10 * direction, failOffsetY: [-10, 10],
    onUpdate: event => {
      'worklet';
      progress.set(clamp(1 + direction * event.translationX / distance, 0, 1));
    },
    onDeactivate: event => {
      'worklet';
      if (!event.canceled && (progress.get() < 0.65 || direction * event.velocityX < -500)) scheduleOnRN(close);
      else progress.set(withTiming(1, { duration }));
    },
  });
  return <View style={[base.screen, style, shown && s.clip]}>
    {shown && <DrawerPanel {...actions} width={distance} />}
    <Animated.View style={[s.rowFrame, rowMotion]} pointerEvents="box-none"
      accessibilityElementsHidden={shown} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}>
      {children && <View style={[listWidth ? s.sidebar : s.flex, shown && s.clip]} pointerEvents="box-none"
        onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        <Animated.View style={[s.rowFrame, listMotion]}>{children}</Animated.View>
      </View>}
      {detail}
    </Animated.View>
    {shown && !visible && <View collapsable={false} style={StyleSheet.absoluteFill} />}
    {shown && <GestureDetector gesture={swipe}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss menu"
      onPress={close} style={[s.dismiss, { start: distance }]} /></GestureDetector>}
  </View>;
}

function DrawerPanel({ close, open, share, newGroup, width }: Props & { width: number }) {
  const [directory, setDirectory] = useState(false);
  const router = useRouter();
  const { account, calls, requests, groups, contacts } = useChat();
  const { topBar, bottom } = useScreen();
  const { s, color, base } = useStyles();
  const saved = contacts.find(person => person.saved && !person.deleted);
  const people = directory ? contacts.filter(person => !person.deleted && !person.saved && !person.group && !person.bot)
    .sort((a, b) => a.name.localeCompare(b.name)) : [];
  const back = () => setDirectory(false);
  function visit(action: () => void) {
    close();
    action();
  }
  function item(icon: SFSymbol, title: string, action: () => void, id: string, detail?: string) {
    return <Pressable accessibilityRole="button" testID={id} onPress={action}
      accessibilityLabel={title} accessibilityValue={detail ? { text: detail } : undefined}
      style={({ pressed }) => [s.row, pressed && s.pressed]}>
      <SymbolView name={icon} size={22} tintColor={color.muted} />
      <Text style={s.label}>{title}</Text>
      {detail && <Text style={s.count}>{detail}</Text>}
    </Pressable>;
  }
  // Don't insert an extra row while someone is reaching for Contacts.
  // Opening the drawer again picks up capabilities learned since then.
  const [showCalls] = useState(!!calls);
  const dismiss = directory ? back : close;
  const covered = useCover(dismiss);
  useLayoutEffect(() => {
    if (covered) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { dismiss(); return true; });
    return () => subscription.remove();
  }, [covered, dismiss]);
  return <View testID="main-drawer" accessibilityViewIsModal={!covered} onAccessibilityEscape={dismiss}
    style={[s.drawer, { width, paddingTop: topBar?.marginTop, paddingBottom: bottom }]}>
    {directory ? <>
      <View style={s.bar}>
        <IconButton name="chevron.left" label="Back to main menu" onPress={back} />
        <Text accessibilityRole="header" style={[base.title, s.flex]}>Contacts</Text>
        <IconButton name="xmark" label="Close" onPress={close} />
      </View>
      <FlatList {...noScrollIndicators} data={people} keyboardShouldPersistTaps="always"
        contentInsetAdjustmentBehavior="never" keyExtractor={person => person.id}
        ListHeaderComponent={requests ? <View style={s.links}>
          {item('person.badge.plus', 'Add contact', () => visit(requests.add), 'add-contact')}
          {item('square.and.arrow.up', 'Share my contact', () => visit(share), 'share-my-contact')}
        </View> : undefined}
        ListEmptyComponent={<Text style={[base.copy, s.empty]}>No contacts yet</Text>}
        renderItem={({ item: person }) => <Pressable accessibilityRole="button"
          onPress={() => visit(() => open(person))} style={({ pressed }) => [s.row, pressed && s.pressed]}>
          <Avatar person={person} size={36} />
          <Text style={s.label}>{person.name}</Text>
        </Pressable>} />
    </> : <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
      <Pressable accessibilityRole="button" accessibilityLabel="My Profile" accessibilityValue={{ text: account.name }}
        testID="open-profile" onPress={() => visit(() => router.push({ pathname: '/profile', params: { fromPins: '1' } }))}
        style={({ pressed }) => [s.row, s.identity, pressed && s.pressed]}>
        <Avatar person={account} size={48} />
        <View style={s.flex}>
          <Text style={base.title} numberOfLines={2}>{account.name}</Text>
          <Text style={base.copy}>My Profile</Text>
        </View>
        <SymbolView name="chevron.right" size={15} tintColor={color.muted} />
      </Pressable>
      {saved && item('bookmark.fill', 'Saved Messages', () => visit(() => open(saved)), 'open-saved-messages')}
      {showCalls && calls && item('phone', 'Calls', () => visit(calls.openHistory), 'open-calls',
        calls.missed > 0 ? `${calls.missed} missed` : undefined)}
      {item('person.2.fill', 'Contacts', () => setDirectory(true), 'open-contacts')}
      {groups && item('person.badge.plus', 'New group', () => visit(newGroup), 'new-group')}
      {item('gearshape', 'Settings', () => visit(() => router.navigate('/settings')), 'open-settings')}
    </ScrollView>}
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  rowFrame: { flex: 1, flexDirection: 'row' },
  sidebar: { zIndex: 1 },
  clip: { overflow: 'hidden' },
  drawer: { position: 'absolute', start: 0, top: 0, bottom: 0, backgroundColor: color.background },
  dismiss: { position: 'absolute', top: 0, bottom: 0, end: 0, backgroundColor: mediaControl.fill, opacity: 0.23 },
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 52, paddingVertical: 8, paddingHorizontal: 18 },
  identity: { minHeight: 86, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line, marginBottom: 8 },
  links: { paddingBottom: 8, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  label: { flex: 1, fontSize: 17, fontWeight: '500', color: color.text },
  count: { color: color.primary, fontSize: 14, maxWidth: '50%' },
  empty: { padding: 18 },
  pressed: { backgroundColor: color.selection },
}));
