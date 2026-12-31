import { galleryKey } from './mediaGallery';
import type { Message } from './model';

type Read = () => Promise<number>;
export type ObserveTransfer = (read?: () => Promise<number | 'retrying'>, cancel?: () => Promise<void>, readRoute?: Read) => void;
export type Progress = number | 'retrying' | 'canceling';
export type TransferSample = { progress: Progress; route?: string };
type Attempt = {
  sample?: TransferSample;
  timer?: ReturnType<typeof setTimeout>;
  cancel?: () => Promise<void>;
  stopping?: boolean;
};

// Signed RTT in microseconds. Zero means the transport has no active path.
function routeLabel(value: number) {
  if (!Number.isFinite(value) || value === 0) return;
  const ms = Math.abs(value) / 1000;
  return (value > 0 ? 'Direct' : 'Relay') + ' · ' + (ms < 1 ? '<1' : Math.round(ms)) + ' ms';
}

export function transferKey(direction: 'upload' | 'download', message: Message) {
  return direction + ':' + galleryKey(message);
}

// Ephemeral and scoped to a mailbox. A tick only invalidates subscribers
// for this attachment, never the mailbox snapshot or transcript.
export function createTransfers(debugMode: () => boolean) {
  const attempts = new Map<string, Attempt>();
  const listeners = new Map<string, Set<() => void>>();
  let generation = 0;
  function notify(key: string) {
    listeners.get(key)?.forEach(listener => listener());
  }
  function remove(key: string) {
    const current = attempts.get(key);
    clearTimeout(current?.timer);
    attempts.delete(key);
    if (current?.sample) notify(key);
  }
  async function stop(attempt: Attempt) {
    if (!attempt.cancel || attempt.stopping) return;
    attempt.stopping = true;
    try { await attempt.cancel(); } catch { /* Retry with the next progress sample. */ }
    finally { attempt.stopping = false; }
  }
  return {
    get pending() { return attempts.size > 0; },
    get generation() { return generation; },
    get: (key: string) => attempts.get(key)?.sample,
    subscribe(key: string, listener: () => void) {
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set);
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(key);
      };
    },
    clear() {
      generation++;
      for (const key of attempts.keys()) remove(key);
    },
    cancelRetry(key: string) {
      if (attempts.get(key)?.sample?.progress === 'retrying') remove(key);
    },
    canCancel(key: string) {
      const attempt = attempts.get(key);
      const progress = attempt?.sample?.progress;
      return !attempt || progress === 'retrying' ||
        (!!attempt.cancel && progress !== 'canceling' && progress !== 1);
    },
    // Only a draft outside a live attempt is safe to discard locally.
    // Native cancellation and registration can travel on different queues.
    cancelUpload(key: string, discard: () => void, pause: () => boolean) {
      const attempt = attempts.get(key);
      const progress = attempt?.sample?.progress;
      if (!attempt || progress === 'retrying') {
        remove(key);
        discard();
        return;
      }
      if (!attempt.cancel || progress === 'canceling' || progress === 1) return;
      if (!pause()) return;
      attempt.sample = { progress: 'canceling' };
      notify(key);
      void stop(attempt);
    },
    // Both queues return null for transient failures during backoff.
    async track<T>(key: string, run: (observe: ObserveTransfer) => Promise<T>): Promise<T> {
      const previous = attempts.get(key);
      clearTimeout(previous?.timer);
      const attempt: Attempt = {};
      attempts.set(key, attempt);
      const observe: ObserveTransfer = (read, cancel, readRoute) => {
        attempt.cancel = cancel;
        if (previous?.sample) notify(key);
        // Sample at most every fourth progress tick. A busy diagnostics
        // bridge must never hold up byte counts or cancellation.
        let routeTicks = 0;
        let readingRoute = false;
        async function sampleRoute(read: Read) {
          readingRoute = true;
          let route: string | undefined;
          try { route = routeLabel(await read()); } catch { /* No current route. */ }
          readingRoute = false;
          if (attempts.get(key) !== attempt || !debugMode()) return;
          const sample = attempt.sample;
          if (!sample || sample.progress === 'canceling' || sample.route === route) return;
          attempt.sample = { ...sample, route };
          notify(key);
        }
        async function tick() {
          let value: number | 'retrying' = -1;
          // Older app builds only have request(). Give them one delayed,
          // indeterminate update, with no polling or synthetic percentage.
          try { value = read ? await read() : -2; } catch { /* Progress is best effort. */ }
          if (attempts.get(key) !== attempt) return;
          const sample = attempt.sample;
          if (sample?.progress === 'canceling' && value !== 1) {
            // A native slot may not have existed when cancel was pressed.
            // Keep the same token until the send settles or enters saving.
            void stop(attempt);
          } else {
            const debug = readRoute && debugMode();
            const progress = value === 'retrying' || value === -2 || (value >= 0 && value <= 1) ? value : sample?.progress;
            const route = debug ? sample?.route : undefined;
            if (progress !== undefined && (progress !== sample?.progress || route !== sample?.route)) {
              attempt.sample = { progress, route };
              notify(key);
            }
            if (!debug) routeTicks = 0;
            else if (progress !== undefined && routeTicks++ % 4 === 0 && !readingRoute) void sampleRoute(readRoute);
          }
          if (read && attempts.get(key) === attempt) attempt.timer = setTimeout(tick, 120);
        }
        // Short transfers need no indicator. Schedule the next read only
        // after this one settles, even when the native bridge is busy.
        attempt.timer = setTimeout(tick, 120);
      };
      let retry = false;
      try {
        const result = await run(observe);
        retry = result === null;
        return result;
      } finally {
        if (attempts.get(key) === attempt) {
          if (retry) {
            clearTimeout(attempt.timer);
            attempts.set(key, { sample: { progress: 'retrying' } });
            notify(key);
          } else remove(key);
        }
      }
    },
  };
}
