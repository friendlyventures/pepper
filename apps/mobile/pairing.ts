import type { Device } from './model';

const endpoint = /^iroh:\/\/([0-9a-f]{64})$/;
const codePattern = /^[A-Za-z0-9_-]{43}$/;

export function irohId(url: string) {
  return endpoint.exec(url)?.[1];
}

export function validDisplayName(name: string) {
  return typeof name === 'string' && /[^\s\p{Cf}]/u.test(name) &&
    !/[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029\ufffd]/u.test(name) &&
    new TextEncoder().encode(name).length <= 100;
}

// Never accept a destination from a login response. The passkey's verified
// handle identifies the account, which can differ from the node serving it.
export function accountDevice({ token, account }: Pick<Device, 'token' | 'account'>,
  expectedId: string, invite?: string, chosenName?: string): Device | undefined {
  if (account?.id !== expectedId || !/^[a-f0-9]{64}$/.test(expectedId) || !validDisplayName(account.name) ||
      (chosenName !== undefined && account.name !== chosenName) || typeof token !== 'string' ||
      !codePattern.test(token) || token === invite) return;
  return { token, account: { id: expectedId, name: account.name }, url: 'iroh://' + expectedId };
}
