const pageSize = 20;
const maxPos = 1_000_000;
const media = {
  preview: { type: 'image/gif', limit: 1024 * 1024, extension: '.gif' },
  video: { type: 'video/mp4', limit: 4 * 1024 * 1024, extension: '.mp4' },
};
const headers = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'Retry-After',
  'x-content-type-options': 'nosniff',
};

function failure(status, retryAfter) {
  return new Response(null, { status, headers: {
    ...headers, 'cache-control': 'no-store',
    ...(status === 429 && { 'retry-after': String(Number.isInteger(retryAfter) && retryAfter > 0 ? retryAfter : 60) }),
  } });
}

function validId(id) {
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;
}

// The only fetch targets outside our account are validated catalog entries.
// Never accept a URL from the client or follow redirects from the CDN.
function asset(item, format) {
  if (!item || typeof item.url !== 'string' || item.url.length > 1024 ||
      (item.bytes != null && !(Number.isInteger(item.bytes) && item.bytes > 0 && item.bytes <= format.limit))) return null;
  const url = URL.parse(item.url);
  if (url?.protocol !== 'https:' || !['https://media.tenor.com', 'https://media1.tenor.com'].includes(url.origin) ||
      url.username || url.password || url.search || url.hash || !url.pathname.endsWith(format.extension)) return null;
  return url.href;
}

function describe(item) {
  if (!validId(item?.id)) return null;
  const mp4 = item.media?.mp4;
  const video = asset(mp4, media.video);
  // The single-item endpoint only has tinygif. Require a usable fallback
  // after eviction, but prefer a lighter preview for expensive grid tiles.
  const tiny = asset(item.media?.tinygif, media.preview);
  const preview = tiny && item.media.tinygif.bytes > 384 * 1024
    ? asset(item.media.nanogif, media.preview) ?? tiny : tiny;
  if (!video || !preview || ![mp4.width, mp4.height].every(n => Number.isInteger(n) && n > 0 && n <= 1920)) return null;
  const text = item.description || item.title;
  const description = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return { result: { id: item.id, width: mp4.width, height: mp4.height, description }, video, preview };
}

// Content-Length can be missing or describe compressed data. Enforce the
// actual byte budget before returning or caching any part of a response.
async function read(response, limit) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw failure(413);
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function catalog(env, ip, path) {
  // Same-account service binding. Preserve the catalog's per-IP budget,
  // without forwarding cookies, credentials or any other client headers.
  const response = await env.GIF_CATALOG.fetch('https://tenor-api.internal' + path, {
    headers: { 'cf-connecting-ip': ip }, redirect: 'manual', signal: AbortSignal.timeout(8000),
  });
  if (response.status === 429) {
    const body = await response.json().catch(() => null);
    throw failure(429, body?.error?.details?.retryAfter);
  }
  if (!response.ok) throw failure(response.status === 404 ? 404 : 502);
  return JSON.parse(new TextDecoder().decode(await read(response, 256 * 1024)));
}

async function search(url, env, ip, cache) {
  const params = url.searchParams;
  const q = (params.get('q') ?? '').trim();
  const pos = params.get('pos') ?? '0';
  if (url.search.length > 2048 || q.length > 128 || /[\x00-\x1f\x7f]/.test(q) ||
      !/^(0|[1-9]\d{0,6})$/.test(pos) || Number(pos) > maxPos ||
      [...params.keys()].some(k => !['q', 'pos'].includes(k) || params.getAll(k).length !== 1)) {
    return failure(400);
  }
  const args = new URLSearchParams({ limit: String(pageSize), pos, media: 'mp4,tinygif,nanogif' });
  if (q) args.set('q', q);
  const path = (q ? '/search?' : '/trending?') + args;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path));
  const key = 'page/' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const hit = await cache.get(key);
  if (hit) return hit;

  const { results, pagination } = await catalog(env, ip, path);
  if (!Array.isArray(results)) return failure(502);
  const items = new Map();
  for (const raw of results.slice(0, pageSize)) {
    const item = describe(raw);
    if (item) items.set(item.result.id, item);
  }
  // Warm metadata once per page so showing 20 previews doesn't cost
  // another 20 catalog calls. Only the public projection leaves this Worker.
  for (const [id, item] of items) cache.remember(id, item);
  const cursor = pagination?.next;
  const next = pagination?.hasMore && Number.isInteger(cursor) && cursor > Number(pos) && cursor <= maxPos
    ? cursor : null;
  const response = Response.json({ results: [...items.values()].map(item => item.result), next },
    { headers: { ...headers, 'cache-control': 'public, max-age=60' } });
  cache.put(key, response.clone());
  return response;
}

async function download(id, kind, env, ip, cache) {
  const key = id + '/' + kind;
  const hit = await cache.get(key);
  if (hit) return hit;
  const metadata = await cache.get(id);
  let item;
  if (metadata) {
    item = await metadata.json();
  } else {
    item = describe(await catalog(env, ip, '/gif/' + id));
    if (item?.result.id !== id) return failure(404);
    cache.remember(id, item);
  }
  const format = media[kind];
  const response = await fetch(item[kind], { redirect: 'manual', signal: AbortSignal.timeout(12000) });
  if (response.status === 404) return failure(404);
  if (response.status === 429) return failure(429);
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== format.type) return failure(502);
  const body = await read(response, format.limit);
  const prefix = new TextDecoder().decode(body.subarray(0, 12));
  if (kind === 'preview' ? !/^GIF8[79]a/.test(prefix) : prefix.slice(4, 8) !== 'ftyp') return failure(502);
  const result = new Response(body, { headers: {
    ...headers, 'content-type': format.type, 'cache-control': 'public, max-age=86400',
  } });
  cache.put(key, result.clone());
  return result;
}

export async function gifs(request, url, env, ctx) {
  const list = url.pathname === '/gifs';
  const match = /^\/gifs\/(\d+)\/(preview|video)$/.exec(url.pathname);
  if (!list && (!match || !validId(match[1]) || url.search)) return failure(404);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  // Internal cache paths have no public route. Cache failures must never
  // turn a valid selection into a failed send.
  const root = url.origin + '/_gif-cache/v1/';
  const edge = globalThis.caches?.default;
  const cache = {
    get: key => edge?.match(root + key).catch(() => null),
    put(key, value) {
      if (edge) ctx.waitUntil(edge.put(root + key, value).catch(() => {}));
    },
    remember(id, item) {
      this.put(id, Response.json(item, { headers: { 'cache-control': 'public, max-age=3600' } }));
    },
  };
  try {
    const limiter = list ? env.GIF_SEARCH : env.GIF_MEDIA;
    if (!(await limiter.limit({ key: ip })).success) return failure(429);
    return list ? await search(url, env, ip, cache) : await download(match[1], match[2], env, ip, cache);
  } catch (error) {
    return error instanceof Response ? error : failure(502);
  }
}
