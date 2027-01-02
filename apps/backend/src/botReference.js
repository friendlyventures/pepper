// Static guide to the v1 frames. The canonical schema and replay fixtures live in docs/bots/v1.
import { shoppers } from './botApps.js';
const shopper = shoppers.accounts[1];
const parcelAccount = { senderId: 'user2', target: 'cnp_91df7ac1025b438fa54a9eec51ba20ad', owner: false };
const docs = 'https://docs.peppermessenger.com/bots/v1';
const eventId = 'a942ac01-671d-4a65-a58a-482bc209d951';
const destinationId = 'cng_0123456789abcdef0123456789abcdef';
const actionRequestId = '787b243f-723b-4e7f-9ed2-42abbc20bc6e';

function frame(value) {
  const json = JSON.stringify(value, null, 2)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<pre><code class="language-json">${json}</code></pre>`;
}

export const referenceLinks = [
  ['connection', 'Connection'],
  ['accounts', 'Personal apps'],
  ['requests', 'Requests'],
  ['events', 'Events'],
  ['messages', 'Messages'],
  ['views', 'Views'],
  ['blocks', 'Blocks'],
  ['packs', 'Search and data packs'],
  ['actions', 'Actions and feedback'],
  ['activity', 'Activity and alerts'],
  ['photos', 'Owner photos'],
  ['voice', 'Owner voice messages'],
  ['errors', 'Errors and retries'],
];

const methods = [
  ['auth', 'ready', 'Identify the worker and negotiate capabilities.'],
  ['groupApp', 'groupApps', 'Declare a shared app and receive its approved group destinations.'],
  ['pack', 'pack', 'Upload one chunk of a data pack for a tab.'],
  ['ping', 'pong', 'Keep the stream open while idle.'],
  ['delivered', 'delivered', 'Confirm delivery of a direct message.'],
  ['typing', 'typing', 'Start or stop the typing indicator.'],
  ['reply', 'replied', 'Answer a pending message once.'],
  ['ack', 'acked', 'Finish or skip an event.'],
  ['notify', 'notified', 'Message the hosting owner privately.'],
  ['post', 'posted', 'Send a standalone group message.'],
  ['edit', 'edited', 'Replace the text of a group post.'],
  ['delete', 'deleted', 'Remove a group post.'],
  ['ui', 'published', 'Publish or replace a view.'],
  ['withdraw', 'published', 'Remove a view.'],
  ['appNotice', 'published', 'Alert a reader about a tab.'],
  ['photo', 'photo', 'Upload an image chunk.'],
  ['readPhoto', 'readPhoto', 'Read an image chunk from an owner DM.'],
  ['readVoice', 'readVoice', 'Read an audio chunk from an owner DM.'],
];

export const reference = `
<h2 id="connection">Connection</h2>
<p><a href="${docs}/schema.json">JSON Schema</a> · <a href="${docs}/fixtures/exchange.json">Test conversations</a> · <a href="${docs}/protocol.md">Full protocol (Markdown)</a></p>
<p>Connect one worker per identity. An app and a bot can share that identity, its token and its permissions. Create an Iroh endpoint with public discovery off. Use ALPN <code>pepper/bot/1</code>. Configure the relays in <code>PEPPER_RELAY_URLS</code> as endpoint routes and address hints.</p>
<p>By default, try <code>https://use1-1.relay.n0.iroh.link./</code> then <code>https://usw1-1.relay.n0.iroh.link./</code>. Keep the trailing dots. If the owner configures custom relays, use only those routes.</p>
<h3 id="auth">auth</h3>
<p>Finish the handshake. Verify that the peer matches the trusted <code>PEPPER_NODE_ID</code> and that the negotiated ALPN is correct. Only then open one bidirectional stream and send the token. Never send it as early data or log it.</p>
${frame({ type: 'auth', token: 'pepper_demo_only_1', capabilities: ['ui.v1', 'ui.apps.v1', 'ui.activity.v1', 'ui.personal.v1'] })}
<p>Wait for <code>ready</code>. Check <code>botId</code> and <code>capabilities</code> on every connection. Request only the features you use. The node checks current permissions on each request.</p>
<ul>
<li>For plain messages, require <code>reply</code> and <code>ack</code>. Opt into <code>reactions</code>, <code>edit</code> and <code>delete</code> individually in <code>auth.capabilities</code>.</li>
<li>Request <code>ui.v1</code> for views. Add <code>ui.apps.v1</code> for native controls, menus, feedback and illustrated articles. Add <code>ui.activity.v1</code> to both for segments, read positions and tab notices.</li>
<li>For <a href="#groupApp">shared tabs</a>, request <code>ui.group.v1</code> with <code>ui.v1</code> and <code>ui.apps.v1</code>.</li>
<li>With those three capabilities, add <code>ui.personal.v1</code> for <a href="#accounts">account routes</a>. To update a card in someone’s chat after they message the bot, add <a href="#direct"><code>ui.direct.v1</code></a> as well.</li>
<li>For <a href="#packs">data packs</a>, request <code>ui.packs.v1</code> with <code>ui.v1</code> and <code>ui.apps.v1</code>.</li>
<li>For <a href="#tiles">tile grids</a>, add <code>ui.tiles.v1</code> to the first three. You can use tiles without personal routes or direct cards.</li>
<li>Ask for <a href="#voice"><code>ownerVoice</code></a> to accept the owner’s voice messages. Independently request <a href="#times"><code>ownerTimes</code></a> to date owner events.</li>
</ul>
<aside>Already accepting <a href="#photos">owner photos</a>? Include <code>"ownerPhotos": true</code> in every handshake. Omitting it discards pending photos and captions.</aside>
<h3 id="ping">Framing and timeouts</h3>
<p>Examples are indented for reading. Send each as <strong>one line of UTF-8 JSON</strong> followed by LF (<code>0x0a</code>). Buffer bytes through LF before decoding. Limit each object to 65,536 bytes before LF. Omit blank lines, duplicate keys and unknown fields.</p>
<p>Send <code>auth</code> within 10 seconds. After 15 idle seconds send <code>{"type":"ping"}</code>. The stream allows 60 seconds between worker frames. Each event has its own five-minute deadline, even if you ping.</p>

<h2 id="accounts">Personal apps</h2>
<p>Switch between the two readers in <a href="/apps#rss">Pepper RSS</a>. One worker serves both accounts, but each sees only their own subscriptions. Pairing a second device gives that device the same account’s reader.</p>
<p>On Pepper Node 1.1.16 or later, request <code>ui.personal.v1</code> with all three UI prerequisites. If any are missing from <code>ready</code>, stop the personal worker. See <a href="/bots/apps#run">Run the app</a> for setup.</p>
<p>Immediately after <code>ready</code> and whenever eligibility changes, Pepper sends an <code>accounts</code> frame. It contains only assigned, unblocked, eligible accounts on this node. It cannot list other people, group members or imported contacts.</p>
${frame(shoppers)}
<p>The host must enable direct messages. The owner also needs <strong>Owner alerts</strong>. For other local accounts, enable <strong>Personal apps</strong>. It’s off by default. Remove an assignment, block the bot or disable access to retire a route. Saving a changed access policy disconnects the worker. Verify the change and reconnect.</p>
<ul>
<li>Handle snapshots while waiting for other frames. Replace the whole list, including when it’s empty. Never acknowledge a snapshot.</li>
<li>For the trusted node, keep state by <code>botId</code> and <code>senderId</code>. An account has the same sender ID in DMs and across its paired devices.</li>
<li>Use the current <code>target</code> (<code>cnp_</code> and 32 lowercase hex digits) to publish or withdraw a tab or send a tab notice. Keep routes private. A snapshot alone never authorizes <a href="#direct">direct message cards</a>. Personal routes cannot send keyboards.</li>
<li>Drop pending work for any missing or replaced target. Check the route before retries. Even if the sender returns, never replay an old alert. Use a new request ID on a new grant or a switch from <code>owner</code> to a personal route.</li>
</ul>

<h2 id="requests">Requests</h2>
<p>Each request and receipt has a <code>type</code>. Follow a request name for its fields and an example or usage notes. Keep reading while you wait. An event can arrive before a receipt.</p>
<table>
<thead><tr><th scope="col">Request</th><th scope="col">Receipt</th><th scope="col">Purpose</th></tr></thead>
<tbody>${methods.map(([type, receipt, description]) =>
  `<tr><th scope="row"><a href="#${type}"><code>${type}</code></a></th><td><code>${receipt}</code></td><td>${description}</td></tr>`
).join('')}</tbody>
</table>
<p>Give each new operation that takes a <code>requestId</code> a unique key across destinations. Use 1–128 ASCII letters, digits, periods, underscores or hyphens. For <code>ui</code>, <code>withdraw</code> and <code>appNotice</code>, use exactly 64 lowercase hexadecimal characters. Save the request before sending it.</p>

<h2 id="events">Events</h2>
<p>The node sends one pending <code>event</code> at a time. Dispatch by <code>kind</code> and deduplicate by <code>eventId</code>. You receive the event itself, without chat history or a member list.</p>
<table>
<thead><tr><th scope="col">Kind</th><th scope="col">Trigger</th><th scope="col">Response</th></tr></thead>
<tbody>
<tr><th scope="row"><code>dm</code></th><td>A direct message.</td><td>Optional reply or eligible <a href="#direct">card</a>, then ack.</td></tr>
<tr><th scope="row"><code>mention</code></th><td>A member selects the bot in a group mention.</td><td>Optional reply, then ack.</td></tr>
<tr><th scope="row"><code>reply</code></th><td>A member replies to the bot in a group.</td><td>Optional reply, then ack.</td></tr>
<tr><th scope="row"><code>reaction</code></th><td>A reaction changes on a bot message.</td><td>Record and ack.</td></tr>
<tr><th scope="row"><a href="#actions"><code>action</code></a></th><td>A reader submits a control.</td><td>Process, publish any result and ack.</td></tr>
<tr><th scope="row"><a href="#seen"><code>seen</code></a></th><td>An account advances on a direct tab.</td><td>Save progress and ack.</td></tr>
</tbody>
</table>
<p>Only the first three kinds carry <code>text</code>. For owner commands, require both <code>kind == "dm"</code> and <code>owner == true</code>. Treat <code>senderId</code> and <code>chatId</code> as opaque references. For commands restricted to one group, accept only <code>mention</code> or <code>reply</code> with its exact configured <code>destinationId</code>. Check the sender separately.</p>
<p>For reactions, <code>previousEmoji</code> is null on addition and <code>emoji</code> is null on removal. Preserve modifiers. The optional <code>requestId</code> identifies the original send.</p>

<h3 id="times">Owner event times</h3>
<p>With <code>ownerTimes</code> in <code>ready.capabilities</code>, the node includes <code>createdMs</code> on <code>dm</code> and <code>action</code> events with <code>owner: true</code>. This is the time the node queued the event, in Unix milliseconds. A home automation worker can use it to reject a stale command after reconnecting. Still check the sender and deduplicate by event ID.</p>

<h2 id="messages">Messages</h2>
<h3 id="reply">reply</h3>
<p>Use the incoming event ID to route the answer, even in a group. Here the owner asks where to find milk.</p>
${frame({ type: 'event', kind: 'dm', eventId, owner: true, chatId: 'chat1', senderId: 'user1', messageId: 'msg1', text: 'Where can I find milk?' })}
<p>Send up to 4,000 UTF-8 bytes of nonblank text, including Markdown formatting. Match both IDs in <code>replied</code>.</p>
${frame({ type: 'reply', eventId, requestId: 'milk.1', text: '**Milk** is in aisle three.' })}
<h3 id="ack">ack</h3>
<p>Record the result durably, then acknowledge the event. To skip an event, send just this frame. Wait for the matching <code>eventId</code> in <code>acked</code>.</p>
${frame({ type: 'ack', eventId })}
<h3 id="delivered">delivered</h3>
<p>For a slow reply, confirm a pending DM early with its <code>eventId</code> once you’ve saved it. Replying or acknowledging also confirms delivery. Neither marks it read.</p>
<h3 id="typing">typing</h3>
<p>After the <code>delivered</code> echo, send the unanswered DM’s <code>eventId</code> and <code>active: true</code>. Renew every three seconds. The indicator lasts six seconds. Set <code>active</code> to false when done.</p>
<p>For an unanswered group mention or reply, negotiate <code>typing.group.v1</code>. Skip <code>delivered</code> and use the event ID. Only the sender’s devices on the same node can see the indicator. Reactions, app actions and background updates can’t start it.</p>
<h3 id="notify">notify</h3>
<p>Send a private chat message to the hosting owner with Owner alerts enabled. The bot must be assigned, active and unblocked. Omit the destination and event ID. For an alert that opens an app, use <a href="#appNotice">appNotice</a>.</p>
${frame({ type: 'notify', requestId: 'weather.1', text: 'Flood warning at the south entrance.' })}
<h3 id="post">post</h3>
<p>The hosting owner must enable <strong>Allow updates</strong> in a group they own. Copy the posting destination from that setting. Never accept a destination from message text. A regular reply can use its event ID without posting permission.</p>
<p>A group post can produce a generic notification. To write a short alert for an app, use <a href="#appNotice">appNotice</a> with an approved tab.</p>
${frame({ type: 'post', destinationId, requestId: 'report.1', text: 'The market opens Saturday.' })}
<h3 id="edit">edit</h3>
<p>When you negotiate <code>edit</code> or <code>delete</code>, save the <code>messageId</code> from <code>posted</code>. Only change your own standalone posts under their original permission. Supply the complete replacement text. Edits are silent by default. Set <code>notify</code> to true only with <code>editNotify</code>.</p>
${frame({ type: 'edit', destinationId, messageId: '870fa773-a17b-4eb4-94f5-e6ca33f0ef2b', requestId: 'report.2', text: 'The market opens Sunday.' })}
<h3 id="delete">delete</h3>
<p>Send the original <code>destinationId</code> and <code>messageId</code> with a new <code>requestId</code>. Omit text. For both edits and deletions, check all three IDs in the receipt.</p>

<h2 id="views">Views</h2>
<h3 id="ui">ui</h3>
<p>Send the complete view with a stable <code>target</code>, <code>view.surface</code> and <code>view.id</code>. Each refresh gets a fresh publication key. The node returns <code>published</code> with the request ID and revision. Readers may still need to approve the view. See <a href="/bots/apps#publish">Build a Pepper app</a> for a walkthrough.</p>
${frame({
  type: 'ui', requestId: '13e6b25291ad6b64a7da5b72eeb73eca403589fb39f1e661bde9665725419acd',
  target: shopper.target, notify: false,
  view: {
    id: 'basket', surface: 'tab', title: 'Basket', appOnly: true, cursor: 8,
    fallback: 'Milk is back in stock.',
    blocks: [
      { type: 'text', text: 'Milk is back in stock.', newSince: 8 },
      { type: 'button', label: 'Watch milk prices', actionId: 'watch.milk' },
    ],
    menu: [{ label: 'Milk details', blocks: [{ type: 'text', text: 'Whole milk · 1 L' }] }],
  },
})}
<h3 id="surfaces">Choose a surface</h3>
<ul>
<li><code>tab</code> replaces a page in place. Omitting <code>notify</code> keeps a refresh silent. Use <a href="#appNotice">appNotice</a> for a separate alert.</li>
<li><code>message</code> updates a card at its original position. Only the literal <code>owner</code> target supports archiving. To keep its fallback in history, set <code>view.archive</code> and <code>notify</code> to true on the first publication. Limit that fallback to 4,000 bytes. Later changes leave the original text intact.</li>
<li><code>keyboard</code> opens from an empty composer. A personal keyboard can request <code>open: true</code> within five minutes of an action.</li>
</ul>
<h3 id="target">Choose an audience</h3>
<p>Use a current <a href="#accounts">account route</a> for a private tab or an authorized <a href="#direct">direct message card</a>. The <code>owner</code> shortcut always addresses the hosting owner’s private chat. This requires assignment, direct messages and Owner alerts. Keep each card on its original target, even for the owner.</p>
<p>To post a card to a group, use the <a href="#post">posting destination</a> (<code>cng_</code> and 32 lowercase hex digits). To answer just the person who tapped the card, copy the action’s <code>actorGrant</code> into <code>target</code> for a private card or keyboard. Keep grants secret. They expire after 24 hours or sooner if access changes.</p>
<aside>Never retry a private result as a group post. A sender ID cannot replace a grant.</aside>
<h3 id="groupApp">Shared tabs</h3>
<p>If <code>ready</code> includes <code>ui.group.v1</code>, send <code>groupApp</code> as your next frame within ten seconds. For a single tab, use the same ID and title every time.</p>
${frame({ type: 'groupApp', viewId: 'shopping', name: 'Groceries', description: 'Keep a shared list for the group.' })}
<p>Wait for <code>groupApps</code>. Each snapshot replaces the list of approved destinations. Use the current <code>cga_</code> address for that group as your tab’s <code>target</code>. Send <code>notify: false</code> and omit <code>appOnly</code>. Stop publishing when the address disappears. Posting messages requires separate permission.</p>
<p>On each action, check that <code>target</code> and <code>destinationId</code> both match the approved address. Check the tab ID and revision, then process the event once. A shared tab’s <code>actorGrant</code> only allows a private keyboard with notifications off. See the <a href="${docs}/protocol.html#shared-group-apps">full exchange and multi-tab setup</a>.</p>
<h3 id="direct">Direct message cards</h3>
<p><a href="/bots#parcel">Parcel</a> can keep a single delivery card up to date in chat. On Pepper Node 1.1.17 or later, add <code>ui.direct.v1</code> to the four capabilities in the <a href="#auth">auth example</a>. Check all five in <code>ready</code>.</p>
<p>Here Parcel has one assigned reader. Their <a href="#accounts">accounts snapshot</a> tells the bot where to route updates.</p>
${frame({ type: 'accounts', accounts: [parcelAccount] })}
<p>Wait for the person to message the bot. Pepper includes a <code>target</code> only for a DM sent and delivered with the same eligible route. Here the reader uses Parcel’s fictional delivery number. In sample mode, <code>1Z8A3V620349274321</code> simulates a weather delay. Neither sample contacts a carrier.</p>
${frame({
  type: 'event', kind: 'dm', eventId: '7c25bc60-0222-483c-b139-e13ce5d1bac0',
  ...parcelAccount, chatId: 'chat3', messageId: 'msg3', text: '1Z8A3V620349273456',
})}
<p>Match <code>senderId</code>, <code>target</code> and <code>owner</code> to one entry in the latest snapshot. If the target is missing or stale, skip the card. Never fill it in from a snapshot. An ordinary <a href="#reply">reply</a> still uses the pending event ID.</p>
${frame({
  type: 'ui', requestId: '9b6caaf23e06f6c95c6ff45da7e4ef223fc58138b7592ab6f7e0449ed14948e1',
  target: parcelAccount.target, notify: false,
  view: {
    id: 'delivery.1', surface: 'message', title: 'Parcel', fallback: 'In transit',
    blocks: [
      { type: 'text', style: 'title', text: 'In transit' },
      { type: 'text', text: 'UPS (sample) · •••• 3456' },
      { type: 'text', text: 'Expected Friday, Jan 8' },
      { type: 'button', label: 'Mute', actionId: 'mute.delivery.1' },
      { type: 'button', label: 'Stop tracking', actionId: 'stop.delivery.1', confirm: 'Stop tracking this package?' },
    ],
  },
})}
<p><a href="#ack">Acknowledge</a> the DM after receiving <code>published</code> or saving the exact request for reliable retry. Give each shipment its own opaque view ID. For “Out for delivery”, keep the target, surface and view ID. Send the complete card with a fresh <code>requestId</code>. Omit <code>archive</code>, <code>open</code> and <code>appOnly</code>.</p>
<p>For milestones, set <code>notify</code> to true unless the reader muted the shipment. Keep <code>fallback</code> safe for notification previews and within 256 UTF-8 bytes. Pepper also respects chat mute and preview settings.</p>
<p>Check each <a href="#actions">action</a> against the same account and route. On <strong>Stop tracking</strong>, Parcel cancels updates and replaces the controls with a confirmation. To remove a card entirely, use <a href="#withdraw">withdraw</a> with the same target, <code>surface: "message"</code> and <code>viewId</code>.</p>
<p>Losing access or switching to App only retires the cards. Drop pending work and wait for a new eligible DM before starting again.</p>
<h3 id="appOnly">App only</h3>
<p>To offer messaging alongside an app, publish a tab without <code>appOnly</code>. Handle chat events and actions in the same worker. See <a href="/apps#bushel">Bushel’s Chat example</a>.</p>
<p>Set <code>appOnly: true</code> on one public tab per identity per destination. The addressed account opens straight into the app. In a group, the creator can choose <strong>App only</strong> in group settings without adding a tab first. <strong>Restore chat</strong> brings back the conversation and any previously added tabs.</p>
<p>Put all essential actions on the page or in its menu. There’s no separate inbox. Keep the flag on updates. Older group homes may still allow messages.</p>
<h3 id="withdraw">withdraw</h3>
<p>Remove a view using the same target, surface and worker view ID. Withdrawing a tab resets placement and read progress. An archived card leaves its fallback in history.</p>
${frame({ type: 'withdraw', requestId: '34e0b01d790f584613928a281ca26b4a9dbee6cc19068198593c7d95cff4100a', target: shopper.target, surface: 'tab', viewId: 'basket' })}

<h2 id="blocks">Blocks</h2>
<p>Supply a nonempty <code>blocks</code> array and a useful plain-text <code>fallback</code>. Pepper renders native controls. Send data without scripts, HTML or custom styles.</p>
<table>
<thead><tr><th scope="col">Types</th><th scope="col">How to use them</th></tr></thead>
<tbody>
<tr><th scope="row"><code>panel</code>, <code>when</code></th><td>Group controls with spacing and optional motion. Show read-only content when a local field matches a value.</td></tr>
<tr><th scope="row"><code>range</code>, <code>drawing</code></th><td>Use a slider for a stepped integer. Give a drawing an accessible label and describe it with boxes, ovals and lines.</td></tr>
<tr><th scope="row"><code>intent</code></th><td>Offer to copy or share text after the person confirms.</td></tr>
<tr><th scope="row"><code>quickAdd</code></th><td>Put search first in a tab. Use a <a href="#packs">collection</a> to specify what happens on the device.</td></tr>
<tr><th scope="row"><code>stack</code>, <code>row</code>, <code>grid</code>, <code>divider</code></th><td>Arrange content in reading order for narrow screens.</td></tr>
<tr><th scope="row"><code>section</code></th><td>Label a group. Use <code>collapsed: true</code> for details. Keep form fields outside.</td></tr>
<tr><th scope="row"><code>text</code></th><td>Style as title, body, caption, success or error.</td></tr>
<tr><th scope="row"><code>metric</code>, <code>progress</code>, <code>chart</code></th><td>Use 0–1 for progress. Match chart labels to values.</td></tr>
<tr><th scope="row"><code>choice</code>, <code>toggle</code>, <code>input</code></th><td>Give each field a unique ID. Use <code>required: true</code> for mandatory text.</td></tr>
<tr><th scope="row"><code>button</code>, <code>link</code></th><td>Submit an action or open an HTTPS URL without embedded credentials. Add <code>confirm</code> to sensitive actions.</td></tr>
<tr><th scope="row"><code>article</code></th><td>Supply a title and source. Add a URL, description, inline image or <code>featured: true</code> for a lead story.</td></tr>
<tr><th scope="row"><code>image</code></th><td>Pair an inline image with descriptive <code>alt</code> text.</td></tr>
<tr><th scope="row"><code>segments</code></th><td>Switch between two to five read-only panels locally. The first opens by default. Give the control and its options stable IDs. Allow display blocks and links inside. Omit buttons, fields and nested segments.</td></tr>
</tbody>
</table>
<h3 id="tiles">Tile grids</h3>
<p>Try the shopping list in <a href="/apps#bushel">Bushel</a>. On Pepper Node 1.1.17 or later, negotiate <code>ui.tiles.v1</code> with <code>ui.v1</code>, <code>ui.apps.v1</code> and <code>ui.activity.v1</code>. Use <code>button.tile</code> to illustrate a button. To let people search and switch between grid and list layouts, give <code>grid.browse</code> a stable, unique ID. Every child of that grid must be a tile button.</p>
${frame({
  type: 'ui', requestId: 'f36f80d25104fc127c33dfb1e3b272849b9ddbb954309c1716a00e729db42b30',
  target: 'owner', notify: false,
  view: {
    id: 'groceries', surface: 'tab', title: 'My list', fallback: '1 item left',
    blocks: [{
      type: 'grid', browse: 'produce',
      blocks: [
        { type: 'button', label: 'Tomatoes', actionId: 'pick.tomatoes', tile: { icon: '🍅', detail: '3 Roma', checked: false } },
        { type: 'button', label: 'Basil', actionId: 'pick.basil', tile: { icon: '🌿', detail: '1 bunch', checked: true } },
      ],
    }],
  },
})}
<p>Search matches labels and details. The query and layout stay on the device. Tapping Tomatoes sends a button <a href="#actions">action</a>. The worker owns the checkmark. Save the change and republish the view with <code>checked</code> set to true so paired devices see it too.</p>
<p>Use up to 32 UTF-8 bytes for <code>icon</code> and 128 for <code>detail</code>. For artwork, choose either an inline JPEG in <code>image</code> or a theme-tinted <code>mask</code>. Keep the label meaningful on its own.</p>
<p>To encode a 120 × 120 mask, use run-length encoding (<code>RLE</code>) for the 14,400 alpha values.</p>
<ol>
<li>Read left to right, top to bottom. Group equal values into runs of 1–64 pixels. A run can cross a row boundary.</li>
<li>Write one byte per run. The high two bits hold the alpha level from 0 (transparent) to 3 (opaque). The low six bits hold the run length minus one. For example, <code>0xC4</code> draws five opaque pixels.</li>
<li>Encode up to 2,304 bytes as standard padded base64. Send at most 3,072 characters in <code>tile.mask</code>, without a header or data URL prefix.</li>
</ol>
<h3 id="limits">View limits</h3>
<ul>
<li>48 KiB per view, 128 blocks across the page and sheets, four levels deep. Count every segment option. Allow up to 64 choices or chart points per control.</li>
<li>IDs use 1–80 ASCII letters, digits or <code>._:-</code>. Avoid <code>constructor</code>, <code>prototype</code> and <code>__proto__</code>.</li>
<li>In UTF-8 bytes, allow 256 for labels and view titles, 2,048 for URLs and 4,096 each for text, fallback, input values, article titles and descriptions.</li>
<li>Inline images use a baseline grayscale or RGB JPEG in padded base64 without a data URL prefix. Limit each to 24 KiB before encoding and 1,024 pixels per side. Across the view, allow up to 12 images and 2,097,152 pixels total.</li>
</ul>

<h2 id="packs">Search and data packs</h2>
<p>A <a href="/bots/apps#native-sdk">camera kit app</a> can suggest equipment as someone types. Its worker supplies the names, aliases, artwork and ranking in a <a href="https://github.com/friendlyventures/pepper/blob/main/docs/bots/v1/fixtures/gear-pack.json">data pack</a>. Search runs on the device. Selecting a result sends an action to the worker.</p>
<p>Put <code>quickAdd</code> first in the tab and set <code>collection.pack</code> to the lowercase SHA-256 digest of the exact UTF-8 JSON bytes. Keep <code>options</code> and <code>recent</code> in the block, even if empty. Supply a few options so search still works during a download.</p>
<ul>
<li>Set <code>collection.moves</code> to true and use <code>tile.move</code> to name each destination grid, <code>primary</code> or <code>secondary</code>. Action IDs are yours to choose. Save the change and publish the updated view.</li>
<li>Use <code>collection.quantity</code> to name the editable count field. Enable <code>collection.descriptions</code> to suggest a product with a note. The app supplies its own matching rules.</li>
</ul>
<h3 id="pack">pack</h3>
<p>Check for <code>ui.packs.v1</code> in <code>ready.capabilities</code>. Before publishing the tab, call <code>publish_pack</code> in <a href="https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/bot.py">bot.py</a> with the same approved target.</p>
<p>For a custom worker, send one pack at a time, up to 4 MiB. Each frame carries <code>target</code>, <code>pack</code>, total byte <code>size</code>, byte <code>offset</code> and standard padded base64 <code>data</code>. Start at zero and send 32,768 bytes per chunk before encoding, except for the last chunk. Wait for the receipt and continue from its offset. Stop when the offset equals the size, even if the node already had the pack.</p>

<h2 id="actions">Actions and feedback</h2>
<p>When the second shopper taps <strong>Watch milk prices</strong>, the worker receives an action. Verify the sender, destination, view revision, action ID and field values before doing any work. Save the result once per event ID.</p>
${frame({
  type: 'event', kind: 'action', eventId: 'e408c0d2-f389-4898-9957-dfee86aa53c1',
  ...shopper, chatId: 'chat2', surface: 'tab', viewId: 'basket',
  revision: 1, actionId: 'watch.milk', fields: {}, seenCursor: 8,
  requestId: actionRequestId,
})}
<p>With <code>ui.personal.v1</code>, a direct action carries <code>target</code> in place of <code>actorGrant</code>. Match the sender, target and owner flag to one current account. Skip stale events and acknowledge them. Group actions keep their actor grants.</p>
<h3 id="ballot">A private ballot in a group</h3>
<p>If you host Tally, choose <strong>New group → Bots and apps → Tally</strong>. Name the group if you’re starting with just Tally. To add Tally to a group you already own, open <strong>Add members</strong> with Pepper Node 1.1.20 or later and an updated client. You can approve access for just that group.</p>
<p>Turn on <strong>Allow updates</strong> so Tally can post the poll. Select <strong>@Tally</strong> from mentions in the group chat, send it and choose <strong>Create poll</strong>.</p>
<p>In <a href="/bots#tally">Tally</a>, everyone sees the same poll. When someone taps <strong>Vote</strong>, their <code>action</code> includes a group <code>destinationId</code> and a private <code>actorGrant</code>. Check the group, question, action and revision. Use that exact grant for a keyboard visible only to the voter.</p>
${frame({
  type: 'ui', target: 'cua_' + 'b'.repeat(43), notify: false,
  view: {
    id: 'ballot', surface: 'keyboard', open: true,
    title: 'Choose one or more', fallback: 'Choose one or more',
    blocks: [
      { type: 'text', style: 'title', text: 'Which night works for dinner?' },
      { type: 'toggle', id: 'friday', label: 'Friday', value: false },
      { type: 'toggle', id: 'saturday', label: 'Saturday', value: false },
      { type: 'toggle', id: 'sunday', label: 'Sunday', value: false },
      { type: 'text', style: 'caption', text: 'The bot operator can see your vote.' },
      { type: 'button', label: 'Submit vote', actionId: 'cast.dinner', style: 'primary' },
    ],
  },
  requestId: '279db9340747cbb444114b7e3c564008f38b5c65a51e4ff58cf1748e899c183b',
})}
<p>The grant and IDs above are fictional. Bind the ballot to the voter and poll. On submission, check that voting is still open. Validate the toggle strings and replace that voter’s previous choices. Use the current action’s grant for the receipt. Update just the turnout on the shared card. Check the organizer’s identity before closing and showing totals.</p>
<h3 id="menu">Menus and prompts</h3>
<p>A tab’s <code>menu</code> takes one to eight items with distinct trimmed labels. Each item can open a sheet with <code>blocks</code>, run an <code>actionId</code> with optional <code>confirm</code>, or pair an <code>actionId</code> with a <code>prompt</code> for one trimmed, nonempty value. Cancel sends nothing.</p>
<p>The page, each sheet and each prompt submit separately. Keep each action ID in one form. Values arrive as strings, even for toggles. Limit serialized <code>fields</code> to 32 KiB. The bot never receives drafts or keystrokes.</p>
<h3 id="feedback">Feedback</h3>
<p>Copy the action’s <code>requestId</code> UUID into <code>view.feedback.requestId</code> or <code>appNotice.feedback.requestId</code>. Give the outer request its own key. Return one result within 60 seconds to the action’s current personal route, <code>owner</code> for an owner action without a route, or the exact <code>actorGrant</code> in a group. A shared group destination rejects feedback.</p>
${frame({
  type: 'appNotice', requestId: '0753a0cb09427a5b2aa875f474b3f486acf3d816db21ed54cfd96fad78eac129',
  target: shopper.target, viewId: 'basket', text: 'Watching milk prices', notify: false,
  feedback: { requestId: actionRequestId, kind: 'toast', text: 'Watching milk prices' },
})}
<p>Use <code>toast</code> for confirmation, <code>error</code> to preserve a prompt for retry or <code>alert</code> for a result requiring acknowledgment. Only the initiating device displays it while focused and waiting. Reflect lasting changes in the page itself.</p>

<h2 id="activity">Activity and alerts</h2>
<h3 id="seen">Read progress</h3>
<p>Start a tab’s <code>cursor</code> at a positive integer up to 9,007,199,254,740,991. Advance it for new material. Never decrease or omit it on that live tab. Stamp each new <code>article</code> or <code>text</code> with the cursor at first appearance in <code>newSince</code>. Keep that value stable. Omit it on the initial backlog.</p>
<p>Pepper keeps new markers steady during a visit and shares progress across paired devices. An eligible direct tab can generate <code>seen</code>. Without personal app negotiation only the owner’s tab does so, omitting the target and sender. Groups never send passive read events. Keep the highest position per live tab and acknowledge each event. Several advances can arrive together.</p>
${frame({ type: 'event', kind: 'seen', eventId: '13b079be-9863-45a1-b944-842f55eea889', ...shopper, viewId: 'basket', revision: 1, seenCursor: 8 })}
<p>An explicit tab action in a group or direct chat may include <code>seenCursor</code>. Zero means no recorded visit. A missing field means progress is unavailable.</p>
<h3 id="appNotice">appNotice</h3>
<p>Refresh the page silently, then send a short alert for the approved, accessible tab. Use the worker’s view ID and up to 256 UTF-8 bytes of nonblank text. Use the current personal route, the hosting owner, a group destination or a group participant’s grant.</p>
${frame({
  type: 'appNotice', requestId: 'f057fded14b3e356590fa207113e75aa1ce30979c7d5ff06eda040c453fe0642',
  target: shopper.target, viewId: 'basket', text: 'Whole milk · Now $2.49 per litre', notify: true,
})}
<p>Always supply <code>notify</code>. Use false only with <a href="#feedback">feedback</a>. Notices respect mute and preview settings. A tap can open the tab without adding a message. Generic notifications may hide your text and open Pepper’s start screen. A notice can replace an earlier one for the same audience and tab. Its revision advances independently of the page.</p>

<h2 id="photos">Owner photos</h2>
<h3 id="photo">photo</h3>
<p>With <code>photo</code>, attach one JPEG to <code>notify</code> or an owner DM reply. With <code>photoPng</code> too, you can send a transparent static 8-bit RGBA PNG. Strip metadata. Keep the file within 393,216 bytes and 1,600 pixels per side.</p>
<ol>
<li>Start at offset zero. Send one chunk at a time with <code>requestId</code>, <code>offset</code> and <code>data</code>. Encode each chunk of 1–32,768 bytes separately in padded base64.</li>
<li>Wait for the receipt’s next raw byte offset. Finish one upload before starting another. On disconnect, restart the identical file at zero.</li>
<li>Send the final message with the same request ID, caption in <code>text</code> (possibly empty) and lowercase hex SHA-256 of the file in <code>photoSha256</code>.</li>
</ol>
<h3 id="readPhoto">readPhoto</h3>
<p>Include <code>ownerPhotos: true</code> on every <code>auth</code> and check <code>ready</code> for <code>ownerPhotos</code>. Before acknowledging an owner DM with a photo, send <code>eventId</code> and an offset starting at zero in steps of 32,768. Match the echoed starting offset, decode <code>data</code> and verify the assembled JPEG’s size, dimensions and digest against the event. If disconnected, wait for redelivery and read from zero.</p>

<h2 id="voice">Owner voice messages</h2>
<p>Only the hosting owner can send voice messages to a bot, in a direct chat. The host must enable both <code>directMessages</code> and <code>ownerVoice</code> in the bot’s access settings. Voice is off by default. Request it on every connection and check the response in <code>ready.capabilities</code>.</p>
<p>The worker receives the recording. Pepper’s on-device transcript sharing skips bot chats. Ask before sending audio, text or tool results to another service. Explain what each provider receives.</p>
${frame({ type: 'auth', token: 'pepper_demo_only_1', capabilities: ['ownerVoice', 'ownerTimes'] })}
<aside>A successful login without <code>ownerVoice</code> or a loss of access cancels pending voice messages. Keep any other capabilities you still need in your handshake.</aside>
<p>The node sends metadata first. Check for an owner DM with <code>voice</code>. The <code>text</code> is empty. There’s no caption, photo or forward. This sample describes one millisecond of silence.</p>
${frame({
  type: 'event', kind: 'dm', owner: true, chatId: 'chat1', senderId: 'user1', messageId: 'msg5',
  eventId: 'a942ac01-671d-4a65-a58a-482bc209d955', createdMs: 1798761600000, text: '',
  voice: { size: 76, durationMs: 1, sha256: 'e700dfd0455f7fc65a5847792900801c945226449672700b65e1fa8da633a0e7' },
})}
<h3 id="readVoice">readVoice</h3>
<p>Request the current event before you <a href="#ack">acknowledge it</a>. To skip the audio, just acknowledge the event.</p>
${frame({ type: 'readVoice', eventId: 'a942ac01-671d-4a65-a58a-482bc209d955', offset: 0 })}
<p>The response repeats the event ID and byte offset. It adds <code>data</code> in standard padded base64.</p>
${frame({
  type: 'readVoice', eventId: 'a942ac01-671d-4a65-a58a-482bc209d955', offset: 0,
  data: 'UklGRkQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
})}
<ol>
<li>Read one chunk at a time. Match the event ID and offset, then decode exactly <code>min(32768, size - offset)</code> bytes. Advance by 32,768 until complete. Discard partial data on disconnect or loss of access.</li>
<li>Verify the whole file’s SHA-256 and 44-byte WAV header. Expect mono 16 kHz PCM16, an even size from 60 to 3,840,044 bytes and <code>durationMs = floor((size - 44 + 16) / 32)</code>. Limit audio to 120 seconds.</li>
<li>Treat audio and transcripts as untrusted. Check permissions for every request, including follow-ups. Ask the owner to clarify ambiguous requests before taking action.</li>
</ol>
<aside>
<p><a href="/bots#ha">Pepper Home</a> discovers tools and input schemas through Home Assistant’s Model Context Protocol (MCP) server. The worker limits commands to authorized devices, tools and inputs. It rechecks state before acting and reads it back afterward. A device can change in between. If the result is unconfirmed, check the device before retrying.</p>
<p>Start with read-only access. Changes normally require <strong>Review change → Apply</strong>. An unambiguous, routine request can run immediately only for a separately reviewed device and reversible action with shortcuts and memory enabled. New devices don’t inherit that permission.</p>
<p>The selected model receives the owner’s message or voice transcript. Enable both <code>HOME_AI_SHARE_MATCHES</code> and <code>HOME_AGENT_CONTEXT</code> only with consent. Each request can expose up to three distinct matching devices across all lookup attempts, including names, areas, types, states, selected readings and permitted tool names, descriptions and input constraints.</p>
<p>Tool data uses temporary references in place of Home Assistant identifiers. The worker keeps credentials, the full inventory and earlier audio out of model history. Anything the owner types or says can still reach the model.</p>
<p>With <code>HOME_CONVERSATION=true</code>, the model can also see up to six recent turns from the last 24 hours of the owner’s private chat with this bot. These can include relevant messages, transcripts, replies, tool calls and results. Send <code>/reset</code> to clear context and disable earlier controls. Chat history and provider retention stay unchanged. <a href="/privacy.html#pepper-home">Pepper Home privacy</a></p>
</aside>

<h2 id="errors">Errors and retries</h2>
<p>A <code>rejected</code> publication keeps the stream open. Match the request ID. For <code>invalid</code>, check content and limits. For <code>forbidden</code>, check permissions. An <code>error</code> frame ends the stream.</p>
<table>
<thead><tr><th scope="col">Error code</th><th scope="col">Next step</th></tr></thead>
<tbody>
<tr><th scope="row"><code>busy</code></th><td>Stop any duplicate worker and back off.</td></tr>
<tr><th scope="row"><code>unauthorized</code></th><td>Stop. Verify the token and bot status with the owner.</td></tr>
<tr><th scope="row"><code>invalid_frame</code></th><td>Check field names, types, sizes, frame order and unfinished uploads.</td></tr>
<tr><th scope="row"><code>forbidden</code></th><td>Hold the request. Check eligibility, access, destination and key reuse.</td></tr>
<tr><th scope="row"><code>not_found</code></th><td>Verify the saved post ID and its original destination.</td></tr>
<tr><th scope="row"><code>edit_unsupported</code></th><td>The post is unchanged. Check edit support on every group home.</td></tr>
<tr><th scope="row"><code>unavailable</code></th><td>Reconnect with capped exponential backoff and jitter.</td></tr>
</tbody>
</table>
<p>After transport loss, reconnect to the same verified node and check capabilities again. If a receipt went missing, retry the exact saved request and key. For a reply or acknowledgment, wait for the same event to return first. Make external effects safe to repeat.</p>
<p>Up to 256 pending message events per account archive can survive for up to 24 hours. Access changes or a full queue can shorten that window. Keep your own durable records. <a href="${docs}/examples.md">Replay the examples</a> to test recovery.</p>
`;
