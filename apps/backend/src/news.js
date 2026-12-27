import { newsLimit, parseNews } from '../../mobile/pepperNews.ts';

const common = {
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
};
const types = { jpg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4' };

// A single range covers native player probes and seeking. Reject ambiguous
// ranges instead of silently downloading the full video on every seek.
function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (offset <= end) return { offset, length: end - offset + 1 };
}

export async function news(request, bucket, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const head = request.method === 'HEAD';
  if (path === '/news.json') {
    const index = await bucket.get('news.json');
    if (index && index.size > newsLimit) return new Response(null, { status: 503 });
    let posts;
    try { posts = index ? parseNews(await index.text()) : []; }
    catch { return new Response(null, { status: 503 }); }
    return new Response(head ? null : JSON.stringify({ version: 1, posts }), { headers: {
      ...common, 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    } });
  }
  const match = /^\/news\/[a-f0-9]{64}\.(jpg|png|mp4)$/.exec(path);
  if (!match) return new Response(null, { status: 404 });
  const key = path.slice(1);
  const requested = !head && request.headers.get('Range');
  const info = head || requested ? await bucket.head(key) : await bucket.get(key);
  if (!info) return new Response(null, { status: 404 });
  const { size } = info;
  const headers = {
    ...common, 'Content-Type': types[match[1]], 'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': String(size),
  };
  if (!requested) return new Response(head ? null : info.body, { headers });
  const range = byteRange(requested, size);
  if (!range) return new Response(null, { status: 416, headers: { ...common, 'Content-Range': 'bytes */' + size } });
  const object = await bucket.get(key, { range });
  if (!object) return new Response(null, { status: 404 });
  return new Response(object.body, { status: 206, headers: {
    ...headers,
    'Content-Length': String(range.length),
    'Content-Range': `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`,
  } });
}
