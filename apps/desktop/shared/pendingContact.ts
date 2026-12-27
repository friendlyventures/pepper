import { contactLink, parseInvitation, type Invitation } from '../../mobile/contactLink';

// A contact can wait while the recipient sets up Pepper. The issuer's node
// still decides whether the single-use link is valid at request time.
export const reviewLifetime = 24 * 60 * 60 * 1000;

export function saveContact(invitation: Invitation, expiresAt: number, account?: string) {
  return JSON.stringify({ url: contactLink(invitation, invitation.code), expiresAt, account: account ?? null });
}

export function restoreContact(value: string, account?: string, now = Date.now()) {
  try {
    const saved = JSON.parse(value);
    if (saved?.account !== (account ?? null) || typeof saved.url !== 'string' ||
        !Number.isSafeInteger(saved.expiresAt) || saved.expiresAt <= now || saved.expiresAt > now + reviewLifetime) return;
    const invitation = parseInvitation(saved.url);
    if (invitation) return { invitation, expiresAt: saved.expiresAt as number };
  } catch {
    // Malformed or foreign data is discarded, never treated as a node link.
  }
}
