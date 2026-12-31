import { useIsFocused, useRouter } from 'expo-router';
import { createContext, type ReactNode, use, useLayoutEffect, useState } from 'react';
import { BackHandler, FlatList, I18nManager, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { clamp, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { avatarRail } from '../chatPanes';
import { useChat } from '../chatContext';
import type { Person } from '../model';
import { useCover } from './CallMenu';
import { newChatContacts } from './recipients';
import { useScreen } from './Screen';
import { type SFSymbol, SymbolView } from './symbols';
import { cameraControl, themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

type Props = {
  contactsVisit?: number;
  visit: (action: () => void) => void;
  history: () => void; close: () => void; open: (person: Person) => void; share: () => void; newGroup: () => void;
};

const corner = 34;
const direction = I18nManager.isRTL ? -1 : 1;

type Fade = ReturnType<typeof useAnimatedStyle<{ opacity: number }>>;
const DetailsStyle = createContext<Fade | undefined>(undefined);

// Keep row geometry and the avatar in place when only a sliver of the
// list is visible. Hide the whole preview instead of truncating it mid-word.
export function DrawerDetails({ style, children }: { style: ViewStyle; children: ReactNode }) {
  const fade = use(DetailsStyle);
  return <Animated.View style={[style, fade]}>{children}</Animated.View>;
}

// The list stays mounted in its original pane. A collapsed avatar rail
// cannot contain the menu, so only then does the detail move with it.
export function MainDrawer({ visible, listWidth, children, detail, style, ...actions }: Props & {
  visible: boolean; listWidth: number; children: ReactNode; detail: ReactNode; style?: ViewStyle;
}) {
  const { s, base, navigation } = useStyles();
  const { fold, paddingTop, topBar, belowStatusBar } = useScreen();
  // Extend the moving surface through the status area without shifting its content.
  const inset = belowStatusBar || topBar ? 0 : paddingTop;
  const [width, setWidth] = useState(listWidth);
  const [retained, setRetained] = useState(false);
  const shown = visible || retained;
  if (visible && !retained) setRetained(true);
  const progress = useSharedValue(0);
  const reduced = useReducedMotion();
  // A narrow sidebar doesn't have room for the menu plus a complete
  // pinned portrait. Translate the detail too, as on the avatar rail.
  const compact = !!listWidth && (width === avatarRail || (!fold && width < 340));
  const pane = compact || (listWidth && fold) ? listWidth : width;
  // In a full row of wide pin slots, the first pin sits 121pt before
  // center. Leave its 44pt radius and 8pt of breathing room in view.
  const reveal = compact ? 300 : clamp(Math.floor(pane / 2) + 121 - 44 - 8, 240, 300);
  const distance = Math.max(0, Math.min(reveal, pane - 48));
  const duration = reduced ? 0 : 220;
  useLayoutEffect(() => {
    if (!shown) return;
    progress.set(withTiming(visible ? 1 : 0, { duration }, finished => {
      if (finished && !visible) scheduleOnRN(setRetained, false);
    }));
  }, [visible, shown, duration, progress]);
  const corners = useAnimatedStyle(() => ({
    borderRadius: Math.min(corner, distance * progress.get()),
  }));
  const listMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: compact ? 0 : direction * distance * progress.get() }],
  }));
  const rowMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: compact ? direction * distance * progress.get() : 0 }],
  }));
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateX: direction * distance * progress.get() }],
  }));
  // Fade only the exterior shadow at the edge. A scrim would obscure the
  // pinned avatars as they slide through the open drawer's resting position.
  const dark = navigation.dark;
  const shadow = useAnimatedStyle(() => ({
    opacity: Math.min(1, distance * progress.get() / corner) * (dark ? 0.8 : 0.18),
  }));
  const details = useAnimatedStyle(() => ({
    opacity: clamp((1 - progress.get()) / 0.4, 0, 1),
  }));
  const start = useSharedValue(1);
  const close = actions.close;
  const swipe = usePanGesture({
    enabled: visible && distance > 0, maxPointers: 1, activeOffsetX: -10 * direction, failOffsetY: [-10, 10],
    onActivate: () => {
      'worklet';
      start.set(progress.get());
    },
    onUpdate: event => {
      'worklet';
      progress.set(clamp(start.get() + direction * event.translationX / distance, 0, 1));
    },
    onDeactivate: event => {
      'worklet';
      if (!event.canceled && (progress.get() < 0.65 || direction * event.velocityX < -500)) scheduleOnRN(close);
      else progress.set(withTiming(1, { duration }));
    },
  });
  const raised = shown && [s.raised, { paddingTop: inset }, corners];
  return <View style={[base.screen, style, shown && [s.clip, { marginTop: -inset }]]}>
    {shown && dark && <View pointerEvents="none" style={[s.depth, { width: distance + corner }]} />}
    {shown && <DrawerPanel key={actions.contactsVisit} {...actions} width={distance} inset={inset} />}
    {shown && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.shadow, motion, shadow, corners]} />}
    <Animated.View style={[s.rowFrame, rowMotion, compact ? raised : shown && { paddingTop: inset }]} pointerEvents={shown ? 'none' : 'box-none'}
      accessibilityElementsHidden={shown} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}>
      {children && <View style={[listWidth ? s.sidebar : s.flex, shown && !compact && [s.clip, { marginTop: -inset }]]} pointerEvents="box-none"
        onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        <Animated.View style={[s.rowFrame, listMotion, !compact && raised]}>
          <DetailsStyle.Provider value={shown && !compact ? details : undefined}>{children}</DetailsStyle.Provider>
        </Animated.View>
      </View>}
      {detail}
    </Animated.View>
    {shown && !visible && <View collapsable={false} style={StyleSheet.absoluteFill} />}
    {shown && <Animated.View style={[StyleSheet.absoluteFill, motion]}>
      <GestureDetector gesture={swipe}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss menu"
        onPress={close} style={s.flex} /></GestureDetector>
    </Animated.View>}
  </View>;
}

