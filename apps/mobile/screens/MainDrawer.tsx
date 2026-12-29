import { useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, I18nManager, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { SlideInLeft, SlideInRight, useReducedMotion } from 'react-native-reanimated';

import { useChat } from '../chatContext';
import type { Person } from '../model';
import { CallLayer } from './CallMenu';
import { useScreen } from './Screen';
import { type SFSymbol, SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

type Props = {
  close: () => void; open: (person: Person) => void; share: () => void; newGroup: () => void;
  listWidth?: number;
};

export function MainDrawer({ close, open, share, newGroup, listWidth }: Props) {
  const [directory, setDirectory] = useState(false);
  const router = useRouter();
  const { account, calls, requests, groups, contacts } = useChat();
  const { paddingTop, paddingLeft, paddingRight, bottom, fold } = useScreen();
  const { s, color, base } = useStyles();
  const reduced = useReducedMotion();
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
  const entering = I18nManager.isRTL ? SlideInRight : SlideInLeft;
  return <CallLayer close={directory ? back : close}>
    <View pointerEvents="box-none" style={{ flex: 1, paddingLeft, paddingRight: paddingRight + 48 }}>
      <Animated.View entering={reduced ? undefined : entering.duration(200)} testID="main-drawer"
        style={[s.drawer, { width: fold?.start ?? Math.min(300, listWidth || 300), paddingTop, paddingBottom: bottom }]}>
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
      </Animated.View>
    </View>
  </CallLayer>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  drawer: { flex: 1, maxWidth: '100%', backgroundColor: color.background, boxShadow: `3px 0 14px ${color.onlineRing}24` },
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
