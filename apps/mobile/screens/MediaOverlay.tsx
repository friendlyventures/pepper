import { type ReactNode, useState } from 'react';
import { Keyboard } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardController, OverKeyboardView } from 'react-native-keyboard-controller';

export function MediaOverlay({ children }: { children: ReactNode }) {
  // Keep the opening window through dismissal. Changing hosts mid-gesture
  // would remount the viewer and invalidate the measured source frame.
  const [overKeyboard] = useState(() => KeyboardController.isVisible() || Keyboard.isVisible());
  if (!overKeyboard) return children;

  // This is a separate native surface. It needs its own gesture root but
  // leaves first responder and the transcript's keyboard inset untouched.
  return (
    <OverKeyboardView visible>
      <GestureHandlerRootView accessibilityViewIsModal>{children}</GestureHandlerRootView>
    </OverKeyboardView>
  );
}
