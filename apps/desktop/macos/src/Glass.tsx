import React from 'react';
import { Animated, requireNativeComponent, StyleSheet, View, type ViewProps } from 'react-native';

import { colorsById, isDarkTheme, useAppearance } from '../../../mobile/appearance';

const Material = Animated.createAnimatedComponent(requireNativeComponent<ViewProps & { radius: number; glassTint?: string; toolbarButton?: boolean }>('PepperGlass'));

export function Glass({ radius = 18, toolbarButton = false, backdropTop, children, ...props }: ViewProps & {
  radius?: number; toolbarButton?: boolean; backdropTop?: Animated.AnimatedInterpolation<number>;
}) {
  const { active } = useAppearance();
  // Use the theme's text color at 10% to soften the white sheen over pale backgrounds.
  const tint = isDarkTheme(active) ? undefined : colorsById[active].text + '1a';
  return <View {...props}>
    {/* The native view adapter may retain the last tint when a prop is omitted. */}
    <Material key={tint ?? 'untinted'} radius={radius} glassTint={tint} toolbarButton={toolbarButton} style={[StyleSheet.absoluteFill, backdropTop && { top: backdropTop }]} />
    {children}
  </View>;
}
