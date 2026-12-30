import type { Device } from './model';
import { controlDesktop, issueDesktopGrant, linkRequest, logout } from './nodeApi';
import { desktopLink } from './invitationLink';
import { accountDevice } from './pairing';
import { PasskeyError } from './passkeys';

export { desktopLink, parseDesktopLink } from './invitationLink';

const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isCode = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{6}$/.test(value);

export type DesktopPlatform = 'macos' | 'windows' | 'linux';
export type DesktopHello = { platform: DesktopPlatform; code: string; verifier: string };

export async function inspectDesktop(endpoint: string): Promise<DesktopHello> {
  if (!isId(endpoint)) throw new Error('Invalid desktop link');
  const hello = await linkRequest<DesktopHello>(endpoint, 'hello', {});
  if ((hello?.platform !== 'macos' && hello?.platform !== 'windows' && hello?.platform !== 'linux') || !isCode(hello.code) || !isId(hello.verifier)) {
    throw new Error('Invalid desktop response');
  }
  return { platform: hello.platform, code: hello.code, verifier: hello.verifier };
}

export async function approveDesktop(device: Device, endpoint: string, hello: DesktopHello, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new PasskeyError('cancelled');
  // Bind approval to exactly the comparison the user saw, even if the
  // desktop rotated its QR while the confirmation sheet was open.
  const { platform, code, verifier } = await inspectDesktop(endpoint);
  if (signal?.aborted) throw new PasskeyError('cancelled');
  if (platform !== hello.platform || code !== hello.code || verifier !== hello.verifier) {
    throw new Error('Desktop sign-in changed. Scan the new code.');
  }
  const grant = await issueDesktopGrant(device, verifier, platform, signal);
  if (signal?.aborted) throw new PasskeyError('cancelled');
  const result = await linkRequest<{ ok: boolean }>(endpoint, 'approve', { accountId: device.account.id, grant });
  if (result?.ok !== true) throw new Error('Desktop sign-in was not accepted');
}

type Poll =
  | { state: 'waiting' | 'expired' }
  | { state: 'scanned'; code: string }
  | { state: 'approved'; accountId: string; grant: string; secret: string };

export type DesktopLinkState = { url?: string; code?: string; busy: boolean; error?: string };

// One listener per sign-in screen. Keep approval secrets out of React state.
export function watchDesktopLink(platform: DesktopPlatform, update: (state: DesktopLinkState) => void,
  connect: (device: Device) => Promise<void>) {
  let stopped = false;
  let endpoint: string | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let scanned = false;

  function cancel() {
    clearTimeout(timer);
    if (endpoint) {
      void controlDesktop('cancel', { endpoint }).catch(() => {});
      endpoint = undefined;
    }
  }

  async function poll() {
    try {
      if (!endpoint) {
        const listener = await controlDesktop<{ endpoint: string }>('begin', { platform });
        const url = desktopLink(listener?.endpoint);
        endpoint = listener.endpoint;
        if (stopped) return cancel();
        update({ url, busy: false });
      } else {
        const result = await controlDesktop<Poll>('poll', { endpoint });
        if (stopped) return;
        switch (result.state) {
          case 'expired':
            cancel();
            if (scanned) return update({ busy: false, error: 'Sign-in expired. Scan a new code.' });
            update({ busy: false });
            return poll();
          case 'waiting':
            break;
          case 'scanned':
            if (!isCode(result.code)) throw new Error('Invalid comparison code');
            if (!scanned) update({ code: result.code, busy: false });
            scanned = true;
            break;
          case 'approved': {
            const { accountId, grant, secret } = result;
            if (!isId(accountId) || !isId(secret) || typeof grant !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(grant)) {
              throw new Error('Invalid desktop approval');
            }
            update({ busy: true });
            const login = await linkRequest<Pick<Device, 'account' | 'token'>>(accountId, 'redeem', { grant, secret });
            const device = accountDevice(login, accountId, grant);
            if (!device) throw new Error('Invalid desktop session');
            // A canceled or failed connection must not leave a usable orphan session.
            if (stopped) return void logout(device).catch(() => {});
            try {
              await connect(device);
            } catch (error) {
              void logout(device).catch(() => {});
              throw error;
            }
            return cancel();
          }
          default:
            throw new Error('Invalid desktop state');
        }
      }
      timer = setTimeout(poll, 600);
    } catch {
      cancel();
      if (!stopped) update({ busy: false, error: 'Couldn’t sign in with your phone. Try again.' });
    }
  }

  void poll();
  return () => {
    stopped = true;
    cancel();
  };
}
