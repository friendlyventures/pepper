import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { callable, type CallRecord, isCallContact } from '../calling';
import { useChat } from '../chatContext';
import { isGroupId } from '../groups';
import type { Person } from '../model';
import { useChatTimestamp } from '../useChatTimestamp';
import { CallLayer, CallOptions, canChooseCall } from './CallMenu';
import { useScreen } from './Screen';
import { mediaControl, themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

export function callDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return (hours ? hours + ':' + two(minutes % 60) : minutes) + ':' + two(seconds % 60);
}

function summary(record: CallRecord) {
  const outcome = {
    declined: 'Declined', cancelled: 'Cancelled', failed: 'Failed', missed: 'Missed',
    completed: record.incoming ? 'Incoming' : 'Outgoing',
  }[record.outcome];
  const length = record.durationMs > 0 ? ' · ' + callDuration(record.durationMs) : '';
  return outcome + (isGroupId(record.peer) ? ' group voice call' : record.kind === 'video' ? ' video' : ' voice') + length;
}

// A split view may have several mounted Chats routes. Only the current
// one owns the panel and its existing navigation and scroll restoration.
export function CallHistory({ open, width }: { open: (person: Person) => void; width?: number }) {
  const chat = useChat();
  const { calls, contacts } = chat;
  const { paddingTop, paddingLeft, paddingRight, bottom, fold } = useScreen();
  const { s, base } = useStyles();
  const [focused, setFocused] = useState(false);
  const [missed, setMissed] = useState(false);
  const [target, setTarget] = useState<string>();
  const timestamp = useChatTimestamp();
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => { setFocused(false); setTarget(undefined); };
  }, []));
  const people = useMemo(() => new Map(contacts.map(person => [person.id, person])), [contacts]);
  const rows = useMemo(() => (calls?.history ?? []).filter(item => !missed || item.outcome === 'missed')
    .sort((a, b) => b.startedAt - a.startedAt), [calls?.history, missed]);
  if (!focused || !calls?.historyOpen) {
    if (target) setTarget(undefined);
    return null;
  }
  const person = target && people.get(target);
  const choose = person && callable(chat, person) ? person : undefined;
  if (target && !choose) setTarget(undefined);
  const cancel = () => setTarget(undefined);
  const close = () => calls.closeHistory();
  return <CallLayer close={choose ? cancel : close}>
    <View pointerEvents="box-none" style={[s.flex, { paddingLeft, paddingRight }]}>
      <View testID="call-history" style={[s.panel, { width: fold?.start ?? width ?? '100%', paddingTop, paddingBottom: bottom }]}>
        <View style={s.flex} accessibilityElementsHidden={!!choose} importantForAccessibility={choose ? 'no-hide-descendants' : 'auto'}>
          <View style={s.header}>
            <IconButton name="chevron.left" label="Back to chats" onPress={close} />
            <Text accessibilityRole="header" style={base.title}>Calls</Text>
          </View>
          <View style={s.filter}>
            {['All', 'Missed'].map((label, index) => {
              const selected = missed === (index === 1);
              return <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected }}
                onPress={() => setMissed(index === 1)} style={[s.tab, selected && s.selected]}>
                <Text style={base.title}>{label}</Text>
              </Pressable>;
            })}
          </View>
          <FlatList key={String(missed)} {...noScrollIndicators} data={rows} keyboardShouldPersistTaps="always"
            contentInsetAdjustmentBehavior="never" keyExtractor={record => record.id}
            ListEmptyComponent={<Text style={[base.copy, s.empty]}>{missed ? 'No missed calls' : 'No calls yet'}</Text>}
            renderItem={({ item }) => {
              const peer = people.get(item.peer);
              const available = peer && !peer.deleted && !peer.bot && !peer.saved;
              return <View style={s.row}>
                <Pressable accessibilityRole={available ? 'button' : 'text'} disabled={!available}
                  accessibilityHint={available ? 'Open conversation' : undefined}
                  style={({ pressed }) => [s.contact, pressed && base.pressed]}
                  onPress={() => { if (available) { close(); open(peer); } }}>
                  {available && <Avatar person={peer} size={38} />}
                  <View style={s.flex}>
                    <Text style={[base.title, item.outcome === 'missed' && s.missed]} numberOfLines={2}>
                      {available ? peer.name : isGroupId(item.peer) ? 'Unavailable group' : 'Unavailable contact'}
                    </Text>
                    <Text style={base.note}>{summary(item)} · {timestamp(item.startedAt)}</Text>
                  </View>
                </Pressable>
                {available && isCallContact(chat, peer) &&
                  <IconButton name="phone" label={'Call ' + peer.name}
                    onPress={() => { if (canChooseCall(chat, peer)) setTarget(peer.id); }} />}
              </View>;
            }} />
        </View>
        {choose && <View style={[s.confirm, { paddingTop: paddingTop + 12, paddingBottom: Math.max(16, bottom) }]} accessibilityViewIsModal>
          <Pressable accessibilityLabel="Cancel" accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={cancel} />
          <CallOptions person={choose} close={cancel} />
        </View>}
      </View>
    </View>
  </CallLayer>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  panel: { flex: 1, maxWidth: '100%', backgroundColor: color.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  filter: { flexDirection: 'row', marginHorizontal: 12, padding: 3, backgroundColor: color.surface, borderRadius: 18 },
  tab: { flex: 1, ...base.center, paddingVertical: 6, minHeight: 44, borderRadius: 15 },
  selected: { backgroundColor: color.background },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  contact: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  empty: { textAlign: 'center', margin: 24 },
  missed: { color: color.error },
  confirm: { ...StyleSheet.absoluteFill, padding: 12, alignItems: 'center', justifyContent: 'flex-end', backgroundColor: mediaControl.fill },
}));
