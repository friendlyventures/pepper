import { NativeModules } from 'react-native';

// All three Expo adapters share one synchronous bridge. Native failures must
// reach JS as errors, especially when a locked keychain looks like a logout.
export const storage = NativeModules.PepperStorage;
export function unwrap<T>(result: { value: T } | { error: string }): T {
  if ('error' in result) throw new Error(result.error);
  return result.value;
}

export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'whenUnlockedThisDeviceOnly';
type Options = { keychainAccessible?: typeof WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export function getItem(key: string): string | null {
  return unwrap(storage.readSecret(key));
}

export function setItem(key: string, value: string, _options?: Options): void {
  // The native store enforces this accessibility class for every item.
  unwrap(storage.writeSecret(key, value));
}

export async function getItemAsync(key: string) {
  return getItem(key);
}

export async function setItemAsync(key: string, value: string, options?: Options) {
  setItem(key, value, options);
}

export async function deleteItemAsync(key: string) {
  unwrap(storage.deleteSecret(key));
}
