const assert = require('node:assert/strict');
const test = require('node:test');
const { shortTimeClock } = require('../electron/runtime.cjs');

test('Windows clock follows the custom short time format, ignoring literals', () => {
  const clock = pattern => shortTimeClock(`\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    sShortTime    REG_SZ    ${pattern}\r\n`);
  assert.equal(clock('HH:mm'), true);
  assert.equal(clock("tt 'H' h:mm"), false);
  assert.equal(clock("'h' H.mm"), true);
  assert.equal(clock('mm'), null);
  assert.equal(shortTimeClock(''), null);
});
