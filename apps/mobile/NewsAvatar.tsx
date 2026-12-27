import React from 'react';
import { Image } from 'react-native';

// News has a fixed channel identity, even when the app mark follows the theme.
export function NewsAvatar({ size }: { size: number }) {
  return <Image accessible={false} source={require('./assets/icon.png')}
    style={{ width: size, height: size, borderRadius: size / 2 }} />;
}
