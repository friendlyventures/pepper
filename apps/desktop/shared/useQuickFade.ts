import { useLayoutEffect, useState } from 'react';
import { Animated, Easing } from 'react-native';

// Input and focus follow open immediately. Only the visual layer lives
// through the close transition. Reopen from the current opacity.
export function useQuickFade(open: boolean, reduced: boolean) {
  const [opacity] = useState(() => new Animated.Value(open && reduced ? 1 : 0));
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (reduced) {
      opacity.setValue(open ? 1 : 0);
      setPresent(open);
      return;
    }
    if (!open && !present) return;
    if (open && !present) {
      setPresent(true);
      return;
    }
    const fade = Animated.timing(opacity, {
      toValue: open ? 1 : 0, duration: open ? 115 : 85, easing: Easing.out(Easing.quad),
      isInteraction: false, useNativeDriver: false,
    });
    fade.start(({ finished }) => {
      if (finished && !open) setPresent(false);
    });
    return () => fade.stop();
  }, [open, reduced, opacity, present]);
  return { mounted: open || (!reduced && present), opacity };
}
