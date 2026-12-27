import { NodeError } from '../../mobile/nodeApi';
import { PasskeyError } from '../../mobile/passkeys';

export const desktopAuth = {
  prompt: 'Enter your node ID or paste a sign-in link. New here? Paste your private invitation.',
  placeholder: 'Node ID, link or invitation',
  recoveryHint: 'Check your node ID, then use your Pepper passkey to open your account and chats.',
  inviteHint: 'Only join a node you trust. Its operator can read your messages and media. Already have an account elsewhere? Ask for a contact link instead.',
  profileHint: 'Choose the name people will see in chats. Save your Pepper passkey to sign in on other devices.',
  qrHint: 'Scan with your phone’s camera, then compare the codes in Pepper.',
  contactHint: (name: string) => `Sign in or set up Pepper to review the contact link for “${name}”.`,
  setupLabel: 'Set up my own node',
  setupURL: 'https://peppermessenger.com/setup',
};

export function desktopAuthError(error: unknown, creating: boolean, platform: 'macos' | 'windows') {
  if (error instanceof PasskeyError) {
    if (error.reason === 'unavailable') return platform === 'macos'
      ? 'Couldn’t open your passkey manager. Check your Mac’s passkey settings.'
      : 'Couldn’t use this passkey provider. Unlock it or choose another sign-in method.';
    return error.message;
  }
  if (error instanceof NodeError) {
    if (error.status === 401) return creating
      ? 'This invitation expired, was canceled or has already been used. Ask for a new one.'
      : 'The node couldn’t verify your passkey. Check your node ID and choose your Pepper passkey.';
    if (error.status === 410) return 'Registration is closed. You can still sign in with an existing passkey.';
    if (error.status === 409) return 'That name is taken. Choose another display name.';
    if (error.status === 429) return 'Too many attempts. Try again later.';
  }
  return 'Couldn’t reach this node. Check your connection and node ID, then try again.';
}
