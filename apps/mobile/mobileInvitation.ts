import { alreadyPairedHint, classifyInvitationLink } from './invitationLink';

export type Invitation = { type: 'contact' | 'desktop'; value: string };
export type LinkState = { invitation: Invitation | null; notice: string; node: string; serial: number };
export const noInvitation: LinkState = { invitation: null, notice: '', node: '', serial: 0 };
export const signInFirst = 'Sign in on this device first, then scan the code on your computer again.';
export const recoveryHint = 'This link is for account recovery. You’re already signed in.';

// Process initial URLs and warm opens against the same state. A link can
// complete an empty sheet, but never replace a request already under review.
export function receiveInvitation(current: LinkState, url: string,
  { paired, reviewing, demo, nodeId }: { nodeId?: string; paired: boolean; reviewing: boolean; demo: boolean }): LinkState {
  const link = classifyInvitationLink(url);
  const notify = (notice: string) => ({ ...current, notice });
  if (link.type === 'other') return current;
  if (link.type === 'invalid') return notify('Invalid Pepper link. Ask the sender for a new one.');
  if (link.type === 'node') {
    if (paired && link.node.id === nodeId) return notify(link.node.code
      ? 'You’re already on this node. To chat, ask for “Share my contact” instead.'
      : 'You’re already signed in to this node.');
    if (paired) return notify(link.node.code ? alreadyPairedHint : recoveryHint);
    if (current.node) {
      const prior = classifyInvitationLink(current.node);
      if (prior.type === 'node' && prior.node.id === link.node.id && prior.node.code === link.node.code) return current;
    }
    if (reviewing || current.node) return notify('Finish or cancel sign-in before opening another node link.');
    return { ...current, serial: current.serial + 1, node: link.url,
      notice: demo ? 'Exit the demo to review your node link.' : '' };
  }
  // Never queue a sign-in for a future account.
  if (link.type === 'desktop' && !paired) return notify(signInFirst);
  const next: Invitation = { type: link.type, value: link.type === 'desktop' ? link.endpoint : link.url };
  const previous = current.invitation;
  if (previous && (previous.type !== next.type || previous.value)) {
    if (previous.type === next.type && previous.value === next.value) return current;
    if (previous.type === 'contact' && link.type === 'contact') {
      const prior = classifyInvitationLink(previous.value);
      if (prior.type === 'contact' && prior.contact.id === link.contact.id && prior.contact.code === link.contact.code) return current;
    }
    return notify(paired ? 'Close the current invitation before opening another link.'
      : 'A contact invitation is waiting. Dismiss it before opening another.');
  }
  const notice = demo ? 'Exit the demo to review your contact invitation.'
    : !paired && (current.node || reviewing) ? 'Your contact invitation will be ready to review after sign-in.' : '';
  return { ...current, invitation: next, notice };
}
