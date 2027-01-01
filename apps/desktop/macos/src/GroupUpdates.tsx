import React from 'react';
import { Text, View } from 'react-native';
import type { useBotInvite } from '../../../mobile/useBotInvite';
import { Glyph, MacPressable, Note, s, useColors } from './ui';

export function GroupUpdates({ review }: {
  review: Pick<ReturnType<typeof useBotInvite>, 'allowUpdates' | 'setUpdates' | 'updatesHint'>;
}) {
  const c = useColors();
  return <MacPressable accessibilityRole="checkbox" accessibilityLabel="Allow updates" accessibilityHint={review.updatesHint}
    accessibilityState={{ checked: review.allowUpdates }} focusable highlight={c.selection}
    style={[s.row, { padding: 10, borderRadius: 10, backgroundColor: c.panel, cursor: 'pointer' }]}
    onPress={() => review.setUpdates(!review.allowUpdates)}>
    <Glyph name={review.allowUpdates ? 'checkmark.square.fill' : 'square'} size={17}
      color={review.allowUpdates ? c.primary : c.muted} />
    <View style={[s.fill, { gap: 3 }]}>
      <Text style={[s.name, { color: c.text }]}>Allow updates</Text>
      <Note>{review.updatesHint}</Note>
    </View>
  </MacPressable>;
}
