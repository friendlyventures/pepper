'use strict';

const { execFile, spawn } = require('node:child_process');
const { mediaSession } = require('./voice-visual.cjs');
const { homeRoutes } = require('./voice-home.cjs');
const callId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const endpointId = /^[0-9a-f]{64}$/;
const bounded = value => typeof value === 'string' && value.length > 0 && value.length <= 1024;
const unavailable = () => new Error('Voice unavailable.');

// Old or non-voice helpers must never cause the renderer to advertise calling.
function probe(binary, run = execFile) {
  return new Promise(resolve => {
    const child = run(binary, ['--voice-version', '--observation', '--home', '--audio', '--visual'],
      { windowsHide: true, timeout: 1500, maxBuffer: 64 }, (error, output) => {
        const version = error ? '' : output.trim();
        if (version === 'pepper-voice/1+observation+home+audio+visual') return resolve('visual');
        if (version === 'pepper-voice/1+observation+home+audio') return resolve('audio');
        if (version === 'pepper-voice/1+observation+home') return resolve('home');
        resolve(version === 'pepper-voice/1+observation' ? 'observation' : version === 'pepper-voice/1');
      });
    child.stdin?.end();
  }).catch(() => false);
}

// The normal version probe stays byte-compatible with voice-only packages.
function visualProbe(binary, run = execFile) {
  return probeFeature(binary, run, '--visual-version', 'pepper-visual/1', 15000);
}
function cameraProbe(binary, run = execFile) {
  return probeFeature(binary, run, '--camera-present', 'pepper-camera/1', 2000);
}
// Windows main process only, after a camera gesture. Keep both device names
// and selection keys off the renderer bridge. Enumeration never starts video.
async function confirmCamera(binary, win, visible, { Menu, dialog }, run = execFile) {
  const focused = () => visible() && win.isFocused();
  if (!focused()) return false;
  try {
    const output = await new Promise(resolve => {
      const child = run(binary, ['--camera-options'], { windowsHide: true, timeout: 3000, maxBuffer: 16384 },
        (error, text) => resolve(error ? '' : text));
      child.stdin?.end();
    });
    const options = JSON.parse(output);
    if (!focused() || !Array.isArray(options) || !options.length || options.length > 16 ||
      !options.every(item => typeof item?.name === 'string' && typeof item.id === 'string' &&
        /^[0-9a-f]{16}$/.test(item.id)) || new Set(options.map(o => o.id)).size !== options.length) return false;
    const names = options.map(({ name }, i) =>
      name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim() || 'Camera ' + (i + 1));
    let selected;
    if (options.length === 1) {
      const choice = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Cancel', 'Use camera'], defaultId: 0, cancelId: 0,
        message: 'Use your camera for this call?', detail: names[0],
      });
      if (choice.response !== 1) return false;
      selected = options[0];
    } else {
      selected = await new Promise(resolve => {
        const menu = Menu.buildFromTemplate([
          { label: 'Use camera for this call', enabled: false },
          ...options.map((option, i) => ({
            label: (i + 1) + '. ' + names[i].replaceAll('&', '&&'),
            click: () => resolve(option),
          })),
          { type: 'separator' }, { label: 'Cancel', click: () => resolve(null) },
        ]);
        menu.popup({ window: win, callback: () => resolve(null) });
      });
      if (!selected) return false;
    }
    // A native dialog can resolve just before Windows returns activation.
    // Never steal focus or start in another window.
    for (let i = 0; i < 10 && visible() && !focused(); i++)
      await new Promise(resolve => setTimeout(resolve, 25));
    return focused() && { device: selected.id };
  } catch { return false; }
}

function probeFeature(binary, run, argument, version, timeout) {
  return new Promise(resolve => {
    const child = run(binary, [argument],
      { windowsHide: true, timeout, maxBuffer: 64 }, (error, output) =>
        resolve(!error && output.trim() === version));
    child.stdin?.end();
  }).catch(() => false);
}

