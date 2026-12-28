import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { appStoreHeader, mobileUpdate, nodeUpdate, playStableHeader, readReleases, testFlightHeader,
  testFlightHistoryHeader, type ReleaseLine, type Releases } from './releases';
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
      history: response.headers.get(testFlightHistoryHeader),
      stable: response.headers.get(Platform.OS === 'ios' ? appStoreHeader : playStableHeader) };
  } finally {
    clearTimeout(timeout);
  }
}

// Windows supplies a fixed-endpoint bridge, or false in the Store edition.
// The public request carries no account, node, platform or installed version.
export function useReleaseUpdates(
  installedNode?: string | null,
  load?: false | (() => Promise<unknown>),
  app?: {
    build: string | null;
    version: string | null;
    resolveLine: () => Promise<ReleaseLine | undefined>;
    isInternalTester?: (index: Releases, review?: string | null, history?: string | null) => Promise<boolean>;
  },
) {
  const [releases, setReleases] = useState<Releases>({});
  const [binary, setBinary] = useState<ReturnType<typeof mobileUpdate>>();
  const [retry] = useState(createUpdateRetry);
  const checked = useRef(0);
  const latest = useRef<{ controller: AbortController; pending?: Promise<void> } | undefined>(undefined);
  const refresh = useCallback(async function refresh() {
    if (load === false || AppState.currentState !== 'active') return;
    if (!latest.current?.pending) {
      if (!mobile) checked.current = Date.now();
      latest.current?.controller.abort();
      const controller = new AbortController();
      const line = app?.resolveLine().catch(() => undefined);
      const request = load ? load().then(value => ({ value, review: null, history: null, stable: null }))
        : fetchReleases(controller);
      const pending = request.then(result => {
        if (controller.signal.aborted) return;
        const next = readReleases(result?.value);
        if (!next) throw new Error('Invalid release index');
        retry.succeeded(refresh);
        setReleases(next);
        // StoreKit and local tester proof must not delay node discovery.
        if (app && line) void line.then(async track => {
          if (controller.signal.aborted) return;
          const internal = track === 'beta' && await app.isInternalTester?.(next, result?.review, result?.history)
            .catch(() => false);
          if (!controller.signal.aborted) setBinary(mobileUpdate(
            { ...next, internal, review: result?.review, stable: result?.stable }, Platform.OS, track, app));
        });
      }).catch(() => {
        if (latest.current?.controller !== controller) return;
        // A service outage does not block the chat or leave a withdrawn offer visible.
        setReleases({});
        setBinary(undefined);
        retry.failed(refresh);
      }).finally(() => {
        if (latest.current?.controller === controller) latest.current.pending = undefined;
      });
      latest.current = { controller, pending };
    }
    return latest.current.pending;
  }, [load, retry, app]);

  useEffect(() => {
    if (load === false) return;
    let due = true;
    function leave() {
      due = true;
      // A suspended request may already have an old response waiting in the JS queue.
      if (latest.current?.pending) checked.current = 0;
      latest.current?.controller.abort();
      latest.current = undefined;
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
    binary: load === false ? undefined : binary,
    node: load === false ? undefined : nodeUpdate(releases, installedNode),
    refresh,
  }), [load, releases, installedNode, binary, refresh]);
}
