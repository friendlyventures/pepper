// The Mac release packages public docs and Sparkle files in one Pages
// artifact. Publish them on separate hosts and keep caller credentials local.
export async function macDownloads(request, fetchAsset = fetch) {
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