function DrawerPanel({ close, history, visit, open, share, newGroup, width, inset, contactsVisit }: Props & { width: number; inset: number }) {
  // Keep the menu under Contacts, including its native scroll offset. The
  // directory lives only for this drawer visit. Closing the menu resets it.
  const [directory, setDirectory] = useState<boolean | undefined>(contactsVisit ? true : undefined);
  const reduced = useReducedMotion();
  const progress = useSharedValue(directory ? 1 : 0);
  useLayoutEffect(() => {
    progress.set(withTiming(directory ? 1 : 0, { duration: reduced ? 0 : 200 }));
  }, [directory, progress, reduced]);
  const menuMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: -direction * width * 0.23 * progress.get() }],
  }));
  const directoryMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: direction * width * (1 - progress.get()) }],
  }));
  const router = useRouter();
  const { account, calls, requests, groups, contacts } = useChat();
  const { topBar, bottom } = useScreen();
  const { s, color, base } = useStyles();
  const saved = contacts.find(person => person.saved && !person.deleted);
  const people = directory === undefined ? [] : newChatContacts(contacts, '', true);
  const back = () => setDirectory(false);
  function item(icon: SFSymbol, title: string, action: () => void, id: string, detail?: string) {
    return <Pressable accessibilityRole="button" testID={id} onPress={action}
      accessibilityLabel={title} accessibilityValue={detail ? { text: detail } : undefined}
      style={({ pressed }) => [s.row, pressed && s.pressed]}>
      <SymbolView name={icon} size={21} tintColor={color.text} />
      <Text style={s.label}>{title}</Text>
      {detail && <Text style={s.count}>{detail}</Text>}
    </Pressable>;
  }
  // Don't insert an extra row while someone is reaching for Contacts.
  // Opening the drawer again picks up capabilities learned since then.
  const [showCalls] = useState(!!calls);
  const dismiss = directory ? back : close;
  const focused = useIsFocused();
  const covered = useCover(dismiss, focused) || !focused;
  useLayoutEffect(() => {
    if (covered) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { dismiss(); return true; });
    return () => subscription.remove();
  }, [covered, dismiss]);
  return <View testID="main-drawer" accessibilityViewIsModal={!covered} onAccessibilityEscape={dismiss}
    style={[s.drawer, { width, paddingTop: inset + (topBar?.marginTop ?? 0), paddingBottom: bottom }]}>
    <View style={[s.flex, s.clip]}>
      <Animated.View style={[s.flex, menuMotion]} pointerEvents={directory ? 'none' : 'auto'}
        accessibilityElementsHidden={!!directory} importantForAccessibility={directory ? 'no-hide-descendants' : 'auto'}>
        <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
          <Pressable accessibilityRole="button" accessibilityLabel="My Profile" accessibilityValue={{ text: account.name }}
            testID="open-profile" onPress={() => visit(() => router.push({ pathname: '/profile', params: { fromMenu: '1' } }))}
            style={({ pressed }) => [s.row, s.identity, pressed && s.pressed]}>
            <Avatar person={account} size={48} />
            <View style={s.flex}>
              <Text style={base.title} numberOfLines={2}>{account.name}</Text>
              <Text style={base.copy}>My Profile</Text>
            </View>
            <SymbolView name="chevron.right" size={15} tintColor={color.muted} />
          </Pressable>
          {saved && item('bookmark.fill', 'Saved Messages', () => open(saved), 'open-saved-messages')}
          {showCalls && calls && item('phone', 'Calls', history, 'open-calls',
            calls.missed > 0 ? `${calls.missed} missed` : undefined)}
          {item('person.2.fill', 'Contacts', () => setDirectory(true), 'open-contacts')}
          {groups && item('person.badge.plus', 'New group', newGroup, 'new-group')}
          {item('gearshape', 'Settings', () => visit(() => router.push({ pathname: '/settings', params: { fromMenu: '1' } })), 'open-settings')}
        </ScrollView>
      </Animated.View>
      {directory !== undefined && <Animated.View style={[StyleSheet.absoluteFill, base.screen, directoryMotion]}
        pointerEvents={directory ? 'auto' : 'none'} accessibilityElementsHidden={!directory}
        importantForAccessibility={directory ? 'auto' : 'no-hide-descendants'}>
        <View style={s.bar}>
          <IconButton name="chevron.left" label="Back to main menu" onPress={back} />
          <Text accessibilityRole="header" style={[base.title, s.flex]}>Contacts</Text>
          <IconButton name="xmark" label="Close" onPress={close} />
        </View>
        <FlatList {...noScrollIndicators} data={people} keyboardShouldPersistTaps="always"
          contentInsetAdjustmentBehavior="never" keyExtractor={person => person.id}
          ListHeaderComponent={requests ? <View style={s.links}>
            {item('person.badge.plus', 'Add contact', requests.add, 'add-contact')}
            {item('square.and.arrow.up', 'Share my contact', share, 'share-my-contact')}
          </View> : undefined}
          ListEmptyComponent={<Text style={[base.copy, s.empty]}>No contacts yet</Text>}
          renderItem={({ item: person }) => <Pressable accessibilityRole="button"
            onPress={() => open(person)} style={({ pressed }) => [s.row, pressed && s.pressed]}>
            <Avatar person={person} size={36} />
            <Text style={s.label}>{person.name}</Text>
          </Pressable>} />
      </Animated.View>}
    </View>
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  rowFrame: { flex: 1, flexDirection: 'row' },
  sidebar: { zIndex: 1 },
  clip: { overflow: 'hidden' },
  depth: { position: 'absolute', start: 0, top: 0, bottom: 0, backgroundColor: cameraControl.backdrop, opacity: 0.25 },
  drawer: { position: 'absolute', start: 0, top: 0, bottom: 0 },
  raised: { borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.background },
  shadow: { borderCurve: 'continuous',
    boxShadow: [{ offsetX: -3 * direction, offsetY: 0, blurRadius: 24, color: cameraControl.backdrop }] },
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingVertical: 8, paddingHorizontal: 18 },
  identity: { minHeight: 86, gap: 12, marginBottom: 6 },
  links: { paddingBottom: 8, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  label: { flex: 1, fontSize: 17, fontWeight: '500', color: color.text },
  count: { color: color.primary, fontSize: 14, maxWidth: '50%' },
  empty: { padding: 18 },
  pressed: { backgroundColor: color.selection },
}));
