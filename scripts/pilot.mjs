// Disposable nodes and a private Iroh relay, all on loopback.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const binary = process.env.PEPPER_BIN || fileURLToPath(
  new URL('../apps/node/target/debug/pepper-node', import.meta.url),
);
const web = fileURLToPath(new URL('../apps/web/', import.meta.url));
const bind = port => '127.0.0.1:' + port;

const run = (program, ...args) => execFileSync(program, args, { encoding: 'utf8' }).trim();
export const cli = (...args) => run(binary, ...args);

export async function until(check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await wait(120);
  }
  throw new Error('Timed out waiting for pilot');
}

export async function pilot(port, { third = false, initialBinary = binary, irohDevices = false } = {}) {
  const names = third ? ['Shayne', 'Alex', 'Jo'] : ['Shayne', 'Alex'];
  if (!Number.isInteger(port) || port < 1 || port + names.length > 65535) throw new Error('Invalid demo port');
  // Avoid talking to a service already running on any of these ports.
  for (let offset = 0; offset <= names.length; offset++) {
    const server = createServer().listen(port + offset, '127.0.0.1');
    await once(server, 'listening');
    server.close();
    await once(server, 'close');
  }
  // Never accept a caller-supplied data path. Only these brand-new databases
  // may receive test devices directly, without a production login flow.
  const dir = mkdtempSync(join(tmpdir(), 'pepper-demo-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.once('exit', cleanup);
  const children = new Map();
  function launch(key, program, args, updateStatus) {
    if (children.has(key)) throw new Error('Already started ' + key);
    const env = updateStatus ? { ...process.env, PEPPER_UPDATE_STATUS: updateStatus } : undefined;
    const child = spawn(program, args, { stdio: ['ignore', 'inherit', 'inherit'], env });
    children.set(key, child);
    child.on('exit', () => children.delete(key));
    return child;
  }

  const nodes = names.map((name, i) => {
    const key = name.toLowerCase();
    const data = join(dir, key);
    const address = bind(port + i + 1);
    const url = 'http://' + address;
    const id = run(initialBinary, 'init', '--data', data, '--name', name);
    return {
      name, data, url, id,
      fixture(label) {
        const token = 'demo.' + randomBytes(32).toString('base64url');
        const db = new DatabaseSync(join(data, 'node.sqlite'));
        try {
          db.prepare('INSERT INTO devices (id, label, digest) VALUES (?, ?, ?)')
            .run(randomUUID(), label, createHash('sha256').update(token).digest());
          return token;
        } finally {
          db.close();
        }
      },
      async start({ upgrade = false, updateStatus } = {}) {
        const child = launch(key, upgrade ? binary : initialBinary, ['serve', '--data', data, '--web', web,
          '--bind', address, '--relay', 'http://' + bind(port), ...(irohDevices ? ['--iroh-devices'] : [])], updateStatus);
        await until(async () => {
          if (child.exitCode !== null) throw new Error(name + ' failed to start');
          return fetch(url + '/healthz', { redirect: 'error' }).then(r => r.ok, () => false);
        }, 10_000);
        return child;
      },
    };
  });
  const [shayne, alex, jo] = nodes;
  // Group peers share a contact in Shayne, never a direct grant to each other.
  for (const peer of nodes.slice(1)) {
    run(initialBinary, 'peer', '--data', shayne.data, '--name', peer.name, '--id', peer.id);
    run(initialBinary, 'peer', '--data', peer.data, '--name', shayne.name, '--id', shayne.id);
  }
  return {
    shayne, alex, jo,
    relay: () => launch('relay', binary, ['relay', '--bind', bind(port), ...nodes.flatMap(node => ['--allow', node.id])]),
    async stop() {
      await Promise.all([...children.values()].map(child => {
        const closed = once(child, 'exit');
        child.kill();
        return closed;
      }));
      process.removeListener('exit', cleanup);
      cleanup();
    },
  };
}

if (import.meta.main) {
  const demo = await pilot(Number(process.env.PEPPER_PORT || 17940));
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    return demo.stop();
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  function watch(child) {
    child.once('exit', () => {
      if (stopping) return;
      console.error('Pilot process stopped unexpectedly.');
      process.exitCode = 1;
      stop();
    });
  }
  try {
    watch(demo.relay());
    console.log('Local development demo. Open each link in a separate tab. Stopping the demo deletes both archives.');
    for (const node of [demo.shayne, demo.alex]) {
      const token = node.fixture('Demo browser');
      watch(await node.start());
      console.log(node.name, node.url + '/#device=' + token + '&account=' + node.id);
    }
  } catch (error) {
    await stop();
    throw error;
  }
}
