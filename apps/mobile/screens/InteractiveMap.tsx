import { requireNativeView } from 'expo';
import type { ComponentProps } from 'react';
import { type NativeSyntheticEvent, Platform, StyleSheet, View, type ViewProps } from 'react-native';
import Animated, { useAnimatedStyle, useEvent, useSharedValue, withTiming } from 'react-native-reanimated';

import { mapPinInk } from '../../../packages/brand/themes';
import type { LocationFix } from '../location';
import type { Person } from '../model';
import { pinBoxShadow } from '../pinShadow';
import { SymbolView } from './symbols';
import { useTheme } from './theme';
import { Avatar } from './ui';

type Coordinate = Pick<LocationFix, 'latitude' | 'longitude'>;
type Camera = {
  layer: 'standard' | 'satellite' | 'hybrid';
  focus: 'pin' | 'user' | 'all';
  revision: number;
  topInset: number;
  bottomInset: number;
};
type Props = Camera & {
  point: LocationFix;
  sender?: Person;
  user?: LocationFix;
  onPick?: (fix: LocationFix) => void;
  onMoving?: (moving: boolean) => void;
  onUnavailable: () => void;
};

type Projection = NativeSyntheticEvent<{ x: number; y: number }>;
type MapProps = ViewProps & {
  scene: Coordinate & Camera & {
    dark: boolean;
    picking: boolean;
    userLatitude?: number;
    userLongitude?: number;
  };
  onPick: (event: NativeSyntheticEvent<Coordinate>) => void;
  onMoving: (event: NativeSyntheticEvent<{ moving: boolean }>) => void;
  onProjection: (event: Projection) => void;
  onUnavailable: () => void;
};

const MapView = Animated.createAnimatedComponent(requireNativeView<MapProps>('PepperLocation'));

export function InteractiveMap({ point, sender, user, onPick, onMoving, onUnavailable, ...camera }: Props) {
  const { navigation } = useTheme();

  // Follow the projection at display rate without rerendering the sheet on each pan frame.
  const position = useSharedValue({ x: -100, y: -100 });
  const lift = useSharedValue(0);
  const project = useEvent<Projection>(event => {
    'worklet';
    position.set({ x: event.x, y: event.y });
  }, ['onProjection']);
  const anchor = useAnimatedStyle(() => ({
    transform: [{ translateX: position.get().x }, { translateY: position.get().y }],
  }));
  const offset = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }));

  return (
    <View style={StyleSheet.absoluteFill}>
      <MapView style={StyleSheet.absoluteFill}
        scene={{ ...camera, latitude: point.latitude, longitude: point.longitude, picking: !!onPick,
          dark: navigation.dark, ...(user && { userLatitude: user.latitude, userLongitude: user.longitude }) }}
        onProjection={project}
        onMoving={({ nativeEvent: { moving } }) => {
          lift.set(withTiming(moving ? 9 : 0, { duration: 140 }));
          onMoving?.(moving);
        }}
        onPick={({ nativeEvent: { latitude, longitude } }) =>
          onPick?.({ latitude, longitude, accuracy: 0, timestamp: Date.now() })}
        onUnavailable={() => {
          // iOS build 151 reports individual MapKit load errors here, even
          // during zoom. Keep the camera, gesture and selection intact.
          if (Platform.OS !== 'android') return;
          onMoving?.(false);
          onUnavailable();
        }}
      />
      <Animated.View pointerEvents="none" style={[styles.anchor, anchor]}>
        <MapMarker sender={sender} offset={offset} />
      </Animated.View>
    </View>
  );
}

export function MapMarker({ sender, offset }: { sender?: Person; offset?: ComponentProps<typeof Animated.View>['style'] }) {
  const { color, navigation } = useTheme();
  const backgroundColor = sender ? mapPinInk : color.primary;
  return <>
    <View style={[styles.dot, { backgroundColor: color.primary }]} />
    <Animated.View style={[styles.flag, { boxShadow: pinBoxShadow(44, !navigation.dark) }, offset]}>
      <View style={[styles.tail, { backgroundColor }]} />
      <View style={[styles.face, { backgroundColor }]}>
        {sender ? <Avatar person={sender} size={40} /> :
          <SymbolView name="mappin.and.ellipse" size={24} tintColor={color.onPrimary} />}
      </View>
    </Animated.View>
  </>;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  dot: { position: 'absolute', left: -5, top: -5, width: 10, height: 10,
    borderRadius: 5, borderWidth: 2, borderColor: mapPinInk },
  flag: { position: 'absolute', left: -22, top: -54, width: 44, height: 44, borderRadius: 22 },
  face: { flex: 1, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tail: { position: 'absolute', left: 16, bottom: -2, width: 12, height: 12, borderRadius: 2, transform: [{ rotate: '45deg' }] },
});
