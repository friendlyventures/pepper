import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView } from 'react-native';

import { useAppearance } from '../../appearance';
import { Screen, useScreen } from '../../screens/Screen';
import { ThemePicker } from '../../screens/ThemePicker';
import { BackButton, noScrollIndicators } from '../../screens/ui';

export default function Themes() {
  const appearance = useAppearance();
  const { endPreview } = appearance;
  const { bottom, vertical } = useScreen();
  useFocusEffect(useCallback(() => endPreview, [endPreview]));
  return <Screen title="Themes" extendBottom navigation={!vertical && <BackButton label="Back to appearance" />}>
    <ScrollView {...noScrollIndicators} testID="themes-scroll" contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ width: '100%', maxWidth: 660, alignSelf: 'center',
        paddingHorizontal: 16, paddingTop: 10, paddingBottom: bottom + 24 }}>
      <ThemePicker {...appearance} />
    </ScrollView>
  </Screen>;
}
