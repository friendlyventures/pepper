'use strict';
const { app, protocol, shell: browser } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { appURL } = require('./shell.cjs');

function register() {
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([{
    scheme: 'pepper-app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }]);
}

const gifEndpoint = 'https://media.peppermessenger.com/gifs';
const mapURL = 'https://maps.peppermessenger.com/';
const news = 'https://updates.peppermessenger.com/news';
const callURL = 'pepper-app://local/call.html';
const detachedURL = 'pepper-app://local/map.html';
const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self'", "base-uri 'none'",
  `connect-src ${gifEndpoint} ${gifEndpoint}/ ${news}.json`,
  `img-src 'self' data: blob: ${gifEndpoint}/ ${news}/`,
  `frame-src ${mapURL}`,
  `media-src data: blob: ${news}/`,
  "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const mapPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", `frame-src ${mapURL}`,
].join('; ');
const callPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const contentTypes = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css',
  woff2: 'font/woff2', png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon',
};

async function serve(request, root) {
  // Only the approved entry documents and flat, bundled Vite assets can be read.
  const match = /^pepper-app:\/\/local\/(index\.html|map\.html|call\.html|assets\/[a-zA-Z0-9_-]+\.(?:js|css|woff2|png|svg|ico))$/.exec(request.url);
  if (request.method !== 'GET' || !match) return new Response(null, { status: 404 });
  try {
    const data = await fs.promises.readFile(path.join(root, match[1]));
    return new Response(data, { headers: {
      'Content-Type': contentTypes[path.extname(match[1]).slice(1)],
      'Content-Security-Policy': request.url === callURL ? callPolicy : request.url === detachedURL ? mapPolicy : policy,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function protect(page, host = appURL) {
  page.setWindowOpenHandler(({ referrer, url }) => {
    // MapKit opens its attribution in a new tab. Keep popups disabled and
    // allow only Apple's localized legal page in the system browser.
    if (host !== callURL && referrer?.url === mapURL && page.getURL() === host &&
        /^https:\/\/www\.apple\.com\/legal\/internet-services\/maps\/legal-[a-zA-Z-]+\.html$/.test(url)) {
      void browser.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  // Only the packaged app may embed the isolated viewer. It cannot navigate
  // the app, open windows or embed additional documents.
  page.on('will-frame-navigate', event => {
    if (host !== callURL && !event.isMainFrame && event.url === mapURL && page.getURL() === host &&
        event.frame?.parent === page.mainFrame && event.initiator === page.mainFrame) return;
    event.preventDefault();
  });
  for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    page.on(name, event => event.preventDefault());
  }
}

module.exports = { register, serve, protect, detachedURL, callURL };
