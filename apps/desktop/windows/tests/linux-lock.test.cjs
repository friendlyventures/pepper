const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { watch } = require('../electron/linux-lock.cjs');

const owner = 'The name org.freedesktop.login1 is owned by :1.8\n';
const session = '/org/freedesktop/login1/session/_42';
const next = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, locked = false) {
  const monitors = new Map();
  let resets = 0;
  const close = watch(false, () => resets++, {
    existsSync(binary) {
      assert.equal(binary, '/usr/bin/gdbus');
      return true;
    },
    execFile(binary, args, options, callback) {
      const response = args.includes('org.freedesktop.login1.Manager.GetSessionByPID')
        ? "(objectpath '" + session + "',)"
        : "({'Active': <true>, 'LockedHint': <" + locked + ">},)";
      queueMicrotask(() => callback(null, response));
      return { kill() {} };
    },
    spawn(binary, args) {
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        kill() { this.killed = true; },
      });
      if (args[1] === '--system') assert.equal(args.at(-1), session);
      monitors.set(args[1], proc);
      return proc;
    },
  });
  t.after(close);
  await next();
  return { login: monitors.get('--system'), desktop: monitors.get('--session'), resets: () => resets, close };
}

test('the login snapshot, subsequent user switches and a desktop lock each terminate only their own call', async t => {
  const initial = await fixture(t, true);
  initial.login.stdout.write(owner);
  await next();
  assert.equal(initial.resets(), 1);

  const switched = await fixture(t);
  const update = session + ": org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', ";
  switched.login.stdout.write(owner + update + "{'LockedHint': <false>}, @as [])\n");
  await next();
  assert.equal(switched.resets(), 0);
  switched.login.stdout.write(update + "{'Active': <fa");
  switched.login.stdout.write("lse>}, @as [])\n");
  assert.equal(switched.resets(), 1);
  assert.ok(switched.login.killed && switched.desktop.killed);

  const locked = await fixture(t);
  const active = '/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (true,)\n';
  locked.desktop.stdout.write(active + active);
  assert.equal(locked.resets(), 1);

  const finished = await fixture(t);
  finished.close();
  finished.desktop.stdout.write(active);
  assert.equal(finished.resets(), 0);
});
