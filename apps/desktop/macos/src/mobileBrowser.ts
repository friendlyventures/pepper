import { NativeModules } from 'react-native';

export function openInAppBrowser(url: string): Promise<boolean> {
  return NativeModules.MacWindow?.openInAppBrowser?.(url) ?? Promise.resolve(false);
}
