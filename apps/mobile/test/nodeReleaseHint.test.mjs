import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

export const AppState = { currentState: 'background' };
const ref = { current: null };
export const useRef = () => ref;
export const useEffectEvent = fn => fn;
export const useEffect = fn => fn();

test('only a newer foreground release wakes an eligible launcher, with bounded retries', async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (['react', 'react-native'].includes(name)) return { url: import.meta.url, shortCircuit: true };
      return next(name === './releases' ? './releases.ts' : name, context);
    },
  });
  const { useNodeReleaseHint } = await import('../useNodeReleaseHint.ts');
  hooks.deregister();
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let count = 0;
  const controls = { current: '0.73.0', canCheckForRelease: true, checkInBackground() { count++; } };
  const wake = (changes, latest = '0.74.0') =>
    useNodeReleaseHint({ ...controls, ...changes }, { current: controls.current, latest });
  wake();
  AppState.currentState = 'active';
  wake({ canCheckForRelease: false });
  wake({ current: '0.75.0' });
  wake({ available: '0.74.0' });
  wake({ available: '0.75.0' });
  assert.equal(count, 0);
  wake();
  t.mock.timers.tick(120000);
  wake();
  assert.equal(count, 1);
  t.mock.timers.tick(480000);
  wake();
  assert.equal(count, 2);
  wake({}, '0.75.0');
  assert.equal(count, 3);
});
