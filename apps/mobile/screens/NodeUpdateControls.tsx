import React from 'react';
import { Text, View } from 'react-native';
import { colorsById, useAppearance } from '../appearance';
import { type NodeUpdates, useUpdateWindow } from '../nodeUpdates';
import { SettingSwitchRow } from './AppearancePicker';

type Action = React.ComponentType<{ label: string; onPress: () => void; primary?: boolean; disabled?: boolean }>;

export function NodeUpdateControls({ updates, desktop, Button }: {
  updates: NodeUpdates; desktop?: boolean; Button: Action;
}) {
  const c = colorsById[useAppearance().active];
  const schedule = useUpdateWindow(updates);
  const note = { color: c.muted, fontSize: desktop ? 13 : 15, textAlign: 'center' as const };
  const { summary, current, detail, error, disabled, unsupported } = updates;
  return <View style={{ gap: desktop ? 10 : 16 }}>
    <View style={{ gap: 6 }}>
      <Text style={note}>Pepper Node {current}{updates.step ? ' · Step ' + updates.step + ' of 3' : ''}</Text>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite"
        style={{ color: c.text, fontSize: desktop ? 19 : 23, fontWeight: '700', textAlign: 'center' }}>{summary}</Text>
      {!!detail && <Text style={note}>{detail}</Text>}
      {!!error && <Text accessibilityRole="alert" style={[note, { color: c.error }]}>{error}</Text>}
    </View>
    {!unsupported && <>
      {updates.available && !updates.installing && <Button label="Update" primary disabled={disabled} onPress={updates.install} />}
      {updates.canConfigure && <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 8 }}>
        <SettingSwitchRow desktop={desktop} title="Automatic updates" value={updates.automatic}
          disabled={disabled} onValueChange={schedule.toggle} />
        {updates.automatic && <View style={{ gap: 6 }}>
          <Text style={note}>Daily window · Local time</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
            <Button label="Earlier" disabled={disabled} onPress={schedule.earlier} />
            <Text style={[note, { color: c.text, fontVariant: ['tabular-nums'] }]}>{schedule.value}</Text>
            <Button label="Later" disabled={disabled} onPress={schedule.later} />
          </View>
          {schedule.changed && <Button label="Save time" disabled={disabled} onPress={schedule.apply} />}
        </View>}
      </View>}
      {!desktop && updates.canBackground
        ? <Button label="Run in background" primary onPress={updates.close} />
        : <Button label={updates.checkLabel} disabled={disabled} onPress={updates.check} />}
    </>}
  </View>;
}