// One process for one call. A Close can interrupt even a blocked driver or
// handshake without affecting chat. No playback samples are sent over IPC.
function worker(binary, launch, onExit, broker) {
  const stdio = ['pipe', 'pipe', 'ignore'];
  if (broker) stdio.push('pipe', 'pipe');
  const proc = launch(binary, ['--voice'], { windowsHide: true, stdio });
  let video;
  const pending = [];
  const controls = new Map();
  let sequence = 0;
  let buffer = '';
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    try { video?.close(); } catch { /* Always reap the worker and its power requests. */ }
    proc.stdin.destroy();
    proc.kill();
    for (const item of pending.splice(0)) {
      clearTimeout(item.timer);
      item.reject(unavailable());
    }
    for (const item of controls.values()) {
      clearTimeout(item.timer);
      item.resolve('');
    }
    controls.clear();
    onExit();
  }
  proc.on('error', stop);
  proc.on('exit', stop);
  proc.stdin.on('error', stop);
  proc.stdout.on('error', stop);
  proc.stdout.on('end', stop);
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', part => {
    buffer += part;
    if (buffer.length > 8192) return stop();
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      let value;
      try { value = JSON.parse(buffer.slice(0, end)); } catch { return stop(); }
      buffer = buffer.slice(end + 1);
      if (Number.isInteger(value?.sequence)) {
        const control = controls.get(value.sequence);
        if (!control) continue; // late optional reply, never consume an audio acknowledgement
        controls.delete(value.sequence);
        clearTimeout(control.timer);
        control.resolve(typeof value.result === 'string' && value.result.length <= 4096 ? value.result : '');
        continue;
      }
      const item = pending[0];
      if (!item) return stop();
      const valid = item.op === 'open' ? bounded(value)
        : item.op === 'confirm' ? value === '' || bounded(value)
        : item.op === 'route' ? ['speaker', 'bluetooth', 'wired', 'receiver', 'other'].includes(value)
        : item.op === 'outputs' ? Array.isArray(value?.names) && value.names.length <= 16 && value.names.every(bounded)
        : ['alive', 'probe', 'select', 'tone'].includes(item.op) ? typeof value === 'boolean'
        : value === true;
      if (!valid) return stop();
      pending.shift();
      clearTimeout(item.timer);
      item.resolve(value);
    }
  });

  function send(command, timeout = 3000) {
    if (command.op === 'tone' && (closed || pending.length >= 4)) return Promise.resolve(false);
    const line = JSON.stringify(command) + '\n';
    if (closed || pending.length >= 4 || Buffer.byteLength(line) > 4096) {
      stop();
      throw unavailable();
    }
    return new Promise((resolve, reject) => {
      pending.push({ op: command.op, resolve, reject, timer: setTimeout(stop, timeout) });
      proc.stdin.write(line);
    });
  }
  // A pending direct handshake never consumes a home response or vice versa.
  function control(op, json, limit, timeout, lane = op) {
    const count = [...controls.values()].filter(item => item.lane === lane).length;
    if (closed || count >= limit || Buffer.byteLength(json) > 4096) return Promise.resolve('');
    const id = ++sequence;
    const line = JSON.stringify({ op, sequence: id, json }) + '\n';
    if (Buffer.byteLength(line) > 8192) return Promise.resolve('');
    return new Promise(resolve => {
      const timer = setTimeout(() => { controls.delete(id); resolve(''); }, timeout);
      controls.set(id, { resolve, timer, lane });
      proc.stdin.write(line);
    });
  }
  function home(json, retry = false) {
    return retry ? control('retry', json, 2, 6000) : control('home', json, 4, 2000);
  }
  const stopping = new Map();
  function visual(command) {
    // Coalesce only identical releases. An outstanding camera stop must
    // never swallow a screen stop or a complete session withdrawal.
    if (command.source === 'off') {
      const key = command.track ?? 'all';
      if (!stopping.has(key)) {
        stopping.set(key, control('visual', JSON.stringify(command), 1, 1500, 'stop-' + key)
          .finally(() => stopping.delete(key)));
      }
      return stopping.get(key);
    }
    if (command.op === 'upgrade')
      return control('visual', JSON.stringify(command), 1, 8000, 'upgrade');
    const start = command.op === 'source';
    if (start && (stopping.has('all') || stopping.has(command.source))) return Promise.resolve('');
    const lane = command.rect === null ? 'dismiss' : command.op;
    const timeout = start ? 32_000 : lane === 'status' ? 4000 : 1500;
    // Windows reserves two more slots for immediate remote revocations.
    return control('visual', JSON.stringify(command), 2, timeout, lane);
  }
  function group(command) {
    const timeout = command.op === 'offer' ? 5500 : command.op === 'connect' ? 11500 : 3000;
    return control('group', JSON.stringify(command), 8, timeout);
  }
  if (broker) {
    try { video = broker(proc.stdio, visual); }
    catch { stop(); throw unavailable(); }
  }
  return { send, stop, home, visual: video?.request ?? visual, group };
}

