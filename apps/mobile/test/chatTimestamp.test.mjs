import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';

let use24;
export const Platform = { OS: 'ios' };
export const requireOptionalNativeModule = () => ({ uses24HourClock: () => use24 });
const listeners = new Set();
const appState = state => listeners.forEach(change => change(state));
export const AppState = {
  addEventListener(_, change) {
    listeners.add(change);
    return { remove() { listeners.delete(change); } };
  },
};
export function useSyncExternalStore(subscribe, read) {
  let format = read();
  const close = subscribe(() => { format = read(); });
  return { label: ms => format(ms), close };
}
registerHooks({
  resolve(name, context, next) {
    if (['expo', 'react', 'react-native'].includes(name)) return { url: import.meta.url, shortCircuit: true };
    return next(['./bots', './groups', './localClock'].includes(name) ? name + '.ts' : name, context);
  },
});
let useChatTimestamp;
let readReceiptTime;
before(async () => {
  ({ useChatTimestamp } = await import('../useChatTimestamp.ts'));
  ({ readReceiptTime } = await import('../receipt.ts'));
});
const label = (ms, options) => new Intl.DateTimeFormat(undefined, options).format(ms);

test('read receipts and chats follow the device clock on resume, including midnight', t => {
  const afternoon = +new Date(2026, 11, 21, 13, 5);
  const midnight = +new Date(2026, 11, 21, 0, 5);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: afternoon });
  const list = useChatTimestamp();
  t.after(() => { list.close(); use24 = undefined; appState('active'); });
  for (const preference of [false, true, undefined]) {
    use24 = preference;
    appState('active');
    for (const readAt of [midnight, afternoon]) {
      const expected = label(readAt, { hour: preference ? '2-digit' : 'numeric', minute: '2-digit',
        hourCycle: preference === undefined ? undefined : preference ? 'h23' : 'h12' });
      assert.equal(readReceiptTime({ status: 'read', readAt }), expected);
      assert.equal(list.label(readAt), expected);
    }
  }
});

test('no read time for older receipts, invalid dates or pending delivery', () => {
  for (const readAt of [undefined, null, 0, -1, NaN, Infinity, 1e16, '123']) {
    assert.equal(readReceiptTime({ status: 'read', readAt }), '');
  }
  assert.equal(readReceiptTime({ status: 'delivered', readAt: Date.now() }), '');
});

test('local midnight rolls times to weekdays and the seventh day to a date, even on a short day', t => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (previous) process.env.TZ = previous; else delete process.env.TZ; });
  const today = +new Date(2026, 2, 8);
  const sixDaysAgo = +new Date(2026, 2, 2, 23, 59);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: today });
  const list = useChatTimestamp();
  t.after(list.close);
  assert.equal(list.label(today), label(today, { hour: 'numeric', minute: '2-digit' }));
  assert.equal(list.label(sixDaysAgo), label(sixDaysAgo, { weekday: 'short' }));
  t.mock.timers.tick(23 * 3600_000);
  assert.equal(list.label(today), label(today, { weekday: 'short' }));
  assert.equal(list.label(sixDaysAgo), label(sixDaysAgo, { month: 'short', day: 'numeric' }));
});

test('resuming after New Year updates old dates without losing weekdays across the year boundary', t => {
  const message = +new Date(2026, 11, 31, 21);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: message });
  const list = useChatTimestamp();
  t.after(list.close);
  t.mock.timers.setTime(+new Date(2027, 0, 6, 18));
  appState('active');
  assert.equal(list.label(message), label(message, { weekday: 'short' }));
  const older = +new Date(2026, 11, 30, 23);
  assert.equal(list.label(older), label(older, { month: 'numeric', day: 'numeric', year: 'numeric' }));
});
