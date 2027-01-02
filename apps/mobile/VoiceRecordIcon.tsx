import { View, type ColorValue } from 'react-native';
import { voiceRecordBars } from './voiceMemo';

export function VoiceRecordIcon({ color }: { color: ColorValue }) {
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
    {voiceRecordBars.map((height, index) =>
      <View key={index} style={{ width: 2, height, borderRadius: 1, backgroundColor: color }} />)}
  </View>;
}
