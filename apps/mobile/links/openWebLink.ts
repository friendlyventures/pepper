import { Linking } from 'react-native';
import { inAppBrowserEnabled } from '../browserPreference';
import { openInAppBrowser } from '../mobileBrowser';
import { launchWebLink } from './browser';

export function openWebLink(url: string) {
  return launchWebLink(url, inAppBrowserEnabled(), () => openInAppBrowser(url), () => Linking.openURL(url));
}
