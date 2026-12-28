import { publicSite } from './site.js';
import { macDownloads } from './macDownloads.js';
import { gifs } from './gifs.js';
import { news } from './news.js';
import { updateKey } from './updateKey.js';
import { readReleases, reviewWindow, testFlightHeader, testFlightHistoryHeader } from '../../mobile/releases.ts';
import { promoteReleases, stableStoreHeaders, testFlightHistory } from './releaseFeed.js';

const manifestHeaders = {
  'expo-protocol-version': '1',
  'expo-sfv-version': '0',
  'cache-control': 'private, no-store',
};

async function update(request, bucket) {
  const runtime = request.headers.get('expo-runtime-version');
  const current = request.headers.get('expo-current-update-id');
  const noUpdate = () => new Response(null, { status: 204, headers: manifestHeaders });

  const key = updateKey(request.headers.get('expo-platform'), runtime);
  if (!key) return noUpdate();
  const release = await bucket.get(key);
  if (!release) return noUpdate();

  // Keep the exact signed bytes intact across storage and HTTP.
  const { manifest, signature } = await release.json();
  const { id, runtimeVersion } = JSON.parse(manifest);
  if (runtimeVersion !== runtime || current === id) return noUpdate();

  return new Response(manifest, {
    headers: {
      ...manifestHeaders,
      'content-type': 'application/expo+json',
      'expo-signature': `sig="${signature}", keyid="main", alg="rsa-v1_5-sha256"`,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (url.origin === 'http://peppermessenger.com' || url.origin === 'https://peppermessenger.com') {
      return publicSite(request, env);
    }
    if (url.origin === 'https://media.peppermessenger.com' && (pathname === '/gifs' || pathname.startsWith('/gifs/'))) {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
      return gifs(request, url, env, ctx);
    }
    if (url.origin === 'https://docs.peppermessenger.com') return macDownloads(request, env);
    if (url.origin !== 'https://updates.peppermessenger.com') return new Response(null, { status: 404 });
    if (pathname === '/news.json' || pathname.startsWith('/news/')) return news(request, env.UPDATES, pathname);
    if (pathname.startsWith('/macos/')) return macDownloads(request, env);
    if (pathname === '/releases' && request.method === 'POST') return promoteReleases(request, env.UPDATES, env.PEPPER_REPOSITORY_ID);
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    if (pathname === '/releases') {
      // A missing or unavailable store index must not block Node or beta offers.
      const [release, stores] = await Promise.all([
        env.UPDATES.get('releases.json'),
        stableStoreHeaders(env.UPDATES).catch(() => ({})),
      ]);
      const index = release && readReleases(await release.json().catch(() => null));
      const review = release?.customMetadata?.iosReview;
      const history = index && testFlightHistory(release.customMetadata);
      return Response.json(index ?? {}, { headers: {
        ...stores,
        ...(index && reviewWindow(review) ? { [testFlightHeader]: review } : {}),
        ...(history ? { [testFlightHistoryHeader]: history } : {}),
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      } });
    }
    if (pathname === '/updates') return update(request, env.UPDATES);

    const asset = pathname.match(/^\/assets\/([\w-]{43})$/);
    if (asset) {
      const object = await env.UPDATES.get(asset[1]);
      if (object) {
        const headers = new Headers({ 'cache-control': 'public, max-age=31536000, immutable' });
        object.writeHttpMetadata(headers);
        return new Response(object.body, { headers });
      }
    }
    return new Response(null, { status: 404 });
  },
};
