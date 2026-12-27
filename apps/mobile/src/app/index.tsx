import { Text, View } from 'react-native';

import { ChatsFrame } from '../../screens/ChatList';
import { useTheme } from '../../screens/theme';
import { Mark } from '../../screens/ui';

export default function ChatsScreen() {
  const { base } = useTheme();
  return (
    <ChatsFrame>
      {split => split && (
        <View style={[base.screen, base.center, { gap: 16 }]}>
          <Mark />
          <Text style={base.copy}>Select a chat</Text>
        </View>
      )}
    </ChatsFrame>
  );
}
