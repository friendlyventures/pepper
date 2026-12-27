import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { localClock } from './localClock';

// Use local calendar boundaries. The day the clocks change can be 23 or 25 hours.
function calendar(now: Date) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  const week = new Date(year, month, day - 6).getTime();
  const today = new Date(year, month, day).getTime();
  const tomorrow = new Date(year, month, day + 1).getTime();
  const time = localClock();
  const { locale, timeZone, hour12 } = time.resolvedOptions();
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const fullDate = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', year: 'numeric' });
  return {
    key: [today, locale, timeZone, hour12].join(':'),
    tomorrow,
    format(ms: number) {
      if (ms >= today && ms < tomorrow) return time.format(ms);
      if (ms >= week && ms < today) return weekday.format(ms);
      return (new Date(ms).getFullYear() === year ? date : fullDate).format(ms);
    },
  };
}

// All visible lists and search results share one midnight timer. Recreate
// the formatters on resume in case the time zone or locale changed.
const listeners = new Set<() => void>();
let current: ReturnType<typeof calendar> | undefined;
let timer: ReturnType<typeof setTimeout>;
let foreground: ReturnType<typeof AppState.addEventListener>;

function refresh() {
  clearTimeout(timer);
  const next = calendar(new Date());
  timer = setTimeout(refresh, next.tomorrow - Date.now());
  if (next.key === current?.key) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    refresh();
    foreground = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearTimeout(timer);
      foreground.remove();
      current = undefined;
    }
  };
}

export function useChatTimestamp() {
  return useSyncExternalStore(subscribe, () => (current ??= calendar(new Date())).format);
}
