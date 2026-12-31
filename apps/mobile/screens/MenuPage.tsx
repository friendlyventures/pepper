import { useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Screen, useScreen } from './Screen';
import { BackButton } from './ui';

// A conversation opened from an account page returns there, not to Chats.
// Use the same destination for the inline button and the native rail.
export function useMenuBackLabel() {
  const { fromMenu } = useLocalSearchParams<{ fromMenu?: string }>();
  switch (fromMenu) {
    case 'menu': return 'Back to main menu';
    case 'calls': return 'Back to calls';
    case 'contacts': return 'Back to contacts';
    case 'settings': return 'Back to settings';
  }
}

export function MenuPage({ title, children }: { title: string; children: ReactNode }) {
  const { vertical, fold } = useScreen();
  const { widget } = useLocalSearchParams<{ widget?: string }>();
  return <Screen title={title} navigation={vertical ? undefined :
    <BackButton label={widget ? 'Back' : 'Back to main menu'} />}>
    <View style={[s.column, fold && { alignSelf: 'flex-start', width: fold.start }]}>
      {children}
    </View>
  </Screen>;
}

const s = StyleSheet.create({
  column: { width: '100%', alignSelf: 'center', maxWidth: 560, flex: 1 },
});
