# Mailbox recovery lab

From the repository root, use Node 26 and the normal `apps/mobile` dependencies.
No native build, account, server or network access is needed for the run.

```sh
node --test apps/mobile/test/connectivity/client/lab.mjs
```

To reproduce the old handoff and inbox stalls without changing your checkout,
run this in fish. The failures on the earlier revision are intentional.

```fish
set lab apps/mobile/test/connectivity/client
set scratch (mktemp -d)
git archive f60861d0 -- 'apps/mobile/*.ts' | tar -xf - -C $scratch
mkdir -p $scratch/$lab
cp $lab/*.mjs $scratch/$lab/
ln -s (pwd)/node_modules $scratch/node_modules
node --test --test-name-pattern='missing read callback|slow outbox' $scratch/$lab/lab.mjs
```

The lab runs the shared `useMailbox`, `nodeApi` and mailbox SQL against synthetic
accounts in memory. The hook shim observes state updates without rendering.
Each restore remounts the hook over the same database. iOS, Android and macOS
run their platform branches. Windows and Linux share the Electron adapter,
modeled once as `windows` with its 95-second watchdog.

Diagnostics use a virtual clock with 10 ms steps. The handoff measurement ends
at JS dispatch to the bridge. It models a **lost callback**, with the native
queue available again. A stalled native exchange can still hold the actual
transport lock. Use the packet lab to measure the wire. The inbox timer ends
when SQLite contains the incoming message. Watch both that and the time to
empty the queue when adjusting the send batch.

The lab covers automatic and manual recovery, delayed replies, late revocation,
photo cancellation, drafts across edits and account replacement, two 60-second
outages, and recovery after restore. The mixed burst repeats four outcomes
three times at rotating 80/230/490 ms write delays. A request drops, a node
throttles, an accepted reply disappears, and a write succeeds. The synthetic
node reconciles by submission ID. The lab checks every attempted ID, commit
order and transcript so a replay cannot hide behind node deduplication.
