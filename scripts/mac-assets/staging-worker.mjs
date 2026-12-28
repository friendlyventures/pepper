import { macDownloads } from '../../apps/backend/src/macDownloads.js';

// Temporary workers.dev probe for the reviewed R2 copy. It has no production
// routes, publisher credentials or write path; delete it after validation.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const match = /^\/(updates|docs)(\/.*)$/.exec(url.pathname);
    if (!match) return new Response(null, { status: 404 });
    const origin = match[1] === 'updates'
      ? 'https://updates.peppermessenger.com'
      : 'https://docs.peppermessenger.com';
    const headers = new Headers();
    if (request.headers.has('range')) headers.set('range', request.headers.get('range'));
    return macDownloads(new Request(origin + match[2], { method: request.method, headers }), env);
  },
};
