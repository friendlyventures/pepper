import { requireOptionalNativeModule } from 'expo';

type Browser = { openInAppBrowser?(url: string): Promise<boolean> };

// Only an unavailable viewer permits the caller's external browser fallback.
// Keep Pepper covered until the viewer closes, including on iOS where opening
// SafariServices doesn't change AppState.
export async function openInAppBrowser(url: string): Promise<boolean> {
  const actions = requireOptionalNativeModule<Browser>('PepperActions');
  return actions?.openInAppBrowser?.(url) ?? false;
}
