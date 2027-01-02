import { requireNativeModule } from 'expo';

import { validMentions } from '../mentions';
import type { LinkPreview, Mention, Message } from '../model';
import { isMapLink } from './mapsPreview';
import { isSocialPost } from './socialPreview';
import { isLink, messageLinks, type WebLink } from './messageLinks';

type NativeLinks = {
  canPreview(href: string): boolean;
  preview(href: string): Promise<string | null>;
};

// Keep in sync with pepper_relays::valid_preview_query for older nodes.
const legacyQuery = /^(?:s=(?:&igrules=(?:true|false))?|igrules=(?:true|false)(?:&s=)?)$/;

// Shared by the composer and pending-card replay. Native eligibility checks
// the URL itself separately before any fetch.
export function supportsPreviewHref(href: string, rich: boolean, social: boolean, maps = false, publicPages = false): boolean {
  if (!href.startsWith('https://') || href.includes('#')) return false;
  // Older nodes do not validate escaped paths or new public parameters.
  // This also runs for persisted cards after a node downgrade.
  if (rich && social) {
    if (publicPages || isSocialPost(href) || (maps && isMapLink(href))) return true;
  }
  // A legacy node cannot compare a normalized ASCII IDN with a Unicode
  // hostname in the message. Do not enqueue an incompatible card.
  if (/^https:\/\/(?:[^/]+\.)?xn--/i.test(href)) return false;
  const query = href.indexOf('?');
  const path = query < 0 ? href : href.slice(0, query);
  return /^https:\/\/[a-zA-Z0-9._~/-]+$/.test(path) &&
    (query < 0 || (rich && legacyQuery.test(href.slice(query + 1))));
}

function firstEligible(parts: ReturnType<typeof messageLinks>, rich = true, social = true, maps = true, publicPages = true) {
  try {
    const native = requireNativeModule<NativeLinks>('PepperIroh');
    return parts.find((link): link is WebLink => {
      // Private links can carry an invitation or pairing grant in the fragment.
      // Never send those targets across the preview bridge.
      if (!isLink(link) || !supportsPreviewHref(link.href, rich, social, maps, publicPages)) return false;
      // Check the spelling before URL normalization as well. Dot segments,
      // explicit ports and escapes must not disappear before policy runs.
      const source = link.destination ?? link.text;
      // A bare domain in prose is tappable, never permission to fetch.
      if (!/^(?:https?:\/\/|www\.)/i.test(source)) return false;
      const raw = /^www\./i.test(source) ? 'https://' + source : source;
      return native.canPreview(raw) && (raw === link.href || native.canPreview(link.href));
    });
  } catch {
    // A missing preview bridge should never break text messages or clicks.
    return undefined;
  }
}

function clean(value: unknown, length: number) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return Array.from(text).slice(0, length).join('');
}

function thumbnail(value: unknown): LinkPreview['image'] {
  if (!value || typeof value !== 'object' || !('jpeg' in value && 'width' in value && 'height' in value)) return;
  const { jpeg, width, height } = value;
  if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > 640 ||
      typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > 640 ||
      typeof jpeg !== 'string' || jpeg.length > 16384 || jpeg.length % 4 ||
      !jpeg.startsWith('/9j/') || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) return;
  return { width, height, jpeg };
}

function metadata(href: string, data: unknown, rich = true): LinkPreview | null {
  if (!data || typeof data !== 'object' || !('title' in data)) return null;
  const title = clean(data.title, 160);
  if (!title) return null;
  const description = 'description' in data && clean(data.description, 280);
  const image = rich && 'image' in data && thumbnail(data.image);
  return { href, title, ...(description && { description }), ...(image && { image }) };
}

export function previewLink(body: string, rich = true, social = true, maps = true, publicPages = true) {
  return firstEligible(messageLinks(body), rich, social, maps, publicPages);
}

// A local pending marker has no destination of its own. Never guess which
// URL an older node allowed when the body contains multiple candidates.
export function pendingLink(links: WebLink[]) {
  return links.length === 1 ? firstEligible(links) : undefined;
}

// Only explicit pastes and the author’s send path call this. Rendering a transcript never
// contacts the linked site, even for our own messages.
export async function createLinkPreview(body: string, rich = true, social = false, maps = false, publicPages = false): Promise<LinkPreview | null> {
  try {
    const link = firstEligible(messageLinks(body), rich, social, maps, publicPages);
    if (!link) return null;
    const raw = await requireNativeModule<NativeLinks>('PepperIroh').preview(link.href);
    return raw ? metadata(link.href, JSON.parse(raw), rich) : null;
  } catch {
    return null;
  }
}

export function messageContent(body: string, preview: Message['linkPreview'], mentions?: readonly Mention[]) {
  const parts = messageLinks(body, mentions && validMentions(body, mentions));
  const links = parts.filter(isLink);
  const codes = parts.flatMap(part => typeof part !== 'string' && part.code ? [part.text] : []);
  const text = parts.map(part => typeof part === 'string' ? part : part.text).join('');
  // Message metadata is untrusted. Derive the card destination and displayed
  // domain from the original body and require an exact match.
  // Text-only cards created by legacy clients skipped every URL with a query.
  // A previously stored card may follow a URL an older client skipped.
  let link: WebLink | undefined;
  if (preview && typeof preview.href === 'string') {
    link = firstEligible(links);
    // Older senders may have skipped an earlier international, tagged or map link.
    if (link?.href !== preview.href) link = firstEligible(links, true, true, true, false);
    if (link?.href !== preview.href) link = firstEligible(links, true, true, false, false);
    if (link?.href !== preview.href) {
      link = firstEligible(links, preview.href.includes('?') || !!preview.image, false);
    }
  }
  const page = link && link.href === preview?.href ? metadata(link.href, preview) : null;
  return { parts, text, codes, links, card: page && link ? { link, page, map: isMapLink(link.href) } : null };
}
