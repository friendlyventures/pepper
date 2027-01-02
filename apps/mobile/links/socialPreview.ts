// Synchronous eligibility mirror of pepper_relays::social_preview_url.
// Rust still constructs the actual lookup URL and enforces network policy.
export function isSocialPost(raw: string) {
  if (raw.length > 2048 || /[^\x21-\x7e]/.test(raw)) return false;
  const parts = /^https:\/\/([^/?]+)\/([^?]+?)(?:\?(.+))?$/i.exec(raw);
  if (!parts) return false;
  const host = parts[1].toLowerCase();
  const path = parts[2].replace(/\/$/, '');
  if (/(?:^|[./_-])(?:invite|invitation|join|pair|pairing|contact|auth|oauth|login|signup|password|reset|verify|magic|token|session|unsubscribe|logout|confirm|activate|secret)(?:[./_-]|$)/i.test(path)) return false;
  const values = new Map<string, string>();
  if (parts[3]) {
    for (const pair of parts[3].split('&')) {
      const item = /^([A-Za-z_]+)=([\w-]{1,96})$/.exec(pair);
      if (!item || values.has(item[1])) return false;
      values.set(item[1], item[2]);
    }
  }
  const only = (...names: string[]) => [...values.keys()].every(key => names.includes(key));
  const valid = (key: string, pattern: RegExp) => !values.has(key) || pattern.test(values.get(key)!);
  switch (host) {
    case 'x.com': case 'www.x.com': case 'twitter.com': case 'www.twitter.com': case 'mobile.twitter.com':
      return /^\w{1,15}\/status\/\d{1,20}$/.test(path) && only('s', 't', 'Ow') &&
        valid('s', /^\d{1,3}$/) && valid('t', /^.{1,64}$/) && valid('Ow', /^.{1,64}$/);
    case 'reddit.com': case 'www.reddit.com': case 'old.reddit.com': case 'redd.it':
      return (host === 'redd.it' ? /^[a-zA-Z0-9]{1,12}$/ : /^r\/\w{1,21}\/comments\/[a-zA-Z0-9]{1,12}(?:\/[\w-]{1,160})?$/).test(path) &&
        only('utm_source', 'utm_medium', 'utm_name', 'utm_campaign', 'utm_content', 'share_id', 'rdt');
    case 'tiktok.com': case 'www.tiktok.com':
      return /^@[\w.]{0,23}\w\/video\/\d{1,20}$/.test(path) && only('_t', '_r') && valid('_r', /^\d$/);
    case 'instagram.com': case 'www.instagram.com':
      return /^(p|reel)\/[\w-]{1,16}$/.test(path) && only('igsh', 'igshid', 'utm_source');
    case 'youtube.com': case 'www.youtube.com': case 'm.youtube.com': case 'youtu.be':
      if (!valid('t', /^\d{1,7}s?$/)) return false;
      if (host !== 'youtu.be' && path === 'watch') {
        return only('si', 'feature', 't', 'v') && /^[\w-]{11}$/.test(values.get('v') ?? '');
      }
      return only('si', 'feature', 't') && (host === 'youtu.be' ? /^[\w-]{11}$/ : /^shorts\/[\w-]{11}$/).test(path);
    default:
      return false;
  }
}
