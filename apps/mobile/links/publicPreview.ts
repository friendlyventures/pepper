// Synchronous desktop mirror of pepper_relays::public_preview_url. The Rust
// transport validates the raw URL independently and constructs the lookup.
const sensitive = /(?:^|[./_~+(), -])(?:invite|invitation|join|pair|pairing|contact|auth|oauth|login|signup|password|reset|verify|magic|token|session|unsubscribe|logout|confirm|activate|secret|signin|signout|recover|recovery|authorize|callback|passwordless|verifyemail|grant|redeem|revoke|delete|approve|accept|decline|reject|cancel|checkout|payment)(?:[./_~+(), -]|$)|[a-z0-9_]{24}|[a-f0-9-]{32}/i;
const amazon = /^(?:www\.)?amazon\.(?:com|ca|com\.mx|com\.br|com\.au|co\.uk|co\.jp|de|fr|es|it|in|nl|se|pl|sg|ae|com\.tr|sa|eg|com\.be|co\.za|ie)$/;
const trackers = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'fbclid', 'gclid', 'msclkid']);
const ids = new Set(['id', 'p', 'page', 'post', 'article', 'article_id', 'item', 'item_id', 'product', 'product_id', 'variant']);

export function isPublicPage(raw: string): boolean {
  if (raw.length > 2048 || /[\s\p{Cc}#\\]/u.test(raw)) return false;
  const match = /^https:\/\/([^/?@:%]+)(\/[^?]*)?(?:\?(.*))?$/i.exec(raw);
  if (!match || !/^[\p{Alphabetic}\p{N}.-]+$/u.test(match[1])) return false;
  const path = match[2] ?? '';
  // No ASCII escapes except spaces, even if normalization could hide them.
  if (path.startsWith('//') || /(?:^|\/)\.{1,2}(?:\/|$)|%(?!20)[0-7][0-9a-f]/i.test(path)) return false;
  let url: URL;
  try {
    const decoded = decodeURIComponent(path);
    if (!/^[\p{Alphabetic}\p{N}._~/ +(),-]*$/u.test(decoded) || sensitive.test(decoded)) return false;
    url = new URL(raw);
  } catch { return false; }
  const host = url.hostname;
  if (url.href.length > 2049 || host.length > 253 || sensitive.test(host) ||
      !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host) ||
      !host.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      /\.(local|localhost|internal|ts\.net|arpa|onion|test|invalid|example|lan|home)$/.test(host)) return false;
  if (match[3] === undefined) return true;
  const product = amazon.test(host) && /(?:\/dp\/|^\/gp\/product\/)[a-zA-Z0-9]{10}(?:\/|$)/.test(path);
  const seen = new Set<string>();
  for (const pair of match[3].split('&')) {
    const index = pair.indexOf('=');
    const key = pair.slice(0, index), value = pair.slice(index + 1);
    if (index <= 0 || seen.size >= 16 || seen.has(key)) return false;
    seen.add(key);
    if (trackers.has(key) || (product && key === 'ref')) {
      if (value.length > 256 || !/^[a-zA-Z0-9._~+-]*$/.test(value.replaceAll('%20', '+'))) return false;
    } else if (ids.has(key)) {
      if (!/^\d{1,18}$/.test(value)) return false;
    } else if (['lang', 'language', 'locale', 'hl'].includes(key)) {
      if (!/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z]{2})?$/.test(value)) return false;
    } else if (!['s=', 'igrules=true', 'igrules=false'].includes(pair)) return false;
  }
  return true;
}
