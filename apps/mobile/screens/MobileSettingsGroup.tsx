import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { themedStyles } from './theme';

export function MobileSettingsGroup({ title, children, note }: {
  title: string; children: ReactNode; note?: string;
}) {
  const { s } = useStyles();
  return <View style={s.section}>
    <Text accessibilityRole="header" style={s.heading}>{title}</Text>
    {children}
    {!!note && <Text style={s.footer}>{note}</Text>}
  </View>;
}

const useStyles = themedStyles(({ base }) => StyleSheet.create({
  section: { gap: 7 },
  heading: { ...base.title, fontSize: 15, paddingHorizontal: 10 },
  footer: { ...base.note, paddingHorizontal: 10 },
}));
