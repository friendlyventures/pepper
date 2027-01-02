import type { LinkPreview } from '../model';
import { createLinkPreview, previewLink } from './preview';

type Support = { rich: boolean; social: boolean; maps: boolean; publicPages?: boolean; saved: boolean; local: string };
export type PreparedPreview = {
  href: string;
  page?: LinkPreview | null;
  pending?: Promise<LinkPreview | null>;
};

export type ComposerCard = { href: string; host: string; page?: LinkPreview; loading: boolean };
type Entry = PreparedPreview & { token: string; card?: ComposerCard };

// One cache per signed-in mailbox, never shared between accounts or processes.
// Restoring a draft can reuse its local result but cannot initiate a request.
export function createComposerPreviews(
  initial: Support | null = { rich: true, social: true, maps: true, publicPages: true, saved: true, local: '' },
  onDismiss?: (peer: string, body: string) => void,
) {
  let support = initial;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  function set(peer: string, entry?: Entry) {
    if (entry) entries.set(peer, entry);
    else if (!entries.delete(peer)) return;
    for (const notify of listeners) notify();
  }
  function link(peer: string, text: string) {
    if (!support || (peer === support.local && !support.saved) || text.length > 4000) return;
    return previewLink(text, support.rich, support.social, support.maps, support.publicPages === true);
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    setSupport(value: Support | null) {
      support = value;
    },
    get: (peer: string) => entries.get(peer),
    clear: (peer: string) => set(peer),
    dismiss(peer: string, text?: string) {
      const current = entries.get(peer);
      if (!current) return;
      set(peer, { href: current.href, token: current.token, page: null });
      if (text !== undefined) onDismiss?.(peer, text);
    },
    // A paste event alone does not authorize fetching a different URL in
    // the draft, even one that shares a prefix with the pasted text.
    match(peer: string, text: string, pasted: string) {
      if (!support || !pasted || pasted.length > 4000 || !text.includes(pasted)) return false;
      const target = link(peer, pasted);
      if (!target || link(peer, text)?.href !== target.href) return false;
      const { href, host } = target;
      const existing = entries.get(peer);
      if (existing?.href === href && existing.card) return true;
      const pending = createLinkPreview(pasted, support.rich, support.social, support.maps, support.publicPages === true);
      const token = target.destination ?? target.text;
      const entry = { href, token, pending, card: { href, host, loading: true } };
      set(peer, entry);
      void pending.then(page => {
        if (entries.get(peer) !== entry) return;
        set(peer, { href, token, page, card: page ? { href, host, page, loading: false } : undefined });
      });
      return true;
    },
    current(peer: string, body: string) {
      const entry = entries.get(peer);
      return entry && link(peer, body)?.href === entry.href ? entry : undefined;
    },
  };
}
export type ComposerPreviews = ReturnType<typeof createComposerPreviews>;
