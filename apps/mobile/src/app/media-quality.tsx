import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useChat } from '../../chatContext';
import { mediaQualitySettings } from '../../mediaQualitySettings';
import { MediaQualityPicker } from '../../screens/MediaQualityPicker';
import { Screen, useScreen } from '../../screens/Screen';
import { SymbolView } from '../../screens/symbols';
import { useTheme } from '../../screens/theme';
import { BackButton, noScrollIndicators } from '../../screens/ui';

export default function MediaQualityScreen() {
  const settings = mediaQualitySettings(useChat());
  const { base, color } = useTheme();
  const { bottom, vertical } = useScreen();
  return <Screen title="Media quality" extendBottom navigation={!vertical && <BackButton label="Back to settings" />}>
    <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
      contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
      <View style={s.intro}>
        <View style={[base.center, s.badge, { backgroundColor: color.selection }]}>
          <SymbolView name="photo.on.rectangle" size={32} tintColor={color.primary} />
        </View>
        <Text style={[base.copy, s.description]}>{settings?.scope ?? 'Sign in to change media quality.'}</Text>
      </View>
      {settings && <MediaQualityPicker settings={settings} icon={kind =>
        <SymbolView name={kind === 'photo' ? 'photo.on.rectangle' : 'video'} size={19} tintColor={color.primary} />} />}
    </ScrollView>
  </Screen>;
}

const s = StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 20, gap: 24 },
  intro: { alignItems: 'center', gap: 12 },
  badge: { width: 64, height: 64, borderRadius: 19 },
  description: { textAlign: 'center', maxWidth: 270 },
});
