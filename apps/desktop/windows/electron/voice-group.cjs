'use strict';

const { execFile } = require('node:child_process');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const account = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const validOffer = text => typeof text === 'string' && text.length > 0 &&
  text.length <= 1024 && !text.includes('\0');

function groupProbe(binary, run = execFile) {
  return new Promise(resolve => {
    const child = run(binary, ['--group-voice-version'],
      { windowsHide: true, timeout: 1500, maxBuffer: 64 }, (error, output) =>
        resolve(!error && output.trim() === 'pepper-group-voice/1'));
    child.stdin?.end();
  }).catch(() => false);
}

// Only the authenticated request observer can supply edges, peer offers,
// membership and renewal credit. A renderer command can narrow those grants.
function groupSession(id, worker, live, idle) {
  const legs = new Map();
  const revoked = new Map();
  let owner, room, timer, renewal;
  let latest = performance.now();
  let deadline;
  function arm(until) {
    deadline = until;
    clearTimeout(timer);
    timer = setTimeout(worker.stop, Math.max(0, until - performance.now()));
    timer.unref();
  }
  arm(latest + 45000);
  let leased = false;
  const current = () => performance.now() < deadline;
  const send = async command => (await worker.group(command)) === 'ok' && current();

  function revoke(slot, edge) {
    const leg = legs.get(slot);
    if (leg?.id !== edge) return revoked.get(slot)?.id === edge ? revoked.get(slot).done : false;
    legs.delete(slot);
    if (leg.admitted && !hasOutput()) idle?.();
    const done = send({ op: 'revoke', slot, edge }).then(ok => {
      if (!ok) worker.stop();
      return ok;
    });
    revoked.set(slot, {id: edge, done});
    return done;
  }

  function reply(endpoint, command, body, sent) {
    if (!Number.isFinite(sent) || sent < latest || !current()) return;
    const next = body.active;
    if (!owner) {
      if (!['start', 'join'].includes(command.op) || command.id !== id ||
        (command.op === 'start' && command.group !== next?.group)) return;
      owner = endpoint;
    }
    if (owner !== endpoint) return;
    latest = sent;
    if (!account(owner) || next?.id !== id || typeof next.group !== 'string' ||
      (room && room.group !== next.group) || !['waiting','joining','connected'].includes(next.state) ||
      ![next.members, next.joining, next.edges].every(Array.isArray)) return worker.stop();
    const peers = [...next.members, ...next.joining];
    if ((next.edges.length && next.state === 'waiting') ||
      peers.length > 3 || new Set(peers).size !== peers.length || !peers.every(account) ||
      !peers.includes(owner) || next.edges.length > 2 ||
      new Set(next.edges.map(e => e?.peer)).size !== next.edges.length ||
      new Set(next.edges.map(e => e?.id)).size !== next.edges.length ||
      next.edges.some(e => !e || typeof e.id !== 'string' || !uuid.test(e.id) ||
        e.peer === owner || !peers.includes(e.peer) ||
        !['caller','answerer'].includes(e.role))) return worker.stop();
    room = next;
    if (command.op === 'sync') renewal = sent + 45000;
    for (const [slot, leg] of legs) {
      const edge = room.edges.find(e => e.id === leg.id && e.peer === leg.peer);
      if (!edge) void revoke(slot, leg.id);
      else if (leg.admitted && (room.state !== 'connected' || !edge.ready ||
        !room.members.includes(leg.peer) || !room.members.includes(owner))) return worker.stop();
      else if (command.op === 'signal' && command.id === id && command.edge === leg.id &&
        command.peer === leg.peer && command.generation === 1 && leg.local && command.data === leg.local)
        leg.published = true;
    }
  }

  async function call(op, value, detail) {
    if (!current()) return false;
    if (op === 'mute') return typeof value === 'boolean' && send({op, muted: value});
    if (op === 'lease') {
      if (!renewal || !Number.isInteger(value) || value <= 0 || value > 45000) return false;
      const ms = Math.min(value, Math.floor(renewal - performance.now()));
      renewal = undefined;
      if (ms <= 0) return false;
      arm(performance.now() + ms);
      leased = await send({op, ms});
      if (!leased) worker.stop();
      return leased;
    }
    if (!leased || !room) return false;
    if (op === 'admit') {
      const { first, second, muted } = value ?? {};
      if (room.state !== 'connected' || !room.members.includes(owner) || typeof muted !== 'boolean' ||
        !legs.size || legs.size !== room.members.length - 1 ||
        first !== (legs.get(1)?.id ?? '') || second !== (legs.get(2)?.id ?? '')) return false;
      const roster = [...legs.values()];
      if (!roster.every(l => l.published && l.connected && room.members.includes(l.peer) &&
        room.edges.some(e => e.id === l.id && e.ready === true))) return false;
      for (const leg of roster) leg.admitted = true;
      if (!await send({op, first, second, muted})) return false;
      live();
      return true;
    }
    const slot = value, edge = detail?.edge;
    if ((slot !== 1 && slot !== 2) || typeof edge !== 'string' || !uuid.test(edge)) return false;
    if (op === 'revoke') return revoke(slot, edge);
    const approved = room.edges.find(e => e.id === edge);
    if (!approved) return false;
    if (op === 'offer') {
      const caller = detail.caller;
      if (legs.has(slot) || [...legs.values()].some(l => l.id === edge) ||
          caller !== (approved.role === 'caller')) return '';
      const leg = {id: edge, peer: approved.peer};
      legs.set(slot, leg);
      const local = await worker.group({op, slot, edge, caller});
      if (legs.get(slot) !== leg || !current() || !validOffer(local)) return '';
      leg.local = local;
      return local;
    }
    const leg = legs.get(slot);
    if (leg?.id !== edge) return false;
    if (op === 'alive') return !!leg.connected && send({op, slot, edge});
    if (op !== 'connect' || !leg.local || leg.dialed || !validOffer(detail.offer) ||
      approved.signal?.generation !== 1 || approved.signal.data !== detail.offer) return false;
    leg.dialed = true;
    leg.connected = await send({op, slot, edge, offer: detail.offer});
    return legs.get(slot) === leg && leg.connected;
  }

  // The session stays reserved during a failed join. Output belongs only
  // to an admitted, still-leased mixer, never to an invitation or empty seat.
  function hasOutput() {
    return leased && current() && room?.state === 'connected' &&
      [...legs.values()].some(leg => leg.admitted);
  }

  return { call, reply, hasOutput, dispose() { deadline = 0; clearTimeout(timer); } };
}

module.exports = { groupProbe, groupSession };
