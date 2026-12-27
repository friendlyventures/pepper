import { requireNativeModule } from 'expo';
import { useNavigation } from 'expo-router';
import type { NativeStackNavigationProp } from 'expo-router/native-stack';
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { findNodeHandle, Platform, type TextInput } from 'react-native';
import { KeyboardController, KeyboardEvents, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { useDerivedValue, useSharedValue } from 'react-native-reanimated';

const actions = requireNativeModule<{ resumeComposer: (tag: number) => Promise<boolean> }>('PepperActions');

// The keyboard belongs to the whole stack. During a push UIKit slides a
// snapshot of it but reports zero height to the outgoing chat. Resizing the
// inverted list then exposes older messages in the middle of the transition.
export function useProfileVisit(input: RefObject<React.ComponentRef<typeof TextInput> | null>,
  typing: boolean, lastRow?: string) {
  const navigation = useNavigation<NativeStackNavigationProp<{ conversation: { peer: string } }>>();
  const { height, progress } = useReanimatedKeyboardAnimation();
  const held = useSharedValue<number | null>(null);
  const keyboard = useDerivedValue(() => held.value ?? height.value);
  const [indicator, setIndicator] = useState<{ typing: boolean; lastRow?: string }>();
  const visit = useRef<{ restore: boolean; phase: 'opening' | 'covered' | 'waiting' } | null>(null);

  const beforeProfile = useCallback(() => {
    const current = height.get();
    held.set(current);
    setIndicator({ typing, lastRow });
    const restore = current < 0 && !!input.current?.isFocused();
    visit.current = { restore, phase: 'opening' };
    // Android Back can hide the IME without blurring the editor. Reattaching
    // that focused view would otherwise reopen a keyboard the user dismissed.
    if (Platform.OS === 'android' && !restore) input.current?.blur();
  }, [height, held, input, lastRow, typing]);

  useLayoutEffect(() => {
    function release() {
      visit.current = null;
      held.set(null);
      setIndicator(undefined);
    }
    const start = navigation.addListener('transitionStart', ({ data }) => {
      const current = visit.current;
      if (!current) return;
      if (data.closing) {
        current.phase = 'covered';
      } else if (current.restore && Platform.OS === 'android') {
        input.current?.focus();
        const tag = findNodeHandle(input.current);
        if (tag != null) void actions.resumeComposer(tag);
      }
    });
    // A cancelled interactive pop never completes the chat's appearance.
    // Also ignore the initial appearance if the profile was tapped early.
    const finish = navigation.addListener('transitionEnd', ({ data }) => {
      const current = visit.current;
      if (data.closing || current?.phase !== 'covered') return;
      if (current.restore && !input.current?.isFocused()) input.current?.focus();
      if (current.restore && KeyboardController.isVisible() && progress.get() < 1) {
        current.phase = 'waiting';
      } else {
        release();
      }
    });
    const settled = () => { if (visit.current?.phase === 'waiting') release(); };
    const shown = KeyboardEvents.addListener('keyboardDidShow', settled);
    const hidden = KeyboardEvents.addListener('keyboardDidHide', settled);
    return () => { start(); finish(); shown.remove(); hidden.remove(); };
  }, [navigation, input, held, progress]);

  // Keep only the existing typing space stable. A real new message always
  // supersedes it, and live typing can animate again once back in the chat.
  return { beforeProfile, keyboard, typing: indicator && indicator.lastRow === lastRow ? indicator.typing : typing };
}
