import { useFocusEffect, useIsFocused } from 'expo-router';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { I18nManager, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { isCallContact } from '../calling';
import { callEventLabel } from '../callTimeline';
import { useChat } from '../chatContext';
import { isGroupId } from '../groups';
import type { Person } from '../model';
import { useChatTimestamp } from '../useChatTimestamp';
import { CallChooser, CallLayer, CallOptions } from './CallMenu';
import { useGlobalSearch } from './ChatSearch';
import { PositionedList } from './ContactSearch';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, mediaControl, themedStyles } from './theme';
import { Avatar, IconButton } from './ui';

type Open = (person: Person) => void;

// Split layouts keep the conversation beside the call history. A compact
// phone presents the same list inside its native navigation stack.
export function CallHistory({ open, dismiss, width }: { open: Open; dismiss: () => void; width: number }) {
  const chat = useChat();
  const { calls } = chat;
  const { paddingTop, paddingLeft, paddingRight, bottom, fold } = useScreen();
  const { s, base } = useStyles();
  const focused = useIsFocused();
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const [closing, setClosing] = useState(false);
  const finish = useRef(dismiss);
  useLayoutEffect(() => { finish.current = dismiss; }, [dismiss]);
  const complete = useCallback(() => finish.current(), []);
  useLayoutEffect(() => {
    if (!focused) return;
    progress.set(withTiming(closing ? 0 : 1, {
      duration: reduced ? 130 : closing ? 170 : 210, easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.Never, // Opacity only when motion is reduced.
    }, done => { if (done && closing) scheduleOnRN(complete); }));
  }, [closing, complete, focused, progress, reduced]);
  const fade = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: reduced ? 0 : (I18nManager.isRTL ? -1 : 1) * 36 * (1 - progress.get()) }],
  }));
  const [target, setTarget] = useState<string>();
  const person = target && chat.contacts.find(contact => contact.id === target);
  if (target && (!focused || !person || !isCallContact(chat, person) || calls?.current)) setTarget(undefined);
  if (!focused) return null;
  const close = target ? () => setTarget(undefined) : () => setClosing(true);
  return <CallLayer sheet close={close}>
    <Animated.View pointerEvents={closing ? 'none' : 'box-none'} style={[s.flex, fade, { paddingLeft, paddingRight }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={close} style={s.shade} />
      <Animated.View style={[s.panel, slide,
        { width: fold?.start ?? width, paddingTop, paddingBottom: bottom }]}>
        <View style={base.bar}>
          <IconButton name="chevron.left" label="Back to main menu" onPress={close} />
          <Text accessibilityRole="header" style={[base.title, s.center]}>Calls</Text>
          <View style={s.spacer} />
        </View>
        <HistoryList open={open} split={{ target, setTarget }} />
      </Animated.View>
    </Animated.View>
  </CallLayer>;
}

export function HistoryList({ open, split }: {
  open: Open; split?: { target?: string; setTarget: (id?: string) => void };
}) {
  const chat = useChat();
  const { calls, contacts } = chat;
  // Only mark history seen while this destination is actually visible.
  // Call actions refresh frequently as the underlying engine synchronizes.
  const current = useRef(calls);
  useLayoutEffect(() => { current.current = calls; }, [calls]);
  const enabled = !!calls;
  useFocusEffect(useCallback(() => {
    const actions = current.current;
    if (!enabled || !actions) return;
    actions.openHistory();
    return actions.closeHistory;
  }, [enabled]));
  const { calls: session } = useGlobalSearch();
  const { s, base, color } = useStyles();
  const { height } = useWindowDimensions();
  const [missed, filter] = useState(session.selected);
  // A widget can push a conversation while the Android chooser is open.
  // Keep the list mounted for Back, but drop the pending callback on blur.
  const focused = useIsFocused();
  const [choice, setChoice] = useState<string>();
  const target = split ? split.target : choice;
  const setTarget = split?.setTarget ?? setChoice;
  const timestamp = useChatTimestamp();
  const people = useMemo(() => new Map(contacts.map(person => [person.id, person])), [contacts]);
  const all = useMemo(() => [...(calls?.history ?? [])].sort((a, b) => b.startedAt - a.startedAt), [calls?.history]);
  const filtered = useMemo(() => all.filter(item => item.outcome === 'missed'), [all]);
  const person = target && people.get(target);
  const choose = focused && person && isCallContact(chat, person) && !calls?.current ? person : undefined;
  const cancel = () => setTarget(undefined);
  const reduced = useReducedMotion();
  // The missed list is an opaque surface over All. Both retain native row
  // positions and avatars. Only the selected one accepts input.
  const progress = useSharedValue(missed ? 1 : 0);
  const indicator = useAnimatedStyle(() => ({
    transform: [{ translateX: `${progress.get() * (I18nManager.isRTL ? -100 : 100)}%` as const }],
  }));
  const overlay = useAnimatedStyle(() => ({ opacity: progress.get() }));
  function select(value: boolean) {
    session.select(value);
    filter(value);
    progress.set(withTiming(value ? 1 : 0, { duration: reduced ? 0 : 175, easing: Easing.out(Easing.cubic) }));
  }
  function list(onlyMissed: boolean) {
    const hidden = missed !== onlyMissed;
    const position = onlyMissed ? session.filtered : session.all;
    // Native scrolling clamps to the first batch's content size. Include
    // the saved offset and viewport even after popping and reopening Calls.
    const initialRows = Math.ceil((height + (position.read() ?? 0)) / 62) + 1;
    return <Animated.View pointerEvents={hidden ? 'none' : 'auto'} accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[StyleSheet.absoluteFill, base.screen, onlyMissed && overlay]}>
      <PositionedList position={position} initialNumToRender={initialRows} scrollsToTop={!hidden}
        data={onlyMissed ? filtered : all} keyboardShouldPersistTaps="always"
        contentInsetAdjustmentBehavior="never" keyExtractor={record => record.id}
        ListEmptyComponent={<Text style={[base.copy, s.empty]}>{onlyMissed ? 'No missed calls' : 'No calls yet'}</Text>}
        renderItem={({ item }) => {
          const peer = people.get(item.peer);
          const available = peer && !peer.deleted && !peer.bot && !peer.saved;
          return <View style={s.row}>
            <Pressable accessibilityRole={available ? 'button' : 'text'} disabled={!available}
              accessibilityHint={available ? 'Open conversation' : undefined}
              style={({ pressed }) => [s.contact, pressed && base.pressed]}
              onPress={() => { if (available) open(peer); }}>
              {available && <Avatar person={peer} size={38} />}
              <View style={s.flex}>
                <Text style={[base.title, item.outcome === 'missed' && s.missed]} numberOfLines={2}>
                  {available ? peer.name : isGroupId(item.peer) ? 'Unavailable group' : 'Unavailable contact'}
                </Text>
                <Text style={base.note}>{callEventLabel(item)} · {timestamp(item.startedAt)}</Text>
              </View>
            </Pressable>
            {available && isCallContact(chat, peer) &&
              <Pressable accessibilityRole="button" accessibilityLabel={'Call ' + peer.name}
                onPress={() => setTarget(peer.id)} style={({ pressed }) => [base.action, pressed && base.pressed]}>
                <SymbolView name="phone" size={21} tintColor={color.primary} />
              </Pressable>}
          </View>;
        }} />
    </Animated.View>;
  }
  if (!split && choice && !choose) setChoice(undefined);
  return <View testID="call-history" style={s.flex}>
    <View style={s.flex} accessibilityElementsHidden={!!choose} importantForAccessibility={choose ? 'no-hide-descendants' : 'auto'}>
      <View style={s.filter}>
        <View style={s.track}>
          <Animated.View pointerEvents="none" style={[s.selected, indicator]} />
          {['All', 'Missed'].map((label, index) => {
            const selected = missed === (index === 1);
            return <Pressable key={label} testID={index ? 'call-filter-missed' : 'call-filter-all'}
              accessibilityRole="tab" accessibilityState={{ selected }}
              onPress={() => select(index === 1)} style={s.tab} hitSlop={{ top: 3, bottom: 3 }}>
              <Text style={[base.title, s.label, !selected && s.secondary]}>{label}</Text>
            </Pressable>;
          })}
        </View>
      </View>
      <View style={s.flex}>
        {list(false)}
        {list(true)}
      </View>
    </View>
    {choose && (split ? <View style={s.confirm} accessibilityViewIsModal>
      <Pressable accessibilityLabel="Cancel" accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={cancel} />
      <CallOptions person={choose} close={cancel} openChat={() => open(choose)} />
    </View> : <CallChooser person={choose} close={cancel} openChat={() => open(choose)} />)}
  </View>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  shade: { ...StyleSheet.absoluteFill, backgroundColor: mediaControl.fill },
  panel: { flex: 1, maxWidth: '100%', backgroundColor: color.background },
  center: { flex: 1, textAlign: 'center' },
  spacer: { width: actionSize },
  filter: { marginHorizontal: 12, marginVertical: 4, padding: 3, backgroundColor: color.surface, borderRadius: 22 },
  track: { flexDirection: 'row' },
  tab: { flex: 1, ...base.center, minHeight: 38, paddingVertical: 6 },
  selected: { position: 'absolute', top: 0, bottom: 0, start: 0, width: '50%', borderRadius: 19, backgroundColor: color.background },
  label: { fontSize: 15 },
  secondary: { fontWeight: '400' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  contact: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  empty: { textAlign: 'center', margin: 24 },
  missed: { color: color.error },
  confirm: { ...StyleSheet.absoluteFill, padding: 12, alignItems: 'center', justifyContent: 'flex-end', backgroundColor: mediaControl.fill },
}));
