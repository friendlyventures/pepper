// Only the invite route carries a one-use secret. A truncated invitation
// must never become a valid sign-in link.
const invite = 'https://peppermessenger.com/invite#node=';
const connect = 'https://peppermessenger.com/connect#node=';
const invitePrefixes = [invite, 'pepper://invite?node='];
const connectPrefixes = [connect, 'pepper://connect?node='];

export type NodeLink = { id: string; code?: string };

export function isNodeLink(value: string) {
  return parseNodeLink(value) !== null;
}

export function parseNodeLink(input: string): NodeLink | null {
  const link = input.trim();
  const prefix = invitePrefixes.find(item => link.startsWith(item));
  if (prefix) {
    const match = /^([0-9a-f]{64})&invite=([A-Za-z0-9_-]{43})$/.exec(link.slice(prefix.length));
    return match ? { id: match[1], code: match[2] } : null;
  }
  const recovery = connectPrefixes.find(item => link.startsWith(item));
  const id = recovery && link.slice(recovery.length);
  return id && /^[0-9a-f]{64}$/.test(id) ? { id } : null;
}

export function connectLink(id: string) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new Error('Invalid node ID');
  return connect + id;
}

export function nodeLink({ id, code }: { id: string; code: string }) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id) ||
      typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) {
    throw new Error('Invalid node invitation');
  }
  return invite + id + '&invite=' + code;
}
