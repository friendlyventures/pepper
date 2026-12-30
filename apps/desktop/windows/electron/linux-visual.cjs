'use strict';

// Only the isolated camera/portal view writes frames. Only the separate
// decoder view reads remote frames. The account renderer has neither pipe.
const HEADER = 34;
const MAX = 524288;
const kind = source => source === 'camera' ? 1 : source === 'screen' ? 2 : 0;
const positive = n => Number.isSafeInteger(n) && n > 0;
const validFrame = (timestamp, width, height) => Number.isSafeInteger(timestamp) && timestamp >= 0 &&
  Number.isInteger(width) && Number.isInteger(height) && Math.min(width, height) >= 16 &&
  Math.min(width, height) <= 1080 && Math.max(width, height) <= 1920;

function pack({ generation, epoch }, { timestamp, width, height, kind, keyframe }, bytes) {
  if (!validFrame(timestamp, width, height) || typeof keyframe !== 'boolean' ||
      !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX) return;
  const packet = Buffer.allocUnsafe(HEADER + bytes.length);
  packet.writeUInt32LE(bytes.length);
  packet.writeBigUInt64LE(BigInt(generation), 4);
  packet.writeBigUInt64LE(BigInt(epoch), 12);
  packet.writeBigUInt64LE(BigInt(timestamp), 20);
  packet.writeUInt16LE(width, 28);
  packet.writeUInt16LE(height, 30);
  packet[32] = kind;
  packet[33] = Number(keyframe);
  packet.set(bytes, HEADER);
  return packet;
}

// Do not pool payloads with unrelated IPC data or buffer a queue of pictures.
function reader(consume) {
  const header = Buffer.alloc(HEADER);
  let used = 0;
  let payload;
  return part => {
    while (part.length) {
      const chunk = payload ?? header;
      const count = part.copy(chunk, used);
      used += count;
      part = part.subarray(count);
      if (used < chunk.length) break;
      used = 0;
      if (!payload) {
        const length = header.readUInt32LE(0);
        if (!length || length > MAX || header[33] > 1) return false;
        payload = Buffer.alloc(length);
      } else {
        consume(header, payload);
        payload = undefined;
      }
    }
    return true;
  };
}

