import { useLayoutEffect, useMemo } from 'react';

import { gifQuery } from './inlineGif';
import type { ChatsProps, Person } from './model';

// A receiver expires a pulse after six seconds. Even a keystroke just
// before the renewal boundary should get four seconds of thinking time.
const renewMs = 2000;
const idleMs = 4000;

export function createTypingSender(publish: (active: boolean) => void) {
  let lastPulse: number | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    if (lastPulse === undefined) return;
    clearTimeout(idle);
    lastPulse = undefined;
    publish(false);
  }

  // Drive renewals only from user input. Restoring a draft, refocusing
  // the window or pausing with text in the field must never start typing.
  function change(text: string) {
    if (!text.trim() || gifQuery(text) !== null) return stop();
    const now = Date.now();
    if (lastPulse === undefined || now < lastPulse || now - lastPulse >= renewMs) {
      lastPulse = now;
      publish(true);
    }
    clearTimeout(idle);
    idle = setTimeout(stop, idleMs);
  }

  return { change, stop };
}

function ignore() {}

export function useComposerTyping(peer: Person | undefined, active: boolean, setTyping: ChatsProps['setTyping']) {
  const id = peer && !peer.saved && !peer.deleted ? peer.id : undefined;
  const sender = useMemo(() => id && setTyping
    ? createTypingSender(value => setTyping(id, value))
    : { change: ignore, stop: ignore }, [id, setTyping]);
  // Cancel the old chat before another one takes focus. Keep stop stable
  // across focus changes so it can also be used by navigation listeners.
  useLayoutEffect(() => active ? sender.stop : undefined, [active, sender]);
  return { change: active ? sender.change : ignore, stop: sender.stop };
}
