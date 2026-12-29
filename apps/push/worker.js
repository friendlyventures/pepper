import { appId } from './attest.js';
import { signingKey as appleKey } from './apns.js';
import { signingKey as androidKey } from './fcm.js';
import { DurableObject } from 'cloudflare:workers';
import { expire, handle, issueTicket, validate } from './gateway.js';
import { readJsonWithinLimit } from './body.js';

export class Installation extends DurableObject {
  process(request) {
    return handle(this.ctx.storage, this.env, request, { waitUntil: task => this.ctx.waitUntil(task) });
  }
  alarm() { return expire(this.ctx.storage); }
}

function reply(result) {
  const headers = { 'Cache-Control': 'no-store' };
  if (typeof result === 'number') return new Response(null, { status: result, headers });
  return Response.json(result, { headers });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const { origin, pathname, search } = new URL(request.url);
      if (origin !== 'https://push.peppermessenger.com' || search) return reply(404);
      if (request.method === 'GET' && pathname === '/v1/health') {
        // A local deployment check, never a provider probe.
        await Promise.all([appleKey(env), androidKey(env)]);
        return reply(/^[a-f0-9]{64}$/.test(env.PEPPER_ROUTE_KEY) ? 204 : 503);
      }
      if (request.method !== 'POST' || !pathname.startsWith('/v1/')) return reply(404);
      const source = request.headers.get('cf-connecting-ip') || 'unknown';
      const action = pathname.slice(4);
      if (action.startsWith('call-')) {
        // A normal build stays dormant even if an older deployment retained
        // secrets. Only the isolated test harness uses manual token pins.
        if (env.PEPPER_CALL_RINGS !== '1' || (env.PEPPER_CALL_BUILD !== 'fixture' &&
            (env.PEPPER_CALL_BUILD !== 'production' || !appId(env)))) return reply(404);
      }
      const challenge = action === 'challenge' || action === 'challenge-android';
      const enroll = challenge || action === 'call-bind' || action === 'call-enroll';
      const limiter = action === 'ticket' ? env.TICKET : enroll ? env.ENROLL : env.LIMIT;
      if (!(await limiter.limit({ key: source })).success) return reply(429);
      const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization'))?.[1];
      if (action !== 'ticket' && !bearer) return reply(401);
      const size = Number(request.headers.get('content-length'));
      const limit = action === 'call-enroll' && env.PEPPER_CALL_APP_ATTEST === '1'
        ? 18 * 1024 : action === 'send' ? 4096 : 2048;
      if (!/^application\/json(;|$)/i.test(request.headers.get('content-type')) ||
          !(size > 0 && size <= limit)) return reply(400);
      const body = await readJsonWithinLimit(request, limit);
      if (body === null) return reply(400);
      if (action === 'ticket') return reply(await issueTicket(env, body));
      // Don't reserve an enrollment slot for an unconfigured provider.
      if (challenge) await (action === 'challenge' ? appleKey(env) : androidKey(env));
      const input = await validate(action, body, bearer, env);
      if (!input) return reply(400);
      return reply(await ctx.exports.Installation.getByName(input.route).process(input));
    } catch {
      // Provider and crypto errors may include credentials. Return no details.
      return reply(503);
    }
  },
};
