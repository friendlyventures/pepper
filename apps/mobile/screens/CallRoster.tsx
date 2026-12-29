import { StyleSheet, Text, View } from 'react-native';

import { colorsById } from '../appearance';
import type { LiveCall } from '../calling';
import { useChat } from '../chatContext';
import { groupAuthor } from '../groups';
import type { Person } from '../model';
import { useTheme } from './theme';
import { Avatar } from './ui';

function participantStatus(call: LiveCall, id: string) {
  const { room, phase } = call;
  if (!room) return;
  if (room.members.includes(id)) return id === room.starter ? 'Started call' : 'In call';
  if (room.joining.includes(id)) return 'Joining…';
  return phase === 'incoming' || phase === 'ringing' || phase === 'calling' ? 'Invited' : 'Not in call';
}

export function CallRoster({ group, call }: { group?: Person; call?: LiveCall }) {
  const { account } = useChat();
  const { color } = useTheme();
  const room = call?.room;
  const roster = group?.group?.members ?? [];
  const ids = new Set(roster.map(person => person.id));
  // The chat roster names people. Only the call can say who's listening.
  room?.members.forEach(id => ids.add(id));
  room?.joining.forEach(id => ids.add(id));
  return <View style={s.list}>
    {[...ids].map(id => {
      const member = roster.find(person => person.id === id && !person.deleted);
      const person = member && group ? groupAuthor(group, id) : undefined;
      const name = id === account.id ? 'You' : person?.name ?? 'Former member';
      const status = call && participantStatus(call, id);
      return <View key={id} style={s.member} accessible>
        {person && <Avatar person={person} size={room ? 42 : 32} />}
        <View style={s.identity}>
          <Text style={[s.name, { color: room ? colorsById.ember.text : color.text }]}>{name}</Text>
          {status && <Text style={s.status}>{status}</Text>}
        </View>
      </View>;
    })}
  </View>;
}

const s = StyleSheet.create({
  list: { width: '100%', maxWidth: 360, alignSelf: 'center', padding: 6 },
  member: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  identity: { flex: 1, gap: 2 },
  name: { fontSize: 16, fontWeight: '500' },
  status: { fontSize: 14, color: colorsById.ember.muted },
});