function audioControls(binary, win, incoming) {
  let picker;
  return {
    incoming,
    audible: () => !win.isDestroyed() && !win.webContents.isAudioMuted(),
    // Check active endpoints on the explicit dial/answer gesture. The
    // subprocess never opens a stream or receives account credentials.
    ready: () => new Promise(resolve => {
      const child = execFile(binary, ['--voice-input'], { windowsHide: true, timeout: 3000, maxBuffer: 64 },
        (error, text) => resolve(!error && text.trim() === 'ready'));
      child.stdin?.end();
    }),
    pick: ({ names, selected }) => new Promise(resolve => {
      const { Menu } = require('electron');
      const rows = ['Follow system default', ...names];
      const menu = Menu.buildFromTemplate(rows.map((name, index) => ({
        label: name.replace(/[\p{Cc}\p{Cf}]/gu, '').replaceAll('&', '&&'),
        type: 'radio', checked: index === selected,
        click: () => resolve(index),
      })));
      picker = menu;
      menu.popup({ window: win, callback: () => {
        if (picker === menu) picker = undefined;
        resolve(-1);
      } });
    }),
    cancel: () => { if (!win.isDestroyed()) picker?.closePopup(win); },
  };
}

// Electron gives the display request priority, then falls back to the
// underlying audio request. Neither should affect whether a call works.
function callPower(blocker) {
  function hold(type) {
    let id;
    return enabled => {
      if (enabled === (id !== undefined)) return;
      try {
        if (enabled) id = blocker.start(type);
        else {
          blocker.stop(id);
          id = undefined;
        }
      } catch { /* Best effort. Retry on the next matching state. */ }
    };
  }
  const audio = hold('prevent-app-suspension');
  const display = hold('prevent-display-sleep');
  let expiry;
  function picture(active) {
    clearTimeout(expiry);
    display(active);
    // The voice worker has a 10s heartbeat. Visual polling can stop
    // independently while the call stays up, so expire stale pictures too.
    if (active) expiry = setTimeout(() => display(false), 10_000).unref();
  }
  audio(true);
  return { picture, close() { picture(false); audio(false); } };
}

