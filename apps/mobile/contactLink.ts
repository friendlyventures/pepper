import type { Person } from './model';

const web = 'https://peppermessenger.com/contact#';
const native = 'pepper://contact?';

export type Invitation = Person & { code: string; protected?: boolean };

export function isContactLink(value: string) {
  return parseInvitation(value) !== null;
}

function valid({ id, name, code }: Invitation) {
  return typeof id === 'string' && /^[0-9a-f]{64}$/.test(id) &&
    typeof code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(code) &&
    typeof name === 'string' && !name.includes(code) &&
    /[^\s\p{Cf}]/u.test(name) && new TextEncoder().encode(name).length <= 100 &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufffd]/u.test(name);
}

export function parseInvitation(input: string): Invitation | null {
  const link = input.trim();
  const prefix = [web, native].find(value => link.startsWith(value));
  if (!prefix) return null;
  const payload = link.slice(prefix.length);
  if (payload.length > 512 || /[?#\s]/.test(payload)) return null;
  try { decodeURIComponent(payload); } catch { return null; }
  const params = new URLSearchParams(payload);
  const locked = params.get('protected') === '1';
  if (payload.split('&').length !== (locked ? 4 : 3)) return null;
  const id = params.get('link');
  const name = params.get('name');
  const code = params.get('code');
  if (!id || !name || !code || !valid({ id, name, code })) return null;
  return locked ? { id, name, code, protected: true } : { id, name, code };
}

// The fragment never accompanies the HTTPS request. Only a one-use contact
// invitation belongs here. Pairing codes and device credentials stay separate.
export function contactLink({ id, name, protected: locked }: Person & { protected?: boolean }, code: string) {
  if (!valid({ id, name, code })) throw new Error('Invalid invitation');
  const fields = new URLSearchParams({ link: id, name, code });
  if (locked) fields.set('protected', '1');
  return web + fields.toString();
}
