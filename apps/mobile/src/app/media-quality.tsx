import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { settingsTitles } from '../../settingsSections';
import { SettingSwitchRow } from '../../screens/AppearancePicker';
import { useChat } from '../../chatContext';
import { cameraQualitySettings, mediaQualitySettings } from '../../mediaQualitySettings';
import { MobileSettingsGroup } from '../../screens/MobileSettingsGroup';
import { MediaQualityPicker } from '../../screens/MediaQualityPicker';
import { Screen, useScreen } from '../../screens/Screen';
import { SymbolView } from '../../screens/symbols';
import { useTheme } from '../../screens/theme';
import { BackButton, noScrollIndicators } from '../../screens/ui';

export default function MediaQualityScreen() {
  const chat = useChat();
  const settings = mediaQualitySettings(chat);
  const camera = cameraQualitySettings(chat);
  const { base, color } = useTheme();
  const { bottom, vertical } = useScreen();
  return <Screen title={settingsTitles.media} extendBottom navigation={!vertical && <BackButton label="Back to settings" />}>
    <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
      contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
      {settings && <MobileSettingsGroup title="Sending quality">
        <Text style={[base.note, s.scope]}>{settings.scope}</Text>
        <MediaQualityPicker settings={settings} icon={kind =>
          <SymbolView name={kind === 'photo' ? 'photo.on.rectangle' : 'video'} size={19} tintColor={color.primary} />} />
      </MobileSettingsGroup>}
      {(camera || chat.setConserveMobileData) && <MobileSettingsGroup title="On this device">
        {camera && <MediaQualityPicker settings={camera} icon={() =>
          <SymbolView name="video" size={19} tintColor={color.primary} />} />}
        {chat.setConserveMobileData && <View style={[s.panel, { backgroundColor: color.surface }]}>
          <SettingSwitchRow testID="conserve-mobile-data" title="Conserve mobile data"
            detail="Skip preloading nearby photos and videos on cellular and metered networks."
            icon={<SymbolView name="antenna.radiowaves.left.and.right" size={20} tintColor={color.primary} />}
            value={!!chat.conserveMobileData} onValueChange={chat.setConserveMobileData} />
        </View>}
      </MobileSettingsGroup>}
      {!settings && !camera && !chat.setConserveMobileData && <Text style={base.copy}>Sign in to change media quality.</Text>}
    </ScrollView>
  </Screen>;
}

const s = StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 8, gap: 18 },
  scope: { paddingHorizontal: 10 },
  panel: { borderRadius: 16 },
});
