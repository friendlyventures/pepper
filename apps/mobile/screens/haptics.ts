import * as Haptics from 'expo-haptics';
import { useLayoutEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

// Use Android's system feedback so the user's touch settings apply.
export function lightHaptic(): void {
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick).catch(() => {});
  } else if (Platform.OS === 'ios') {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

export function sendHaptic(): void {
  if (AppState.currentState === 'active') lightHaptic();
}

export function pinHaptic(phase: 'lift' | 'slot'): void {
  if (AppState.currentState !== 'active') return;
  const lift = phase === 'lift';
  if (Platform.OS === 'android') {
    const effect = Haptics.AndroidHaptics;
    const type = Platform.Version >= 34
      ? lift ? effect.Drag_Start : effect.Segment_Tick
      : lift ? effect.Long_Press : effect.Clock_Tick;
    void Haptics.performAndroidHapticsAsync(type).catch(() => {});
  } else if (Platform.OS === 'ios') {
    const feedback = lift ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium) : Haptics.selectionAsync();
    void feedback.catch(() => {});
  }
}

// Preparing a GIF or forwarding can outlive the screen or a trip to the background.
export function useDeferredSendHaptic() {
  const session = useRef(0);
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') session.current++;
    });
    return () => {
      subscription.remove();
      session.current++;
    };
  }, []);

  return () => {
    const start = session.current;
    const active = AppState.currentState === 'active';
    return () => {
      if (active && start === session.current) sendHaptic();
    };
  };
}
