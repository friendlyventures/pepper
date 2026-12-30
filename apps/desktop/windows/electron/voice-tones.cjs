'use strict';

// Only fixed cue names go to the output-only helper. It owns the WAVs and
// checks system quiet modes. Never give it a call ID, device or account data.
const loop = new Set(['incoming', 'ringback', 'connecting', 'reconnecting']);
const finish = new Set(['busy', 'disconnected']);

function callTones(binary, launch, audible, incoming) {
  let current;
  let ringing;
  let direct = false;
  let dialing;
  let recent;
  let finished;

  // Live effects follow the selected WASAPI endpoint. Repeated events for
  // one phase share a single acknowledgement and cannot restart the mix.
  function progress(session, cue) {
    if (session.progress?.cue === cue) return session.progress.ready;
    if (cue === 'connected' && session.chimed) return false;
    if (cue === 'connected') session.chimed = true;
    const ready = session.worker.send({ op: 'tone', cue }).catch(() => false);
    const request = session.progress = { cue, ready };
    void ready.then(ok => {
      if (!ok && session.progress === request) session.progress = undefined;
    });
    return ready;
  }

  function stop(id) {
    if (!current || (id && id !== current.id)) return;
    const player = current;
    current = undefined;
    clearTimeout(player.timer);
    player.done(false);
    player.proc?.stdin.destroy();
    player.proc?.kill();
    player.alert?.dismiss?.();
  }

  // The invite can fail before the transport worker exists. Only the
  // attempt which used the permission grant gets a final sound on close.
  function close(id, worker = false) {
    if (!worker && dialing !== id) return;
    dialing = undefined;
    if (current?.id === id && !finish.has(current.cue)) stop(id);
    if (ringing?.id === id) ringing = undefined;
    if (finished !== id) recent = { id, until: performance.now() + 3000 };
  }

  function snapshot(body, group = false) {
    if (!Object.hasOwn(body, 'active')) return;
    const active = body.active;
    // The account sends independent direct and group pages. A direct call
    // (including a system-owned ring) takes priority over a group invitation.
    if (group && direct) return;
    if (!group) {
      direct = !!active;
      if (!active && ringing?.group) return;
    }
    const eligible = group ? active?.state === 'invited' : active?.state === 'ringing';
    ringing = eligible && !active.ringEvent && Number.isSafeInteger(active.expiresAt)
      ? { id: active.id, incoming: group || active.direction === 'incoming', until: active.expiresAt, group, video: !group && active.mode === 'video' }
      : undefined;
    if (current && (current.cue === 'incoming' || current.cue === 'ringback') &&
        (ringing?.id !== current.id || ringing.incoming !== (current.cue === 'incoming'))) stop();
  }

  function play(id, cue, session, granted, remaining = 30000) {
    if (cue === 'stop') {
      stop(id);
      if (session?.id === id && session.phase === 'live')
        return progress(session, cue);
      return true;
    }
    if (finished === id || (session && session.id !== id)) return false;
    let ms = loop.has(cue) ? 30000 : 2000;
    if (cue === 'incoming' || cue === 'ringback') {
      if (session || ringing?.id !== id || (cue === 'incoming') !== ringing.incoming) return false;
      ms = Math.min(ms, remaining, ringing.until - Date.now());
      if (ms <= 0) return false;
    } else if (cue === 'connecting') {
      if (session?.phase === 'live' || (!session && !granted)) return false;
      dialing = id;
    } else if (cue === 'connected' || cue === 'reconnecting') {
      if (session?.phase !== 'live') return false;
      stop(id);
      return audible() && progress(session, cue);
    } else if (finish.has(cue)) {
      if (current && current.id !== id && !finish.has(current.cue)) return false;
      if (!session && !(granted && dialing === id) &&
          (recent?.id !== id || performance.now() >= recent.until)) return false;
      finished = id;
      dialing = recent = undefined;
    } else return false;
    const sound = audible();
    if (!sound && (cue !== 'incoming' || !incoming)) {
      stop(id);
      return false;
    }
    if (current?.id === id && current.cue === cue) return current.ready;
    stop();
    const { promise, resolve } = Promise.withResolvers();
    const player = { id, cue, done: resolve, ready: promise, until: performance.now() + ms };
    if (cue === 'incoming' && incoming) {
      // Use the authenticated invitation, never a renderer-provided title,
      // call type, expiry or OS notification ID.
      player.alert = incoming(ringing, sound, () => { if (current === player) stop(); });
      if (!player.alert) return false;
    }
    current = player;
    player.timer = setTimeout(() => { if (current === player) stop(); }, ms);
    if (player.alert?.system) {
      resolve(true);
      return promise;
    }
    if (!sound) {
      stop();
      return false;
    }
    const proc = launch(binary, ['--voice-tone', cue], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    player.proc = proc;
    const ended = () => {
      if (current === player) current = undefined;
      clearTimeout(player.timer);
      resolve(false);
    };
    proc.once('exit', ended);
    proc.on('error', ended);
    proc.stdin.on('error', ended);
    proc.stdout.on('error', ended);
    proc.stdout.once('data', () => resolve(current === player));
    return promise;
  }

  function background() {
    if (current?.cue !== 'incoming' || !current.alert || current.alert.system) return;
    // Transfer a foreground ring to the tray once, without extending it.
    const { id, until } = current;
    stop();
    play(id, 'incoming', undefined, false, until - performance.now());
  }

  function reset() {
    stop();
    direct = false;
    dialing = recent = finished = ringing = undefined;
  }
  function tray() {
    if (ringing?.incoming) background();
    else reset();
  }

  return { play, snapshot, close, reset, background, tray };
}

module.exports = { callTones };
