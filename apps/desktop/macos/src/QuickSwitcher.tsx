import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, DeviceEventEmitter, FlatList, NativeModules, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { OnlineDot } from '../../../mobile/OnlineDot';
import { contactOnline, type Person } from '../../../mobile/model';
import { quickFrequent, quickItem, quickKey, quickLayout, quickMatches, quickOffset, type QuickMatch } from '../../shared/quickSwitcher';
import { Avatar, Field, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

const arrows = ['ArrowUp', 'ArrowDown'].map(key => ({
  key, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false,
}));

export function QuickSwitcher({ current, recent, sorted, open, opacity, reduced, close, input }: {
  input: React.RefObject<TextInput | null>;
  current?: string; recent: string[]; sorted: Person[]; open: boolean;
  opacity: Animated.Value; reduced: boolean; close: (id?: string) => void;
}) {
  const c = useColors();
  const chat = useChat();
  const window = useWindowDimensions();
  // AppKit overlays its traffic lights on the content. Budget the title
  // bar when sizing a short panel, then center in the whole window.
  const titleBar = React.useContext(TitleBarHeight);
  const g = quickLayout(window.width, window.height - titleBar);
  const list = useRef<FlatList<QuickMatch>>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  // An arrow or Return may follow paste/typing before React has committed
  // the corresponding list. Resolve that event against the actual input.
  const keyboard = useRef<{ query: string; id?: string }>({ query: '' });
  // Opening and closing span several React commits. Keep the order and
  // source chat fixed through the fade, even if the inbox updates meanwhile.
  const [session] = useState(() => ({ current, recent, sorted,
    frequent: quickFrequent(chat.messages, chat.account.id, chat.history) }));
  const find = (text: string) => quickMatches(chat.contacts, session.sorted, session.current, session.recent, text, session.frequent);
  const rows = useMemo(() => find(query), [chat.contacts, session, query]);
  const index = Math.max(0, rows.findIndex(row => row.person.id === selected));
  const offset = useRef(0);
  useLayoutEffect(() => {
    const y = quickOffset(rows, index, offset.current, g.listHeight);
    if (y === offset.current) return;
    offset.current = y;
    list.current?.scrollToOffset({ offset: y, animated: false });
  }, [index, query, g.listHeight, rows.length]);
  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [input, open]);
  function change(text: string) {
    keyboard.current = { query: text };
    setSelected(undefined);
    setQuery(text);
  }
  function navigate(key: string, text = keyboard.current.query) {
    if (!open) return;
    const choices = text === query ? rows : find(text);
    const active = text === keyboard.current.query ? keyboard.current.id : undefined;
    const i = Math.max(0, choices.findIndex(row => row.person.id === active));
    const next = quickKey(key, i, choices.length);
    if (next === 'open') return close(choices[i].person.id);
    if (typeof next !== 'number') return;
    const { id, name } = choices[next].person;
    keyboard.current = { query: text, id };
    setSelected(id);
    AccessibilityInfo.announceForAccessibility(name);
    input.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const sub = DeviceEventEmitter.addListener('PepperCommand', command => {
      if (command === 'switchPrevious') navigate('Shift+Tab');
      if (command === 'switchNext') navigate('Tab');
    });
    return () => sub.remove();
  });
  const radius = 18;
  const hint = [s.note, { color: c.muted }];
  return <Animated.View accessibilityViewIsModal={open} accessibilityElementsHidden={!open}
    pointerEvents={open ? 'auto' : 'box-only'} style={[StyleSheet.absoluteFill, {
      alignItems: 'center', justifyContent: 'center', backgroundColor: '#16162c37', opacity,
    }]}>
    <MacPressable focusable={false} accessibilityLabel="Dismiss switcher" style={StyleSheet.absoluteFill}
      disabled={!open} onPress={() => close()} />
    <View style={{ width: g.width, height: g.height, borderRadius: radius, backgroundColor: c.panel,
      shadowColor: 'black', shadowOpacity: 0.23, shadowRadius: 22, shadowOffset: { width: 0, height: 9 } }}>
      <View style={[s.row, { height: g.headerHeight, paddingLeft: 16, paddingRight: 12, gap: 9,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.line }]} testID="quick-switcher">
        <MacPressable accessible={false} focusable={false} style={[StyleSheet.absoluteFill, { cursor: 'text' }]}
          onPress={() => input.current?.focus()} />
        <Glyph name="magnifyingglass" size={17} color={c.primary} />
        <Field ref={input} autoFocus editable={open} placeholder="Switch to a chat…" accessibilityLabel="Switch chat"
          value={query} onChangeText={change} onFocus={() => NativeModules.MacWindow.finishQuickSwitch(true)}
          onKeyDown={({ nativeEvent: e }) => {
            if (!e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && arrows.some(a => a.key === e.key)) navigate(e.key);
          }} keyDownEvents={arrows} submitBehavior="submit" onSubmitEditing={e => navigate('Enter', e.nativeEvent.text)}
          style={{ flex: 1, height: 21, paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0,
            borderWidth: 0, backgroundColor: 'transparent', fontSize: 16 }} />
        <MacPressable focusable={false} accessibilityLabel={query ? 'Clear search' : 'Close switcher'} accessibilityRole="button"
          style={[s.center, { height: 26, width: 26, borderRadius: 13, cursor: 'pointer' }]} highlight={c.surface}
          onPress={() => {
            if (!query) return close();
            change('');
            input.current?.focus();
          }}>
          <Glyph name={query ? 'xmark.circle.fill' : 'xmark'} color={c.muted} size={query ? 16 : 13} />
        </MacPressable>
      </View>
      <View style={{ height: g.listHeight }}>
        <FlatList ref={list} keyboardShouldPersistTaps="always" data={rows} extraData={index}
          onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }}
          contentContainerStyle={{ paddingHorizontal: 7 }} keyExtractor={row => row.person.id}
          getItemLayout={(_, i) => quickItem(rows, i)}
          ListEmptyComponent={<View style={[s.center, { height: g.listHeight, gap: 7 }]}>
            <Glyph name="magnifyingglass" size={20} color={c.muted} />
            <Text accessibilityRole="alert" style={[s.name, { color: c.muted }]}>No chats found</Text>
          </View>}
          renderItem={({ item: { person, parts, section }, index: i }) => {
            const active = i === index;
            const present = contactOnline(person, chat);
            const unread = !person.saved && !!chat.unreadByPeer?.[person.id];
            const label = [person.name, person.bot && 'Bot', person.group && 'Group', present && 'Online', unread && 'Unread'];
            return <>
              {section && <View style={{ height: g.sectionHeight, justifyContent: 'center', paddingLeft: 10 }}>
                <Text accessibilityRole="header" style={[...hint, { fontWeight: '600' }]}>{section}</Text>
              </View>}
              <MacPressable accessibilityRole="button" accessibilityState={{ selected: active }}
                accessibilityLabel={label.filter(Boolean).join(', ')} focusable={false} disabled={!open}
                onPress={() => close(person.id)} highlight={active ? undefined : c.surface}
                style={[s.row, { height: g.rowHeight, paddingHorizontal: 9, gap: 9, borderRadius: 10,
                  backgroundColor: active ? c.selection : 'transparent', cursor: 'pointer' }]}>
                <View pointerEvents="none">
                  <Avatar person={person} size={28} />
                  <OnlineDot size={28} online={present} reduceMotion={reduced} colors={c} background={active ? c.selection : c.panel} />
                </View>
                <View pointerEvents="none" style={[s.row, s.fill, { gap: 5 }]}>
                  {person.group && <Glyph name="person.2.fill" size={14} color={c.muted} />}
                  <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, fontWeight: active ? '600' : '500', color: c.text }}>
                    {parts.map((part, j) => part.matched ? <Text key={j} style={{ color: c.primary, fontWeight: '700' }}>{part.text}</Text> : part.text)}
                  </Text>
                  {unread && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.primary }} />}
                </View>
                {active && <Glyph name="return" size={14} color={c.primary} />}
              </MacPressable>
            </>;
          }} />
      </View>
      <View pointerEvents="none" style={[s.row, { height: g.footerHeight, justifyContent: 'space-between',
        paddingHorizontal: g.narrow ? 12 : 17, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line }]}>
        <Text style={hint}>Tab / ↑↓  Navigate</Text>
        <Text style={hint}>↵  Open</Text>
        <Text style={hint}>Esc  Close</Text>
      </View>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, borderColor: c.line, borderWidth: StyleSheet.hairlineWidth }]} />
    </View>
  </Animated.View>;
}
