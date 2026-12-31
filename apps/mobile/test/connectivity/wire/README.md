# Pepper device network lab

This runs Pepper's native Rust device client against two temporary Pepper homes. It impairs encrypted Iroh QUIC datagrams on Alice's device leg. Bob's connection and inter-home federation stay healthy, so a lost reply can be distinguished from a lost submission.

## Run

Use Python 3, the Rust toolchain for Pepper Node and a host that supports symlinks and loopback sockets. Run from the repository root on macOS or Linux. On macOS use the Apple linker and SDK if another toolchain shadows them. Populate the Cargo cache once if needed.

```sh
cargo fetch --locked --manifest-path apps/node/Cargo.toml
python3 apps/mobile/test/connectivity/wire/run.py handoff
python3 apps/mobile/test/connectivity/wire/run.py high-latency mobile
python3 apps/mobile/test/connectivity/wire/run.py > results.jsonl
```

No arguments runs all profiles. Repeat a name to collect separate samples. The test build uses the node lockfile offline with two Cargo jobs. Set `CARGO_TARGET_DIR` to reuse a private build cache. Each profile runs in a separate process with a 120-second limit. A missing test, assertion failure or timeout fails the command. Standard output contains one JSON object per successful profile.

| Profile | Up / down in kbit/s | Base RTT | One-way jitter | Additional impairment |
| --- | ---: | ---: | ---: | --- |
| clean | 100000 / 100000 | 4 ms | 0 | None |
| slow | 384 / 768 | 150 ms | ±5 ms | Slow uplink |
| high-latency | 4000 / 8000 | 1000 ms | ±10 ms | Network change while a slow read is healthy |
| mobile | 1600 / 5000 | 110 ms | ±20 ms | One loss per 50 attempts and a healthy network change |
| burst | 3000 / 6000 | 80 ms | ±10 ms | Four successive losses per 100 attempts |
| handoff | 2500 / 8000 | 76 ms | ±8 ms | Two route failures and a 750 ms radio outage during upload |

Rates include 28 modeled UDP/IPv4 header bytes. Each direction has an independent FIFO shared by all of Alice's sessions. The queue drops incoming packets when more than 250 ms of serialization is pending. Propagation jitter and loss use fixed packet-index sequences with different phases per direction. FIFO delivery preserves order. QUIC acknowledgments, retransmissions and host scheduling are real, so times and exact packet counts vary. These profiles are synthetic stress cases.

## What a pass proves

- Alice syncs, sends a message, repeats the same submission ID and observes delivery and Bob's read receipt. Both archives contain exactly one text and one file.
- A 216 KiB file crosses the upload lane while another sync uses the request lane. Bob retrieves the original bytes. Alice downloads the same bytes over the impaired lane. Both transfer APIs must report intermediate progress and the download must finish at 100%.
- On `handoff`, the first blocked reply is for an in-flight cached sync. New connections can succeed immediately after the change while all old device addresses permanently lose connectivity. The next read queues on the same `DeviceSessions.requests` mutex. The second blocked reply is for a send. Bob must see the text before Alice retries, using a one-second fixture deadline. The media outage then drops both directions on the same path and the original upload must recover.
- On `mobile` and `high-latency`, the network-change signal arrives during a healthy cached read. The existing endpoint must survive without redial.

## Reading a run

`cold_sync_ms` includes connection setup. `send_ms` ends at the first successful sender reply and includes deliberate lost-reply recovery. `read_ms` starts at the same instant and includes the duplicate check, delivery and receipt polling. `upload_ms` and `download_ms` measure the local file exchanges. `upload_probe_ms` measures a control sync initiated after at least 64 KiB of upload traffic, after the short outage if present.

`stale` and `healthy` record elapsed times from the network change to its return, acquisition of the shared request lock and completion of the next sync. Compare the same profiles and machine across revisions. Review several samples before attributing small shifts to a change.

`wire.up` and `wire.down` count attempted and delivered datagrams, delivered encrypted bytes and drops from the configured pattern, queue and outage. Packets can still be in flight at the snapshot. The lab checks both directions carried more bytes than the encoded file and that each lossy profile really dropped packets both ways.

## Isolation and scope

The runner creates an ephemeral test crate under the target directory. It compiles the checkout's `packages/relay-routing/src/device.rs` and recovery module against a test endpoint builder and address book. No edits to the checkout, Iroh or dependency pins are needed. Only the custom transport is addressable by a device. Device service endpoints have no bound IP sockets. The separate relay listens on `127.0.0.1:0` for node federation and its endpoints do not serve the device protocol. The synthetic stores, session tokens and test keys live only for the run.

This exercises native session recovery, real packetization, device API handling, storage, federation, receipts and media. It does not model radio hardware, OS interface events, NAT discovery, direct versus relay path selection, UI queuing, background execution or calls. The harness supplies the network-change hint and replays the same submission explicitly.
