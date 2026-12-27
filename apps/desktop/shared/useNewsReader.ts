import { useCallback, useEffect, useState } from 'react';
import type { PepperNews } from '../../mobile/usePepperNews';

// A new post can arrive while the reader is scrolled back. Only clear
// unread once the last caption itself has come into view.
export function useNewsReader(news: PepperNews, active: boolean) {
  const [seen, setSeen] = useState<number>();
  const { latest, markRead } = news;
  useEffect(() => {
    if (!active || !latest || seen !== latest.id || !news.unread) return;
    const timer = setTimeout(markRead, 200);
    return () => clearTimeout(timer);
  }, [active, seen, latest, markRead, news.unread]);
  return setSeen;
}

// Pause in place on user input. Release the decoder offscreen. Reduce Motion
// requires an explicit play and returns to the poster after a single pass.
export function useNewsClip(visible: boolean, reduced: boolean) {
  const [intent, setIntent] = useState<'play' | 'pause' | 'stop'>();
  const playing = visible && (intent === 'play' || (!intent && !reduced));
  return {
    playing,
    mounted: playing || (visible && intent === 'pause'),
    loop: !reduced,
    toggle: () => setIntent(playing ? 'pause' : 'play'),
    stop: useCallback(() => setIntent('stop'), []),
  };
}
