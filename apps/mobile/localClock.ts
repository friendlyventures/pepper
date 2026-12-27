import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';

// Locale defaults alone miss an explicit device clock override. Older
// binaries receiving an OTA can keep using the locale until they upgrade.
type Clock = { uses24HourClock?: () => boolean | undefined };
const clock = requireOptionalNativeModule<Clock>(String(Platform.OS) === 'macos' ? 'MacWindow' : 'PepperActions');
let formatter: Intl.DateTimeFormat | undefined;

// One formatter per foreground session, never a native call per bubble.
AppState.addEventListener('change', state => {
  if (state === 'active') formatter = undefined;
});

export function localClock() {
  if (!formatter) {
    const use24 = clock?.uses24HourClock?.() ?? undefined;
    formatter = new Intl.DateTimeFormat(undefined, {
      hour: use24 ? '2-digit' : 'numeric', minute: '2-digit',
      hourCycle: use24 === undefined ? undefined : use24 ? 'h23' : 'h12',
    });
  }
  return formatter;
}

export function localTime(ms: number) {
  return localClock().format(ms);
}
