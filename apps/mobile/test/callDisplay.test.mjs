import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const held = new Set(['other']);
export const requireOptionalNativeModule = name => name === 'ExpoKeepAwake' ? {
  activate: async tag => held.add(tag),
  deactivate: async tag => held.delete(tag),
} : null;
let listener, cleanup, previous;
export const AppState = {
  currentState: 'active',
  addEventListener(_, change) {
    listener = change;
    return { remove() { listener = undefined; } };
  },
};
export function useEffect(start, dependencies) {
  if (previous && dependencies.every((value, i) => value === previous[i])) return;
  previous = dependencies;
  cleanup?.();
  cleanup = start();
}
registerHooks({
  resolve(name, context, next) {
    if (['expo', 'react', 'react-native'].includes(name)) return { url: import.meta.url, shortCircuit: true };
    return next(name, context);
  },
});

test('display follows live call media and foreground without releasing another screen’s tag', async () => {
  const { useCallDisplay } = await import('../useCallDisplay.ts');
  const voice = { phase: 'active', kind: 'voice', minimized: false };
  const local = { ...voice, visual: { ready: true, local: 'camera', remote: 'off' } };
  const remote = { ...voice, visual: { ready: true, local: 'off', remote: 'screen' } };
  const check = expected => {
    assert.ok(held.has('other'));
    assert.equal(held.size, expected ? 2 : 1);
  };
  useCallDisplay(voice);
  useCallDisplay({ ...local, phase: 'ringing' });
  useCallDisplay({ ...voice, visual: { ready: true, local: 'off', remote: 'off', pendingSource: 'camera' } });
  check(false);
  useCallDisplay(local);
  check(true);
  listener('inactive');
  check(false);
  listener('background');
  listener('active');
  check(true);
  useCallDisplay({ ...remote, minimized: true });
  check(false);
  useCallDisplay({ ...remote, minimized: true, pictureActive: true });
  check(true);
  listener('background');
  check(false);
  listener('active');
  check(true);
  useCallDisplay({ ...remote, minimized: true });
  check(false);
  useCallDisplay(remote);
  check(true);
  useCallDisplay({ ...remote, phase: 'failed' });
  check(false);
  useCallDisplay({ ...voice, minimized: true, visual: { ready: true, local: 'screen', remote: 'off' } });
  check(true);
  cleanup();
  check(false);
  assert.equal(listener, undefined);
});
