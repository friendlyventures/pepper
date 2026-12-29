'use strict';

const generation = n => Number.isInteger(n) && n >= 2 && n <= 10000;
const exact = (object, count) => !!object && Object.keys(object).length === count;
const parse = raw => {
  if (typeof raw !== 'string' || raw.length > 1024) return;
  try { return JSON.parse(raw); } catch { return; }
};
const same = (a, b) => !!a && exact(b, 2) && a.id === b.id && JSON.stringify(a.ips) === JSON.stringify(b.ips);

// The network-facing payloads are reconstructed from native results and
// authenticated owner responses. Renderer inputs must match them exactly.
function directRetries(account, caller, send, socket) {
  const owner = account.endpoint;
  let supported = false;
  let ended = false;
  let last = 1;
  let current;
  let remote;

  function offer(value) {
    return exact(value, 2) && typeof value.id === 'string' && /^[0-9a-f]{64}$/.test(value.id) &&
      value.id !== owner && value.id !== account.peer && Array.isArray(value.ips) &&
      value.ips.length >= 1 && value.ips.length <= 8 && value.ips.every(socket);
  }

  function status(raw) {
    const result = parse(raw);
    supported = result?.retry === 1 && ['pending', 'up', 'lost'].includes(result.direct);
  }

  function reply(command, body, sent) {
    if (ended) return;
    const attempt = current;
    if (Object.hasOwn(body, 'active')) {
      const active = body.active;
      if (active?.state !== 'connected' || active.id !== account.id ||
        active.peer !== account.peer || active.direction !== account.direction) {
        ended = true;
        return;
      }
      // A successful publish must acknowledge the exact local offer. A
      // caller never adopts an unsolicited generation from the answerer.
      if (attempt?.local && command.action === 'signal' && command.id === account.id &&
        command.generation === attempt.generation && same(attempt.local, parse(command.data))) {
        attempt.published = true;
      }
      const signal = active.signal;
      if (!generation(signal?.generation) || signal.generation < last ||
        signal.generation <= (remote?.generation ?? 1)) return;
      if (caller && (!attempt?.published || attempt.generation !== signal.generation)) return;
      const value = parse(signal.data);
      if (offer(value)) remote = { generation: signal.generation, value, until: sent + 30_000 };
      return;
    }

    if (!attempt?.local || attempt.published || command.id !== account.id || body.owner !== owner ||
      command.generation !== attempt.generation || command.endpoint !== attempt.local.id) return;
    if (command.action === 'observe' && !attempt.probed && !attempt.home &&
      Number.isInteger(body.ttlMs) && body.ttlMs > 0 && body.ttlMs <= 5000 &&
      Array.isArray(body.addresses) && body.addresses.length >= 1 && body.addresses.length <= 8 &&
      body.addresses.every(socket)) {
      attempt.home = { id: owner, ips: body.addresses };
      attempt.expires = sent + body.ttlMs;
    } else if (command.action === 'observation' && attempt.proof && !attempt.report &&
      body.endpoint === attempt.local.id && socket(body.address)) {
      attempt.report = { id: body.endpoint, ips: [body.address] };
    }
  }

  async function call(cmd) {
    const { op, generation: n } = cmd;
    if (!generation(n)) return '';
    const now = performance.now();
    const hasPeer = remote?.generation === n && now < remote.until;
    if (op === 'directRevoke' && exact(cmd, 2) && current?.generation === n) {
      current = undefined;
      // Revoke runs on the fast lane even while prepare is blocked.
      return send(JSON.stringify({ op, generation: n }));
    }
    if (!supported || ended) return '';
    if (op === 'directPrepare' && exact(cmd, 2)) {
      if (n <= last || (!caller && !hasPeer)) return '';
      last = n;
      const attempt = current = { generation: n, until: now + 30_000, busy: true };
      const raw = await send(JSON.stringify({ op, generation: n }), true);
      if (attempt !== current || ended) return '';
      attempt.busy = false;
      const local = parse(raw);
      if (!offer(local)) return '';
      attempt.local = local;
      return raw;
    }
    const a = current;
    if (!a?.local || a.busy || a.allowed || a.generation !== n || now >= a.until) return '';
    if (op === 'directAllow' && exact(cmd, 3)) {
      if (!a.published || !hasPeer || remote.value.id === a.local.id || !same(remote.value, cmd.remote)) return '';
      a.allowed = true;
      const raw = await send(JSON.stringify({ op, generation: n, remote: remote.value }), true);
      return a === current && !ended ? raw : '';
    }
    if (cmd.paired !== owner || !exact(cmd, 4) || a.published || !(now < a.expires)) return '';
    let payload;
    if (op === 'directProbe' && !a.probed && same(a.home, cmd.home)) {
      a.probed = true;
      payload = { home: a.home };
    } else if (op === 'directConfirm' && a.proof && same(a.report, cmd.report)) {
      a.proof = false;
      payload = { report: a.report };
    } else return '';
    a.busy = true;
    const raw = await send(JSON.stringify({ op, generation: n, paired: owner, ...payload }), true);
    if (a !== current || ended) return '';
    a.busy = false;
    const result = parse(raw);
    if (op === 'directProbe') a.proof = result?.ok === true;
    else {
      if (!offer(result) || result.id !== a.local.id) return '';
      a.local = result;
    }
    return raw;
  }
  return { reply, status, call };
}
module.exports = { directRetries };
