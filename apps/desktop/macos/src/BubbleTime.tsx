import React from 'react';
import { Text, View } from 'react-native';
import { localTime as time } from '../../../mobile/localClock';

import { bubbleInsets, bubbleTimeGap, bubbleTimeText, mediaClockStyle } from '../../shared/transcript';
import { useColors } from './ui';

export { time };

export { fitsClock, mediaClockWidth } from '../../shared/transcript';

export function BubbleTime({ createdAt, mine, media, inline }: {
  createdAt: number; mine: boolean; media?: boolean; inline?: boolean;
}) {
  const c = useColors();
  return <View pointerEvents="none" style={media ? mediaClockStyle : inline ? undefined :
    { alignSelf: 'flex-end', marginTop: bubbleTimeGap - bubbleInsets.gap }}>
    <Text numberOfLines={1} adjustsFontSizeToFit style={bubbleTimeText(c, mine, media)}>
      {time(createdAt)}
    </Text>
  </View>;
}
