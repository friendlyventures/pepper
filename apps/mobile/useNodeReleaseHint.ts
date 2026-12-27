import { useEffect, useEffectEvent, useRef } from 'react';
import { AppState } from 'react-native';
import type { NodeUpdates } from './nodeUpdates';
import { nodeUpdate } from './releases';

// A feed entry can only wake the authenticated launcher. Only its verified
// offer, received through account sync, can expose an install action.
export function useNodeReleaseHint(updates: NodeUpdates | undefined, hint: ReturnType<typeof nodeUpdate>) {
  const last = useRef<{ version: string; time: number } | null>(null);
  const check = useEffectEvent(() => updates?.checkInBackground());
  const current = updates?.current;
  const available = updates?.available;
  const enabled = updates?.canCheckForRelease;
  useEffect(() => {
    if (!current) last.current = null;
    if (!enabled || !hint || hint.current !== current || AppState.currentState !== 'active') return;
    if (available && !nodeUpdate({ node: hint.latest }, available)) return;
    // Share the foreground feed cadence. No extra timer, and no check loop
    // if an older launcher can't install the release or is retrying a download.
    const now = Date.now();
    const previous = last.current;
    if (previous?.version === hint.latest && now >= previous.time && now - previous.time < 10 * 60_000) return;
    last.current = { version: hint.latest, time: now };
    check();
  }, [current, available, enabled, hint]);
}
