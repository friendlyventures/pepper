import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react';

import { watchDesktopLink, type DesktopLinkState, type DesktopPlatform } from './desktopLink';
import type { Device } from './model';

export function useDesktopLink(platform: DesktopPlatform, enabled: boolean, connect: (device: Device) => Promise<void>) {
  const [revision, setRevision] = useState(0);
  const attempt = useMemo(() => ({ platform, enabled, revision }), [platform, enabled, revision]);
  const [snapshot, setSnapshot] = useState<{ attempt: typeof attempt; state: DesktopLinkState }>();
  const onConnect = useEffectEvent(connect);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useLayoutEffect(() => {
    if (!attempt.enabled) return;
    return watchDesktopLink(attempt.platform, state => setSnapshot({ attempt, state }), device => onConnect(device));
  }, [attempt]);

  const state: DesktopLinkState = snapshot?.attempt === attempt ? snapshot.state : { busy: false };
  return { ...state, refresh };
}
