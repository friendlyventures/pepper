'use strict';

const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const source = value => ['camera', 'screen', 'off'].includes(value) ? value : 'off';
const unavailable = { ready: false, generation: 0, local: 'off', remote: 'off' };

// The renderer may position a picture in its own content area. It never
// identifies a window, supplies an OS handle, or receives the picture.
function bounds(rect, { width, height, scale, zoomFactor }, limit = 5) {
  if (!rect || ![width, height, scale, zoomFactor, rect.x, rect.y, rect.width, rect.height,
    rect.zoom, rect.panX, rect.panY].every(Number.isFinite)) return null;
  const { zoom, panX, panY } = rect;
  const factor = scale * zoomFactor;
  const x = Math.round(rect.x * factor);
  const y = Math.round(rect.y * factor);
  const w = Math.round(rect.width * factor);
  const h = Math.round(rect.height * factor);
  if (factor <= 0 || Math.min(x, y) < 0 || Math.min(w, h) < 1 ||
    x + w > Math.ceil(width * scale) || y + h > Math.ceil(height * scale) ||
    zoom < 1 || zoom > limit || Math.abs(panX) > rect.width * zoom || Math.abs(panY) > rect.height * zoom)
    return null;
  const result = { x, y, width: w, height: h, zoom, panX: panX * factor, panY: panY * factor };
  if (rect.preview !== undefined) {
    const p = rect.preview;
    if (!p || ![p.x, p.y, p.width, p.height].every(Number.isFinite) ||
      Math.min(p.x, p.y) < 0 || Math.min(p.width, p.height) <= 0 ||
      p.x + p.width > rect.width || p.y + p.height > rect.height) return null;
    // Preview coordinates are scene-relative, independent of remote zoom/pan.
    // Round the edges so a snapped tile never spills outside at fractional DPI.
    const left = Math.round(p.x * factor), top = Math.round(p.y * factor);
    const right = Math.round((p.x + p.width) * factor), bottom = Math.round((p.y + p.height) * factor);
    if (right <= left || bottom <= top) return null;
    result.preview = { x: left, y: top, width: right - left, height: bottom - top };
  }
  return result;
}

