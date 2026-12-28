// The Mac release packages public docs and signed Sparkle files in one
// artifact. Keep the public hosts and path allowlists stable during storage
// migration, and never forward caller credentials to either source.
async function r2Download(request, bucket, key, appcast) {
  if (!bucket) return new Response(null, { status: 502 });
  const head = request.method === 'HEAD';
  const value = request.headers.get('range');
  const match = !head && value && /^bytes=(\d+)-(\d*)$/.exec(value);
  let range;
  let info;
  if (head || match) {
    info = await bucket.head(key);
    if (!info) return new Response(null, { status: 404 });
    if (match) {
      const start = Number(match[1]);
      const requestedEnd = match[2] ? Number(match[2]) : info.size - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) ||
          start >= info.size || requestedEnd < start) {
        return new Response(null, { status: 416, headers: {
          'content-range': `bytes */${info.size}`, 'x-content-type-options': 'nosniff',
        } });
      }
      range = { offset: start, length: Math.min(requestedEnd, info.size - 1) - start + 1 };
    }
  }
  let object = info;
  if (!head) {
    try {
      object = await bucket.get(key, range ? { range } : undefined);
    } catch (error) {
      // An object can be replaced after head(); report the current size rather
      // than returning an invalid partial response.
      if (!(error instanceof Error) || !error.message.endsWith('(10039)')) throw error;
      const current = await bucket.head(key);
      return new Response(null, { status: current ? 416 : 404, headers: current ? {
        'content-range': `bytes */${current.size}`, 'x-content-type-options': 'nosniff',
      } : undefined });
    }
    if (!object) return new Response(null, { status: 404 });
  }

  const metadata = new Headers();
  object.writeHttpMetadata(metadata);
  const headers = new Headers({
    'content-type': metadata.get('content-type') || 'application/octet-stream',
    'content-length': String(range ? object.range?.length ?? range.length : object.size),
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
  });
  if (object.httpEtag) headers.set('etag', object.httpEtag);
  if (object.uploaded) headers.set('last-modified', object.uploaded.toUTCString());
  if (range) {
    const offset = object.range?.offset ?? range.offset;
    const length = object.range?.length ?? range.length;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
  }
  if (appcast) headers.set('cache-control', 'no-store');
  return new Response(head ? null : object.body, { status: range ? 206 : 200, headers });
}

export async function macDownloads(request, env = {}, fetchAsset = fetch) {
  const url = new URL(request.url);
  const docs = url.origin === 'https://docs.peppermessenger.com';
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  let file;
  if (docs) {
    if (url.pathname === '/' || url.pathname === '/bots') {
      return Response.redirect('https://docs.peppermessenger.com/bots/', 302);
    }
    file = url.pathname.slice(1);
    if (file === 'bots/') file += 'index.html';
    if (file !== 'llms.txt' && !/^bots\/(?:[\w-]+\/)*[\w-]+\.[\w-]+$/.test(file)) {
      return new Response(null, { status: 404 });
    }
  } else {
    if (url.origin !== 'https://updates.peppermessenger.com' ||
        !/^\/macos\/(?:index\.html|appcast\.xml|Pepper[0-9.-]+(?:-universal\.zip|\.delta))?$/.test(url.pathname)) {
      return new Response(null, { status: 404 });
    }
    file = url.pathname.slice('/macos/'.length);
  }

  // Default to Pages until the entire signed artifact and bot guide copy has
  // been compared. In R2 mode, a missing object fails closed: silent fallback
  // would hide an incomplete copy until Pages is retired.
  if (env.PEPPER_MAC_ASSETS_SOURCE === 'r2') {
    return r2Download(request, env.MAC_ASSETS, file || 'index.html', !docs && file === 'appcast.xml');
  }
  const upstream = new URL('https://friendlyventures.github.io/pepper/' + file);
  for (const name of ['refresh', 'verify', 'first']) {
    const value = url.searchParams.get(name);
    if (/^[0-9a-f]{16}$/.test(value)) upstream.searchParams.set(name, value);
  }
  const headers = new Headers();
  const range = request.headers.get('range');
  if (range && /^bytes=\d+-\d*$/.test(range)) headers.set('range', range);
  const result = await fetchAsset(upstream, { method: request.method, headers, redirect: 'manual' });
  if (![200, 206].includes(result.status)) {
    return new Response(null, { status: [404, 416].includes(result.status) ? result.status : 502 });
  }
  const outgoing = new Headers({ 'x-content-type-options': 'nosniff' });
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    if (result.headers.has(name)) outgoing.set(name, result.headers.get(name));
  }
  if (!docs && file === 'appcast.xml') outgoing.set('cache-control', 'no-store');
  return new Response(result.body, { status: result.status, headers: outgoing });
}
