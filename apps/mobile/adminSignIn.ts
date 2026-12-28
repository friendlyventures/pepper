export type NodeRole = 'owner' | 'admin' | 'member';

export function webAdmin(role?: NodeRole) {
  if (role !== 'owner' && role !== 'admin') return;
  return {
    title: 'Web admin',
    value: role === 'owner' ? 'Owner' : 'Admin',
    detail: 'Open Manage node on your node’s setup page. Request a sign-in code, then find it in Chats.',
  };
}

// Only the authenticated account sync can supply this. It is never a Contact,
// Message, notification or deep link, even when an ordinary sender uses our name.
export type AdminSignIn = {
  id: string;
  code: string;
  origin: string;
  issuedAt: number;
  expiresAt: number;
};

export const signInTitle = 'Node sign-in code';
export const signInSubtitle = 'View your code.';
export const signInWarning = 'Only enter this code if you opened Manage node at this address. Never share it. If you didn’t request it, ignore this message.';

// Consume separately from the archive, including rejected and stale requests.
export function takeSignIn(page: { account: { id: string }; nodeRole?: NodeRole; adminSignIn?: AdminSignIn }, account: string, now: number) {
  const request = page.adminSignIn;
  delete page.adminSignIn;
  if (account !== page.account.id) return;
  if (page.nodeRole !== undefined && page.nodeRole !== 'owner' && page.nodeRole !== 'admin') return;
  if (!request || typeof request.id !== 'string' || !request.id ||
      typeof request.code !== 'string' || !/^[0-9]{8}$/.test(request.code) ||
      typeof request.origin !== 'string' ||
      !Number.isSafeInteger(request.issuedAt) || !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= now || request.issuedAt > now + 60_000 ||
      request.expiresAt <= request.issuedAt || request.expiresAt - request.issuedAt > 300_000) return;
  // Reject paths, user info and ambiguous characters in the displayed origin.
  if (!/^https:\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::\d+)?$/.test(request.origin) &&
      !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(request.origin)) return;
  return request;
}

export function displayCode({ code }: AdminSignIn) {
  return code.slice(0, 4) + ' ' + code.slice(4);
}