function mediaSession(account, caller, host, send, { cameraConsent = false, dormant = false, display = () => {} }) {
  const { endpoint, peer, direction, accepted } = account;
  if (!host || !id(endpoint) || !id(peer) || endpoint === peer || !accepted ||
    direction !== (caller ? 'outgoing' : 'incoming') || accepted.ringEvent ||
    !['voice', 'video'].includes(accepted.mode)) return;
  if (dormant && (!caller || accepted.peerMedia)) return;
  let camera = accepted.peerMedia?.video === true;
  let share = accepted.peerMedia?.screenReceive === true;
  let receive = accepted.peerMedia?.screenSend === true;
  if (!dormant && !camera && !share && !receive) return;
  let upgrading = false;
  let detaching;

  let generation = 0;
  let connected = 0;
  let retired = false;
  let permit;
  let revision = 0;
  let pending;
  let live = accepted;
  let sentAt = account.sent;
  let automatic = cameraConsent && camera && live.camera === true;
  let latest = unavailable;
  let published = false;
  let remoteOffer;
  let viewer;
  const hasRemote = () => latest.remote === 'camera' ? camera : latest.remote === 'screen' && receive;
  let placed = false;
  let layout;
  // A local camera or shared screen stays active when the call collapses.
  // Receiving alone needs a visible surface in the main or detached window.
  function refreshDisplay() {
    display(fresh() && (latest.local !== 'off' || (placed && hasRemote())));
  }
  async function scene(command) {
    layout = command;
    if (!command.rect) {
      placed = false;
      refreshDisplay();
    }
    const result = await request(command);
    if (layout === command && command.rect) {
      placed = result?.ok === true;
      refreshDisplay();
    }
    return result;
  }
  function closeViewer() {
    viewer?.close(false);
  }
  function place(target, value) {
    if (!viewer) return;
    // The account renderer cannot send a HWND, construct a target or read a
    // frame. The second window may position *only* the remote picture.
    const rect = target && fresh() && hasRemote() && !value?.preview ? bounds(value, host.size(target), 16) : null;
    void scene(rect ? { op: 'scene', rect, viewer: host.destination(target) } : { op: 'scene', rect: null });
  }
  const fresh = () => !retired && host.visible() && performance.now() - sentAt < 45_000;
  const request = async command => {
    // The Windows helper owns the decoder. Supply its grants from the
    // authenticated page, independently of renderer layout and quality.
    const scoped = command.op === 'status' && !host.broker
      ? { ...command, camera, screen: receive } : command;
    try { return JSON.parse(await send(scoped)); } catch { return null; }
  };
  function withdraw(track) {
    if (send.withdraw) send.withdraw(track);
    else void request({ op: 'withdraw', track });
  }
  function running(kind) {
    return latest.local === kind || (kind === 'camera' && latest.localCamera === true);
  }
  function changeLocal(kind, enabled) {
    if (!latest.dual) {
      latest = { ...latest, local: enabled ? kind : 'off' };
      return;
    }
    const localCamera = kind === 'camera' ? enabled : !!kind && running('camera');
    const screen = kind === 'screen' ? enabled : !!kind && running('screen');
    latest = { ...latest, localCamera, local: screen ? 'screen' : localCamera ? 'camera' : 'off' };
  }
  function stop(from) {
    // Retain one explicit request for the opposite source across its
    // matching stop. A cancellation, hide or generation change clears it.
    const track = latest.dual ? from : undefined;
    const handoff = !track && from && latest.local === from && !pending &&
      permit?.kind !== from && permit?.generation === generation && !permit.stopped ? permit : undefined;
    revision++;
    if (!track || pending?.kind === track) pending = undefined;
    if (!track || permit?.kind === track) permit = handoff;
    changeLocal(track, false);
    if (track !== 'screen') automatic = false;
    const stopped = request({ op: 'source', source: 'off', generation, track });
    if (handoff) handoff.stopped = stopped;
    refreshDisplay();
    return stopped.then(result => result?.ok === true);
  }
  function hide() {
    closeViewer();
    send.withdraw?.();
    void stop();
    return scene({ op: 'scene', rect: null });
  }
  // Serialize withdrawal behind a pending upgrade on the visual control
  // pipe. An owner page and the controller can revoke the same grant.
  function retire() {
    if (retired) return detaching;
    retired = true;
    if (!dormant) void hide();
    if (upgrading) detaching = request({ op: 'detach' }).then(result => result?.ok === true);
    return detaching;
  }
  function reply(command, body, sent, local) {
    if (retired || !Object.hasOwn(body, 'active') || !Number.isFinite(sent) || sent < sentAt) return;
    const next = body.active;
    if (next?.state !== 'connected' || next.id !== account.id || next.peer !== peer ||
      next.direction !== direction || next.mode !== accepted.mode || next.ringEvent) {
      retire();
      return;
    }
    sentAt = sent;
    live = next;
    if (command.action === 'signal' && command.id === account.id && command.generation === 1 &&
      command.data === local && local) published = true;
    if (live.signal?.generation === 1) remoteOffer = live.signal.data;
    if (dormant && !upgrading) {
      camera = live.peerMedia?.video === true;
      share = live.peerMedia?.screenReceive === true;
      receive = live.peerMedia?.screenSend === true;
      return;
    }
    const hadCamera = camera, hadReceive = receive;
    camera &&= live.peerMedia?.video === true;
    share &&= live.peerMedia?.screenReceive === true;
    receive &&= live.peerMedia?.screenSend === true;
    if (upgrading && !(camera || share || receive)) {
      retire();
      return;
    }
    if (!hasRemote() && latest.remote !== 'off') closeViewer();
    if (hadCamera && !camera) withdraw('camera');
    if (hadReceive && !receive) withdraw('screen');
    automatic &&= live.camera === true;
    if (!hasRemote() && latest.local === 'off') display(false);
    if (permit?.kind === 'screen') {
      const request = command.action === 'screen' && command.id === account.id;
      if (request && command.enabled === true && sent >= permit.start) permit.requested = true;
      if (!share || live.peerScreen || (request && command.enabled === false) ||
          (permit.requested && !live.screenPending && !live.screen)) permit = undefined;
    } else if (!camera) permit = undefined;
    if ((pending?.kind === 'screen' || running('screen')) && (!share || !live.screen || live.peerScreen))
      void stop(latest.dual ? 'screen' : undefined);
    if ((pending?.kind === 'camera' || running('camera')) && !camera)
      void stop(latest.dual ? 'camera' : undefined);
  }

  async function status(quality) {
    if (!fresh()) { display(false); closeViewer(); send.status?.(null); return unavailable; }
    const ticket = revision;
    const s = await request(process.platform === 'win32' && ['auto', 'save', 'hd'].includes(quality)
      ? { op: 'status', quality } : { op: 'status' });
    if (!fresh()) { display(false); closeViewer(); send.status?.(null); return unavailable; }
    if (ticket !== revision) return latest;
    const n = s?.ready === true && Number.isSafeInteger(s.generation) && s.generation > 0 ? s.generation : 0;
    if (generation && (n !== generation || (latest.dual && !s?.dual))) {
      closeViewer();
      void stop();
    }
    generation = n;
    if (!n) {
      display(false);
      send.status?.(null);
      return latest = unavailable;
    }
    const remoteCamera = camera && (s.remote === 'camera' ||
      (s.dual === true && s.remote === 'screen' && s.remoteCamera === true));
    const remote = receive && s.remote === 'screen' ? 'screen' : remoteCamera ? 'camera' : 'off';
    const result = { generation, ready: true, local: source(s.local), remote };
    if (s.dual === true) {
      result.dual = true;
      result.localCamera = result.local === 'camera' || (result.local === 'screen' && s.localCamera === true);
      result.remoteCamera = remoteCamera;
    }
    const { remoteWidth: w, remoteHeight: h } = s;
    if (remote !== 'off' && remote === s.remote && Number.isInteger(w) && Number.isInteger(h) && Math.min(w, h) > 0 &&
      Math.min(w, h) <= 1080 && Math.max(w, h) <= 1920) {
      result.remoteWidth = w;
      result.remoteHeight = h;
    }
    send.status?.(s, result, fresh);
    latest = result;
    refreshDisplay();
    viewer?.update(result);
    return result;
  }

  async function start(kind, gesture) {
    if (!fresh() || !host.focused() || !generation || pending || running(kind) ||
      (!latest.dual && latest.local !== 'off')) return false;
    const reserved = permit?.kind === kind ? permit : undefined;
    permit = undefined;
    const initial = kind === 'camera' && automatic && generation === 1 && performance.now() - connected < 5000;
    automatic = false;
    const permitted = () => kind === 'screen'
      ? share && live.screen === true && !live.peerScreen : camera && host.cameraAllowed();
    if (!permitted()) return false;
    if (kind === 'screen') {
      if (!reserved?.requested || reserved.generation !== generation || performance.now() - reserved.start >= 10_000)
        return false;
    } else if (!initial && !reserved?.stopped && gesture !== true) return false;
    // Only one OS prompt at a time. A scoped stop on the other track may
    // invalidate a status poll without cancelling this prompt.
    revision++;
    const ticket = pending = { kind };
    try {
      let expected;
      if (reserved?.stopped) {
        const result = await reserved.stopped;
        if (!result?.ok || !Number.isSafeInteger(result.epoch) || result.epoch <= 0 ||
          reserved.generation !== generation || performance.now() - reserved.start >= 10_000) return false;
        expected = result.epoch;
      }
      if (ticket !== pending) return false;
      let device;
      if (kind === 'camera') {
        const choice = initial ? cameraConsent : await host.confirmCamera();
        if (!choice) return false;
        device = choice.device;
      }
      if (ticket !== pending || !fresh() || !host.focused() || !permitted()) return false;
      const result = await request({ op: 'source', generation, source: kind, expected, device });
      if (ticket !== pending) return false;
      if (!fresh() || !permitted() || result?.ok !== true) {
        await stop(kind);
        return false;
      }
      revision++;
      changeLocal(kind, true);
      return true;
    } finally {
      if (ticket === pending) pending = undefined;
    }
  }
  return {
    reply, hide, closeViewer,
    detach() { return upgrading && retire(); },
    async upgrade() {
      if (!dormant || upgrading || !fresh() || !(camera || share || receive)) return false;
      upgrading = true;
      const result = await request({ op: 'upgrade', media: host.owner() });
      // The peer may have published capabilities before audio arrived.
      // Allow the same authenticated session to retry a native refusal.
      if (retired) return false;
      if (result?.ok === false) {
        upgrading = false;
        return false;
      }
      // A timed-out reply can still have started a native presenter.
      if (result?.ok !== true || performance.now() - sentAt >= 45_000 || !(camera || share || receive)) {
        retire();
        return false;
      }
      dormant = false;
      return true;
    },
    accepts: offer => !retired && published && remoteOffer === offer && performance.now() - sentAt < 30_000,
    connected() { connected = performance.now(); },
    async call(op, value, gesture) {
      if (op === 'visualStatus') return status(value);
      if (op === 'viewer') {
        if (value === null) { closeViewer(); return true; }
        if (!host.viewer || !value || viewer || !fresh() || !host.focused() || !hasRemote()) return false;
        const window = host.viewer(account.id, value, latest, (target, rect) => {
          if (viewer === window) place(target, rect);
        }, () => {
          if (viewer !== window) return;
          viewer = undefined;
          void scene({ op: 'scene', rect: null });
        });
        if (!window) return false;
        viewer = window;
        return window.opened;
      }
      if (op === 'scene') {
        if (viewer) return !value;
        const picture = latest.remote !== 'off' || running('camera');
        const rect = fresh() && picture && value ? bounds(value, host.size()) : null;
        const result = await scene({ op: 'scene', rect });
        return result?.ok === true && (!value || !!rect);
      }
      if (op === 'screenIntent' || op === 'cameraIntent') {
        if (!fresh() || !host.focused() || pending || !generation) return false;
        const kind = op === 'cameraIntent' ? 'camera' : 'screen';
        if (kind === 'camera' ? !camera || !host.cameraAllowed() || latest.local !== 'screen' || latest.dual
          : !share || live.peerScreen || latest.local === 'screen') return false;
        permit = { kind, generation, start: performance.now(), requested: false };
        return true;
      }
      if (op !== 'camera' && op !== 'screen') return false;
      return value === false ? stop(op) : value === true && start(op, gesture);
    },
  };
}

