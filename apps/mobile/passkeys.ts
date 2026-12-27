import { requireOptionalNativeModule } from 'expo';

type NativePasskeys = {
  accountId(nodeId: string, userHandle: string): string | null;
  create(nodeId: string, options: string, providerId?: string): Promise<unknown>;
  get(nodeId: string, options: string, providerId?: string): Promise<unknown>;
};

// Verify the node ID returned by the server against the account selected in
// the password manager. During registration the handle comes from user.id.
export function expectedAccountId(nodeId: string, options: unknown, credential?: unknown): string {
  const client = requireOptionalNativeModule<NativePasskeys>('PepperPasskeys');
  if (!client) throw new PasskeyError('unavailable');
  const handle = credential === undefined
    ? (options as { user?: { id?: unknown } } | null)?.user?.id
    : (credential as { response?: { userHandle?: unknown } } | null)?.response?.userHandle;
  if (typeof handle !== 'string' || handle.length !== 86) throw new PasskeyError('invalid');
  const account = client.accountId(nodeId, handle);
  if (!account) throw new PasskeyError('wrongNode');
  return account;
}

const messages = {
  timeout: 'Passkey request timed out. Try again.',
  cancelled: 'Passkey request canceled. You can try again.',
  wrongNode: 'This passkey belongs to another node. Choose a passkey for this node.',
  wrongAccount: 'This passkey belongs to another account. Choose the passkey for the account shown here.',
  invalid: 'The node sent an invalid passkey request. Check your invitation.',
  unavailable: 'Couldn’t use a passkey. Check your phone’s passkey settings and try again.',
  busy: 'Finish the current passkey request first.',
};

// Only these messages are safe for display. Keep platform errors and the
// contents of WebAuthn requests and responses out of logs and alerts.
export class PasskeyError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
  }
}

async function perform(action: 'create' | 'get', nodeId: string, options: unknown, providerId?: string): Promise<unknown> {
  const client = requireOptionalNativeModule<NativePasskeys>('PepperPasskeys');
  if (!client) throw new PasskeyError('unavailable');
  if (!/^[a-f0-9]{64}$/.test(nodeId) || !options || typeof options !== 'object') {
    throw new PasskeyError('invalid');
  }
  try {
    // A local Windows provider choice never becomes part of the node request.
    const json = JSON.stringify(options);
    return await (providerId ? client[action](nodeId, json, providerId) : client[action](nodeId, json));
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    switch (code) {
      case 'ERR_PASSKEY_CANCELLED': throw new PasskeyError('cancelled');
      case 'ERR_PASSKEY_TIMEOUT': throw new PasskeyError('timeout');
      case 'ERR_PASSKEY_NODE': throw new PasskeyError('wrongNode');
      case 'ERR_PASSKEY_INVALID': throw new PasskeyError('invalid');
      case 'ERR_PASSKEY_BUSY': throw new PasskeyError('busy');
      default: throw new PasskeyError('unavailable');
    }
  }
}

export async function createPasskey(nodeId: string, options: unknown, providerId?: string): Promise<unknown> {
  return perform('create', nodeId, options, providerId);
}

export async function getPasskey(nodeId: string, options: unknown, providerId?: string): Promise<unknown> {
  return perform('get', nodeId, options, providerId);
}
