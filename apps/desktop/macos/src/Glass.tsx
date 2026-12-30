import React from 'react';
import {
  Animated, Pressable, requireNativeComponent, StyleSheet, View,
  type PressableProps, type StyleProp, type ViewProps, type ViewStyle,
} from 'react-native';

import { isDarkTheme, useAppearance } from '../../../mobile/appearance';

const Material = Animated.createAnimatedComponent(requireNativeComponent<ViewProps & {
  radius: number; dark: boolean; buttonBezel?: boolean; pressed?: boolean; toolbarButton?: boolean;
}>('PepperGlass'));

export function Glass({ radius = 18, backdropTop, children, ...props }: ViewProps & {
  radius?: number; backdropTop?: Animated.AnimatedInterpolation<number>;
}) {
  const dark = isDarkTheme(useAppearance().active);
  return <View {...props}>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Material dark={dark} radius={radius} style={[StyleSheet.absoluteFill, backdropTop && { top: backdropTop }]} />
    </View>
    {children}
  </View>;
}

// Let AppKit draw and highlight the bezel. The existing Pressable remains the
// sole responder for clicks, drag cancellation, long presses and keyboard use.
export function GlassBezel({ pressed, radius, dark, toolbarButton }: {
  pressed: boolean; radius: number; dark?: boolean; toolbarButton?: boolean;
}) {
  const theme = useAppearance().active;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <Material buttonBezel pressed={pressed} toolbarButton={toolbarButton} radius={radius}
      dark={dark ?? isDarkTheme(theme)} style={StyleSheet.absoluteFill} />
  </View>;
}

export function GlassButton({ label, toolbarButton, dark, radius = 18, style, disabled, children, ...props }:
  Omit<PressableProps, 'style'> & {
    label: string; toolbarButton?: boolean; dark?: boolean; radius?: number;
    style?: StyleProp<ViewStyle>; ref?: React.Ref<View>;
  }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} focusable={!disabled} enableFocusRing mouseDownCanMoveWindow={false}
    disabled={disabled} accessibilityState={{ disabled: !!disabled }} {...props}
    style={[styles.button, { borderRadius: radius }, style, disabled && styles.disabled]}>
    {state => <>
      <GlassBezel pressed={state.pressed} toolbarButton={toolbarButton} radius={radius} dark={dark} />
      {typeof children === 'function' ? children(state) : children}
    </>}
  </Pressable>;
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center', cursor: 'pointer' },
  disabled: { opacity: 0.45, cursor: 'auto' },
});
