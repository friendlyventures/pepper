import React from 'react';
import { Platform, Switch, useWindowDimensions, View, type PressableProps, type SwitchProps } from 'react-native';

import { colorsById, useAppearance } from '../appearance';
import { setShowTimestamps, useShowTimestamps } from '../showTimestamps';
import { ThemePicker } from './ThemePicker';
import { SettingContent, settingRows } from './SettingRow';

export function SettingsSwitch(props: SwitchProps) {
  const c = colorsById[useAppearance().active];
  // Android's default off track can disappear against a custom light palette.
  const tint = Platform.OS === 'android'
    ? { trackColor: { false: c.line, true: c.primary }, thumbColor: props.value ? c.onPrimary : c.muted }
    : Platform.OS === 'ios' ? { trackColor: { true: c.primary } } : undefined;
  return <Switch {...props} {...tint} />;
}

export function SettingSwitchRow({ desktop, icon, title, detail, ...props }: SwitchProps & {
  desktop?: boolean; icon?: React.ReactNode; title: string; detail?: string;
}) {
  const c = colorsById[useAppearance().active];
  const { fontScale } = useWindowDimensions();
  const stacked = !desktop && fontScale > 2;
  const content = <SettingContent icon={icon} color={c} desktop={desktop} title={title} detail={detail} />;
  return <View style={[desktop ? settingRows.desktop : settingRows.mobile, stacked && { flexDirection: 'column', alignItems: 'stretch' }]}>
    {stacked ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>{content}</View> : content}
    {/* RN defaults Apple switches to flex-start, overriding the row’s centering when a label wraps. */}
    <SettingsSwitch accessibilityLabel={title} accessibilityHint={detail}
      style={{ alignSelf: stacked ? 'flex-end' : 'center' }} {...props} />
  </View>;
}

export function AppearancePicker({ desktop = false, pressable, timestampIcon }: {
  desktop?: boolean;
  pressable?: React.ComponentType<PressableProps>;
  timestampIcon?: React.ReactNode;
}) {
  const appearance = useAppearance();
  const showTimestamps = useShowTimestamps();
  const c = colorsById[appearance.active];
  return <>
    <View style={{ backgroundColor: c.surface, borderRadius: 16, paddingHorizontal: desktop ? 12 : 0 }}>
      <SettingSwitchRow title="Show timestamps" desktop={desktop} icon={timestampIcon} testID="show-timestamps"
        value={showTimestamps} onValueChange={setShowTimestamps} />
    </View>
    <ThemePicker {...appearance} desktop={desktop} pressable={pressable} />
  </>;
}
