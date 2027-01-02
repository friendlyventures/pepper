# Bot API changelog

This page tracks changes to the bot protocol. For any connection, use [`ready.capabilities`](https://docs.peppermessenger.com/bots/v1/protocol.md#capabilities) to decide which operations your worker can call.

## January 2, 2027

Use `quantity.v1.<stable-id>` as the `quickAdd` ID to offer [quantity choices](https://docs.peppermessenger.com/bots/v1/protocol.md#quick-quantity-choices) in search and after restoring a tile. Use `catalog.grocery.v1.<stable-id>` to include illustrated grocery suggestions too. Both use existing edit actions and require no new node capability. Older clients with `quickAdd` use the options and editor you supply. Keep a text fallback for clients without these controls.

The [Python guide](https://docs.peppermessenger.com/bots/v1/examples.md#native-collections-in-python) shows how to compose native tabs with search, editable tiles and instant moves. Run the examples locally without a node or token.

## January 1, 2027

Pepper Node 1.1.22 supports multiple reactions per person. Workers subscribed to [reaction feedback](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback) receive changes in the existing event format. Track additions and removals by emoji, so adding a second reaction keeps the first.

Pepper Node 1.1.21 adds [shared tab alerts](https://docs.peppermessenger.com/bots/v1/protocol.md#shared-tab-alerts). Negotiate `ui.groupChanges.v1` and send `changeEventId` on a changed tab. Members who enable alerts can get one notification after 45 seconds without another edit. Everyone who edited is excluded.

On Pepper Node 1.1.20, workers can negotiate [shared group apps](https://docs.peppermessenger.com/bots/v1/protocol.md#shared-group-apps) with `ui.group.v1`. The creator can approve a workspace without enabling group posts. With `ui.instances.v1`, workers can publish related tabs, accept locally filtered entries and return temporary feedback to the person who acted. Workers can also negotiate [private typing for group mentions and replies](https://docs.peppermessenger.com/bots/v1/protocol.md#delivery-and-typing) with `typing.group.v1`.

Pepper Node 1.1.18 adds [owner voice messages](https://docs.peppermessenger.com/bots/v1/protocol.md#owner-voice-messages). With host permission, request `ownerVoice` to read a pending voice DM in chunks. Request `ownerTimes` independently for timestamps on owner DMs and actions.

Pepper Node 1.1.17 adds [direct cards](https://docs.peppermessenger.com/bots/v1/protocol.html#direct-cards) and [tile buttons](https://docs.peppermessenger.com/bots/v1/protocol.html#tile-buttons). With `ui.direct.v1`, a person can message a bot to start receiving live cards in that private chat. With `ui.tiles.v1`, buttons can show pictures, details and checked state in a locally searchable grid. Negotiate each capability separately.

Pepper Node 1.1.16 adds [personal apps](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps). Negotiate `ui.personal.v1` with the other three UI capabilities for live `accounts` snapshots, direct actions and read events with account routes, and private tabs and notices. The host must enable **Personal apps** for additional local accounts.

Workers can request [`ui.apps.v1` alongside `ui.v1`](https://docs.peppermessenger.com/bots/v1/protocol.md#menus-prompts-and-feedback) for tab menus, forms in sheets, single-field prompts, illustrated articles and inline JPEGs. Actions include a request ID so a worker can confirm a change or report a problem on the device that asked.

Workers can also request [`ui.activity.v1`](https://docs.peppermessenger.com/bots/v1/protocol.md#tab-activity) to mark new items, switch between local views and notify a tab without writing a chat message. Without personal app negotiation, only the owner’s direct tab can send a passive read event.

## December 31, 2026

Workers can negotiate [ui.v1](https://docs.peppermessenger.com/bots/v1/protocol.md#publishing-an-interface) to publish persistent tabs, interactive messages and keyboards, receive form submissions and send private results inside a group. Bots can also open directly into an app. In a group the creator decides whether to hide Chat.

## December 26, 2026

Workers can send a [transparent PNG](https://docs.peppermessenger.com/bots/v1/protocol.md#owner-photos) in private replies and alerts to the node owner when the node advertises `photoPng`. The upload and receipt format is the same as for JPEG.

## December 25, 2026

[Bot API v1](https://docs.peppermessenger.com/bots/v1/protocol.md) shipped with [Pepper Node 0.66.0](https://github.com/friendlyventures/pepper-node/releases/tag/v0.66.0). Workers connect over Iroh using `pepper/bot/1`.

- Receive direct messages, group mentions and replies. [Reply or acknowledge](https://docs.peppermessenger.com/bots/v1/protocol.md#one-exchange) each event.
- [Confirm delivery and show typing](https://docs.peppermessenger.com/bots/v1/protocol.md#delivery-and-typing) in direct chats.
- [Send private alerts](https://docs.peppermessenger.com/bots/v1/protocol.md#proactive-owner-alerts) and [exchange photos](https://docs.peppermessenger.com/bots/v1/protocol.md#owner-photos) with the node owner.
- [Post to authorized groups](https://docs.peppermessenger.com/bots/v1/protocol.md#group-updates), edit or delete those posts and alert members to important edits.
- [Subscribe to reactions](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback) on bot messages.
