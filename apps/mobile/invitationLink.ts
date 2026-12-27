import { parseInvitation, type Invitation } from './contactLink';
import { connectLink, parseNodeLink, type NodeLink } from './nodeLink';

export type InvitationLink =
  | { type: 'contact'; contact: Invitation; url: string }
  | { type: 'node'; node: NodeLink; url: string }
  | { type: 'desktop'; endpoint: string }
  | { type: 'invalid' }
  | { type: 'other' };

const web = 'https://peppermessenger.com/pair#link=';
const native = 'pepper://pair?link=';
const contactIntro = 'Come chat with me on Pepper!';
const nodeIntro = [
  'Come join me on Pepper! I’ve set up a place for us.',
  'Get the app at https://peppermessenger.com/download',
  'Then open this private link to create your account.',
];

export const contactShareHint = 'Friends can send you a contact request from any node.';
export const accountInviteTitle = 'Invite to my node';
export const accountInviteHint = 'For someone who needs a new account on your node.';
export const accountInviteDetails = 'They’ll create a new account on your node and become your contact. If they already use Pepper, choose “Share my contact” in Chats instead.';
export const accountInvitePrivacy = 'Send it privately. It works once within 24 hours. If registration needs a password, share it separately.';
export const alreadyPairedHint = 'This invitation is for a new account. To chat with your existing account, ask the sender to choose “Share my contact” instead.';

export function contactMessage(url: string) {
  if (!url.startsWith('https://') || !parseInvitation(url)) throw new Error('Invalid contact invitation');
  return contactIntro + '\n' + url;
}

export function nodeMessage(url: string) {
  if (!url.startsWith('https://') || !parseNodeLink(url)?.code) throw new Error('Invalid node invitation');
  return nodeIntro.join('\n\n') + '\n' + url;
}

// A single-line paste can fold CR/LF to spaces or strip them. Accept only our
// own complete message and its matching invitation type, never scan prose for
// an arbitrary link or silently accept a second token.
function unwrapMessage(text: string) {
  if (text.startsWith(contactIntro)) {
    const url = text.slice(contactIntro.length).trimStart();
    return parseInvitation(url) ? url : '';
  }
  if (text.startsWith(nodeIntro[0])) {
    let rest = text;
    for (const line of nodeIntro) {
      if (!rest.startsWith(line)) return '';
      rest = rest.slice(line.length).trimStart();
    }
    return parseNodeLink(rest)?.code ? rest : '';
  }
  return text;
}
const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function parseDesktopLink(input: string): string | null {
  if (typeof input !== 'string') return null;
  const prefix = [web, native].find(value => input.startsWith(value));
  const endpoint = prefix && input.slice(prefix.length);
  return isId(endpoint) ? endpoint : null;
}

export function desktopLink(endpoint: string): string {
  if (!isId(endpoint)) throw new Error('Invalid desktop link');
  return web + endpoint;
}

// Validate the route and its entire payload together before
// consulting sign-in state so a broken invitation never starts a different flow.
export function classifyInvitationLink(input: string): InvitationLink {
  const url = unwrapMessage(input.trim());
  if (!url && input.trim()) return { type: 'invalid' };
  const contact = parseInvitation(url);
  if (contact) return { type: 'contact', contact, url };
  const node = parseNodeLink(url);
  if (node) return { type: 'node', node, url };
  const endpoint = parseDesktopLink(url);
  if (endpoint) return { type: 'desktop', endpoint };
  if (/^https?:\/\/peppermessenger\.com\/(?:contact|invite|connect|pair)(?:[/?#]|$)/i.test(url) ||
      /^pepper:\/\/(?:contact|invite|connect|pair|node|link|home|join)(?:[/?#]|$)/i.test(url)) return { type: 'invalid' };
  return { type: 'other' };
}

// A raw ID is meaningful only when explicitly pasted into sign-in. Never
// interpret an arbitrary 64-character QR, chat message or OS handoff as a node.
export function parseSignInInput(input: string): InvitationLink {
  const value = input.trim();
  return classifyInvitationLink(isId(value) ? connectLink(value) : value);
}