function createVoice(binary, allowed, focused, onLive, launch = spawn, audio, host, groups = false, blocker) {
  const tones = audio?.audible && require('./voice-tones.cjs').callTones(binary, launch, audio.audible, audio.incoming);
  let grant = 0;
  let cameraConsent = false;
  let revision = 0;
  let active;
  let accepted;
  function connected(session) {
    if (session.phase !== 'live') {
      session.phase = 'live';
      onLive(true);
    }
    if (blocker && active === session) session.power ??= callPower(blocker);
  }
  function idle(session) {
    session.power?.close();
    session.power = undefined;
  }
  // Pin the connection used for the authenticated account response independently
  // of any candidate, peer signaling or observation report supplied later.
  function accountReply(endpoint, command, raw, sent) {
    // Presentation uses an independent connection. Its older snapshot
    // can arrive after Answer and must never replace the current grant.
    if (command.action === 'ringing') return;
    if (!tones && !active && grant <= performance.now()) return;
    const { status, body } = JSON.parse(raw);
    if (status !== 200 || body?.version !== 1) return;
    // Group sync also returns an active field. It must never replace a
    // one-to-one ringing, screen-sharing or observation authorization.
    if (command.action === 'group') {
      if (groups && !active) tones?.snapshot(body, true);
      active?.group?.reply(endpoint, command, body, sent);
      return;
    }
    if (active?.group) return;
    tones?.snapshot(body);
    if (!active && grant <= performance.now()) return;
    if (!active) {
      accepted = body.active?.state === 'connected' ? {
        id: body.active.id, endpoint, peer: body.active.peer, direction: body.active.direction,
        homes: body.callsHome === 1, accepted: body.active, sent,
      } : undefined;
      return;
    }
    if (active.paired === endpoint) {
      active.homes?.reply(command, body, sent);
      (active.media ?? active.dormant)?.reply(command, body, sent, active.local);
    }
    // Only the exact, short-lived offers issued by this device's own home
    // can be used. The raw payload, token and device history are never saved.
    if (active.phase !== 'offered' || active.paired !== endpoint || body.owner !== endpoint ||
      command.id !== active.id || command.generation !== 1 || command.endpoint !== active.endpoint) return;
    if (command.action === 'observe' && !active.probed && Array.isArray(body.addresses) &&
      body.addresses.length <= 8 && Number.isInteger(body.ttlMs) && body.ttlMs > 0 && body.ttlMs <= 5000) {
      active.home = JSON.stringify({ id: endpoint, ips: body.addresses });
      active.expires = performance.now() + body.ttlMs;
    } else if (command.action === 'observation' && active.proof &&
      body.endpoint === active.endpoint && typeof body.address === 'string') {
      active.report = JSON.stringify({ id: active.endpoint, ips: [body.address] });
    }
  }
  function reset() {
    close();
    tones?.reset();
  }
  function close() {
    revision++;
    accepted = undefined;
    grant = 0;
    cameraConsent = false;
    active?.worker.stop();
  }
  async function output(session, op) {
    const eligible = () => {
      if (active !== session || session.phase !== 'live' || !allowed()) return false;
      if (session.group) return focused() && session.group.hasOutput();
      return op === 'route' || focused();
    };
    if (op === 'route') {
      if (!eligible() || session.picking) return 'other';
      // A pre-picker read must not report the old output after a choice.
      if (!session.reading) {
        const read = session.worker.send({ op }).then(route =>
          session.reading === read && eligible() ? route : 'other'
        ).finally(() => { if (session.reading === read) session.reading = undefined; });
        session.reading = read;
      }
      return session.reading;
    }
    if (!eligible() || session.picking) return false;
    session.picking = true;
    session.reading = undefined;
    try {
      const list = await session.worker.send({ op: 'outputs' });
      if (!eligible() || !list.names.length) return false;
      const index = await audio.pick(list);
      if (!eligible() || !Number.isInteger(index) || index < 0 || index > list.names.length) return false;
      return await session.worker.send({ op: 'select', index }) && eligible();
    } catch { return false; }
    finally { session.picking = false; }
  }

  async function call(op, id, value, detail) {
    if (op === 'permission' || op === 'mediaPermission') {
      const ticket = ++revision;
      grant = 0;
      cameraConsent = false;
      if (op === 'mediaPermission') {
        if (active || !host || !focused() || !allowed() || !host.cameraAllowed()) return false;
        const choice = await host.confirmCamera();
        if (!choice || ticket !== revision || !host.cameraAllowed()) return false;
        cameraConsent = choice;
      }
      // Activated in the isolated preload on an explicit dial or answer.
      accepted = undefined;
      if (active || !focused() || !allowed() || (audio && !await audio.ready())) return false;
      if (ticket !== revision || active || !focused() || !allowed()) return false;
      grant = performance.now() + 45_000;
      return grant !== 0;
    }
    if (op === 'home' && (!active || active.id !== id)) return '';
    if (typeof id !== 'string' || !callId.test(id)) throw unavailable();
    if (op === 'groupClose') {
      if (active && (!active.group || active.id !== id)) return false;
      close();
      return true;
    }
    if (active?.group) {
      const unavailableResult = op === 'route' ? 'other' : false;
      if (active.id !== id) return unavailableResult;
      if (!allowed()) {
        reset();
        return unavailableResult;
      }
      if (audio && (op === 'route' || op === 'choose')) return output(active, op);
      if (op !== 'group') return false;
      return active.group.call(value?.op, value?.value, value?.detail);
    }
    if (op === 'tone') return tones?.play(id, value, active, grant > performance.now()) ?? false;
    if (op === 'close') {
      if (!active && grant > performance.now()) tones?.close(id);
      if (!active || active.id === id) close();
      return;
    }
    if (op === 'open' || op === 'openMedia' || op === 'groupOpen') {
      const granted = grant > performance.now();
      grant = 0;
      if (op === 'groupOpen') {
        if (!groups || !granted || active || !focused() || !allowed() || cameraConsent) return false;
      } else if (!granted || active || typeof value !== 'boolean' || !allowed()) throw unavailable();
      const account = accepted?.id === id ? accepted : undefined;
      const session = { id, phase: 'opening', paired: account?.endpoint };
      accepted = undefined;
      // A native audio answer can acquire video later. Reserve the pipes
      // when spawning this caller, but wait for an authenticated offer pair
      // and a successful upgrade before using them. No owner in audio open.
      const dormant = op === 'open' && value && host && Number.isFinite(account?.sent) &&
        account.direction === 'outgoing' && !account.accepted.ringEvent && !account.accepted.peerMedia;
      session.worker = worker(binary, launch, () => {
        idle(session);
        try { session.media?.closeViewer(); } catch { /* Finish cleanup even if the viewer failed. */ }
        session.group?.dispose();
        active = undefined;
        if (!session.group) tones?.close(id, true);
        if (session.picking) audio.cancel();
        if (session.phase === 'live') onLive(false);
      }, op === 'openMedia' || dormant ? host?.broker : undefined);
      active = session;
      if (op === 'groupOpen') {
        session.group = require('./voice-group.cjs').groupSession(id, session.worker, () => {
          if (active === session && session.group.hasOutput()) connected(session);
        }, () => idle(session));
        await session.worker.send({ op });
        return active === session;
      }
      const open = { op: 'open', id, caller: value };
      const display = visible => session.power?.picture(visible);
      if (op === 'openMedia') {
        session.media = account && Number.isFinite(account.sent) && performance.now() - account.sent < 30_000 &&
          mediaSession(account, value, host, session.worker.visual, { cameraConsent, display });
        if (!session.media) {
          reset();
          throw unavailable();
        }
        open.media = host.owner();
      } else if (dormant) {
        // The answering device may still be in its native audio call.
        // Pin the offer exchange now, before the peer acquires visuals.
        session.dormant = mediaSession(account, value, host, session.worker.visual, { dormant: true, display });
      }
      const offer = await session.worker.send(open, 6500);
      if (active !== session) throw unavailable();
      session.local = offer;
      session.endpoint = JSON.parse(offer).id;
      if (account?.homes) session.homes = homeRoutes(account, value, session.worker.home);
      session.phase = 'offered';
      return offer;
    }
    const session = active;
    if (!session || session.id !== id) throw unavailable();
    if (!allowed()) {
      reset();
      throw unavailable();
    }
    if (op === 'home') return session.homes?.call(value, session.phase === 'live') ?? '';
    if ((op === 'probe' || op === 'confirm') && session.phase === 'offered') {
      const paired = value;
      const payload = detail;
      const valid = typeof paired === 'string' && endpointId.test(paired) &&
        paired === session.paired && bounded(payload) && performance.now() < session.expires;
      if (op === 'probe' && (!valid || session.probed || payload !== session.home)) return false;
      if (op === 'confirm' && (!valid || !session.proof || payload !== session.report)) return '';
      session.phase = 'discovering';
      session.probed = true;
      session.home = session.report = undefined;
      const result = await session.worker.send(op === 'probe' ? { op, paired, home: payload }
        : { op, paired, report: payload });
      if (active !== session) throw unavailable();
      session.proof = op === 'probe' && result;
      session.observed = op === 'confirm' && !!result;
      if (session.observed) session.local = result;
      session.phase = 'offered';
      return result;
    }
    const muted = detail;
    if ((op === 'connect' || (op === 'connectObserved' && session.observed)) &&
      session.phase === 'offered' && bounded(value) && typeof muted === 'boolean') {
      if (session.media && !session.media.accepts(value)) throw unavailable();
      if (!session.dormant?.accepts(value)) session.dormant = undefined;
      session.phase = 'connecting';
      await session.worker.send({ op, offer: value, muted }, 15_000);
      if (active !== session) throw unavailable();
      session.media?.connected();
      connected(session);
      return true;
    }
    if (session.phase === 'live') {
      if (op === 'detachVisual')
        return value === '' && ((session.media ?? session.dormant)?.detach() ?? false);
      if (op === 'adoptVisual') {
        if (value !== '' || !session.dormant || !await session.dormant.upgrade() || active !== session)
          return false;
        session.media = session.dormant;
        session.dormant = undefined;
        return true;
      }
      if (audio && (op === 'route' || op === 'choose')) return output(session, op);
      if (session.media && ['visualStatus', 'cameraIntent', 'screenIntent', 'scene', 'viewer', 'camera', 'screen'].includes(op))
        return session.media.call(op, value, detail);
      if (op === 'alive') return session.worker.send({ op });
      if (op === 'mute' && typeof value === 'boolean') return session.worker.send({ op, muted: value });
    }
    throw unavailable();
  }
  // Closing to the Windows tray must still revoke capture permission and
  // any open device. An unanswered offer owns neither.
  function tray() {
    if (active) reset();
    else {
      close();
      tones?.tray();
    }
  }
  return { call, reset, accountReply, tray, background: () => tones?.background(), hide: () => active?.media?.hide() };
}

module.exports = { probe, visualProbe, cameraProbe, confirmCamera, createVoice, audioControls };
