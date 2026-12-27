import { runtime } from '../bridge';

export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'whenUnlockedThisDeviceOnly';

export async function getItemAsync(key: string) {
  return runtime.readSecret(key);
}

export async function setItemAsync(key: string, value: string, _options?: {
  keychainAccessible?: typeof WHEN_UNLOCKED_THIS_DEVICE_ONLY;
}) {
  runtime.writeSecret(key, value);
}

export async function deleteItemAsync(key: string) {
  runtime.deleteSecret(key);
}
