# Chat on a weak connection

The first goal is to keep a conversation usable while a transfer is slow.
The second is to recover automatically when the route changes. Keep the
transcript, unread state and queued messages on screen during both.

## Run the isolated labs

Start in the repository root with Node 26 and workspace dependencies installed.
The [client lab](../apps/mobile/test/connectivity/client/README.md) runs in
the normal mobile test suite. These commands also exercise large downloads
and the status text shown while a chat reconnects.

```sh
node --test apps/mobile/test/connectivity.test.mjs
node --test apps/mobile/test/connectionTitle.test.mjs apps/mobile/test/mediaOutbox.test.mjs
```

For [packet tests](../apps/mobile/test/connectivity/wire/README.md), install
Rust and Python 3 and fetch the dependencies first. Cargo needs network
access for the initial fetch. The lab builds offline and requires no
administrator access, live account or change to the host network.

```sh
cargo fetch --locked --manifest-path apps/node/Cargo.toml
python3 apps/mobile/test/connectivity/wire/run.py clean handoff
python3 apps/mobile/test/connectivity/wire/run.py slow high-latency mobile burst
```

Measure these delays separately.

- **Lost callback.** The client lab drops a read response to JavaScript with
  the native queue free. It measures when the client next attempts to send.
  The virtual clock steps in 10 ms increments. Check the delivery order,
  submission IDs and final inbox alongside the timing.
- **Stalled native read.** The packet lab retires a route while an actual
  encrypted sync is in progress. Compare the time to acquire the request
  lock and the time to complete the next sync. A healthy slow connection
  should survive the same network hint.
- **Interrupted transfer.** One test keeps a partially written file open
  across a failed chunk and verifies exact bytes. The packet lab also
  checks receipt delivery, text replay and a separate file transfer
  between two test homes. Neither lab measures physical radio performance.

## What to look for in a chat

Try a brief interruption, a longer outage and then a return to service.
A brief change should pass quietly. On a sustained outage the conversation
shows **Reconnecting…** under the name. A queued message can wake the
existing sender through **Reconnect**. The message stays queued even if
you leave it alone. A healthy sync can confirm a lost reply before the
next retry. Keep typing while the queue drains and check that new arrivals
are visible before the last outgoing message finishes.

## Earlier failure modes

The five clients share a mailbox and Iroh transport. Windows and Linux
also queue requests in the desktop helper. Check both sides of each bridge
when testing concurrency.

| Starting observation | Change to verify | Telegram iOS reference |
| --- | --- | --- |
| Fetching a portrait could delay sync or report the whole account offline. A failed request from an old route could prolong recovery. | Publish the inbox first. Retry optional work separately. Let a path change prompt a fresh check and require a valid response to establish recovery. | [Connection retry and reset](https://github.com/TelegramMessenger/Telegram-iOS/blob/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/MtProtoKit/Sources/MTTcpConnectionBehaviour.m#L42-L77) |
| Most attachments occupied the same writer as text. A lost response could leave the writer waiting while sync already had the message. | Preserve order per conversation. Reconcile by submission ID and allow text to a different chat to continue. | [Per-peer ordering](https://github.com/TelegramMessenger/Telegram-iOS/blob/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/TelegramCore/Sources/State/PendingMessageManager.swift#L214-L227) |
| One 1 MiB part expands to 1,398,104 base64 bytes. At 128 kbit/s that takes at least 87 seconds. Both ends had a 45-second deadline. | Separate uploads from ordinary requests. Bound stalls and total resource use while allowing slow forward progress. Check the JS watchdog and Windows helper too. | [Multipart upload sizing](https://github.com/TelegramMessenger/Telegram-iOS/blob/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/TelegramCore/Sources/Network/MultipartUpload.swift#L149-L195) |
| A mounted photo could miss a reconnect or exhaust its only recovery. An explicit open could wait behind previews. | Give the current viewer priority, coalesce reads and retry transient failures on genuine recovery. Prevent a recycled cell from showing a previous photo. | [Fetch priorities](https://github.com/TelegramMessenger/Telegram-iOS/blob/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/FetchManagerImpl/Sources/FetchManagerImpl.swift#L30-L62) |

## Extended manual matrix

Use two disposable accounts and a third conversation. Shape both directions
on a test gateway that carries the app's UDP and relay traffic. An HTTP
proxy alone misses direct QUIC traffic. These are synthetic stress cases,
not measurements of a particular carrier.

| Profile | Down / up | Round trip | Interruption |
| --- | --- | --- | --- |
| Control | Unrestricted | Local | None |
| Congested cell | 256 / 128 kbit/s | 600 ms | Repeat with 2% packet loss |
| Handoff | 1 Mbit/s / 256 kbit/s | 300 ms | Drop traffic for 10 seconds, restore on a different route |
| Dead zone | Congested cell | 600 ms | Drop traffic for 60 seconds, repeat twice without leaving the chat |

1. Start an upload to A. Queue a captioned photo and text to A, then text to B. Receive a message from B during the upload. B should progress before the upload completes. A should receive one ordered copy of each message.
2. Cut the return path after acceptance. Background, resume, and reconnect. Check the sender and recipient after sync. A late acknowledgement must not append a duplicate, reset a receipt or resurrect a deleted draft.
3. Scroll past uncached portraits and open a gallery item while thumbnails queue. Return to the same row after two outages. Check that the right photo appears, the transcript position is stable and an old failure cannot replace newer content.
4. Observe the chat title during a quick recovery and a real outage. Failed optional requests should not clear presence. Verify that revocation still ends the session.
5. Repeat while canceling a transfer, then sign out and switch accounts. Check that canceled work stops and that delayed results cannot appear in the new session.

Record client build, node version, route, completion and retry counts, and
time to first message after recovery. Keep message bodies and credentials
out of traces. Run native builds when testing transport changes. An older
node or client can still enforce its previous deadline.
