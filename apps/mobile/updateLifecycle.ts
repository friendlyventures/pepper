type Actions = {
  check: () => Promise<boolean>;
  download: () => Promise<boolean>;
  pending: () => boolean;
  safe: () => boolean;
  keyboardVisible: () => boolean;
  hasPendingSend: () => boolean;
  confirmRestart: () => Promise<boolean>;
  nextFrame: () => Promise<void>;
  reload: () => Promise<void>;
  render: (state: UpdateState) => void;
};

export type UpdateState = 'hidden' | 'available' | 'updating' | 'ready';

// One foreground timer per feed. Only failed requests respond to network
// changes. Brief inactive states must not reset the discovery deadline.
const refreshInterval = 2 * 60_000;
export function createUpdateRetry() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let delay = 0;
  let due = 0;
  let work: (() => void) | undefined;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    cancel();
    if (active && work) timer = setTimeout(() => {
      const run = work;
      timer = undefined;
      work = undefined;
      run?.();
    }, Math.max(0, due - Date.now()));
  }

  return {
    setActive(value: boolean) {
      if (value === active) return;
      active = value;
      schedule();
    },
    failed(retry: () => void) {
      work = retry;
      delay = Math.min(15 * 60_000, delay ? delay * 4 : 5_000);
      due = Date.now() + delay;
      schedule();
    },
    succeeded(refresh?: () => void) {
      work = refresh;
      delay = 0;
      due = Date.now() + refreshInterval;
      schedule();
    },
    reconnect() {
      if (delay && timer !== undefined) {
        due = Math.min(due, Date.now() + 1_000);
        schedule();
      }
    },
  };
}

// Native handoffs can arrive before AppState, while React is still rendering
// the previous screen. Never restart underneath the incoming navigation.
let handoffs = 0;
export function deferAutomaticUpdate() {
  handoffs++;
}

export function createUpdateLifecycle(actions: Actions) {
  let active = false;
  let blocked: 'all' | 'confirm' | 'automatic' | undefined;
  let session = 0;
  let checked = -1;
  let onLeave = handoffs;
  let checking = false;
  let waitingToStage = false;
  let download: Promise<boolean> | undefined;
  let state: UpdateState = 'hidden';
  const retry = createUpdateRetry();

  function show(next: UpdateState) {
    if (state === next) return;
    state = next;
    actions.render(next);
  }

  // A tap during automatic staging joins the same native transfer.
  function stage() {
    return download ??= actions.download().finally(() => { download = undefined; });
  }

  async function change(next: string) {
    retry.setActive(next === 'active');
    if (next !== 'active') {
      active = false;
      if (next === 'background' && checked === session) {
        session++;
        onLeave = handoffs;
      }
      return;
    }
    active = true;
    if (checked === session) {
      if (waitingToStage) await discover();
      return;
    }
    checked = session;
    if (state === 'updating') return;
    if (state === 'ready' || actions.pending()) {
      show('ready');
      if (!session || onLeave !== handoffs || !canAutoRestart()) return;
      // Give native URL, share and notification events this turn to arrive.
      // A later download or the end of a draft must never trigger a reload.
      const resumed = session;
      await actions.nextFrame();
      if (active && session === resumed && onLeave === handoffs && state === 'ready') {
        await install();
      }
      return;
    }

    await discover();
  }

  // A timer or path change may stage an update, never activate one.
  async function discover() {
    if (!active || checking || download || state === 'ready' || state === 'updating') return;
    checking = true;
    try {
      if (state === 'hidden' && !await actions.check()) return retry.succeeded(discover);
      show('available');
      waitingToStage = !active;
      if (waitingToStage) return;
      const ready = await stage();
      const staged = ready || actions.pending();
      retry.succeeded(staged ? undefined : discover);
      if (state === 'available') show(staged ? 'ready' : 'hidden');
    } catch {
      retry.failed(discover);
    } finally {
      checking = false;
    }
  }

  // Only a user tap supplies the originating screen's focus check.
  async function install(focused?: () => boolean) {
    if (!active || state === 'hidden' || state === 'updating') return;
    const started = session;
    const origin = handoffs;
    const current = () => active && session === started && handoffs === origin &&
      (focused ? blocked !== 'all' && actions.safe() && focused() : canAutoRestart());
    if (!current()) return 'busy';
    let ready = state === 'ready' || actions.pending();
    show('updating');
    try {
      if (!ready) ready = await stage() || actions.pending();
      retry.succeeded(ready ? undefined : discover);
      if (!ready) return show('hidden');
      if (!current()) return show('ready');
      // Ask only once the bundle is ready. Consent expires with this attempt
      // and cannot authorize another screen, native handoff or node update.
      if (focused && (blocked === 'confirm' || actions.hasPendingSend())) {
        if (!await actions.confirmRestart() || !current()) return show('ready');
      }
      await actions.reload();
    } catch {
      if (!ready && !checking) retry.failed(discover);
      show(ready ? 'ready' : 'available');
      if (active && session === started) return 'failed';
    }
  }

  // Keep staging available during a node update. A failed node handoff
  // requires another explicit tap before the staged app can take over.
  function block(value: typeof blocked) {
    blocked = value;
  }

  function canAutoRestart() {
    return !blocked && actions.safe() && !actions.keyboardVisible() && !actions.hasPendingSend();
  }

  return { change, install, block, reconnect: retry.reconnect };
}
