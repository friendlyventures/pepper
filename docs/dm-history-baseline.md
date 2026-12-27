# Local message history

The [mailbox](../apps/mobile/mailbox.ts) keeps history in SQLite. The inbox reads the most recent saved, incoming and pending entries per contact. This keeps the latest incoming identity available for [Windows alerts](../apps/desktop/windows/src/notifications.ts) even after an outgoing reply. Opening a chat adds the latest 50 messages and any quoted originals. Older and newer pages use the timestamp and local row ID, independently of the sync cursor. The gallery reads photo metadata separately and loads JPEGs on demand.

[Sync](../apps/mobile/useMailbox.ts) commits each page immediately, refreshing the UI on changed pages 1, 2, 4, 8 and so on, then once more if needed at completion or interruption. This bounds local reads. A **new pairing** still streams history from cursor zero. Opening the newest messages first on a fresh device would require a server change.

## Local read measurements

At 100,000 stored messages the median inbox and first-page read was **0.30 ms** with about **0.035 MiB** of retained JS heap. The original full read took 224 ms and retained 45 MiB. Opening the old database and creating indexes once took 140 ms in memory. Reading metadata for 5,000 photos on demand took 4.41 ms and retained 2.32 MiB. That cost grows with the number of photos in the conversation. Timings varied with machine load. An earlier run during development took 0.73 ms for the first page and 314 ms to open and index.

| Stored messages | Median inbox + latest 50 | Median 200-message window |
| ---: | ---: | ---: |
| 1,000 | 0.27 ms | 0.35 ms |
| 10,000 | 0.27 ms | 0.38 ms |
| 100,000 | 0.30 ms | 0.37 ms |

The measurements above use an in-memory database seeded with the schema from `20dc572` before opening it with the new mailbox. The 200-message read crosses a page boundary, with 150 messages before the first position in the latest page and 50 from that position onward. A separate traversal of every page checked each message ID against insertion order.

### Original full read

| Stored messages | Median snapshot | Min–max | Median retained JS heap |
| ---: | ---: | ---: | ---: |
| 1,000 | 1.13 ms | 1.06–1.21 ms | 0.46 MiB |
| 10,000 | 17.24 ms | 15.84–18.74 ms | 4.51 MiB |
| 100,000 | 223.64 ms | 221.27–246.18 ms | 44.99 MiB |

Measured at `20dc572` on an Apple M5 Max, arm64, Node 26.14.0 and SQLite 3.54.1. One chronological two-way DM, alternating authors, a reply every 11th row, reactions every seventh and photo dimensions every twentieth. Two warmups then seven timed calls per size, with GC outside the timer. Heap is the difference after collection with one snapshot held. Peak memory, disk, network, JPEG decoding, UI work, native bridges and the former Windows IPC layer are excluded. Actual phone and desktop frame times still need measurement.

<details>
<summary>Compare both versions from the repository root with Node 26 and fish</summary>

This uses the in-memory adapter from the baseline mailbox tests. Seed insertion bypasses sync and occurs outside the timed section. Each size starts with the original schema.

```fish
set scratch (mktemp -d)
git archive 20dc572 apps/mobile/mailbox.ts apps/mobile/test/mailbox.test.mjs | tar -x -C $scratch
sed -n '/^```js$/,/^```$/p' docs/dm-history-baseline.md | sed '1d;$d' > $scratch/bench.mjs
for n in 1000 10000 100000
    fish -c 'cd $argv[1]; and node --expose-gc bench.mjs $argv[2] $argv[3]' $scratch $n $PWD/apps/mobile/mailbox.ts
end
```

```js
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const db = new DatabaseSync(':memory:');
const stub = readFileSync('apps/mobile/test/mailbox.test.mjs', 'utf8')
  .split('export function openDatabaseSync')[1].split('let mail;')[0];
globalThis.tmpDB = db;
const adapter = 'const db = globalThis.tmpDB; export function openDatabaseSync' + stub;
registerHooks({ resolve(name, ctx, next) {
  if (name === 'expo-crypto') return next('node:crypto', ctx);
  if (name === 'expo-sqlite' || name === 'expo-secure-store')
    return { url: 'data:text/javascript,' + encodeURIComponent(adapter), shortCircuit: true };
  return next(name, ctx);
}});
const m = await import(resolve('apps/mobile/mailbox.ts'));
const me = { id: 'a'.repeat(64), name: 'A' }, peer = { id: 'b'.repeat(64), name: 'B' };
const device = { account: me, url: 'iroh://local', token: 'test' };
await m.remember(device);
m.applyPage(device, { account: me, contacts: [peer], cursor: 0, messages: [] });
const insert = db.prepare('INSERT INTO history VALUES (?,?,?)');
const count = Number(process.argv[2]);
let previous;
{
  db.exec('BEGIN');
  for (let i = 0; i < count; i++) {
    const id = randomUUID(), sender = i % 2 ? me.id : peer.id;
    const message = { id, sender, recipient: i % 2 ? peer.id : me.id,
      status: i % 2 ? 'read' : 'received', submissionId: i % 2 ? randomUUID() : undefined,
      body: 'We could catch the earlier ferry if we leave by 8:30. What do you think? ' + i,
      createdAt: 1730000000000 + i * 30000,
      replyTo: i % 11 === 0 ? previous : undefined, reactions: i % 7 ? undefined : { mine: '❤️' },
      image: i % 20 ? undefined : { width: 1200, height: 900 } };
    insert.run(sender, id, JSON.stringify(message));
    previous = { sender, id };
  }
  db.exec('COMMIT');
}
function measure(label, read) {
  for (let k = 0; k < 2; k++) read();
  const ms = [], heap = [];
  for (let k = 0; k < 7; k++) {
    global.gc();
    const before = process.memoryUsage().heapUsed, start = performance.now();
    let result = read();
    ms.push(performance.now() - start);
    global.gc();
    heap.push((process.memoryUsage().heapUsed - before) / 1048576);
    if (!result) throw Error('missing result');
    result = null;
  }
  for (const v of [ms,heap]) v.sort((a,b) => a-b);
  console.log({ count, label, medianMs: ms[3], retainedMiB: heap[3] });
}
measure('original', m.snapshot);
const start = performance.now();
const paged = await import(process.argv[3]);
console.log({ count, migrationMs: performance.now() - start });
const first = () => paged.messageWindow(peer.id, { before: 50, after: 0 });
const anchor = first().positions[0];
measure('inbox + first page', () => [paged.snapshot(), first()]);
measure('200 rows', () => paged.messageWindow(peer.id, { anchor, before: 150, after: 50 }));
measure('gallery', () => paged.gallery(peer.id));
db.close();
```

</details>
