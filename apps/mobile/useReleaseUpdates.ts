import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { binaryUpdate, nodeUpdate, readReleases, testFlightHeader, testFlightHistoryHeader, type Releases } from './releases';
import { subscribeReconnect } from './subscribeReconnect';
import { createUpdateRetry } from './updateLifecycle';

const desktopFocusThrottle = 30_000;
const mobile = Platform.OS === 'android' || Platform.OS === 'ios';

async function fetchReleases(controller: AbortController) {
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('https://updates.peppermessenger.com/releases', {
      credentials: 'omit', signal: controller.signal,
      headers: mobile ? { 'Cache-Control': 'no-cache' } : undefined,
    });
    if (!response.ok) return;
    return { value: await response.json(), review: response.headers.get(testFlightHeader),
      history: response.headers.get(testFlightHistoryHeader) };
  } finally {
    clearTimeout(timeout);
  }
}

// Windows supplies a fixed-endpoint bridge, or false in the Store edition.
// The public request carries no account, node, platform or installed version.
export function useReleaseUpdates(
  installedNode?: string | null,
  load?: false | (() => Promise<unknown>),
  installedBuild?: string | null,
  isInternalTester?: (index: Releases, review?: string | null, history?: string | null) => Promise<boolean>,
) {
  const [releases, setReleases] = useState<Releases & { internal?: boolean; review?: string | null }>({});
  const [retry] = useState(createUpdateRetry);
  const checked = useRef(0);
  const pending = useRef<{ controller: AbortController; promise: Promise<void> } | undefined>(undefined);
  const refresh = useCallback(async function refresh() {
    if (load === false || AppState.currentState !== 'active') return;
    if (!pending.current) {
      if (!mobile) checked.current = Date.now();
      const controller = new AbortController();
      const promise = (load ? load().then(value => ({ value, review: null, history: null })) : fetchReleases(controller)).then(async result => {
        if (pending.current?.controller !== controller) return;
        const next = readReleases(result?.value);
        if (!next) throw new Error('Invalid release index');
        const internal = isInternalTester && await isInternalTester(next, result?.review, result?.history).catch(() => false);
        if (pending.current?.controller !== controller) return;
        retry.succeeded(refresh);
        setReleases({ ...next, internal, review: result?.review });
      }).catch(() => {
        if (pending.current?.controller !== controller) return;
        // A service outage does not block the chat or leave a withdrawn offer visible.
        setReleases({});
        retry.failed(refresh);
      }).finally(() => {
        if (pending.current?.controller === controller) pending.current = undefined;
      });
      pending.current = { controller, promise };
    }
    return pending.current.promise;
  }, [load, retry, isInternalTester]);

  useEffect(() => {
    if (load === false) return;
    let due = true;
    function leave() {
      due = true;
      // A suspended request may already have an old response waiting in the JS queue.
      if (pending.current) checked.current = 0;
      pending.current?.controller.abort();
      pending.current = undefined;
    }
    const change = (state: string) => {
      retry.setActive(state === 'active');
      if (state === 'background' || (!mobile && state !== 'active')) {
        leave();
      } else if (state === 'active' && due) {
        // Like OTA discovery, ignore transient inactive states such as permission prompts.
        due = false;
        if (mobile || Date.now() - checked.current >= desktopFocusThrottle) void refresh();
      }
    };
    change(AppState.currentState ?? 'inactive');
    const listener = AppState.addEventListener('change', change);
    // The macOS mailbox owns the native path monitor. A second observer
    // would replace it and stop it on unmount.
    const unsubscribe = Platform.OS === 'macos' ? undefined : subscribeReconnect(retry.reconnect);
    return () => {
      leave();
      retry.setActive(false);
      unsubscribe?.();
      listener.remove();
    };
  }, [load, refresh, retry]);

  return useMemo(() => ({
    binary: load === false ? undefined : binaryUpdate(releases, Platform.OS, installedBuild, releases.internal, releases.review),
    node: load === false ? undefined : nodeUpdate(releases, installedNode),
    refresh,
  }), [load, releases, installedNode, installedBuild, refresh]);
}