function broker(window, [,,, input, output], control, create = require('./linux-video.cjs').create) {
  let closed = false;
  let generation = 0;
  let dual = false;
  const sources = ['camera', 'screen'];
  const outgoing = new Map(), incoming = new Map();
  let acquiring;
  let lease, authorized, expires = 0;
  let picture;
  const visible = () => !closed && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
  const valid = () => visible() && performance.now() < expires && authorized();
  const failed = '{"ok":false}';

  function send(metadata, bytes) {
    const local = outgoing.get(metadata?.kind);
    if (!valid() || !local || (local.first && metadata.keyframe !== true))
      return false;
    const frame = !input.writableNeedDrain && pack(local, metadata, bytes);
    if (!frame) {
      local.first = true;
      return false;
    }
    // write(false) still queues this frame. Refuse the next one until drain.
    input.write(frame);
    local.first = false;
    return true;
  }
  function keyframe(number) {
    const remote = incoming.get(number);
    if (!remote || !valid() || performance.now() < remote.repairAt) return;
    remote.repairAt = performance.now() + 400;
    void control({ op: 'keyframe', generation, track: dual ? remote.source : undefined });
  }
  function stop(track) {
    if (track) outgoing.delete(kind(track));
    else outgoing.clear();
    if (!track || acquiring?.source === track) {
      acquiring?.cancel();
      acquiring = undefined;
    }
    picture?.stop(track);
  }
  function withdraw(track) {
    if (track) {
      const number = kind(track);
      if (incoming.delete(number)) picture.remote(0, number);
      return;
    }
    if (incoming.size) picture.remote(0);
    incoming.clear();
  }
  function expire() {
    clearTimeout(lease);
    expires = 0;
    const active = !!(outgoing.size || acquiring);
    stop();
    withdraw();
    picture?.scene(null);
    if (active && generation) void control({ op: 'source', source: 'off', generation });
    generation = 0;
    dual = false;
  }
  function close() {
    if (closed) return;
    closed = true;
    expire();
    input.destroy();
    output.destroy();
    picture?.close();
  }
  function fault(source) {
    if (closed) return;
    if (source === 'display') return close();
    if (!outgoing.has(kind(source)) && acquiring?.source !== source) return;
    const track = dual ? source : undefined;
    stop(track);
    void control({ op: 'source', source: 'off', generation, track });
  }
  const read = reader((header, payload) => {
    const number = header[32];
    const remote = incoming.get(number);
    if (!valid() || !remote ||
      header.readBigUInt64LE(4) !== BigInt(generation) ||
      header.readBigUInt64LE(12) !== BigInt(remote.epoch)) return;
    const timestamp = Number(header.readBigUInt64LE(20));
    const width = header.readUInt16LE(28), height = header.readUInt16LE(30);
    if (!validFrame(timestamp, width, height)) return;
    const key = header[33] === 1;
    if (remote.first && !key) return keyframe(number);
    remote.first = false;
    picture.frame({ timestamp, width, height, kind: number, keyframe: key }, payload);
  });
  for (const pipe of [input, output]) {
    pipe.on('error', close);
    pipe.on('close', close);
  }
  output.on('data', part => {
    try { if (!closed && !read(part)) close(); }
    catch { close(); }
  });
  picture = create({ window, send, fault, keyframe });

  // The account layer filters capabilities before calling this hook. Do not
  // treat fd4 traffic, an old poll, or a renderer scene update as a grant.
  function status(state, view, fresh = () => true) {
    if (closed) return;
    if (!state?.ready || !positive(view?.generation) || !visible()) return expire();
    if (generation && (view.generation !== generation || (dual && !view.dual))) expire();
    generation = view.generation;
    dual = view.dual === true;
    authorized = fresh;
    clearTimeout(lease);
    expires = performance.now() + 3000;
    lease = setTimeout(expire, 3000);
    // The two sources can share epoch values. Neither a grant nor an IDR
    // on one source authorizes the other.
    for (const source of sources) {
      const number = kind(source);
      const track = dual ? state.tracks?.[source] : state;
      const local = outgoing.get(number);
      if (local) {
        const sending = view.local === source || (dual && number === 1 && view.localCamera === true);
        if (!sending || local.epoch !== track?.epoch) stop(dual ? source : undefined);
        else if (track.keyframe === true) picture.forceKeyFrame(number);
      }
      const receiving = view.remote === source || (dual && number === 1 && view.remoteCamera === true);
      if (!receiving || !positive(track?.remoteEpoch)) {
        withdraw(source);
      } else if (incoming.get(number)?.epoch !== track.remoteEpoch) {
        incoming.set(number, { source, epoch: track.remoteEpoch, first: true, repairAt: 0 });
        picture.remote(number, dual ? number : undefined);
        keyframe(number);
      }
    }
  }

  async function request(command) {
    if (command.op === 'detach') {
      // Account retirement is permanent. Stop locally even if the native
      // acknowledgement is lost. Keep the voice process and its FIFO alive.
      if (!closed) expire();
      try { return await control(command); }
      finally { close(); }
    }
    if (closed) return failed;
    if (command.op === 'scene') {
      // The broker can target a second window only for a received track.
      // The window reference stays in the main process, outside both pipes.
      const rect = valid() && (incoming.size || (!command.viewer && outgoing.has(1))) ? command.rect : null;
      const ok = picture.scene(rect, command.viewer);
      return JSON.stringify({ ok: !command.rect || (!!rect && ok === true) });
    }
    if (command.op !== 'source') return control(command);
    if (command.source === 'off') {
      if (generation && command.generation !== generation) return failed;
      if (command.track !== undefined && (!dual || !kind(command.track))) return failed;
      stop(command.track);
      return control(command);
    }
    const number = kind(command.source);
    if (acquiring || outgoing.has(number) || (!dual && outgoing.size) ||
        !valid() || command.generation !== generation || !number)
      return failed;
    const ticket = acquiring = { source: command.source };
    const cancelled = new Promise(resolve => { ticket.cancel = () => resolve(false); });
    const timer = setTimeout(ticket.cancel, 30000);
    const current = () => valid() && acquiring === ticket && command.generation === generation;
    let issued = false;
    try {
      if (!await Promise.race([picture.acquire(command.source), cancelled]) || !current()) return failed;
      issued = true;
      const reply = await control(command);
      const result = JSON.parse(reply);
      if (!current() || result?.ok !== true || !positive(result.epoch)) return failed;
      outgoing.set(number, { generation, epoch: result.epoch, first: true });
      if (picture.start(command.source) !== true || !current()) return failed;
      acquiring = undefined;
      return reply;
    } catch { return failed; }
    finally {
      clearTimeout(timer);
      if (acquiring === ticket) {
        const track = dual ? command.source : undefined;
        stop(track);
        if (issued) void control({ op: 'source', source: 'off', generation, track });
      }
    }
  }
  return { request: Object.assign(request, { status, withdraw }), close };
}

module.exports = { broker };
