import { useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';

import { botSendError } from '../bots';
import { useChat } from '../chatContext';
import { chatListPosition } from '../chatPanes';
import type { Person } from '../model';
import { SearchableContacts, useContactSearch } from './ContactSearch';
import { newChatContacts } from './recipients';
import { type SFSymbol, SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar } from './ui';

// Own the query and offset above any temporary Add contact / New group form.
export function useRecipientList() {
  const { contacts } = useChat();
  const [position] = useState(chatListPosition);
  const search = useContactSearch(contacts);
  return { position, search };
}

export function RecipientList({ directory, position, search, open, share, sharing, newGroup, add }: ReturnType<typeof useRecipientList> & {
  directory?: boolean; open: (person: Person) => void; share: () => void; sharing: boolean;
  newGroup?: () => void; add?: () => void;
}) {
  const { base, s, color } = useStyles();
  const { contacts, connection, requests } = useChat();
  const filtering = !!search.query.trim();
  const available = requests && connection !== 'revoked';
  function action(icon: SFSymbol, title: string, id: string, press: () => void) {
    return <Pressable accessibilityRole="button" testID={id} onPress={() => { Keyboard.dismiss(); press(); }}
      disabled={sharing} style={({ pressed }) => [s.contact, pressed && s.highlight]}>
      <View style={base.action}>{sharing && press === share ? <ActivityIndicator color={color.primary} /> :
        <SymbolView name={icon} size={22} tintColor={color.primary} />}</View>
      <View style={s.row}><Text style={[base.title, { color: color.primary }]}>{title}</Text></View>
    </Pressable>;
  }

  return <SearchableContacts persistent position={position} search={search}
    data={newChatContacts(contacts, search.query, directory)} keyExtractor={item => item.id}
    automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    header={!filtering && <>
      {newGroup && action('person.2.fill', 'New group', 'new-group', newGroup)}
      {available && add && action('person.badge.plus', 'Add contact', 'add-contact', add)}
      {available && action('square.and.arrow.up', 'Share my contact', 'share-my-contact', share)}
    </>}
    ListEmptyComponent={<Text style={[base.copy, s.hint, { marginTop: 18 }]}>
      {filtering ? directory ? 'No matching contacts' : 'No matching chats' : 'Open a contact invitation to get started.'}
    </Text>}
    renderItem={({ item }) => (
      <Pressable style={({ pressed }) => [s.contact, pressed && s.highlight]}
        accessibilityRole="button" onPress={() => open(item)}>
        <Avatar person={item} size={44} />
        <View style={s.row}>
          <Text style={base.title} accessibilityLabel={item.bot ? item.name + ', bot' : undefined}>{item.name}</Text>
          {item.bot ? <Text style={base.note}>{botSendError(item) ?? 'Run by ' + item.bot.operator}</Text>
            : !directory && !item.group && !item.saved && <Text style={base.note} numberOfLines={1}>{item.id.slice(0, 12)}…{item.id.slice(-8)}</Text>}
        </View>
      </Pressable>
    )}
  />;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  contact: { paddingLeft: 20, gap: 14, flexDirection: 'row', alignItems: 'center' },
  row: { flex: 1, paddingVertical: 18, paddingRight: 20, gap: 5,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  highlight: { backgroundColor: color.surface },
  hint: { alignSelf: 'center', textAlign: 'center', maxWidth: 296 },
}));
