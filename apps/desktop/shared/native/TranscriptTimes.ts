import { useCallback, useEffect, useMemo, useState } from 'react';
import { Animated, Easing } from 'react-native';

// One graph for the entire transcript. Move the bubble and its receipt
// together, leaving the text measure and the scroll extent untouched.
export function useTranscriptTimes(inline: boolean, reduce: boolean, width: number) {
  const [offset] = useState(() => new Animated.Value(0));
  const [shown, setShown] = useState(false);
  const settle = useCallback((value: number) => {
    if (reduce) offset.setValue(value);
    else Animated.timing(offset, {
      toValue: value, duration: 235, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    }).start();
  }, [offset, reduce]);
  const show = useCallback((visible: boolean) => {
    setShown(visible);
    settle(visible ? width : 0);
  }, [settle, width]);
  useEffect(() => {
    if (inline) {
      offset.setValue(0);
      setShown(false);
    }
  }, [inline, offset]);

  return useMemo(() => {
    const inputRange = [0, width];
    const shift = offset.interpolate({ inputRange, outputRange: [0, -width] });
    const opacity = offset.interpolate({ inputRange: [0, width * 0.75], outputRange: [0, 1], extrapolate: 'clamp' });
    return {
      inline, shown, show, offset, settle, shift, sent: !inline && { transform: [{ translateX: shift }] },
      clock: { opacity, transform: [{ translateX: offset.interpolate({ inputRange, outputRange: [width, 0] }) }] },
      hover: { opacity: offset.interpolate({ inputRange: [0, 8], outputRange: [1, 0], extrapolate: 'clamp' }) },
    };
  }, [inline, offset, settle, show, shown, width]);
}
