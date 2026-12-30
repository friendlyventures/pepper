import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { CallRecord } from '../calling';
import { callEventLabel } from '../callTimeline';
import type { Person } from '../model';
import { useCallChooser } from './CallMenu';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';

const when = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function CallEvents({ records, person, split }: {
  records: CallRecord[]; person?: Person; split: boolean;
}) {
  const { s, base, color } = useStyles();
  const chooser = useCallChooser(person?.group ? undefined : person, split);
  return <View style={s.events}>
    {records.map(record => {
      const label = callEventLabel(record);
      const date = when.format(record.startedAt);
      const missed = record.outcome === 'missed';
      return <Pressable key={record.id} disabled={!chooser} onPress={chooser?.show}
        accessibilityRole={chooser ? 'button' : 'text'}
        accessibilityLabel={[label, date, ...(chooser ? ['Call back'] : [])].join(', ')}
        style={({ pressed }) => [s.event, pressed && base.pressed]}>
        <SymbolView name={record.kind === 'video' ? 'video' : 'phone'} tintColor={missed ? color.error : color.muted} size={16} />
        <View style={s.body}>
          <Text style={[s.label, missed && s.missed]}>{label}</Text>
          <Text style={base.note}>{date}</Text>
        </View>
        {chooser && <Text style={s.action}>Call back</Text>}
      </Pressable>;
    })}
    {chooser?.menu}
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  events: { alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 8 },
  event: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 18,
    paddingVertical: 8, paddingHorizontal: 14, minHeight: 48, backgroundColor: color.surface, maxWidth: '100%' },
  body: { flexShrink: 1 },
  label: { color: color.text, fontWeight: '600', fontSize: 14 },
  missed: { color: color.error },
  action: { color: color.primary, fontSize: 14, fontWeight: '600', flexShrink: 1 },
}));
