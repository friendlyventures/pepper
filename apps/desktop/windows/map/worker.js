import html from './viewer.html?raw';
import script from './map.js?raw';
import style from './map.css?raw';

// No chat credentials, coordinates or user-specific URLs reach this Worker.
// Only the viewer receives the point, via postMessage from the app.
export default {
  fetch(request, env) {
    const { origin, pathname, search } = new URL(request.url);
    if (origin !== 'https://maps.peppermessenger.com' || request.method !== 'GET' || search ||
        !['/', '/map.css', '/map.js'].includes(pathname)) return new Response(null, { status: 404 });
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    };
    // Only an opaque, domain-restricted browser token belongs in this script.
    // Never render an accidentally supplied PEM, JSON credential or snippet.
    const token = env.PEPPER_MAPKIT_TOKEN;
    if (typeof token !== 'string' || !/^[A-Za-z0-9._~+/=-]+$/.test(token)) {
      return new Response(null, { status: 503, headers });
    }
    if (pathname === '/map.css') {
      headers['Content-Type'] = 'text/css';
      return new Response(style, { headers });
    }
    if (pathname === '/map.js') {
      headers['Content-Type'] = 'text/javascript';
      return new Response(script.replace('__MAPKIT_TOKEN__', token), { headers });
    }
    const nonce = crypto.randomUUID();
    headers['Content-Type'] = 'text/html; charset=utf-8';
    headers['Content-Security-Policy'] = [
      "default-src 'none'", "base-uri 'none'", "form-action 'none'",
      'frame-ancestors pepper-app://local',
      `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
      `style-src 'self' 'nonce-${nonce}'`,
      'img-src https://*.apple-mapkit.com blob: data:',
      'connect-src https://*.apple-mapkit.com blob:',
      'worker-src https://*.apple-mapkit.com blob:',
      'frame-src https://*.apple-mapkit.com',
    ].join('; ');
    return new Response(html.replaceAll('__MAPKIT_NONCE__', nonce), { headers });
  },
};
