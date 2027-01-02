# Bot API reference

A bot runs a program called a worker. It connects to the owner's Pepper node, receives events and sends replies over the same stream. The node chooses the chat for each reply. A worker can also [alert its owner](#proactive-owner-alerts) or [post in a group](#group-updates) with permission.

[Build your first bot](https://docs.peppermessenger.com/bots/v1/start.md#your-first-bot) · [JSON Schema](https://docs.peppermessenger.com/bots/v1/schema.json) · [Test conversations](https://docs.peppermessenger.com/bots/v1/fixtures/exchange.json)

## Connect

Use an Iroh client that supports custom relays, peer verification, ALPN and bidirectional streams. Only **one worker per bot** can be connected at a time.

1. Take the hosting node's public ID from a trusted source. The examples read `PEPPER_NODE_ID` as 64 lowercase hexadecimal characters and `PEPPER_BOT_TOKEN` as an opaque secret. Keep tokens out of URLs, logs and prompts.
2. Create a local endpoint with public discovery off. Configure the [relays](#relays) on the endpoint and pass them as address hints for the node. Iroh can use direct UDP or a relay.
3. Connect with ALPN `pepper/bot/1`. Complete the handshake and check both the remote endpoint ID and the negotiated ALPN. On a mismatch, disconnect. Never send the token in early data.
4. Open one bidirectional stream from the worker, send `auth` and wait for `ready`. The token identifies the bot.

### Relays

When `PEPPER_RELAY_URLS` is unset, use these relays in order. Keep the trailing dot in each hostname.

```text
https://use1-1.relay.n0.iroh.link./
https://usw1-1.relay.n0.iroh.link./
```

For a custom route, set a comma-separated list such as `https://one.example.org/,https://two.example.org/`. Trim whitespace around each entry and keep the order. Reject empty lists, empty entries, malformed URLs, credentials, queries, fragments and non-HTTPS schemes. If a custom route fails, retry only the configured relays.

### Framing and timing

Each frame is one UTF-8 JSON object followed by a line feed (`0x0a`). Escape line breaks in strings. Omit blank lines, duplicate keys and unknown request fields. Field order doesn't matter.

Buffer **bytes** through the line feed before decoding. A read can split a character or contain several frames. Enforce the size limit while buffering and discard partial frames on disconnect.

| Limit | What to do |
| --- | --- |
| 65,536 bytes per frame | Count encoded JSON bytes before the line feed. |
| 10 seconds to authenticate | Open the stream and send `auth` immediately. |
| 60 seconds between worker frames | After 15 idle seconds send `{"type":"ping"}`. Expect `{"type":"pong"}`. |
| 5 minutes per event | Finish with `ack`. Pings, media transfers and activity updates don't extend this deadline. |

Keep reading while waiting for a receipt. An event can arrive before a pong or the confirmation of an independent post. Match each response to its request and keep the current event pending until `acked`.

## One exchange

Here Basket answers a direct message. Each line is a separate frame. The token and IDs are examples. Basket uses the SHA-256 digest of the UTF-8 event ID as its reply key.

**Worker → node**

```json
{"type":"auth","token":"pepper_demo_only_1"}
```

**Node → worker**

```jsonl
{"type":"ready","botId":"bot1","capabilities":["reply","ack","notify","post","photo","reactions","delivery","typing"]}
{"type":"event","eventId":"a942ac01-671d-4a65-a58a-482bc209d951","kind":"dm","owner":true,"chatId":"chat1","senderId":"user1","messageId":"msg1","text":"Where is the milk?\n🥛"}
```

**Worker → node**

```json
{"type":"reply","eventId":"a942ac01-671d-4a65-a58a-482bc209d951","requestId":"4e77bd03acbea18a8548f03795d3fd14c1fe0c81b7fb3c116ca8caabc86d90df","text":"Milk is in aisle three, next to the yogurt."}
```

**Node → worker**

```json
{"type":"replied","eventId":"a942ac01-671d-4a65-a58a-482bc209d951","requestId":"4e77bd03acbea18a8548f03795d3fd14c1fe0c81b7fb3c116ca8caabc86d90df"}
```

**Worker → node**

```json
{"type":"ack","eventId":"a942ac01-671d-4a65-a58a-482bc209d951"}
```

**Node → worker**

```json
{"type":"acked","eventId":"a942ac01-671d-4a65-a58a-482bc209d951"}
```

The node sends **one pending event** at a time. For each message, either send one reply, check both IDs in `replied` and then acknowledge, or send `ack` alone to skip it. Check the event ID in `acked` before advancing. If a receipt goes missing, follow [recovery](#recovery).

## Capabilities

Check `ready.capabilities` on every connection. It lists operations the node supports. The node also checks the bot's current [access settings](https://docs.peppermessenger.com/bots/v1/start.md#who-can-use-your-bot) on each request.

| Capability | How to use it |
| --- | --- |
| `reply`, `ack` | Require both for the [message exchange](#one-exchange). |
| `delivery`, `typing` | [Confirm a direct message and show activity](#delivery-and-typing). |
| `typing.group.v1` | [Show progress privately](#delivery-and-typing) to the person who mentioned or replied to the bot. |
| `notify` | [Send a private alert](#proactive-owner-alerts) to the hosting node owner. |
| `post` | [Publish a group update](#group-updates) to a configured destination. |
| `edit`, `delete` | Request each operation in `auth.capabilities` to [manage group posts](#edit-or-delete-a-group-post). |
| `editNotify` | With `edit`, send an alert for a changed post. |
| `reactions` | Include `reactions` in `auth.capabilities` to [receive feedback](#reaction-feedback). |
| `ui.v1` | Request `ui.v1` to [publish views and receive actions](#publishing-an-interface). |
| `ui.apps.v1` | With `ui.v1`, add [native controls and motion](#native-controls-and-motion), [menus, prompts and feedback](#menus-prompts-and-feedback) and [illustrated articles](#building-a-view). |
| `ui.activity.v1` | With both UI capabilities, add [read positions, local segments and tab notices](#tab-activity). |
| `ui.personal.v1` | With all three UI capabilities, receive [account routes](#accounts) for private tabs and notices. |
| `ui.direct.v1` | With `ui.personal.v1` and its prerequisites, update [live cards in a direct chat](#direct-cards) after someone messages the bot. |
| `ui.group.v1` | With `ui.v1` and `ui.apps.v1`, declare a [shared group app](#shared-group-apps) and receive approved tab addresses. |
| `ui.groupChanges.v1` | With `ui.group.v1`, `ui.activity.v1` and their prerequisites, request [shared tab alerts](#shared-tab-alerts) when a member edits a tab. |
| `ui.instances.v1` | With `ui.v1` and `ui.apps.v1`, publish related tabs, [local search and entry](#local-search-and-entry), and private selection feedback. |
| `ui.packs.v1` | With `ui.v1` and `ui.apps.v1`, upload [app data packs](#app-data-packs) before publishing a pinned collection. |
| `ui.tiles.v1` | With `ui.activity.v1`, `ui.apps.v1` and `ui.v1`, publish [illustrated buttons and searchable grids](#tile-buttons). |
| `photo` | [Send a JPEG](#owner-photos) to the owner. |
| `photoPng` | With `photo`, send a [transparent PNG](#owner-photos) to the owner. |
| `ownerPhotos` | Set `ownerPhotos` to `true` in `auth` to [receive owner photos](#receiving-owner-photos). |
| `ownerVoice` | Request in `auth.capabilities` to [receive owner voice messages](#owner-voice-messages) with the host's permission. |
| `ownerTimes` | Request in `auth.capabilities` for [timestamps](#owner-event-times) on owner DMs and actions. |

For example, to receive reactions and manage group posts, send this instead of the simple `auth` frame. Send only one `auth` per connection.

```json
{"type":"auth","token":"pepper_demo_only_1","capabilities":["reactions","edit","delete"]}
```

## Personal apps

One worker can give each assigned local account a separate app. Imagine two shoppers opening Basket. One checks off milk and sees the change on both phone and laptop. The other still has milk on the list. Their devices need no individual registration with the worker.

### Enable access

On Pepper Node 1.1.16 or later, the host can [enable Personal apps](https://docs.peppermessenger.com/bots/v1/start.html#personal-apps). Each eligible account must be assigned under **Contacts**, have access to direct messages and leave the bot unblocked. The owner requires **Owner alerts**. Other accounts on that same node require **Personal apps**, which starts off. A group invitation or imported contact cannot grant app access.

Request all four capabilities. Check for all four in `ready` on each connection before waiting for accounts. If any are missing, stop the personal app. Never substitute `owner` or a group destination.

```json
{"type":"auth","token":"pepper_demo_only_1","capabilities":["ui.v1","ui.apps.v1","ui.activity.v1","ui.personal.v1"]}
```

### Accounts

The node sends `accounts` immediately after `ready` and again whenever eligibility changes. Saving a changed access policy disconnects the worker. After confirming the change, reconnect and wait for a fresh snapshot. Each frame **replaces the entire list**, even when empty. It includes only accounts authorized for this bot. The order can change. Read snapshots even while waiting for a publication receipt or an acknowledgment. An `accounts` frame has no event ID and needs no response.

```json
{
  "type": "accounts",
  "accounts": [
    {"senderId":"shopper1","target":"cnp_0123456789abcdef0123456789abcdef","owner":true},
    {"senderId":"shopper2","target":"cnp_fedcba9876543210fedcba9876543210","owner":false}
  ]
}
```

- **Identity.** Within a trusted node, key the worker’s data by `(botId, senderId)`. The opaque sender ID matches the account’s direct messages. Devices paired to one account share it. Never choose an account by list position, display name or form input.
- **Permission.** Use the current `target` from that row to publish or withdraw a tab and to send a notice for it. The node checks access again on each request. Treat the route as sensitive. Keep it out of UI, logs and links. The route also accepts [live direct cards](#direct-cards) after an eligible DM and separate negotiation. It cannot send arbitrary messages, keyboards, photos or group posts.
- **Revocation.** If a row disappears or its target changes, cancel work for the retired target, including unsent alerts and retries. Discard its live revisions. If the same sender later returns, use a new publication with the current route. Never replay a pending alert or move a request to another route. Receipts cover the original target and grant. Even switching from `owner` to the same owner’s `cnp_` route requires a fresh request ID. A stale target can produce `rejected` with `forbidden`.

### Follow a tap

In this extended example, Basket can watch stock at a store. Here it publishes a page for just the second shopper. Both accounts can use the view ID `basket`. Keep revisions, cursor, pending publications and action results separate per account and live view. Before sending or replaying a saved request, verify that its target still matches the sender’s current route.

```json
{"type":"ui","target":"cnp_fedcba9876543210fedcba9876543210","notify":false,"view":{"id":"basket","surface":"tab","title":"Basket","appOnly":true,"cursor":1,"fallback":"Milk is sold out.","blocks":[{"type":"button","label":"Watch milk availability","actionId":"watch.milk"}]},"requestId":"aeb025dcab21bb0e663c7d4409bdcedc4396cb157dbac363d12791938527c298"}
```

With `ui.personal.v1`, direct actions and read events identify the account with `senderId`, `target` and `owner`. Direct actions omit `actorGrant`. Group actions keep their [separate audience rules](#actions-and-audience).

```json
{"type":"event","kind":"action","owner":false,"senderId":"shopper2","target":"cnp_fedcba9876543210fedcba9876543210","chatId":"chat2","surface":"tab","viewId":"basket","revision":1,"actionId":"watch.milk","fields":{},"seenCursor":1,"eventId":"ef434e66-9aeb-47d0-a093-8464246b5580","requestId":"c141935c-a978-4134-9f9e-31ece929a0b3"}
```

Match the sender, route and owner flag against the latest snapshot. Check the action and revision against that account’s current view. Record the watch once by event ID, then [acknowledge](#one-exchange). If access changes before you handle a pending event, skip its effect and still acknowledge it on the live stream. To show a private toast, use the same route and copy the action’s request ID into [feedback](#menus-prompts-and-feedback).

```json
{"type":"appNotice","target":"cnp_fedcba9876543210fedcba9876543210","viewId":"basket","notify":false,"text":"Watching milk availability","feedback":{"kind":"toast","text":"Watching milk availability","requestId":"c141935c-a978-4134-9f9e-31ece929a0b3"},"requestId":"66f48c21533c3a9661acfd483e552fce3d73818d85ca5393529ecad8e5e48cb5"}
```

When the shop restocks milk, update the page silently and send a [tab notice](#alert-without-replacing-the-page) only to a still-authorized watcher. Keep the highest read position per live tab for the account.

```json
{"type":"event","kind":"seen","eventId":"fc8fba08-9f03-46c6-a584-38455fa8221b","owner":false,"senderId":"shopper2","target":"cnp_fedcba9876543210fedcba9876543210","viewId":"basket","revision":2,"seenCursor":2}
```

### Direct cards

A person can message a delivery bot once, then watch a single card change as their delivery progresses. Request all five capabilities and check `ready` on every connection.

```json
{"type":"auth","token":"pepper_demo_only_1","capabilities":["ui.v1","ui.apps.v1","ui.activity.v1","ui.personal.v1","ui.direct.v1"]}
```

For example, this delivery bot has one assigned reader.

```json
{"type":"accounts","accounts":[{"senderId":"user2","target":"cnp_91df7ac1025b438fa54a9eec51ba20ad","owner":false}]}
```

Wait for a `dm` that carries a `target`. Match its `senderId`, `target` and `owner` against the latest [accounts](#accounts) snapshot. A roster entry alone cannot start a conversation. The sender must have had this same grant when they sent the DM. If the event lacks a target, use the ordinary reply flow or skip it. Never guess a route.

Parcel uses fictional tracking numbers in sample mode. Here the sender tries the standard delivery. Use `1Z8A3V620349274321` to simulate a weather delay. Both samples run without carrier requests.

```json
{"type":"event","eventId":"a942ac01-671d-4a65-a58a-482bc209d952","kind":"dm","owner":false,"senderId":"user2","chatId":"chat2","messageId":"msg2","target":"cnp_91df7ac1025b438fa54a9eec51ba20ad","text":"1Z8A3V620349273456"}
```

Publish a `message` view to that exact route, even for the host. Give each delivery an opaque view ID. Acknowledge the DM by event ID after receiving `published` or after persisting the exact pending publication for reliable retry. Keep updates scoped to the sender and route. Use the same view ID to update in place, a new request ID for each change and the original request ID for an identical retry.

```json
{"type":"ui","target":"cnp_91df7ac1025b438fa54a9eec51ba20ad","requestId":"1a879d276b062cd6d9a943f7201ebf942eca69be993a2211cca4dcb860a17f95","notify":false,"view":{"id":"delivery.1","surface":"message","title":"On the way","fallback":"In transit","blocks":[{"type":"text","text":"UPS (sample) · •••• 3456"},{"type":"text","text":"In transit"},{"type":"button","label":"Stop tracking","actionId":"stop"}]}}
```

Use `notify:true` for milestones. Mute and preview preferences apply. A preview may show the card’s `fallback`, so choose a short, non-sensitive summary of up to 256 UTF-8 bytes. Handle button [actions](#follow-a-tap) on the same personal route. Offer a way to stop further updates. To remove a live card, use `withdraw` with its `target`, `surface:"message"` and `viewId`.

Cards are [bounded views](#keep-a-message-in-history). This capability grants no archived messages, keyboards, group posts or raw notifications. Moving the conversation to App only retires its direct cards. After reverting to Chat or regaining access, wait for another eligible DM. Discard work for any retired route and acknowledge in-flight events without applying them.

## Shared group apps

A group creator can approve a shared workspace when adding an app, or from the member profile later. Only the creator who hosts the worker can do this. The worker gets a route for shared tabs. It can’t use that permission to post chat messages, send arbitrary notifications or hide Chat. Members can opt into [shared tab alerts](#shared-tab-alerts). Joining a group does not grant personal app access.

### Declare an app

Request `ui.group.v1` with `ui.v1` and `ui.apps.v1`. Also request `ui.instances.v1` if members should be able to create several lists. Check the echoed capabilities in `ready` on each connection. A node that omits `ui.group.v1` cannot accept a declaration. Use your existing chat flow there.

```json
{"type":"auth","token":"pepper_demo_only_1","capabilities":["ui.v1","ui.apps.v1","ui.group.v1","ui.instances.v1"]}
```

When the node accepts `ui.group.v1`, the next worker frame must be one `groupApp` within ten seconds. If you also negotiated personal apps, expect the initial `accounts` frame before the group snapshot. The declaration advertises the app without authorizing any group.

```json
{"type":"groupApp","viewId":"shopping","name":"Lists","description":"Shop together in a shared grocery list.","instances":true,"creation":{"label":"List name","placeholder":"Groceries","submit":"Create shared list"}}
```

Use a stable tab ID. The name takes 1–80 UTF-8 bytes and the description takes 1–512. Trim both and exclude control characters. For one fixed tab omit `instances` and `creation`. For multiple tabs, check for `ui.instances.v1` before sending `instances:true`. The optional `creation` object offers to name the first tab during setup. Supply all three strings, each 1–80 trimmed UTF-8 bytes. The placeholder is a suggestion. Confirming a blank name accepts it. Skipping naming sends no name.

### Read the route snapshot

The answer is a complete `groupApps` frame. It may start with an empty `destinations` array. Expect a new snapshot when approvals change, even while processing another event. Do not acknowledge snapshots.

```json
{"type":"groupApps","destinations":["cga_0123456789abcdef0123456789abcdef"],"initialNames":{"cga_0123456789abcdef0123456789abcdef":"Groceries"}}
```

- Use only current `cga_` addresses. Keep them private to the worker. Each belongs to one app installation in one group. Cancel queued changes and stop publishing when its address disappears.
- Consume an optional `initialNames` entry once when initializing that installation. Save the result durably. Reconnection can replay the entry after someone has renamed a list.
- The optional `previous` map links a new `cga_` address to a still-authorized `cng_` address. On explicit approval the node can move a matching tab in place, including a pending tab. The prior tab must belong to the same bot, membership and view ID. For a single fixed tab, its title must also match. Turn off an active App only mode before migration. Migrate the existing data exactly once before repainting. Keep its name. Stopping posting permission retires the old address independently.
- After reconnecting, send the identical declaration and wait for the current snapshot. Disconnecting alone preserves approval. A changed declaration, a session without this capability, removal of the bot or revoked access can invalidate existing grants. A later approval gets a fresh address.

### Publish and rename tabs

A single fixed tab must use the declared ID and exact title. With `instances:true`, the first tab keeps the declared ID while its title can change. Give each additional tab a stable, distinct ID and set `instanceOf` to the first ID. Keep the first ID reserved even if its tab is archived. Send `notify:false` and omit `appOnly`. The creator already approved the workspace, so members can open a published tab without a second review.

```json
{"type":"ui","target":"cga_0123456789abcdef0123456789abcdef","requestId":"1111111111111111111111111111111111111111111111111111111111111111","notify":false,"view":{"surface":"tab","id":"shopping","title":"Groceries","fallback":"Add a grocery item","blocks":[{"type":"quickAdd","id":"find","field":"item","actionId":"add","placeholder":"Search or add","allowCustom":true,"options":[{"label":"Milk","aliases":["dairy"],"detail":"One bottle"}],"recent":["Oats"]}]}}
```

```json
{"type":"ui","target":"cga_0123456789abcdef0123456789abcdef","requestId":"2222222222222222222222222222222222222222222222222222222222222222","notify":false,"view":{"surface":"tab","id":"list.2","instanceOf":"shopping","title":"Picnic","fallback":"Pack fruit","blocks":[{"type":"text","text":"Pack fruit"}]}}
```

Use `withdraw` with the actual `viewId`. Withdrawing any instance, even the first, removes just that tab. The group creator can uninstall the workspace separately. Withdrawing the only tab of a fixed single-tab declaration also retires its address. Never repurpose one list’s ID for another. Personal apps can also use `instanceOf` with `ui.instances.v1` on an existing personal route, independently of group access.

### Handle a shared action

Both `target` and `destinationId` identify the shared address. Require equality and match it to your latest snapshot. `viewId` identifies the specific tab or keyboard. All shared callbacks have `owner:false`. Keep actions scoped to the current list and deduplicate by `eventId`.

```json
{"type":"event","kind":"action","eventId":"97779347-d660-4145-97b6-b5291f56a693","requestId":"af687cbf-a9f3-49ba-8a65-5dfce68975a0","owner":false,"senderId":"shopper1","chatId":"group1","target":"cga_0123456789abcdef0123456789abcdef","destinationId":"cga_0123456789abcdef0123456789abcdef","actorGrant":"cua_0123456789012345678901234567890123456789012","viewId":"shopping","surface":"tab","revision":1,"actionId":"add","fields":{"item":"2 pears"}}
```

Use the action’s temporary `actorGrant` only for a quiet private keyboard. With `ui.instances.v1`, include `feedbackOnly:true` to show a temporary result without a lasting keyboard. Use one text block, omit `open` and `menu`, and echo the action’s request ID in `feedback` within 60 seconds.

```json
{"type":"ui","target":"cua_0123456789012345678901234567890123456789012","requestId":"3333333333333333333333333333333333333333333333333333333333333333","notify":false,"view":{"surface":"keyboard","id":"result","title":"Lists","fallback":"Pears added","feedbackOnly":true,"blocks":[{"type":"text","text":"Pears added"}],"feedback":{"kind":"toast","text":"Pears added","requestId":"af687cbf-a9f3-49ba-8a65-5dfce68975a0"}}}
```

After creating a tab, publish it first. Then include its exact `selectViewId` in private `feedback` for the same bot and address. Only the device awaiting that request should switch. For a personal app, attach feedback to the personal tab instead. Acknowledge the original action as usual.

### Shared tab alerts

To let members hear about changes by others, request `ui.groupChanges.v1` with `ui.v1`, `ui.apps.v1`, `ui.group.v1` and `ui.activity.v1`. If the node omits it from `ready`, leave out `changeEventId` and keep publishing silent tabs.

When a tab action changes shared data, echo its `eventId` as `changeEventId` on the changed tab’s `ui` frame before acknowledging the action. Keep `notify:false`. Increase `view.cursor` with each edit so a member who already saw the change on a paired device can avoid a later alert. For example, after the action above, publish the updated list.

```json
{"type":"ui","target":"cga_0123456789abcdef0123456789abcdef","requestId":"5555555555555555555555555555555555555555555555555555555555555555","changeEventId":"97779347-d660-4145-97b6-b5291f56a693","notify":false,"view":{"surface":"tab","id":"shopping","title":"Groceries","cursor":2,"fallback":"2 pears","blocks":[{"type":"text","text":"2 pears"}]}}
```

- Only a pending action from that same tab qualifies. Send the update within 60 seconds. Reuse the entire frame, including the request ID, on retry. A missing, expired or already consumed event leaves the repaint silent. An unchanged tab also consumes the event. Leave the field out of refreshes, no-ops and changes initiated in chat.
- The node waits 45 seconds after the latest qualifying change to that tab. It sends at most one alert for the whole burst and excludes everyone who edited. New members and people who left and rejoined do not inherit a pending alert. Withdrawing the tab, replacing that revision silently or losing access cancels delivery.
- Members can turn alerts on for the tab. Muting the conversation silences them. Tapping a preview opens the tab. A generic notification can open Pepper without a destination. Updated previews use the tab title, such as “Groceries updated”, without the item names. Keep titles suitable for previews. The worker cannot choose the recipients, send an `appNotice` to this address or write to group chat with this permission.

### Local search and entry

Try the [Python packing list](https://docs.peppermessenger.com/bots/v1/examples.md#native-collections-in-python) to compose a tab with local search, editable tiles and instant moves. The example emits the same v1 blocks you can send from any language.

With `ui.instances.v1`, use `quickAdd` as the first top-level block of a tab. The example above includes every required field. Supply `allowCustom:true`, an array of recent strings and an array of options. Each option has a `label` and optional `aliases`, `detail` and `value`. The device filters locally. Selecting an option submits its value or label. Choosing a recent item submits that string. Entering a custom line submits it only after confirmation. The action carries only the declared field. Other buttons never submit the search text. Use trimmed lines up to 4,096 UTF-8 bytes without control characters. Labels, aliases, details and placeholders allow 256 bytes each. The normal view size limit applies. Older group peers receive the tab fallback in place of this control.

The app supplies its own search data and behavior. IDs are opaque. Keep the tab ID, search ID, field and action stable across refreshes so the client can retain focus and drafts.

Add a nonempty `collection` object to `quickAdd` for any of these options. Negotiate `ui.apps.v1` and `ui.instances.v1` with `ui.v1`. Omit unused keys.

| Key | Meaning |
| --- | --- |
| `pack` | Lowercase SHA-256 of the exact uploaded bytes. Requires `ui.packs.v1`. Keep useful inline options for offline use and initial load. |
| `quantity` | Field ID of the tile editor that accepts amounts. |
| `descriptions` | Set to `true` for local parsing and completion of an amount, name and optional colon-delimited detail. Validate the submitted string on the worker. |
| `moves` | Set to `true` to preview moves between grids. |
| `secondaryCaption` | Optional caption to insert on the first move into an empty secondary grid. Requires `moves:true`. Use 1–128 UTF-8 bytes. |

#### Quick quantity choices

On a tab with [tile buttons](#tile-buttons), set `collection.quantity` to the exact `tile.edit.prompt.field`. Give the active tile a simple amount and keep its prompt current. The [camera example](https://docs.peppermessenger.com/bots/v1/examples.md#native-collections-in-python) uses `bodies`. A count change sends the tile edit action with just that field. If more than one active tile could match, use the full editor. To offer choices after a restore, return one matching enabled primary tile with the editor in a newer revision.

#### Instant tile moves

After search, put active buttons in a primary grid and reusable buttons in a secondary grid. Omit empty grids and their captions. Each visible grid may have a preceding caption. Set `style:"primary"` and `tile.move:"secondary"` on active buttons. Reverse those values for reusable buttons. A shelf is a section containing a grid. Its shortcuts omit style and use `tile.move:"primary"`.

Use `collection.moves:true` and a destination on each participating tile. For stable restore positions, give all participating tiles a presentation-only `tile.order` from 0 to 1,000,000. In the primary grid, a restored tile follows existing entries of equal order. Without a key it appends. Keep the worker’s final sort consistent. Give each button a unique action ID and change it when the operation changes. The client only previews a move. The worker validates the event, saves the change once and publishes the updated tab. An action ID or caption never enables this behavior on its own.

#### App data packs

Use the same authenticated bot stream and target as the tab. Include `ui.v1`, `ui.apps.v1` and `ui.packs.v1` in auth and check ready. Use the appropriate account or group snapshot before choosing a route. Upload before publishing a view with a new digest.

1. Encode the complete pack once as UTF-8 JSON, 1 to 4,194,304 bytes. Hash those bytes with SHA-256. Reformatting the document changes its digest.
2. Send one `pack` frame with `target`, `pack` (64 lowercase hexadecimal characters), `size` (total bytes), `offset` (zero initially) and `data` (standard padded Base64). Each decoded chunk is 32,768 bytes except the last, which contains exactly the remainder. Keep one upload in flight.
3. Wait for a `pack` response with matching target and digest. Its offset is the next byte, or the total size for an already stored pack. Buffer any interleaved event and process route snapshots. Stop at the total. On disconnect restart from byte zero after authenticating and verifying the route again. Retry busy and unavailable responses with backoff. Correct invalid content or authorization failures before retrying.
4. Send a normal `ui` publication with the digest in `view.blocks[0].collection.pack`. A confirmed upload alone grants no view access. Change content by publishing a new digest and revision. To roll back, repeat the upload and publish the prior digest in a fresh revision.

The node stores up to 16 packs per bot per account and can evict the oldest unreferenced pack. Keep a worker copy. Use packs only for data all authorized readers of that view may see. Readers obtain chunks from their paired node through the approved current view and revision. Devices verify the digest and schema before using the pack. Unavailable or invalid data leaves inline search usable. No arbitrary asset URLs or executable code are supported.

**Version 1 format.** The root has `version:1`, required `rows` and optional `art` and `policy`. See [the frame schema](https://docs.peppermessenger.com/bots/v1/schema.json) under `$defs.appPack`. Reject unknown keys and nulls. Byte budgets, mask decoding and cross-references require additional validation.

| Data | Rules |
| --- | --- |
| Rows | 1–8,192 objects. Each needs a unique stable `id` and a `label` to display and submit. Optional `aliases` and `related` arrays allow 32 entries each. Each related ID must resolve to a row. |
| Ordering and grouping | Optional integer `rank` from 0 to 1,000,000, smaller first, defaults to array order. `group` collects related items. `tile` can merge similar prefix suggestions while preserving distinct complete names. |
| Keys | Row IDs, groups, tile keys and artwork IDs use 1–64 ASCII letters, digits, underscores or hyphens. Avoid `constructor`, `prototype` and `__proto__` in IDs and map keys. |
| Terms | Labels, aliases and policy terms use 1–96 UTF-8 bytes, trimmed with no control characters. |
| Art | Dictionary of up to 4,096 [tile masks](#tile-buttons). A row’s optional `art` points to a key in it. |
| Matching policy | Up to 256 terms per list. `qualities` marks descriptors, `units` measurement terms and `quantityUnits` chip units. `unitPhrases` protects complete phrases from unit splitting. `uncertain` discourages automatic completion and `connectors` guards against combining separate entries. |
| Artwork policy | `initials` maps individual uppercase A–Z letters to art keys. `artAliases` maps up to 8,192 additional spellings to art keys. Every target must exist. These mappings do not change item identity. |

For naming, a top-level tab input can specify `submitActionId` to trigger an ordinary enabled button on Return. The button must appear directly in the tab and cannot require confirmation or be destructive. A blank optional input may be absent from `fields`. A menu prompt with a placeholder can specify `allowEmpty:true` to receive an explicit empty string after confirmation. Keep suggestions in placeholders so the user can start typing without clearing text.

## Publishing an interface

Opt in with `"capabilities":["ui.v1"]` in `auth`. Wait for `ui.v1` in `ready` on every connection. Keep plain commands for people on older clients. Without negotiation, skip interface frames. Never turn a failed personal delivery into a group post.

Choose a surface for each publication. Every surface accepts the same native controls.

| Surface | When to use it | What an update does |
| --- | --- | --- |
| `tab` | A feed, work queue, dashboard or other page beside Chat, or a standalone app. | Replaces the page in place. No chat post. A group creator approves the tab. Participants can return to their last chosen tab across paired devices. |
| `message` | A time-specific card such as a poll, article or incident. | Revises the card at its original position. Use a different ID for a new item. |
| `keyboard` | Shortcuts, a ballot or a form. | Revises a panel available from the keyboard button inside an empty composer. A private follow-up can request that the panel open once. |

For example, a shopping bot can publish this list to a group. In this example a member can ask for a restock alert without sending a chat message.

```json
{
  "type": "ui",
  "requestId": "3e0b01d790f584613928a281ca26b4a9dbee6cc19068198593c7d95cff4100a5",
  "target": "cng_0123456789abcdef0123456789abcdef",
  "notify": false,
  "view": {
    "id": "basket",
    "surface": "tab",
    "title": "Basket",
    "fallback": "Bread is available. Milk is sold out.",
    "blocks": [
      {"type":"text","style":"title","text":"Bread"},
      {"type":"text","style":"success","text":"In stock · Aisle one"},
      {"type":"divider"},
      {"type":"text","style":"title","text":"Milk"},
      {"type":"text","text":"Sold out · Next delivery this afternoon."},
      {"type":"button","actionId":"watch.milk","label":"Alert me if it’s back today"}
    ]
  }
}
```

The node returns `{"type":"published","requestId":"…","revision":1}`. It accepted the view. A participant might still need to approve it. For a refresh, keep the target, surface and view ID. Send the complete next view with a fresh request ID. To remove it send `withdraw` with `requestId`, `target`, `surface` and `viewId`. For both operations use a unique request ID of **64 lowercase hexadecimal characters**. Persist the request before sending. Replay its exact body and key after a lost receipt.

A `rejected` response includes the request ID and a code of `invalid` or `forbidden`. Workers negotiating `ui.instances.v1` receive `capacity` when exceeding the eight-control or 150 KiB combined limit for that audience. Check your content or permission before retrying. Never guess another target. Treat a malformed frame separately under [Errors](#errors).

### Actions and audience

When someone submits a button, menu action or form, Pepper moves the conversation up in that person's Chats. For example, adding milk to a shared list moves the group up for the shopper. It adds no unread count and sends no notification. Use [shared tab alerts](#shared-tab-alerts) separately to notify other members.

The person's home node records the time of an accepted action and shares it with their paired devices as `interactedAt` on that view (Unix milliseconds). The worker cannot set this time. Opening a tab, searching locally, reading, refreshing the view or retrying the same request leaves it unchanged.

For a group hosted elsewhere, the shopper's node waits for the group host to confirm acceptance before using the original submission time. A refusal, an expired request or a host too old to confirm acceptance leaves the order unchanged. Acceptance means the node queued the action for the worker. Publish the result so the shopper can see whether the change succeeded.

A button sends the worker an event. Here a member has asked about milk.

```json
{
  "type": "event",
  "kind": "action",
  "eventId": "e408c0d2-f389-4898-9957-dfee86aa53c1",
  "owner": false,
  "chatId": "group1",
  "senderId": "user1",
  "destinationId": "cng_0123456789abcdef0123456789abcdef",
  "surface": "tab",
  "viewId": "basket",
  "revision": 1,
  "actionId": "watch.milk",
  "fields": {},
  "actorGrant": "cua_0123456789012345678901234567890123456789012"
}
```

Check the destination, sender, action, revision and submitted values against your own policy. Deduplicate by `eventId`. Record the result durably before you [acknowledge](#one-exchange). A tap submits the visible form values as strings, including `"true"` or `"false"` for toggles. Treat all values as untrusted. Only request fields you need. A worker receives no composer draft or keystrokes.

Choose exactly one target for each view.

- `owner` publishes to the hosting owner's private chat. It requires assignment to the owner, direct messages and owner alerts. This shortcut always refers to the host owner.
- A [personal target](#accounts) addresses one authorized local account’s tab or a [direct card](#direct-cards) in an eligible conversation. Use the latest route even when the participant is the owner.
- An authorized [group destination](#group-updates) publishes for the group. This is the usual choice for a group bot.
- Copy the event's `actorGrant` into `target` to address just the participant in the same conversation. For example, privately confirm the request, then publish a personal alert when the shop restocks milk. An actor grant is sensitive. It expires after 24 hours and can stop working sooner if access changes. Do not publish it, log it or treat a sender ID as a grant. Use this target for a message or keyboard only.

```json
{
  "type": "ui",
  "requestId": "975a2a1373bef6771030dbeca72b629dc97a36b05954db6d3bf7e77fe4c89d03",
  "target": "cua_0123456789012345678901234567890123456789012",
  "notify": false,
  "view": {
    "surface": "message",
    "id": "milk.watch",
    "title": "Milk",
    "fallback": "We'll let you know if milk comes back in stock today.",
    "blocks": [
      {"type":"text","text":"We'll let you know if milk comes back in stock today."},
      {"type":"button","actionId":"stop.milk","label":"Cancel alert"}
    ]
  }
}
```

Keep routine refreshes silent. Set `notify:true` on a meaningful event. The audience follows the target, subject to each person's alert preferences. Reusing the original request ID on retry avoids a second signal. Use `open:true` inside a personal keyboard view only in direct response to an action within five minutes. The client decides whether to open it. Always let someone continue from the keyboard button.

### Open directly into an app

Use `appOnly:true` on a public `tab` when the entire workflow fits on one page. Include a way to reach every important action on the page itself. For example, this personal reader offers subscription management, saved items and an article even when the chat composer is absent.

```json
{
  "type": "ui",
  "requestId": "37ec8592d158b2cde721d1ade8e0dd7176c9df11525baa39ae603474d3a753b1",
  "target": "owner",
  "view": {
    "id": "reader",
    "surface": "tab",
    "appOnly": true,
    "title": "Feeds",
    "fallback": "The return of the night train",
    "blocks": [
      {"type":"row","blocks":[
        {"type":"button","actionId":"feeds","label":"Subscriptions"},
        {"type":"button","actionId":"saved","label":"Saved"}
      ]},
      {"type":"button","actionId":"add","label":"Add feed"},
      {"type":"divider"},
      {"type":"text","style":"title","text":"The return of the night train"},
      {"type":"link","label":"Read article","url":"https://example.org/trains"}
    ]
  }
}
```

For `owner` or a [personal target](#accounts), opening the bot goes straight to this app. Publish a replacement view with the same ID to show a form, return to the list or load the next page. A refresh can notify the reader without creating a message. Keep navigation state in the worker, including a route back from each form.

For a group destination the same flag offers a choice. Only the group creator can choose **App only** in group settings. They can confirm directly without adding a tab first. **Restore chat** brings back the existing conversation and keeps previously added tabs. An app opened directly returns to the list of available apps. Adding a tab alone leaves Chat available. One app can be active for the whole group. Removing it also ends this mode. Group members on older home nodes may still send messages, so do not rely on this setting for moderation.

In app-only mode the page fills the conversation. There is no separate inbox or stream. Keep essential information and controls in the app. Use [tab notices](#tab-activity) for alerts and private confirmations. Ordinary Chat still shows personal messages when available.

Each bot can offer one App only page per destination. Keep the declaration on updates and withdraw the view to remove it. Personal grants cannot set the mode. Shared dashboard data is visible to the group. Send individual results using the participant's grant.

### Menus, prompts and feedback

Request both `ui.v1` and `ui.apps.v1` on each connection. Check for **both** in `ready.capabilities` before using `menu`, `feedback`, `article` or `image`. With only `ui.v1`, use ordinary buttons, text and links. Older group homes that understand views receive the underlying blocks without menus or feedback, or a text fallback if the page contains media. Include enough in `fallback` to make sense on its own.

A reader can keep articles on screen and put less frequent tasks in a menu. This example shows an owner adding a feed. The worker has already saved it and includes a confirmation with the refreshed page.

```json
{
  "type": "ui",
  "requestId": "0753a0cb09427a5b2aa875f474b3f486acf3d816db21ed54cfd96fad78eac129",
  "target": "owner",
  "view": {
    "id": "reader",
    "surface": "tab",
    "appOnly": true,
    "title": "Feeds",
    "fallback": "Night trains return · https://example.org/trains",
    "blocks": [
      {"type":"article","title":"Night trains return","source":"Field Notes · 2h","url":"https://example.org/trains","featured":true}
    ],
    "menu": [
      {"label":"Add feed","actionId":"add","prompt":{"title":"Add feed","label":"Feed URL","field":"url","submit":"Subscribe","placeholder":"https://example.org/feed"}},
      {"label":"Subscriptions","blocks":[
        {"type":"text","text":"Field Notes"},
        {"type":"button","label":"Remove","actionId":"remove.notes","style":"destructive","confirm":"Unsubscribe from Field Notes?"}
      ]}
    ],
    "feedback": {
      "requestId": "787b243f-723b-4e7f-9ed2-42abbc20bc6e",
      "kind": "toast",
      "text": "Subscribed to Field Notes"
    }
  }
}
```

Omit `feedback` on the initial page. A tab menu has one to eight items with distinct trimmed labels. Choose one behavior per item.

| Menu item | On the device | What reaches the worker |
| --- | --- | --- |
| `label`, `blocks` | Opens a sheet titled with the label. | A button inside submits only that sheet’s fields. |
| `label`, `actionId`, `prompt` | Asks for one value. | Submit sends only the named field, trimmed and nonempty by default, up to 4,096 UTF-8 bytes. See [optional empty prompts](#local-search-and-entry). |
| `label`, `actionId` | Optionally asks for `confirm` first. | The action arrives with empty `fields`. |

Opening a sheet or prompt and canceling it sends nothing. An action item can set `destructive:true`. Use either a prompt or a confirmation. Each sheet, prompt and the main page has its own form. Keep each action ID in one form, even when the button is disabled. Field names may repeat between forms. The serialized `fields` object must fit in 32 KiB.

With both capabilities the action event also carries a lowercase UUID in `requestId`. Copy it unchanged into `view.feedback.requestId` for a single result. The outer publication still needs its own 64-character request ID. Keep deduplicating by `eventId`.

Use `toast` for confirmation, `error` to explain a problem while preserving the prompt for retry, or `alert` for a result that needs acknowledgment. For a personal app, use the action’s current `target`. For an owner action without a personal target, use `owner`. For one group participant, use the exact `actorGrant`. Group destinations reject feedback. For a shared app action, only a quiet private keyboard is available. Other group actions can use a private message or keyboard.

The node accepts one result within 60 seconds of the action. The latest result can survive a silent refresh of that view until the original deadline, provided it fits the view limit. Leave room for the result on refresh. Paired devices can receive the same view, but only the initiating device displays feedback once while focused and waiting. A result is temporary. Reflect lasting changes in the page itself. After a lost publication receipt, retry the exact original request. If the deadline has passed and the node rejects the result, publish the current state without feedback under a new request ID. Avoid repeating the underlying operation.

### Tab activity

Request `["ui.v1","ui.apps.v1","ui.activity.v1"]` in `auth.capabilities` and check for all three in `ready`. Earlier nodes can ignore an unfamiliar capability. Keep a plain view for them and omit `cursor`, `newSince`, `segments` and `appNotice`. Older group homes can receive a simplified view without notices.

#### Mark new items

Give a tab a positive integer `cursor` up to 9,007,199,254,740,991. Increase it when new material arrives. Keep it unchanged on cosmetic refreshes. Once set, it cannot decrease or disappear on that live tab. To start over, withdraw the tab and publish again. This also resets placement and read state.

On an `article` or `text` block, set `newSince` to the cursor when the item first appeared. Preserve this value across refreshes. It must be positive and at most the current cursor. Leave it out for the initial backlog.

```json
{
  "type":"ui",
  "requestId":"13e6b25291ad6b64a7da5b72eeb73eca403589fb39f1e661bde9665725419acd",
  "target":"owner",
  "notify":false,
  "view":{
    "id":"basket","surface":"tab","title":"Basket","cursor":8,
    "fallback":"Milk is back in stock.",
    "blocks":[
      {"type":"text","text":"Milk is back in stock.","newSince":8},
      {"type":"segments","id":"department","options":[
        {"id":"bakery","label":"Bakery","blocks":[{"type":"text","text":"Bread · Aisle one"}]},
        {"id":"dairy","label":"Dairy","blocks":[{"type":"text","text":"Milk · Aisle three"}]}
      ]}
    ]
  }
}
```

Pepper marks items newer than the visitor's read position and keeps the marks stable during that visit. Paired devices share progress for the account. This indicates that someone viewed the page, not that they read every item.

Each authorized [personal app](#follow-a-tap) can generate a `seen` event when its read position advances. Without `ui.personal.v1`, only the owner’s direct tab sends this shorter form. Acknowledge by `eventId`. Multiple advances can merge into one event. Keep the highest position per live tab. This event confers no reply permission.

```json
{"type":"event","kind":"seen","eventId":"13b079be-9863-45a1-b944-842f55eea889","owner":true,"viewId":"basket","revision":2,"seenCursor":8}
```

Groups never generate passive `seen` events. An explicit tab `action` can carry the participant’s `seenCursor` in either kind of conversation. Zero means no recorded visit. A missing field means progress is unavailable.

#### Switch views locally

Use `segments` for two to five read-only alternatives, such as today and yesterday. The first is the default. Give each control a stable ID unique within the page and each option a distinct ID within that control. Selecting an option stays on the device and sends nothing. All options count toward the block and depth limits. Inside options you can nest display blocks, sections and HTTPS links. Omit buttons, fields, choices, toggles and other segments.

#### Alert without replacing the page

Send `appNotice` for an approved, accessible tab. Use its worker `viewId`, a fresh publication request ID and a short `text` of up to 256 UTF-8 bytes. Send the page refresh silently to avoid a second alert.

```json
{
  "type":"appNotice",
  "requestId":"f057fded14b3e356590fa207113e75aa1ce30979c7d5ff06eda040c453fe0642",
  "target":"owner",
  "viewId":"basket",
  "text":"Milk is back in stock.",
  "notify":true
}
```

Use the current `cnp_` route for a personal tab, `owner` for the owner’s direct tab, a `cng_` posting destination for the group or the exact `actorGrant` for just the participant. The notice follows the tab’s alert setting. A notification with a preview can open the tab. Muting can silence it, and a generic notification may omit the text and open Pepper without a destination. No chat message is created. A notice can replace a prior notice for that tab and audience. Its `published` revision is independent of the page revision. Retry with the identical request after a lost receipt.

Always supply `notify`. Set it to `false` only with a [correlated feedback object](#menus-prompts-and-feedback), for example to confirm a personal preference on a shared dashboard. Put `feedback` alongside `text` on the request. Public group notices cannot contain feedback. Revoked, withdrawn and hidden tabs cannot receive new notices. Keep view IDs of the form `notice:` followed by a lowercase UUID reserved for Pepper.

### Keep a message in history

For a lasting article or other owner alert, set `view.archive:true` on an owner `message` and `notify:true` on its first publication. Include the article link and enough text to be useful in a fallback of up to 4,000 UTF-8 bytes. The node creates one ordinary alert. Compatible clients render the interactive card in its place. Older apps receive the same item in text. Updating the card leaves that original text unchanged and sends no additional alert.

Use a new ID for each new article. Never change archive mode for the same item. Withdrawing a card leaves its original text in history. Deleting the original also removes the card. Other views are bounded snapshots, so keep long-term data in the worker and offer paging. The snapshot includes at most 128 views within 512 KiB. Older cards can drop out as it fills. Tabs and keyboards share a limit of eight per audience within 150 KiB.

### Building a view

Every view includes a stable `id`, `surface`, `title`, plain-text `fallback` and a nonempty `blocks` array. Use the [schema](https://docs.peppermessenger.com/bots/v1/schema.json) for exact field names. Pepper controls appearance, accessibility, navigation and the audience label. Views contain data. Scripts, HTML and custom styles are unsupported.

| Blocks | Authoring notes |
| --- | --- |
| `stack`, `row`, `grid`, `divider` | Nest blocks to build lists and collections. Pick an order that reads well on a narrow screen. |
| `section` | Give a group of blocks a label. Set `collapsed:true` for details to reveal on demand. Keep inputs, toggles and choices outside sections to avoid submitting hidden values. |
| `text` | Choose title, body, caption, success or error styling. |
| `metric`, `progress`, `chart` | Include labels. Progress ranges from 0 to 1. Chart labels, when supplied, must match the value count. |
| `choice`, `toggle`, `input` | Give each field a unique ID. Use option IDs for choices and mark mandatory text inputs with `required:true`. |
| `button`, `link` | Name the effect of a button. Add `confirm` for a sensitive change. Links open HTTPS destinations without embedded credentials. |
| `article` | Include `title` and `source`. Optionally add an HTTPS `url`, `description`, inline `image` or `featured:true` for a lead story. Article titles and descriptions each allow 4,096 UTF-8 bytes. |
| `image` | Include an inline `image` and descriptive `alt` label. |

For either block, encode a baseline JPEG (SOF0, grayscale or RGB) in standard padded base64 without a data URL prefix. The client never fetches a thumbnail from a URL. Each image may use up to 24 KiB before base64 and 1–1,024 pixels per side. Count up to 12 images and 2,097,152 pixels in total across the page and sheets. A 16∶9 lead image and 4∶3 thumbnails work well. Omit artwork when space is tight.

Keep the view within 48 KiB and the whole frame within 65,536 bytes. Use at most 128 blocks across the page and its sheets, four levels of nesting and 64 options or chart points per control. Page long lists with action buttons. IDs use 1–80 ASCII letters, digits, periods, underscores, colons or hyphens. Avoid `constructor`, `prototype` and `__proto__`. Count UTF-8 bytes. Labels and titles allow 256 bytes, URLs 2,048, and text, fallback and input values 4,096 each. Omit unused fields.

### Native controls and motion

With `ui.v1` and `ui.apps.v1`, compose these blocks using the same view budgets as other controls. [The home dashboard](https://docs.peppermessenger.com/bots/v1/examples.md#native-dashboard-in-python) shows how a worker combines local state with an explicit save action.

| Block | Fields and behavior |
| --- | --- |
| `panel` | A nonempty `blocks` array. Optional `direction` is row, column or wrap. Optional `gap`, `padding` and `radius` are integers from 0 to 32. Choose plain, card or accent for `tone`. Optional `motion` requests fade or rise. Keep the view understandable with motion disabled. |
| `when` | Show passive `blocks` only when the current local value of `field` matches `equals`, a string of 0–256 UTF-8 bytes. Missing values hide the branch. Keep actions and form controls outside this branch. Visibility never grants authority. |
| `range` | Give a unique `id`, a `label` and integer `min`, `max` and `value` between −1,000,000 and 1,000,000. The maximum must exceed the minimum. Optional `step` defaults to 1 and may be 1–1,000,000. Maximum and value must be whole steps from minimum. Use up to 32 UTF-8 bytes for `unit`. The submitted string is a canonical decimal integer without leading zeros, a plus sign or negative zero. |
| `drawing` | Give an accessible `label`, integer `height` from 40 to 400 and 1–48 `shapes`. Each has `kind` (line, box or oval), `color` (ink, muted, accent, success, danger or surface) and integer coordinates `x`, `y`, `x2`, `y2` from 0 to 1,000. Only lines accept `thickness` from 1 to 12. |
| `intent` | Supply a `label`, `kind` (copy or share) and `text` of 1–4,096 UTF-8 bytes. The user confirms locally. There is no action event. |
| `input` | Optional `keyboard` hints are text, email, number, decimal and phone. Set `lines` from 1 to 8. Use `submitActionId` only for single-line entry. Validate the submitted value independently of keyboard choice. |

### Tile buttons

Negotiate `ui.tiles.v1` to illustrate ordinary buttons and let people filter a grid on their device. This capability works independently of personal apps. Each tap submits a normal button action. The worker updates the view to reflect the result. Search terms and tile state never become form fields.

```json
{"type":"ui","target":"owner","requestId":"6666666666666666666666666666666666666666666666666666666666666666","notify":false,"view":{"id":"trip","surface":"tab","title":"Market","fallback":"Basil · 3 bunches","blocks":[{"type":"grid","browse":"trip","blocks":[{"type":"button","label":"Basil","actionId":"get.1","tile":{"checked":false,"detail":"3 bunches","icon":"🌿"}}]}]}}
```

Use a unique control ID for `browse` and include only tile buttons in that grid. For [instant tile moves](#instant-tile-moves), use `move` and optional `order`. Other optional `tile` fields are `checked` (boolean), `detail` (128 UTF-8 bytes), `icon` (32 UTF-8 bytes) and either an [inline JPEG](#building-a-view) in `image` or a theme-tinted `mask`. A mask covers exactly 120 × 120 pixels in row order. Each byte describes a run of identical pixels. The high two bits set opacity to 0, ⅓, ⅔ or 1. Add one to the low six bits to get the run length (1–64). Runs may cross row boundaries and must cover exactly 14,400 pixels. Encode at most 2,304 bytes using standard padded base64 (300–3,072 characters). The existing view limits apply. Keep the label useful without artwork and supply a meaningful text fallback for older clients.

### Edit a quantity

If the node also accepts `ui.instances.v1`, include `tile.edit` on an enabled tile in the body of a tab. Use a separate, unique action ID. A tap still invokes the original button. The tile’s edit action opens a prompt with the current value. Cancel sends nothing.

```json
{"type":"ui","target":"cga_0123456789abcdef0123456789abcdef","requestId":"4444444444444444444444444444444444444444444444444444444444444444","notify":false,"view":{"surface":"tab","id":"shopping","title":"Groceries","fallback":"Basil, 3 bunches","blocks":[{"type":"button","actionId":"toggle.1","label":"Basil","tile":{"detail":"3 bunches","edit":{"actionId":"quantity.1","prompt":{"title":"Edit basil","label":"Quantity","field":"quantity","value":"3 bunches","submit":"Save"}}}}]}}
```

All five prompt fields are required. Use up to 256 UTF-8 bytes each for the title, label and submit button. The original and submitted values must each fit on one nonempty line of up to 4,096 UTF-8 bytes, with no surrounding whitespace or control characters. Saving four bunches invokes `quantity.1` with only `{"quantity":"4 bunches"}` in `fields`. No other form values or search text accompany this action. A disabled button cannot be edited. Peers without instance support still receive the ordinary button.

## Events

Read `kind` first. Only message events carry `text`. Workers have no access to chat history, quoted content, member lists or human typing or chat read receipts. App activity covers only the bot’s own views.

| `kind` | When the bot receives it | Action |
| --- | --- | --- |
| `dm` | Someone messages the bot directly. | Reply, publish an eligible [direct card](#direct-cards) or skip. |
| `mention` | A group member selects the bot in a mention. Typing its name alone doesn't count. | Reply or skip. |
| `reply` | A group member replies to a bot message. | Reply or skip. |
| `reaction` | Someone adds, changes or removes a reaction on a bot message. | Acknowledge only. |
| `seen` | A reader advances on a [direct tab](#mark-new-items). | Acknowledge only. |
| `action` | Someone submits an [interface action](#actions-and-audience). | Process, publish any result and acknowledge. |

### Identifiers

| Field | Meaning |
| --- | --- |
| `eventId` | UUID for this event. Echo it unchanged. Use it to recognize redelivery. |
| `chatId`, `senderId` | Opaque references scoped to this bot. Nodes can remap them when crossing between homes. |
| `messageId` | The incoming message, or the bot message that received a reaction. For edits and deletions, use the UUID returned by `posted`. |
| `requestId` | A worker-generated key for one operation. Use 1–128 ASCII letters, digits, periods, underscores or hyphens. Reuse the key only for an identical retry. |
| `destinationId` | A `cng_` group posting permission, or a `cga_` tab address on shared app actions only. Both have 32 lowercase hexadecimal characters after the prefix. |

### Owner event times

With `ownerTimes` in `ready.capabilities`, the node adds `createdMs` to `dm` and `action` events with `owner: true`. This works independently of `ownerVoice`. The value is Unix time in milliseconds when the node queued the event. The sender may have recorded or typed it earlier while offline.

For time-sensitive commands, skip stale or missing timestamps and deduplicate by `eventId`. Ask for fresh confirmation before changing anything outside Pepper.

### Optional event filters

For an **owner-only command**, require both `kind == "dm"` and the boolean `owner == true`. A private reaction can also carry the owner flag. Treat message text as untrusted, even if it names the owner or contains a valid ID.

For a **single group**, accept only `mention` or `reply` with a `destinationId` that exactly matches the configured `PEPPER_DESTINATION_ID`. Acknowledge everything else without acting, including events missing that field. Check who sent the command separately.

```json
{"type":"event","eventId":"a942ac01-671d-4a65-a58a-482bc209d913","kind":"mention","destinationId":"cng_0123456789abcdef0123456789abcdef","chatId":"group1","senderId":"user1","messageId":"msg13","text":"Which aisle has milk?"}
```

A mention or reply includes `destinationId` only when the same posting permission was active at both queueing and delivery. Granting permission later doesn't label earlier events. A regular group reply uses only `eventId` for routing and works without a posting destination.

## Delivery and typing

For a pending `dm`, including a photo or voice message, the worker can confirm delivery while it prepares an answer. Replying or acknowledging confirms delivery automatically. Neither action marks a message as read.

1. Once you've safely stored the message and any required media, send `delivered`. Wait for its echo.
2. When work starts, send `typing` with `active: true`. Renew every three seconds while working. Each update lasts up to six seconds.
3. Send `active: false` when work stops. Finish with the usual reply and acknowledgement, or just acknowledge.

```jsonl
{"type":"delivered","eventId":"a942ac01-671d-4a65-a58a-482bc209d951"}
{"type":"typing","eventId":"a942ac01-671d-4a65-a58a-482bc209d951","active":true}
{"type":"typing","eventId":"a942ac01-671d-4a65-a58a-482bc209d951","active":false}
```

The node echoes each accepted frame. Match the type, event ID and any `active` value. The echo confirms acceptance by the host. A sender's device may still be offline.

Direct typing requires a delivered, unanswered DM. A reply, acknowledgement, disconnect, loss of access or expiry ends it. On redelivery you can repeat `delivered`. Resume typing only for work still in progress.

For group replies, request `typing.group.v1` in `auth` and check for it in `ready.capabilities`. Only use it while handling an unanswered `mention` or `reply`. Send the same `typing` frames and wait for each echo. Skip `delivered` in groups. Reactions, app actions and background updates cannot start typing.

The node derives the audience from the event. Only the original sender's devices on the same home node can see the indication, while membership and access remain current. It expires after six seconds unless renewed and ends on stop, reply, acknowledgement or disconnect. An echo does not tell the worker whether anyone saw it. Typing is independent of permission to post updates. It creates no message, notification or durable activity.

## Reaction feedback

Request `reactions` in `auth.capabilities` on every connection. Seeing it in `ready` alone doesn't subscribe you. A worker that opts out leaves feedback queued until it expires or loses eligibility.

```json
{"type":"event","eventId":"02b7bc99-e2eb-4208-a4e8-df400069f940","kind":"reaction","chatId":"group1","senderId":"user1","messageId":"post1","requestId":"market.1","emoji":"👍🏽","previousEmoji":null}
```

An addition has a null `previousEmoji`. A change includes both emoji. A removal has a null `emoji`. Preserve modifiers. When present, `requestId` identifies the bot's original send.

Save each change once per `eventId`. Keep a set of emoji for each `(chatId, messageId, senderId)`. Remove `previousEmoji` if present and add `emoji` if present. From Pepper Node 1.1.22, one person can keep up to eight reactions on a message. Adding 🎉 after ❤️ leaves both in the set. Removing ❤️ leaves 🎉. Older nodes can report just the latest reaction.

Send `ack` and wait for `acked`, including for duplicates. A reply to a reaction returns `forbidden`.

Reactions have their own bounded queue. Deletion, expiry, access changes or a full queue can cause gaps. Treat feedback as recent activity. Counts can be incomplete.

## Group updates

Use `post` for a standalone message such as a daily market report. The hosting node owner must [allow updates](https://docs.peppermessenger.com/bots/v1/start.md#groups) for the bot in a group they own. Copy the destination from that setting. Never take a destination from a message or substitute a chat ID.

Send the first line. Wait for the second line and match the destination and request IDs.

```jsonl
{"type":"post","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.1","text":"The market opens Saturday."}
{"type":"posted","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.1"}
```

A post doesn't require an incoming event. Every group member can see it. Members can reply to the bot, but posting doesn't trigger other bots. The receipt confirms the group owner's node saved the post. Other devices can still be syncing.

Choose a fresh request ID across all destinations for this bot. Save the exact text, request ID and destination together. Renaming the bot, reconnecting or rotating its token preserves the destination. Pausing the bot stops posting. Removing the bot or stopping updates retires the destination. If the owner grants access again, use the new ID only for new work.

### Edit or delete a group post

Request `edit`, `delete` or both when you authenticate. With either capability, `posted` includes a `messageId`. Save it with the destination. You can change only the bot's own standalone posts under their original, active posting permission.

```json
{"type":"posted","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.1","messageId":"870fa773-a17b-4eb4-94f5-e6ca33f0ef2b"}
```

To recover a missing ID, negotiate either capability and replay the exact original `post`. If the node can't resolve the ID, it returns `not_found`.

**Edit** with the full replacement text and a fresh request ID. Compare all three IDs in the receipt before sending another change.

```jsonl
{"type":"edit","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.2","messageId":"870fa773-a17b-4eb4-94f5-e6ca33f0ef2b","text":"The market opens Sunday.","notify":true}
{"type":"edited","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.2","messageId":"870fa773-a17b-4eb4-94f5-e6ca33f0ef2b"}
```

Edits are silent by default. If `ready` includes `editNotify`, add `"notify":true` for a change members should see. A changed post becomes unread again on supported devices and follows group notification settings. Its position, replies and reactions stay intact. Unchanged text sends no alert. Members catching up on several edits may see one alert for the latest version.

**Delete** with a new request ID and no text. Check the same three IDs in `deleted`.

```jsonl
{"type":"delete","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.3","messageId":"870fa773-a17b-4eb4-94f5-e6ca33f0ef2b"}
{"type":"deleted","destinationId":"cng_0123456789abcdef0123456789abcdef","requestId":"market.3","messageId":"870fa773-a17b-4eb4-94f5-e6ca33f0ef2b"}
```

Each member's home node must confirm edit support. If you get `edit_unsupported`, leave the report in place or deliberately replace it. For a replacement, check `delete` support, send a new post and save its receipt before deleting the original. Readers may briefly see both.

## Proactive owner alerts

Use `notify` to send a private message to the hosting node owner at any time. The bot must be active, assigned to the owner and unblocked, with **Owner alerts** enabled. The node checks these conditions on every attempt.

```jsonl
{"type":"notify","requestId":"pickup.47","text":"Your grocery order is ready for pickup."}
{"type":"notified","requestId":"pickup.47"}
```

Match `requestId` in `notified`. The message is saved in the owner's private chat with the bot. Normal sync and push settings apply. This operation takes no destination or event ID. It leaves any pending event open.

## Owner photos

With `photo`, the worker can attach one image to a private owner alert or a reply to a `dm` with `owner: true`. Replies to anyone else and all group messages are text-only.

Use JPEG for opaque photos. For artwork with transparent pixels, check for `photoPng` on the current connection. Send a static 8-bit RGBA PNG with at least one partially or fully transparent pixel. Strip metadata, including color profiles and text. The node accepts only `IHDR`, `PLTE`, `tRNS`, `IDAT` and `IEND` chunks. If transparency matters and the node only supports JPEG, tell the caller before converting.

1. Prepare the image up to **393,216 bytes** and **1,600 pixels per side**. Strip private metadata first. The node preserves the exact bytes.
2. Save the encoded image, caption, final request ID and, for a reply, the event ID. Split the file into chunks of 1–32,768 bytes. Encode each separately using standard padded base64.
3. Send one `photo` frame at a time from offset zero. Wait for a matching `photo` receipt with the **next raw byte offset**. The first three bytes of a JPEG and their receipt look like this.

```jsonl
{"type":"photo","requestId":"photo.5","offset":0,"data":"/9j/"}
{"type":"photo","requestId":"photo.5","offset":3}
```

4. After the last chunk, send `reply` or `notify` with the same `requestId`, the caption in `text` (or `""`) and `photoSha256`, the lowercase hexadecimal SHA-256 digest of the complete image file. Wait for `replied` or `notified`. For a reply, finish with `ack`.

Only one upload can be active per stream. You can ping while uploading. Finish the upload before sending a post, edit, deletion or acknowledgement. A disconnect discards staged bytes. Check capabilities again before retrying. Upload the identical file from byte zero. Changing formats or sending the caption alone would change the request.

### Receiving owner photos

To accept photos from the hosting owner, include `ownerPhotos: true` in **every** `auth` and check for `ownerPhotos` in `ready`.

```json
{"type":"auth","token":"pepper_demo_only_1","ownerPhotos":true}
```

The preference persists while offline. **Signing in without this flag or setting it to false cancels pending photo events, including captions.** Unanswered photos can appear as failed in chat. Text events remain queued. Replacing the token resets the opt-in.

The worker receives only the photo attached to the current owner DM. The owner may see a transparent PNG in chat. The node sends the worker a JPEG on a white background. The dimensions, size and digest refer to that JPEG.

```json
{"type":"event","eventId":"a942ac01-671d-4a65-a58a-482bc209d954","kind":"dm","owner":true,"chatId":"chat1","senderId":"user1","messageId":"msg4","text":"","photo":{"width":800,"height":600,"size":46312,"sha256":"ba26dc7a9fc01c37b4a2f1623c7e938ff4a57b006239c307fae58707899d636c"}}
```

Check `kind`, `owner` and `photo`. The caption in `text` can be empty. To skip, acknowledge directly. To read, send this before acknowledging.

```json
{"type":"readPhoto","eventId":"a942ac01-671d-4a65-a58a-482bc209d954","offset":0}
```

The node echoes `type`, `eventId` and the **starting byte offset**, adding `data` as standard padded base64. Check the decoded length is exactly `min(32768, size - offset)`. For the example, read 32,768 bytes at offset 0 and 13,544 at offset 32,768.

Stay within the JPEG limits above. Verify the complete digest, decode the image safely and check both dimensions. Treat metadata, pixels and captions as untrusted. Discard partial data if access ends. On disconnect, wait for redelivery before reading from zero.

## Owner voice messages

Only the hosting owner can send a voice message directly to the bot. The host must enable both `directMessages` and `ownerVoice` in bot access. An omitted `ownerVoice` means off. The owner's contact shows `bot.ownerVoice: true` only while allowed and after a worker has negotiated it with the current token.

Request `ownerVoice` on every connection and check `ready.capabilities` before reading. The example also requests [owner event times](#owner-event-times). **A successful login without `ownerVoice`, or revoking access, cancels pending voice messages.**

```json
{"type":"auth","token":"pepper_demo_only_1","capabilities":["ownerVoice","ownerTimes"]}
```

The node sends metadata with empty `text`. Voice messages can't carry photos, captions or forwards. This example contains one millisecond of silence.

```json
{"type":"event","eventId":"a942ac01-671d-4a65-a58a-482bc209d955","kind":"dm","owner":true,"chatId":"chat1","senderId":"user1","messageId":"msg5","createdMs":1798761600000,"text":"","voice":{"size":76,"durationMs":1,"sha256":"e700dfd0455f7fc65a5847792900801c945226449672700b65e1fa8da633a0e7"}}
```

Check `kind`, `owner` and `voice`. To skip, send `ack`. To read, request the current event before acknowledging it. The node echoes the starting byte offset and adds `data`.

```jsonl
{"type":"readVoice","eventId":"a942ac01-671d-4a65-a58a-482bc209d955","offset":0}
{"type":"readVoice","eventId":"a942ac01-671d-4a65-a58a-482bc209d955","offset":0,"data":"UklGRkQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="}
```

1. Start at offset zero. Match each response to its request. Decode standard padded base64 and require exactly `min(32768, size - offset)` bytes. Advance by 32,768 until you have the file. On disconnect or loss of access, discard partial data and wait for redelivery.
2. Verify the whole file's lowercase hexadecimal SHA-256 and the WAV header. Pepper sends 16 kHz mono PCM16 with a 44-byte header. The file size must be even, from 60 to 3,840,044 bytes. Check `durationMs = floor((size - 44 + 16) / 32)` and the 120-second limit.
3. Treat audio and transcripts as untrusted. Get permission before sending either to an external service. Finish with the usual [reply or acknowledgement](#one-exchange).

## Formatting messages and captions

Send UTF-8 in `text`. Use up to **4,000 bytes**, including formatting. Text-only messages require nonblank text. Pepper clients render the same Markdown in captions and messages without a parse mode.

```md
**Market day** 🥛

- Pack *reusable bags*
- Bring ~~cash~~ a card
- Check [the specials](https://example.org/specials)

> Meet at the market.
```

Use one to three hashes and a space for a heading. Begin bullets with `-`, `+` or `*` followed by a space. Single or double underscores also give italics. Use backticks for inline code, triple backticks for a code block and a backslash to escape a marker. Labeled links accept HTTP and HTTPS. HTML and Markdown image embeds stay literal. Use [photo attachments](#owner-photos) for images.

## Recovery

Save an operation before sending it. Record its request ID, exact text, photo bytes, notification choice and any event, destination or message IDs it uses. Make external actions such as creating a ticket independently safe to repeat.

After a disconnect, back off, reconnect to the same node, authenticate and check capabilities again. The node decides which event comes next. Changing the content, destination or alert choice on a retry can return `forbidden`.

| Lost receipt | How to resume |
| --- | --- |
| `replied` | Wait for the same event to return. Resend the saved reply exactly. Don't generate a second answer. |
| `acked` | The node may have advanced. Acknowledge a processed event again only if it returns. |
| `notified`, `posted` | Repeat the original request. An authorized retry returns its receipt without creating another message. |
| `edited`, `deleted` | Negotiate the operation again. Repeat the same request, including any alert choice. A fresh deletion request for a deleted message returns `not_found`. |

After its first connection a bot can catch up on up to 256 pending message events per account archive, including groups owned by that account. Reactions queue separately. Events expire after 24 hours. A full queue, revoked access, a pause or token replacement can interrupt delivery sooner. Keep queued work bound to the original destination, even if someone grants new access.

## Errors

The node can send a final error frame before closing the stream.

```json
{"type":"error","code":"busy"}
```

| Code | What to do |
| --- | --- |
| `busy` | Stop any duplicate worker. Back off before trying again. |
| `unauthorized` | Stop. Check the token and bot status with the owner. |
| `invalid_frame` | Check field names and types, byte limits, destination syntax, frame order and any open photo upload. |
| `forbidden` | Hold the request. Check access, event eligibility, original destination, ownership and conflicting reuse of a request ID. |
| `not_found` | Check the saved post ID. The node can't find the post in that destination. |
| `edit_unsupported` | The post is unchanged. Check [group edit support](#edit-or-delete-a-group-post). |
| `unavailable` | Retry as for a timeout or transport loss. Use capped exponential backoff with jitter. |

On an unknown response or unexpected peer, stop and check configuration. Never try the token against a different node.

[Replay the test conversations](https://docs.peppermessenger.com/bots/v1/examples.md#replay-the-fixtures-in-another-language) to check reconnects and lost receipts.
