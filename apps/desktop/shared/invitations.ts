import type { Invitation } from '../../mobile/contactLink';
import { alreadyPairedHint, classifyInvitationLink, parseSignInInput, type InvitationLink } from '../../mobile/invitationLink';
import type { ContactActions, ContactChange, Person } from '../../mobile/model';
import type { NodeLink } from '../../mobile/nodeLink';

export { contactShareHint } from '../../mobile/invitationLink';

export function pairedNodeHint(node: NodeLink, account?: string) {
  // A guest's account endpoint can differ from the hosting node. A mismatch
  // alone does not establish that the invitation is for a different server.
  const known = account === node.id || account === 'iroh://' + node.id;
  if (!node.code) return known ? 'You’re already signed in to this node.'
    : 'This is a sign-in link. You’re already signed in.';
  return known ? 'You’re already on this node. To chat, ask for “Share my contact” instead.' : alreadyPairedHint;
}

export type LinkState = { node: NodeLink | null; invitation: Invitation | null; notice: string };
export const emptyLinks: LinkState = { node: null, invitation: null, notice: '' };
export type Session = 'signIn' | 'signedIn' | 'demo';

// Only the manual sign-in field accepts a bare public node ID. OS events
// must have a valid route, including for desktop pairing.
export function reviewSignIn(current: LinkState, value: string) {
  return route(current, parseSignInInput(value), 'signIn');
}

export function receiveInvitation(current: LinkState, value: string, session: Session, account?: string) {
  return route(current, classifyInvitationLink(value), session, account);
}

// The OS can deliver several links while the session is being restored.
// Never switch the account or replace an invitation under review. A contact
// and a node can coexist so the user can sign in before reviewing a contact.
function route(current: LinkState, link: InvitationLink, session: Session, account?: string): LinkState {
  const warn = (notice: string) => ({ ...current, notice });
  if (link.type === 'other' || link.type === 'invalid') return warn(session === 'signIn'
    ? 'Invalid node ID or link. Check the ID or ask for a new Pepper link.'
    : 'Invalid link. Ask for a new Pepper contact link.');
  if (link.type === 'desktop') return warn('Open this desktop sign-in link on your phone.');
  if (session === 'demo') return warn('Exit the demo, then open this link again.');
  if (link.type === 'contact') {
    const prior = current.invitation;
    if (!prior) return { ...current, invitation: link.contact, notice: '' };
    if (prior.id === link.contact.id && prior.code === link.contact.code &&
        prior.protected === link.contact.protected) return current;
    return warn('Finish reviewing the current contact, then open the new link again.');
  }
  if (session === 'signedIn') return warn(pairedNodeHint(link.node, account));
  if (!current.node) return { ...current, node: link.node, notice: '' };
  if (current.node.id === link.node.id && current.node.code === link.node.code) return current;
  return warn('Finish reviewing the current node, then open the new link again.');
}

export function contactInput(value: string, account?: string) {
  const { invitation, notice } = receiveInvitation(emptyLinks, value, 'signedIn', account);
  return { contact: invitation, error: notice };
}

type Review = { person: Person; hint: string } & (
  | { action: 'done' | 'chat' }
  | { action: 'code' }
  | { action: 'change'; change: ContactChange }
);

// Prefer a locally known identity over an unverified display name in a link.
// A reciprocal invitation is a review of the existing incoming request.
export function reviewContact(invite: Invitation, account: Person, contacts: Person[],
  requests: Pick<ContactActions, 'incoming' | 'outgoing'>, pin = ''): Review {
  const peer = invite.id;
  if (peer === account.id) return { person: account, hint: 'This is your own contact link.', action: 'done' };
  const contact = contacts.find(p => p.id === peer);
  if (contact) {
    if (contact.deleted) return { person: contact, hint: 'This account is no longer available.', action: 'done' };
    return { person: contact, hint: 'You’re already connected.', action: 'chat' };
  }
  const incoming = requests.incoming.find(p => p.id === peer);
  if (incoming) return { person: incoming, hint: `They’ve already sent you a request. Check their account ID before accepting as ${account.name}.`,
    action: 'change', change: { action: 'approve', peer } };
  const outgoing = requests.outgoing.find(p => p.id === peer);
  if (outgoing) return { person: outgoing, hint: 'Request sent. You can chat once they accept.', action: 'done' };
  if (invite.protected) {
    const info = {
      person: { id: peer, name: invite.name },
      hint: 'Enter the six-digit code shared separately. They’ll see your name and account ID and need to accept your request.',
    };
    if (!/^[0-9]{6}$/.test(pin)) return { ...info, action: 'code' };
    return { ...info, action: 'change', change: { action: 'requestProtected', peer, name: invite.name, code: invite.code, pin } };
  }
  return {
    person: { id: peer, name: invite.name },
    hint: `Check the account ID before sending. They’ll see your name (${account.name}) and account ID.`,
    action: 'change', change: { action: 'request', peer, name: invite.name, code: invite.code },
  };
}
