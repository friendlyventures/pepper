// Synchronous mirror of pepper_relays::maps_preview_url for desktop selection
// and card layout. Native Rust validates again before looking up metadata.
const sensitive = /(?:^|[-._+,~])(?:invite|invitation|join|pair|pairing|contact|auth|oauth|login|signup|password|reset|verify|magic|token|session|unsubscribe|logout|confirm|activate|secret)(?:[-._+,~]|$)/i;

function label(raw: string) {
  if (raw.length > 200 || raw.includes('..')) return false;
  const text = raw.replaceAll('%20', '+');
  return /^[a-z0-9.,_+~-]+$/i.test(text) && /[a-z0-9]/i.test(text) &&
    !/[a-z0-9_]{24}/i.test(text) && !sensitive.test(text);
}

export function isMapLink(raw: string): boolean {
  if (raw.length > 2048 || /[^\x21-\x7e]/.test(raw)) return false;
  const match = /^https:\/\/([^/?#]+)(?:\/([^?#]*))?(?:\?([^#]*))?$/i.exec(raw);
  if (!match || match[2]?.startsWith('/')) return false;
  const host = match[1].toLowerCase();
  const path = (match[2] ?? '').replace(/\/$/, '');
  const query = match[3];
  if (host === 'maps.app.goo.gl' || host === 'goo.gl') {
    if (host === 'goo.gl' && !path.startsWith('maps/')) return false;
    const id = host === 'goo.gl' ? path.slice(5) : path;
    return /^[a-zA-Z0-9_-]{6,23}$/.test(id) && !sensitive.test(id) &&
      (query === undefined || /^g_st=[a-zA-Z0-9_-]{1,12}$/.test(query));
  }
  if (host === 'www.openstreetmap.org' || host === 'openstreetmap.org') {
    return query === undefined && /^(node|way|relation)\/\d{1,14}$/.test(path);
  }
  const apple = host === 'maps.apple.com';
  if (!apple && !['maps.google.com', 'www.google.com', 'google.com'].includes(host)) return false;
  if (query === undefined) return !apple && path.startsWith('maps/place/') && label(path.slice(11));
  if (!(path === '' && (apple || host === 'maps.google.com')) && !(path === 'maps' && !apple)) return false;
  const fields = query.split('&');
  const name = fields.find(field => field.startsWith('q='));
  if (!name || !label(name.slice(2))) return false;
  if (fields.length === 1) return true;
  const other = fields.find(field => field !== name);
  return fields.length === 2 && !!other && (apple
    ? other.startsWith('address=') && label(other.slice(8))
    : /^hl=[a-zA-Z]{2}(?:-[a-zA-Z]{2})?$/.test(other));
}
