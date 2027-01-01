import { inAppBrowserEnabled } from '../../../mobile/browserPreference';
import { launchWebLink } from '../../../mobile/links/browser';
import { openExternal, openInAppBrowser } from './shell';

// Both paths keep the original labeled-link or bot confirmation in the
// trusted native shell, even when no in-app browser is available.
export function openWebLink(value: string | { confirm: string }) {
  return launchWebLink(typeof value === 'string' ? value : value.confirm, inAppBrowserEnabled(),
    () => openInAppBrowser(value), () => openExternal(value));
}
