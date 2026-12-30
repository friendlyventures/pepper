'use strict';

const { execFile, spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

// Electron's lock-screen event only covers Windows and macOS. Watch signals
// for this login and its desktop while a call is live. Never take a command,
// address or executable from the account renderer or search PATH.
const login = 'org.freedesktop.login1';
const base = '/org/freedesktop/login1';
const get = 'org.freedesktop.DBus.Properties.Get';
const sessionPath = /objectpath '(\/org\/freedesktop\/login1\/session\/[a-zA-Z0-9_]+)'/;
const locked = /'LockedHint': <true>|'Active': <false>/;
const changed = /org\.freedesktop\.DBus\.Properties\.PropertiesChanged \('org\.freedesktop\.login1\.Session', /;

function gdbus(packaged) {
  const path = process.resourcesPath ?? '';
  if (packaged && /^\/nix\/store\/[a-z0-9]{32}-pepper-[0-9.]+\/lib\/pepper\/resources$/.test(path))
    return path + '/gdbus';
  return '/usr/bin/gdbus';
}

function watch(packaged, reset, io = { execFile, spawn, existsSync }) {
  const binary = gdbus(packaged);
  if (!io.existsSync(binary)) return () => {};
  let done = false;
  const processes = new Set();
  const options = { env: { ...process.env, LC_ALL: 'C' } };
  function close() {
    done = true;
    for (const proc of processes) proc.kill();
    processes.clear();
  }
  function retire() {
    if (done) return;
    close();
    reset();
  }
  function call(args, next) {
    if (done) return;
    const proc = io.execFile(binary, ['call', ...args],
      { ...options, timeout: 2000, maxBuffer: 16 * 1024 }, (err, out) => {
        processes.delete(proc);
        if (!done) next(err ? '' : out);
      });
    processes.add(proc);
  }
  function monitor(args, signal, initial) {
    if (done) return;
    const proc = io.spawn(binary, ['monitor', ...args], { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
    processes.add(proc);
    let buffer = '';
    let attached = false;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', text => {
      if (done) return;
      const lines = (buffer + text).split('\n');
      buffer = lines.pop();
      if (buffer.length > 16384) return retire();
      for (const line of lines) {
        if (signal(line) || (attached && line.startsWith('The name ') && line.endsWith(' does not have an owner')))
          return retire();
        if (!attached && line.startsWith('The name ') && line.includes(' is owned by ')) {
          attached = true;
          initial();
        }
      }
    });
    const ended = () => {
      processes.delete(proc);
      if (attached) retire();
    };
    proc.once('error', ended);
    proc.once('close', ended);
    proc.stdout.once('error', retire);
  }

  const system = ['--system', '--dest', login, '--object-path'];
  function byPath(path) {
    if (!path) return;
    const args = [...system, path];
    monitor(args, line => line.includes(login + '.Session.Lock (') ||
      (changed.test(line) && locked.test(line)), () => {
      call([...args, '--method', get + 'All', login + '.Session'], result => {
        if (locked.test(result)) retire();
      });
    });
  }
  call([...system, base, '--method', login + '.Manager.GetSessionByPID', String(process.pid)], result => {
    const path = sessionPath.exec(result)?.[1];
    if (path) return byPath(path);
    // Apps started by a user service manager can be outside a login scope.
    call([...system, base + '/user/self', '--method', get, login + '.User', 'Display'],
      display => byPath(sessionPath.exec(display)?.[1]));
  });

  const desktop = process.env.XDG_CURRENT_DESKTOP ?? '';
  const owner = /gnome/i.test(desktop) ? 'org.gnome.ScreenSaver'
    : /cinnamon/i.test(desktop) ? 'org.cinnamon.ScreenSaver'
    : /mate/i.test(desktop) ? 'org.mate.ScreenSaver'
    : /xfce/i.test(desktop) ? 'org.xfce.ScreenSaver' : 'org.freedesktop.ScreenSaver';
  const bus = ['--session', '--dest', owner];
  monitor(bus, line => line.includes('.ScreenSaver.ActiveChanged (true,'), () => {
    call([...bus, '--object-path', '/' + owner.replaceAll('.', '/'), '--method', owner + '.GetActive'],
      result => { if (result.startsWith('(true,')) retire(); });
  });
  return close;
}

module.exports = { watch };
