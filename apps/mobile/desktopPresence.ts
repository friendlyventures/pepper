import { useEffect, useRef, useState } from 'react';

export type DesktopActivity = 'focused' | 'blurred' | 'inactive';

// Only presence gets a grace period. Read receipts, typing and notifications
// still use the window's actual focus.
export function useDesktopPresence(subscribe: (listener: (state: DesktopActivity) => void) => () => void): boolean {
  const [online, setOnline] = useState(false);
  const present = useRef(false);
  useEffect(() => {
    let previous: DesktopActivity | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe(state => {
      if (previous === state) return;
      previous = state;
      clearTimeout(timer);
      const next = state === 'focused';
      if (next === present.current) return;
      const apply = () => {
        present.current = next;
        setOnline(next);
      };
      if (state === 'inactive') apply();
      else timer = setTimeout(apply, next ? 1_000 : 5_000);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [subscribe]);
  return online;
}
