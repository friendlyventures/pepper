import React from 'react';
import { Pressable as NativePressable, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from 'react-native';

import { colorsById, useAppearance } from '../appearance';
import type { NotificationControl } from '../model';
import { notificationChoices, notificationDetails, notificationLabels, notificationMode, pinLayoutLabels, sampleMessages } from '../settingsDetails';
import { useShowTimestamps } from '../showTimestamps';

type Picker = { desktop?: boolean; pressable?: React.ComponentType<PressableProps> };

function Check() {
  const c = colorsById[useAppearance().active];
  return <View style={[s.check, { borderColor: c.primary }]} />;
}

// The miniatures only describe the layout. Never use real contacts or messages.
function PinSample({ rows }: { rows: boolean }) {
  const c = colorsById[useAppearance().active];
  const colors = [c.avatarSky, c.avatarPeach, c.avatarViolet];
  return <View accessible={false} pointerEvents="none" style={s.diagram}>
    {!rows && <View style={s.circles}>{colors.map(color =>
      <View key={color} style={[s.circle, { backgroundColor: color }]} />)}</View>}
    {colors.slice(rows ? 0 : 1).map((color, index) =>
      <View key={color} style={s.row}>
        <View style={[s.dot, { backgroundColor: color }]} />
        <View style={{ flex: 1, gap: 4 }}>
          <View style={[s.stroke, { width: index === 1 ? '42%' : '62%', backgroundColor: c.text }]} />
          <View style={[s.stroke, { width: index === 1 ? '88%' : '74%', backgroundColor: c.muted }]} />
        </View>
      </View>)}
  </View>;
}

export function PinLayoutPicker({ value, onValueChange, desktop, pressable: Pressable = NativePressable }: Picker & {
  value: boolean; onValueChange: (rows: boolean) => void;
}) {
  const c = colorsById[useAppearance().active];
  const { fontScale } = useWindowDimensions();
  return <View accessibilityRole="radiogroup" accessibilityLabel="Pinned chats"
    style={[s.options, { backgroundColor: c.surface }, fontScale > 1.6 && s.stacked]}>
    {pinLayoutLabels.map((label, index) => {
      const rows = index === 1;
      const selected = value === rows;
      return <Pressable key={label} testID={rows ? 'pins-as-rows' : 'pins-as-circles'} focusable
        accessibilityRole="radio" accessibilityState={{ checked: selected }} accessibilityLabel={label}
        onPress={() => { if (!selected) onValueChange(rows); }}
        style={({ pressed }) => [s.tile, fontScale <= 1.6 && { flex: 1 }, pressed && s.pressed]}>
        <View style={[s.frame, { backgroundColor: c.background, borderColor: selected ? c.primary : c.line }]}>
          <PinSample rows={rows} />
        </View>
        <View style={s.label}>
          {selected && <Check />}
          <Text style={{ color: selected ? c.primary : c.text, fontSize: desktop ? 13 : 15,
            flexShrink: 1, fontWeight: selected ? '600' : '400' }}>{label}</Text>
        </View>
      </Pressable>;
    })}
  </View>;
}

export function ConversationSample({ desktop }: { desktop?: boolean }) {
  const c = colorsById[useAppearance().active];
  const times = useShowTimestamps();
  return <View accessible accessibilityRole="image"
    accessibilityLabel={times ? 'Conversation preview with timestamps' : 'Conversation preview without timestamps'}
    pointerEvents="none" style={[s.sample, { borderColor: c.line, backgroundColor: c.background }]}>
    {sampleMessages.map(({ text, time }, i) => <View key={text} style={[s.bubble,
      i ? { alignSelf: 'flex-end', borderBottomRightRadius: 4, backgroundColor: c.outgoing }
        : { alignSelf: 'flex-start', borderBottomLeftRadius: 4, backgroundColor: c.surface }]}>
      <Text style={{ fontSize: desktop ? 14 : 16, color: i ? c.onOutgoing : c.text }}>{text}</Text>
      {times && <Text style={{ fontSize: 12, color: i ? c.outgoingNote : c.muted }}>{time}</Text>}
    </View>)}
  </View>;
}

export function NotificationPicker({ control, unavailable, desktop, pressable: Pressable = NativePressable }: Picker & {
  control: NotificationControl; unavailable: boolean;
}) {
  const c = colorsById[useAppearance().active];
  const mode = notificationMode(control);
  return <View accessibilityRole="radiogroup" accessibilityLabel="Message notifications">
    {notificationChoices(control, unavailable).map((choice, i) => {
      const selected = mode === choice;
      return <Pressable key={choice} testID={'notification-' + choice} focusable={!control.busy}
        accessibilityRole="radio" accessibilityLabel={notificationLabels[choice]} accessibilityHint={notificationDetails[choice]}
        accessibilityState={{ checked: selected, disabled: control.busy }} disabled={control.busy}
        onPress={() => { if ((!selected || (choice === 'off' && control.offer)) && !control.busy) control.change(choice); }}
        style={({ pressed }) => [s.choice, !desktop && { paddingHorizontal: 14 },
          i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line }, (pressed || control.busy) && s.pressed]}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontSize: desktop ? 13 : 17, color: c.text, fontWeight: selected ? '600' : '400' }}>
            {notificationLabels[choice]}
          </Text>
          <Text style={{ fontSize: desktop ? 12 : 14, color: c.muted }}>{notificationDetails[choice]}</Text>
        </View>
        <View style={s.mark}>{selected && <Check />}</View>
      </Pressable>;
    })}
  </View>;
}

const s = StyleSheet.create({
  options: { flexDirection: 'row', gap: 12, padding: 12, borderRadius: 16 },
  stacked: { flexDirection: 'column' },
  tile: { gap: 8, cursor: 'pointer' },
  frame: { padding: 10, borderWidth: 2, borderRadius: 13, alignItems: 'center', overflow: 'hidden' },
  diagram: { width: '100%', maxWidth: 120, gap: 6, height: 68, justifyContent: 'center' },
  circles: { flexDirection: 'row', justifyContent: 'space-around' },
  circle: { width: 25, height: 25, borderRadius: 13 },
  row: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  dot: { width: 16, height: 16, borderRadius: 8 },
  stroke: { height: 3, borderRadius: 2, opacity: 0.5 },
  label: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 7 },
  check: { width: 7, height: 13, marginBottom: 3, borderBottomWidth: 2, borderRightWidth: 2, transform: [{ rotate: '45deg' }] },
  sample: { padding: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
  bubble: { flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, gap: 6 },
  choice: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, gap: 12, cursor: 'pointer' },
  mark: { width: 18, alignItems: 'center' },
  pressed: { opacity: 0.65 },
});
