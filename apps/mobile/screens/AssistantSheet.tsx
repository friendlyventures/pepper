import { requireOptionalNativeModule } from 'expo';
import { router, useGlobalSearchParams, usePathname } from 'expo-router';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { AppState, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { assistantPeople, type AssistantRequest, searchName, suggestedPerson, validRequest } from '../assistant';
import { chooseCall } from '../calling';
import type { ChatsProps, Device, Person } from '../model';
import { showAlert } from '../showAlert';
import { deferAutomaticUpdate } from '../updateLifecycle';
import { Sheet } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

const bridge = requireOptionalNativeModule<{
  takeAssistantRequest?: () => Promise<unknown>;
  addListener: (event: 'onAssistantRequest', listener: () => void) => { remove: () => void };
}>('PepperActions');

// Subscribe before taking the cold launch. Also consume requests while
// signed out so one pairing cannot inherit another pairing's dictation.
export function useAssistantInbox(device: Device | null | undefined) {
  const [pending, setPending] = useState<{ request: AssistantRequest; owner: Device }>();
  const reads = useRef(Promise.resolve());
  const reviewing = useRef(false);
  const receive = useEffectEvent((request: unknown, owner: Device | null) => {
    if (!validRequest(request) || owner !== device) return;
    if (!owner) {
      showAlert('Sign in to Pepper', 'Once signed in, try again.');
      return;
    }
    deferAutomaticUpdate();
    reviewing.current = true;
    // Keep the user's current review intact, including any edits.
    setPending(current => current?.owner === owner ? current : { request, owner });
  });
  useEffect(() => {
    if (device === undefined || !bridge?.takeAssistantRequest) return;
    let live = true;
    const read = async () => {
      if (!live || AppState.currentState !== 'active') return;
      const request = await bridge?.takeAssistantRequest?.().catch(() => null);
      if (live && request) receive(request, device);
    };
    const drain = () => { reads.current = reads.current.then(read); };
    const subscription = bridge.addListener('onAssistantRequest', drain);
    const activation = AppState.addEventListener('change', state => { if (state === 'active') drain(); });
    drain();
    return () => {
      live = false;
      reads.current = Promise.resolve();
      reviewing.current = false;
      subscription.remove();
      activation.remove();
    };
  }, [device]);
  // A native handoff and a widget can both arrive on the same foreground
  // transition, before React has committed the first review.
  const allowsWidget = useCallback(async () => {
    let read;
    do {
      read = reads.current;
      await read;
    } while (read !== reads.current);
    return !reviewing.current;
  }, []);
  const close = useCallback(() => {
    reviewing.current = false;
    setPending(undefined);
  }, []);
  return {
    request: pending && pending.owner === device ? pending.request : undefined,
    allowsWidget,
    close,
  };
}

const titles = { open: 'Open chat', message: 'New message', voice: 'Voice call', video: 'Video call' };

export function AssistantSheet({ request, book, close, hidden }: {
  request: AssistantRequest; book: ChatsProps; close: () => void; hidden?: boolean;
}) {
  const { action, recipient } = request;
  const { base, color, s } = useStyles();
  const path = usePathname();
  const params = useGlobalSearchParams();
  const [text, edit] = useState(request.text ?? '');
  const [query, filter] = useState(recipient);
  const { contacts, account, calls } = book;
  const people = useMemo(() => assistantPeople({ contacts, account }, action), [contacts, account, action]);
  const [choice, select] = useState(() => action === 'open' ? undefined : suggestedPerson(people, recipient));
  const person = choice && people.find(p => p.id === choice.id && p.name === choice.name);
  const observe = calls?.observe;
  const peer = person?.id;
  const call = action === 'voice' || action === 'video';
  const completed = useRef(false);
  useEffect(() => call && peer && !hidden ? observe?.(peer) : undefined, [call, peer, observe, hidden]);

  function confirm(target: Person) {
    if (hidden || completed.current || AppState.currentState !== 'active') return;
    completed.current = true;
    if (action === 'message') {
      if (!text.trim()) { completed.current = false; return; }
      try {
        book.send(target.id, text);
      } catch (error) {
        completed.current = false;
        showAlert('Couldn’t send', error instanceof Error ? error.message : 'Please try again.');
        return;
      }
    }
    close();
    if (path !== '/conversation' || params.peer !== target.id) {
      router.navigate({ pathname: '/conversation', params: { peer: target.id } });
    }
    if (action === 'voice' || action === 'video') {
      const reason = chooseCall(book, target, action);
      if (reason) showAlert('Couldn’t call', reason);
    }
  }

  function row(item: Person) {
    const duplicate = people.some(p => p.id !== item.id && searchName(p.name) === searchName(item.name));
    return <Pressable accessibilityRole="button" onPress={() => {
      if (person) { filter(''); select(undefined); }
      else if (action === 'open') confirm(item);
      else select(item);
    }} style={({ pressed }) => [s.row, pressed && base.pressed]}>
      <Avatar person={item} size={44} />
      <View style={{ flex: 1 }}>
        <Text style={base.title}>{item.name}</Text>
        {duplicate && <Text style={base.note}>{item.group ? 'Group' : 'Contact'} · {item.id.slice(-8)}</Text>}
      </View>
      {person ? <Text style={s.change}>Change</Text> :
        <SymbolView name="chevron.right" size={16} tintColor={color.muted} />}
    </Pressable>;
  }

  if (hidden) return null;
  const term = searchName(query);
  return <Sheet title={titles[action]} close={close}>
    {person ? <ScrollView {...noScrollIndicators} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
      {row(person)}
      {action === 'message' ? <View style={s.compose}>
        <TextInput {...noScrollIndicators} accessibilityLabel="Message" placeholder="Message" placeholderTextColor={color.muted}
          multiline autoFocus={!request.text} value={text} style={s.message} onChangeText={edit} />
        <IconButton label="Send" name="arrow.up" filled disabled={!text.trim()} onPress={() => confirm(person)} />
      </View> : <Pressable accessibilityRole="button" onPress={() => confirm(person)}
        style={({ pressed }) => [s.action, pressed && base.pressed]}>
        <SymbolView name={action === 'video' ? 'video' : action === 'voice' ? 'phone' : 'chevron.right'}
          tintColor={color.onPrimary} size={20} />
        <Text style={[base.title, { color: color.onPrimary }]}>{titles[action]}</Text>
      </Pressable>}
    </ScrollView> : <>
      <View style={s.search}>
        <SymbolView name="magnifyingglass" size={18} tintColor={color.muted} />
        <TextInput accessibilityLabel="Search" placeholder={call ? 'Search contacts' : 'Search chats'}
          placeholderTextColor={color.muted} value={query} style={s.query} onChangeText={filter} />
        {!!query && <IconButton compact label="Clear search" name="xmark" onPress={() => filter('')} />}
      </View>
      <FlatList {...noScrollIndicators} keyboardShouldPersistTaps="handled" keyExtractor={p => p.id}
        data={people.filter(p => searchName(p.name).includes(term))} renderItem={({ item }) => row(item)}
        ListEmptyComponent={<Text style={[base.copy, s.empty]}>{call ? 'No matching contacts' : 'No matching chats'}</Text>} />
    </>}
  </Sheet>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 18, gap: 12 },
  change: { color: color.primary, fontWeight: '600' },
  compose: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 16 },
  message: { flex: 1, minHeight: 48, paddingVertical: 12, paddingHorizontal: 16, fontSize: 17,
    borderRadius: 22, backgroundColor: color.surface, color: color.text },
  action: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, minHeight: 50,
    margin: 16, borderRadius: 25, backgroundColor: color.primary },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, margin: 12,
    borderRadius: 24, paddingLeft: 16, paddingRight: 4, backgroundColor: color.surface },
  query: { flex: 1, color: color.text, fontSize: 17, paddingVertical: 12 },
  empty: { padding: 16, textAlign: 'center' },
}));
