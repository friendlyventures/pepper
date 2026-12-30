import { runtime } from '../bridge';
import { isMapLink } from '../../../../mobile/links/mapsPreview';
import { isSocialPost } from './socialPreview';

// All nodes share a relying party. Reject another node's passkey before the
// shared account client sends anything to the selected endpoint.
function accountId(node: string, handle: string) {
  if (!/^[0-9a-f]{64}$/.test(node) || !/^[A-Za-z0-9_-]{85}[AQgw]$/.test(handle)) return null;
  const bytes = atob(handle.replaceAll('-', '+').replaceAll('_', '/'));
  const hex = Array.from(bytes, byte => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return hex.startsWith(node) ? hex.slice(64) : null;
}

async function passkey(action: 'create' | 'get', nodeId: string, options: string, providerId?: string) {
  const result = await runtime.passkey(action, nodeId, options, providerId);
  // Error fields do not survive context isolation. Recreate the public code
  // here so that a cancellation can be distinguished from unavailability.
  if ('error' in result) throw Object.assign(new Error('Passkey failed'), { code: result.error });
  return result.value;
}

// Mirror links.rs for synchronous card selection before URL normalization.
// The transport independently enforces the full policy, including DNS checks.
function canPreview(raw: string) {
  if (raw.length > 2048 || /[^\x21-\x7e]/.test(raw)) return false;
  if (isSocialPost(raw) || isMapLink(raw)) return true;
  const query = raw.indexOf('?');
  if (query >= 0) {
    // Keep this in sync with pepper_relays::valid_preview_query.
    if (!/^(?:s=(?:&igrules=(?:true|false))?|igrules=(?:true|false)(?:&s=)?)$/.test(raw.slice(query + 1))) return false;
    raw = raw.slice(0, query);
  }
  const domain = /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})(?:\/[a-z0-9._~/-]*)?$/i.exec(raw)?.[1];
  if (!domain || domain.length > 253 || /\.(local|localhost|internal|ts\.net|arpa|onion|test|invalid|example|lan|home)$/i.test(domain)) return false;
  return !/(?:^|[./_-])(?:invite|invitation|join|pair|pairing|contact|auth|oauth|login|signup|password|reset|verify|magic|token|session|unsubscribe|logout|confirm|activate|secret)(?:[./_-]|$)|[a-z0-9_]{24,}|[a-f0-9-]{32,}|(?:^|\/)\.{1,2}(?:\/|$)/i.test(raw);
}

const voice = (runtime as typeof runtime & {
  voice?: import('../../../../mobile/callSession').VoiceEngine & { voiceVisualReady?(): boolean; voiceCameraReady?(): boolean; voiceScreenReady?(): boolean };
}).voice;

const modules = {
  PepperActions: { uses24HourClock: runtime.uses24HourClock },
  PepperPasskeys: {
    accountId,
    create: (node: string, options: string, providerId?: string) => passkey('create', node, options, providerId),
    get: (node: string, options: string, providerId?: string) => passkey('get', node, options, providerId),
  },
  PepperIroh: {
    ...voice,
    // contextBridge freezes values. Read the proof through a function so
    // the next capability sync sees it without restarting the renderer.
    get videoSupported() { return voice?.voiceCameraReady?.() === true; },
    get screenSendSupported() { return voice?.voiceScreenReady?.() === true; },
    get screenReceiveSupported() { return voice?.voiceVisualReady?.() === true; },
    request: runtime.request, preview: runtime.preview, canPreview,
    transfer: runtime.transfer, transferProgress: runtime.transferProgress,
    transferRoute: runtime.transferRoute, cancelTransfer: runtime.cancelTransfer,
    // Let the helper's 90s timeout close the queued request before JS retries.
    transferWatchdogMs: 95_000,
    mediaWatchdogMs: 430_000,
  },
};

export function requireOptionalNativeModule<T>(name: string): T | null {
  return Object.hasOwn(modules, name) ? modules[name as keyof typeof modules] as T : null;
}

export function requireNativeModule<T>(name: string): T {
  const module = requireOptionalNativeModule<T>(name);
  if (!module) throw new Error('Missing native module');
  return module;
}
