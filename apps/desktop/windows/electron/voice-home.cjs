'use strict';

const { isIP } = require('node:net');
const { directRetries } = require('./voice-retry.cjs');

const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = value => id(value?.leg) && id(value.media) && value.leg !== value.media;
const same = (a, b) => !!a && !!b && a.leg === b.leg && a.media === b.media;
const exact = (value, size) => value && Object.keys(value).length === size;

function socket(value) {
  if (typeof value !== 'string' || value.length > 80) return false;
  const parts = /^(?:\[([a-fA-F0-9:.]+)\]|([0-9.]+)):([1-9][0-9]{0,4})$/.exec(value);
  return !!parts && Number(parts[3]) <= 65535 &&
    (parts[1] ? isIP(parts[1]) === 6 : isIP(parts[2]) === 4);
}

// One instance per accepted call. Only successful responses from the account's
// authenticated transport can nominate listeners, attest keys or grant routes.
// The renderer can spend a grant once or reduce its duration, never extend it.
function homeRoutes(account, caller, send) {
  const { endpoint, peer, direction } = account;
  if (!id(endpoint) || !id(peer) || endpoint === peer ||
    direction !== (caller ? 'outgoing' : 'incoming')) return;
  const participants = caller ? [endpoint, peer] : [peer, endpoint];
  const slots = new Map();
  const retry = directRetries(account, caller, send, socket);

  function reply(command, body, sent) {
    retry.reply(command, body, sent);
    if (command.id !== account.id) return;
    if (command.action === 'homes') {
      const homes = body.homes;
      if (!Array.isArray(homes) || !homes.length || homes.length > 2 ||
        homes.some(h => !h || !participants.includes(h.host) || !id(h.listener) || participants.includes(h.listener)) ||
        new Set(homes.map(h => h.host)).size !== homes.length ||
        new Set(homes.map(h => h.listener)).size !== homes.length) return;
      // A federated listener may arrive later. Check the whole response
      // before adding a slot. A revoked slot retains its original pin.
      for (const { host, listener } of homes) {
        const slot = participants.indexOf(host) + 1;
        const existing = slots.get(slot);
        if ((existing && existing.listener !== listener) ||
          slots.get(3 - slot)?.listener === listener) return;
      }
      for (const { host, listener } of homes) {
        const slot = participants.indexOf(host) + 1;
        if (!slots.has(slot)) slots.set(slot, { listener });
      }
      return;
    }

    const state = slots.get(participants.indexOf(command.host) + 1);
    if (!state?.own || state.closed || command.generation !== 1) return;
    if (command.action === 'releaseHome') {
      state.closed = true;
      state.grant = undefined;
      return;
    }
    if (body.host !== command.host || body.listener !== state.listener) return;
    if (command.action === 'offerHome') {
      const other = body.peer;
      if (!same(command.device, state.own) || !keys(other) || state.other ||
        new Set([...participants, state.listener, state.own.leg, state.own.media, other.leg, other.media]).size !== 7) return;
      state.other = { leg: other.leg, media: other.media };
      return;
    }
    if (command.action !== 'home' || command.listener !== state.listener ||
      !same(command.caller, caller ? state.own : state.other) ||
      !same(command.callee, caller ? state.other : state.own)) return;
    state.grant = undefined;
    const { addresses, ttlMs } = body;
    if (body.ready === true && Array.isArray(addresses) && addresses.length >= 1 &&
      addresses.length <= 8 && addresses.every(socket) && Number.isInteger(ttlMs) && ttlMs >= 1 && ttlMs <= 15000) {
      state.grant = { addresses, ttlMs, until: sent + ttlMs };
    }
  }

  async function call(json, live) {
    if (typeof json !== 'string' || json.length > 4096 || json.includes('\0') || Buffer.byteLength(json) > 4096) return '';
    let cmd;
    try { cmd = JSON.parse(json); } catch { return ''; }
    if (cmd?.op === 'status' && exact(cmd, 1)) {
      const raw = await send('{"op":"status"}');
      if (live) retry.status(raw);
      return raw;
    }
    if (live && typeof cmd?.op === 'string' && cmd.op.startsWith('direct')) return retry.call(cmd);
    const state = slots.get(cmd?.slot);
    if (!state || cmd.generation !== 1) return '';
    if (cmd.op === 'revoke' && exact(cmd, 3) && state.started && !state.revoked) {
      state.closed = state.revoked = true;
      state.grant = undefined;
      return send(JSON.stringify(cmd));
    }
    if (state.closed || cmd.listener !== state.listener) return '';
    if (cmd.op === 'prepare' && exact(cmd, 4) && !state.started) {
      state.started = true;
      const result = await send(JSON.stringify(cmd));
      let own;
      try { own = JSON.parse(result); } catch { return ''; }
      if (state.closed || !keys(own) || !exact(own, 2)) return '';
      state.own = own;
      return result;
    }
    const grant = state.grant;
    if (!grant || cmd.op !== 'allow' || !exact(cmd, 7) || !same(cmd.peer, state.other) ||
      !exact(cmd.peer, 2) || JSON.stringify(cmd.addresses) !== JSON.stringify(grant.addresses) ||
      !Number.isInteger(cmd.ttlMs) || cmd.ttlMs < 1 || cmd.ttlMs > grant.ttlMs) return '';
    state.grant = undefined;
    cmd.ttlMs = Math.min(cmd.ttlMs, Math.floor(grant.until - performance.now()));
    return cmd.ttlMs > 0 ? send(JSON.stringify(cmd)) : '';
  }
  return { reply, call };
}

module.exports = { homeRoutes };
