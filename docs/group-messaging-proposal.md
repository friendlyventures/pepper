# Small groups in Pepper

**Status** — The experimental group protocol starts with node 0.21.0, iOS and Android runtime 1.0.27, Mac 1.0.15 and Windows 1.0.2. All participating nodes and clients need group support.

- [DM repair](../apps/node/src/repair.rs) and the [restart test](../scripts/pilot.test.mjs) cover a restored recipient catching up on messages and a photo before the next live reply. Replayed history stays quiet. Divergent sender history freezes the affected stream.
- [Local history](dm-history-baseline.md) loads indexed summaries and a window around the open chat. A new pairing still starts at cursor zero.
- [Relay failover](../apps/node/README.md#relay-failover) covers a single relay outage. Both default relays share a provider.

**The creator controls membership. Any participating account can send and help another catch up.** If you create a group with Alex and Jo, then turn off your server, Alex and Jo keep chatting. When your server returns, it can collect missing messages from either of them. It never needs their passwords or device credentials.

## What runs today

The [node](../apps/node/src/groups.rs) stores each group in the participating accounts’ individual archives. The [replication worker](../apps/node/src/group_replication.rs) exchanges signed membership changes and per-author history over [Iroh](../apps/node/src/federation.rs). It schedules work on changes and startup, and periodically repairs gaps. Peers verify membership, the connected account and each original signature. Conflicting histories stop replication and require manual recovery. Pages carry at most 50 posts or 1 MiB, including JPEG data.

The creator’s node confirms membership changes. Invitations expire in seven days. Each account can have up to 128 joined or pending groups. Each group has a budget of 128 signed membership revisions, including space reserved for removing active or invited members. There is no automatic creator succession. A disconnected replica can continue exchanging messages with a removed member until the replica learns about the removal. Removing a member cannot erase copies already received.

The [device API](../apps/node/src/group_device.rs) advertises support through `canGroups`. The four clients share the [mailbox](../apps/mobile/useMailbox.ts) and keep group history separate from direct conversations. Use matching client and node builds.

Run `cargo test --locked --manifest-path apps/node/Cargo.toml` for the node tests. With a freshly built debug node, run `PEPPER_BIN=apps/node/target/debug/pepper-node node --test scripts/groups.test.mjs` for the multi-process checks. They use disposable accounts and a local relay. The design targets below include future work, especially large-history performance.

### Member profiles

From node 0.66.0, two joined members can exchange their own name, photo and optional bio directly through group sync. The creator does not distribute other members’ photos. The recipient advertises the versions it has for the authenticated sender. Only changed fields need to cross the network, and a photo removal has its own version. An existing group can catch up after an upgrade even if its creator is offline or still on an older version.

Keep the fields shared with a group explicit. Adding a field to the account or direct contact record must never automatically expose it to groups. Invitations, bot seats and past membership do not authorize profile reads. Removing the last shared membership ends group access. Direct contacts and members of another shared group retain their own access.

To exercise upgrade and rollback, set `PEPPER_PREVIOUS_BIN` to the 0.65.0 executable and `PEPPER_BIN` to the current build. Run `node --test --test-name-pattern="group profiles" scripts/groups.test.mjs`. The scenarios use disposable home nodes, including two members who have no direct contact with each other.

## Product decisions

- **New group** in the existing compose menu opens a searchable contact picker. Select zero to nine other contacts. The group has its own identity, even with exactly the same members as another group. Direct chats stay separate.
- With just you, require a name. Otherwise suggest short names from the other members in join order, expand collisions, and abbreviate long lists, for example **Alex, Jo +3**. Any member can name or rename the group by tapping the floating title. An explicit title supersedes the suggestion. A group reduced to one person keeps its title or falls back to **Just you**.
- Only the creator can add or remove people. Start with no roles, delegation switch or automatic succession. A member can leave. If the creator disappears permanently, the remaining members can keep talking and start a separate group when they need a new roster.
- **New members get the full history**, including older photos, messages from former members, solo notes and history during any previous absence. On the add sheet, show one line when there is earlier content. **New members can see the full chat history.** No extra dialog or permanent label. Create a separate group for a fresh start.
- For invitations, choose an existing contact, then **Add**. The recipient can **Join** or **Decline** from Chats. Acceptance shares their identity and profile with the group. Count outstanding invitations against the ten seats, release them on expiry or cancellation and serialize changes from the creator’s devices. Group membership never adds everyone to each other’s direct contacts.
- Trust participating node operators with their members’ stored messages, as in [direct chats](../README.md). Running your own node controls your own copy. Other members’ nodes still receive readable copies. The transport is encrypted. The product should not claim end-to-end encryption.

## Direct message audit before node 0.20.0

Audited at commit `20dc572` with disposable accounts, a private loopback Iroh relay and synthetic data. These checks concern the source checkout. No production node or real messages were used.

| Stage | Behavior at `20dc572` |
| --- | --- |
| Your own node is offline | [The device mailbox](../apps/mobile/mailbox.ts) persists the local queue. The clock remains until a successful submission. [The sync loop](../apps/mobile/useMailbox.ts) retries when active. A mobile client may have to return to the foreground. Clearing local data before submission loses the only copy. |
| Your node has accepted the message | **Sent**. A [SQLite transaction](../apps/node/src/store.rs) records the submission ID, message, per-recipient sequence and optional JPEG. The pending rows are the [durable outbox](../apps/node/src/schema.sql). At this point your phone can go offline. |
| Their node is offline | [One sender per pending account](../apps/node/src/federation.rs) retries the oldest item in sequence. Attempts time out after ten seconds. Delays double from one to sixteen seconds plus jitter. No ordinary retry expiry. The sender’s node must eventually overlap online with the recipient’s, with the identities, archives, contact relationship and relay path intact. |
| Their node commits it | The receiver atomically records content, unread entry and any push job before acknowledging the exact ID and digest. Identical retries return the same acknowledgment. A different payload with the same ID is rejected. Confirmation advances the message to **Delivered**. |
| A recipient device syncs, then views it | [Receipts](../apps/node/src/activity.rs) advance the message to **Read** when visible in the active chat. A push banner alone does not advance receipts. |

**Verified here**

- Both [two-node integration tests](../scripts/pilot.test.mjs) passed, covering sender process loss, idempotent submission, multi-device recovery, receipts, replies and reactions. The [lost-acknowledgment test](../apps/node/src/tests.rs) also passed after reopening both databases and replaying the original bytes.
- In a separate outage experiment I queued 105 numbered messages with the recipient offline and a further message for an unreachable contact. I killed the sender and relay, started both accounts with the relay still down, then restored the relay. The recipient received exactly 105 messages in order, in pages of 100 and 5. The unreachable contact did not block them.
- **A stale backup is different.** After acknowledgment, I restored only the disposable recipient database to its pre-delivery state, retained its identity and sent two more messages. Both stayed queued and the recipient had zero after 10.5 seconds. The receiver expects sequence 1 and rejects 106. The sender retries 106 with no way to learn the missing range. Waiting alone cannot fix this state.

**Limits at the time of the audit**

- The 4,096 pending-message cap is per sending account across contacts. A full queue returns 429. The client currently retries submissions before fetching incoming changes, so sustained backpressure can also starve inbound sync. Keep reads running independently and bound pending work by destination and bytes.
- [The node](../apps/node/src/federation.rs) and [client transport](../apps/mobile/modules/pepper-iroh/rust/src/lib.rs) currently disable direct IP paths and select a single relay URL per endpoint. Multiple copies of messages cannot fix a common relay outage. Exercise a second independently reachable relay path before promising network failover.
- The sender keeps acknowledged originals, but a DM has no third replica. A future repair handshake should compare contiguous sequences and digests on reconnect, replay missing history without duplicate alerts, and stop on divergent records. Detect sender rollback too, before reusing an old sequence. A device whose sync cursor is ahead of a restored node needs explicit reconciliation. Never silently overwrite divergent data.

## Proposed group delivery

[Each account](../apps/node/src/node.rs) has an independent endpoint and archive. Replicate by account, even within one container. Multiple accounts on one physical server share the same failure risk. Each device still talks to its own account. Other members’ servers cannot sign you in.

| Failure | What remains available |
| --- | --- |
| Creator’s node offline | Current members exchange messages, replies, photos and reactions. Roster changes wait. |
| One member offline | Every other reachable member continues. The returning account repairs from available peers. |
| Sender goes offline after reaching one other member | That member can supply the signed original to the rest. No forwarding guarantee for a photo until another copy holds its bytes. |
| Sender fails before reaching anyone else | Its durable outbox retries on return. Permanent loss of the sole copy is unrecoverable. |
| A partition divides the group | Each reachable subset can talk. Messages merge after connectivity returns. A late message may appear earlier in the transcript. |
| All members share one offline machine, or all relay paths are unavailable | Devices retain queued drafts. Remote delivery waits for a working path. |

A small group needs at most nine direct destinations per send. This makes independent delivery practical without a central service or electing a replacement coordinator. A ten-person group may have 45 account pairs, so open connections on demand, reuse them and exchange summaries on reconnect instead of maintaining 45 continuously active sessions per group.

### Authority and delivery are separate

1. **Membership.** The group ID is the creator’s account ID plus a random UUID. The creator’s account issues a signed, numbered roster with the preceding revision digest. A member’s departure overrides the grant it names until an explicit rejoin. Accept invitations from established contacts. Verify that a join is addressed to this account and consume it once. Check the seat cap in the same transaction that admits the member. Exchange missing roster revisions before messages. Conflicting signed revisions require reconciliation, never a guess.
2. **Submission.** A device creates a stable operation ID. Its account assigns the next sequence in its own group stream, signs the immutable event and persists it with per-destination work in one transaction. Identical retries return the same result. Keep one payload and compact delivery state per member. Never wait on a network round trip inside the transaction.
3. **Delivery.** Use a separate versioned Iroh group protocol with authenticated account endpoints. Preserve the direct-chat trust checks. Group replicas verify the forwarding account’s membership, the original author’s signature and membership at the stated revision, the group, operation ID, sequence, target and content digest. A relay member cannot claim another member’s name as proof of authorship. Store and acknowledge independently per destination. Retry with backoff. Limit work per destination to keep a lagging member from monopolizing the sender.
4. **Repair.** On reconnect and periodically with jitter, compare the highest contiguous sequence and a rolling digest for each author. Request missing ranges from any current participant. A later event may be stored while an earlier one is missing. Never acknowledge a gap as complete. Deduplicate by group, author and operation ID, enforce a unique author sequence, and quarantine conflicts. Store JPEG digests and missing-attachment state separately. Fetch missing media from another replica even after the metadata has arrived. Bound repair batches and prioritize live traffic.
5. **Ordering.** Use a persisted logical clock advanced on receipt and before sending. Order by logical clock, author ID and author sequence. A reply sorts after the message it references. Wall time supplies display timestamps. Concurrent sends may settle into a different order after repair. Keep the visible row anchored by ID and make late unread messages discoverable. Apply edits to their original row. Only authors edit or remove previews. Each actor controls their own reaction. Use the same deterministic order for concurrent renames.
6. **Removal.** Apply signed removals before exchanging history, cancel pending transfers to removed accounts and deny further fetches. A leave takes effect locally immediately and propagates as a signed departure even if the owner is offline. Account deletion should queue departure before retiring the identity. Stop distributing new content to departed members. Already held copies remain. A partitioned sender may still reach a removed member before learning the change. Instant worldwide revocation would require sacrificing offline availability. Use a signed departure cutoff to reject new events from a former membership. For a forced removal, the creator records the last contiguous author sequence it has seen. A partitioned member’s later sends may be rejected on reconciliation. If the creator’s roster history is lost, keep the last verified roster for chat and freeze additions.

## Full history without a slow first open

At `20dc572` [device sync](../apps/node/src/store.rs) pages 100 changes at a time. [The client](../apps/mobile/useMailbox.ts) drains those pages and [rebuilds its local snapshot](../apps/mobile/mailbox.ts) by reading, parsing and sorting all messages. A virtualized list cannot remove that cost. Use the following as initial performance targets for both groups and DMs, then measure.

- **On joining**, bootstrap a summary, membership and the newest 50 messages. Resume interrupted backfill from any current member. Prioritize the newest available range, then fill older ranges into the account’s archive in bounded background batches. Keep signed event provenance for redistribution. Present the current edited content and respect existing removals. Full history covers retained content, not a guarantee that every replica still has every byte.
- **On the device**, load indexed conversation summaries first. Fetch 50 older rows when scrolling near the top and keep roughly 150–250 rows in memory around the viewport. Keep the rest in SQLite or fetch it on demand. Use a stable ordering tuple as the page boundary. Never offset into a changing list. Load a page around a quoted message directly. Keep one neighbor across boundaries for grouping. Fetch thumbnails as needed and original photos on open.
- **While live**, keep an independent local change cursor. Subscribe from the snapshot watermark before paging back so a concurrent send cannot fall between requests. Apply late events by stable ID even if they sort behind the current history boundary. Record missing ranges explicitly. When a missing range fills, invalidate affected cached pages without shifting the visible row.
- **On initial sync**, suppress backfill alerts and unread badges. Use the recipient’s membership grant in the original signed roster revision to distinguish live sends from pre-join history. A message created under an older roster without that recipient is history, even if discovered later. An ordinary outage for a continuing member is different. Preserve unread messages and coalesce delayed notifications rather than replaying a flood.

## Shared client behavior

- Key [conversation state](../apps/mobile/model.ts), drafts, replies, reactions, media, previews, navigation, notifications and unread state by conversation, with distinct direct and group keys. Keep a message’s author independent of its conversation. Group people need their own profile lookup, even if they are not contacts.
- Keep **Sent**, **Delivered** and **Read**. Sent means your own node stored it. Count the original recipient accounts once each. Delivered requires storage confirmation from all their nodes. Read requires a read receipt from each account. New members never affect old receipts. Departures do not manufacture receipts. Message details can show partial progress and departures. Solo sends stay at Sent.
- Keep typing short-lived. Suppress duplicates and expire stale indicators. Generate alerts on the recipient’s node only once per new unread item, using existing preview preferences and opaque unread entries. In preview mode, show **Jo in Trip ideas**. Otherwise use **New message**. Clear alerts across devices on read. Windows keeps its existing local notification path.
- Keep group traffic out of direct messages, including on clients without group support.

## Transcript and motion

In the Signal recording around **0:00** and **0:08–0:10**, an incoming photo starts with a colored name above the image, a caption below, then a separate message and a single low avatar. Around **0:02–0:03**, the next author restarts that pattern. Signal [computes the first name and last avatar independently](https://github.com/signalapp/Signal-iOS/blob/8bbac7867195482f5f91d51aa5f2d93d323adeda/Signal/ConversationView/Loading/CVItemViewState.swift#L368-L461) and [reserves avatar space even when hidden](https://github.com/signalapp/Signal-iOS/blob/8bbac7867195482f5f91d51aa5f2d93d323adeda/Signal/ConversationView/Components/CVComponentMessage.swift#L25-L37). Telegram [decides author visibility from the incoming message and its upper neighbor](https://github.com/TelegramMessenger/Telegram-iOS/blob/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/TelegramUI/Components/Chat/ChatMessageBubbleItemNode/Sources/ChatMessageBubbleItemNode.swift#L1958-L2037).

**Pepper adaptation**

- Compute runs once from the chronological transcript across platforms. A new author, date separator, system event or three-minute gap starts a run. Compare account IDs. Never infer the start of a run from the first recycled view. Use the same grouping for text and photos.
- On incoming rows reserve a fixed avatar gutter throughout the run. Start with a 28-point portrait and a 6-point gap on phones. Show the sender’s name on the first bubble and a bottom-aligned avatar or initials on the last. Single-message runs show both. Keep identity available on every message to screen readers and through message details. Choose a stable, theme-aware name color with a distinct text label for duplicate names.
- For a run-opening photo use a compact name strip attached above the edge-to-edge image. Keep the optional caption attached below. Clip the outside corners as one shape. Subsequent photos in that run omit the strip. Keep reactions outside the text bounds, clear of the avatar. Loading a photo or portrait must never change row geometry.
- Leave outgoing rows and the composer at their current widths. No sender gutter on your side. Capture the actual composer text and thumbnail frames, measure the final hidden row, animate once, then reconcile in place. Keep the existing [mobile flight](../apps/mobile/screens/MessageMotion.tsx), [Mac motion](../apps/desktop/macos/src/SendMotion.tsx) and [Windows composer](../apps/desktop/windows/src/chatComposer.tsx). If rotation, font scaling or panel changes invalidate the measurement, settle without rewrapping mid-flight. Respect reduced motion.
- The Duo rail and composer stay fixed as the floating group title recedes. Use the normal navigation buttons on iOS and Android, and preserve compact desktop navigation. Incoming typing, portraits, joins, read updates and late history should preserve the reader’s scroll anchor. On return to the latest messages, keep the last bubble aligned with the composer.

## Verification milestones

1. **Shipped in 0.20.0.** Turn the stale-backup experiment into a regression test. Repair a missing range in a DM, including a photo, after both sides restart. Verify duplicate suppression, no unread replay, sender rollback detection, and continued reads when the outbox is full.
2. **Covered by automated tests.** Three SQLite archives exchanged data through a local Iroh relay. With the creator offline, two members without direct contact grants exchanged text and a captioned JPEG. The author went offline and the forwarding member restarted. The returning creator recovered the original bytes and the response from the forwarding member. An outside account replaying a valid request was denied. The full recovery test also passed with both non-creators sharing one node. Repeating the complete outage scenario across physical hosts remains open.
3. **Verified locally.** Ten isolated nodes each submitted a message during a relay outage. After reconnection, each had the same ten messages and nine unread. An eleventh account had no access. Still test two independently connected partitions. Check ordering, edits, replies, reactions, badges, one alert per new item and no delivery to known removed members. Try concurrent attempts to take the tenth seat and a removal during a partition.
4. Join a group with 100,000 messages, including old solo photos and edited captions. Measure first usable frame, bytes fetched and peak memory. Verify concurrent live sends, jumps to historical replies, stale page recovery and no history alerts. Capture text and captioned-photo sends at narrow Duo, phone and desktop widths with large text and an incoming message mid-flight.

**Remaining tradeoff for review.** Favor continued messaging during outages, accepting that disconnected replicas can learn about a removal late. If immediate removal is essential, require fresh membership confirmation before sending and accept a pause during a partition.
