import { Image, StyleSheet } from 'react-native';

import { wordmarkInk } from '../appearance';
import { useTheme } from './theme';

// Pepper handoff artwork from the link preview. Keep the guest and
// contact illustrations distinct so the two kinds of link are recognizable.
export function WelcomeArt({ invite = false }: { invite?: boolean }) {
  const { navigation } = useTheme();
  return <Image accessible={false} style={[s.art, { aspectRatio: invite ? 320 / 150 : 290 / 153 }]}
    source={!invite ? require('../assets/contact-garden.png') : navigation.dark
      ? require('../assets/invite-ember.png') : require('../assets/invite-cayenne.png')} />;
}

export function Wordmark() {
  const { navigation } = useTheme();
  return <Image source={require('../assets/wordmark.png')} accessibilityRole="header" accessibilityLabel="Pepper"
    style={s.wordmark} tintColor={navigation.dark ? wordmarkInk.dark : wordmarkInk.light} resizeMode="contain" />;
}

const s = StyleSheet.create({
  // Override the bundled asset's intrinsic pixel height in React Native.
  art: { width: '100%', height: 'auto', borderRadius: 22 },
  wordmark: { width: 184, maxWidth: '100%', height: 'auto', aspectRatio: 470 / 132, alignSelf: 'center', marginBottom: 14 },
});