// A capable binary is not proof that the restricted worker can render from
// this install. Check once on the first authenticated sync. A late result
// cannot activate a different session, and no credentials enter the probe.
function readiness(check, publish, camera) {
  let current;
  let newest = 0;
  function reset() {
    newest = performance.now();
    if (current?.ready) publish(false);
    current = undefined;
  }
  function sync(key, sent, response) {
    if (!key || !Number.isFinite(sent) || sent < newest) return;
    newest = sent;
    const { status, body } = JSON.parse(response);
    if (status === 401 || status === 403) {
      if (current?.key === key) reset();
      return;
    }
    if (status !== 200 || body?.version !== 1) return;
    if (current?.key === key) {
      if (body.active || current.checking || sent < current.retryAt) return;
      // A newly connected camera should not require restarting Pepper.
      // Never restart the sandbox proof just to update the camera.
      if (current.ready) {
        if (!camera) return;
        const previous = current;
        previous.checking = true;
        previous.retryAt = sent + 15000;
        void camera().catch(() => false).then(present => {
          previous.checking = false;
          if (current !== previous || previous.camera === present) return;
          previous.camera = present;
          publish(true, present === true);
        });
        return;
      }
    }
    if (current?.ready) publish(false);
    const attempt = { key, ready: false, checking: true, retryAt: sent + 60000 };
    current = attempt;
    void check().then(async ok => {
      if (current !== attempt || !ok) { attempt.checking = false; return; }
      // A computer without a camera can still send and receive screens.
      if (camera) attempt.camera = await camera().catch(() => false);
      if (current !== attempt) return;
      attempt.ready = true;
      attempt.checking = false;
      attempt.retryAt = sent + 15000;
      publish(true, attempt.camera === true);
    }, () => { attempt.checking = false; });
  }
  return { reset, sync, ready: () => current?.ready === true, camera: () => current?.camera === true };
}

module.exports = { mediaSession, readiness };
