import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const resolver = registerHooks({
  resolve(name, context, next) {
    return next(name === './inlineGif' || name === './model' ? name + '.ts' : name, context);
  },
});
const { createTypingSender } = await import('../useComposerTyping.ts');
resolver.deregister();

test('typing survives pauses, renews on input only and stops four seconds after the last change', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const events = [];
  const { change } = createTypingSender(active => events.push([Date.now(), active]));
  change('a');
  t.mock.timers.tick(1999);
  change('ab');
  t.mock.timers.tick(1);
  change('abc');
  t.mock.timers.tick(3000);
  assert.deepEqual(events, [[0, true], [2000, true]]);
  change('abcd');
  t.mock.timers.tick(1999);
  change('abcde');
  t.mock.timers.tick(3999);
  assert.deepEqual(events, [[0, true], [2000, true], [5000, true]]);
  t.mock.timers.tick(1);
  assert.deepEqual(events.at(-1), [10999, false]);
});

test('clear, GIF search and leaving a chat cancel immediately without stopping the next burst', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const events = [];
  const { change, stop } = createTypingSender(active => events.push(active));
  change('  ');
  change('@gif test');
  assert.deepEqual(events, []);
  change('hello');
  change('');
  change('new');
  change('@GIF cats');
  change('again');
  stop();
  stop();
  t.mock.timers.tick(1000);
  change('more');
  t.mock.timers.tick(3000);
  assert.deepEqual(events, [true, false, true, false, true, false, true]);
  stop();
  t.mock.timers.tick(5000);
  assert.deepEqual(events, [true, false, true, false, true, false, true, false]);
});
