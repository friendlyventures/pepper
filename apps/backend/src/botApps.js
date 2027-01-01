import { scoutExample } from './scoutExample.js';

// Each JSON example is one frame on the worker stream, formatted for reading.
const sample = (language, body) => {
  const text = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<pre><code class="language-${language}">${text}</code></pre>`;
};

export const hikers = {
  "type": "accounts",
  "accounts": [
    {"senderId":"hiker1","target":"cnp_0123456789abcdef0123456789abcdef","owner":true},
    {"senderId":"hiker2","target":"cnp_fedcba9876543210fedcba9876543210","owner":false}
  ]
};
const hiker = hikers.accounts[1];

export const trailPage = {
  "type": "ui",
  "requestId": "44b9ad4500914e612b75ac20bd818fef9b009dead5594eaa8537211558178aaa",
  "target": hiker.target,
  "notify": false,
  "view": {
    "id": "trails",
    "surface": "tab",
    "appOnly": true,
    "title": "Trails",
    "cursor": 1,
    "fallback": "Pine Loop is open. Bridge Trail is closed.",
    "menu": [
      {
        "label": "Trailheads",
        "blocks": [
          {"type": "text", "text": "Pine Loop · North gate"},
          {"type": "text", "text": "Bridge Trail · Mill pond"}
        ]
      }
    ],
    "blocks": [
      {
        "type": "segments",
        "id": "trail",
        "options": [
          {
            "id": "pine",
            "label": "Pine Loop",
            "blocks": [
              {"type": "text", "text": "Open · 3 km through the pines"}
            ]
          },
          {
            "id": "bridge",
            "label": "Bridge Trail",
            "blocks": [
              {"type": "text", "text": "Closed for repairs · 5 km"}
            ]
          }
        ]
      },
      {
        "type": "button",
        "label": "Watch Bridge Trail",
        "actionId": "watch.bridge"
      }
    ]
  }
};

export const watchEvent = {
  "type": "event",
  "kind": "action",
  "eventId": "ef434e66-9aeb-47d0-a093-8464246b5580",
  "requestId": "c141935c-a978-4134-9f9e-31ece929a0b3",
  ...hiker,
  "chatId": "scout-demo",
  "surface": "tab",
  "viewId": "trails",
  "revision": 1,
  "actionId": "watch.bridge",
  "fields": {},
  "seenCursor": 1
};

export const trailNotice = {
  "type": "appNotice",
  "requestId": "7ddab97d13147299e226c168912bf53b1a8ee700ea525fc6b20323f99cb40fbe",
  "target": hiker.target,
  "viewId": "trails",
  "notify": true,
  "text": "Bridge Trail reopened · 5 km loop clear"
};

export const appLinks = [
  ["run", "Run the app"],
  ["connect", "Enable app features"],
  ["accounts", "Route by account"],
  ["publish", "Publish a trail guide"],
  ["actions", "Handle a tap"],
  ["feedback", "Confirm privately"],
  ["notices", "Send a trail alert"],
  ["progress", "Mark new items"],
  ["groups", "Share with a group"],
];

export const apps = `
<h2 id="run">Run the app</h2>
<p>Give two hikers their own trail guides with one Python worker on Pepper Node 1.1.16 or later. You can also try it with just the owner. Use a fresh test bot. Scout replaces chat for every eligible account, ignores other events and sends no notifications.</p>
<ol>
  <li>Complete the <a href="/bots/start">quickstart</a> through setup. Stop the worker. Keep an unchanged copy of <code>bot.py</code>.</li>
  <li>Under <strong>Manage node → Bots → Scout → Edit access</strong>, enable <strong>Direct messages</strong> and <strong>Owner alerts</strong>. Choose <strong>No groups</strong>. To include a second test account on this node, enable <strong>Personal apps</strong>. Choose <strong>Save access</strong>.</li>
  <li>Use <strong>Contacts → Add to contacts</strong> to assign only the test accounts. By default only the owner can use an app. Turning it on includes all eligible assignments on this node.</li>
  <li><a href="/bots/scout.py" download="scout.py">Download scout.py</a> and save it beside <code>bot.py</code>. Repeat the <a href="/bots/start#run-the-worker">connection commands</a> with <code>scout.py</code> in place of <code>bot.py</code>.</li>
  <li>Open Scout on one account and tap <strong>Show detour</strong>. Its paired devices show the path by Mill Pond. The other hiker still sees the closure. Tap <strong>Back to trails</strong> to return.</li>
</ol>
<details class="example"><summary>Read scout.py</summary>${sample("python", scoutExample)}</details>
<aside><strong>Restore chat when you finish.</strong> Keep <code>scout.sqlite3</code> beside the script. It stores each account’s last request and route. Protect this file like a credential. Before changing permissions, stop the worker with <kbd>Ctrl</kbd> + <kbd>C</kbd> and repeat the connection commands using <code>scout.py --restore</code> to withdraw the saved demo tabs that still have matching access. If you force-quit and Scout reports a busy connection, wait a minute and try <code>--restore</code> again from the same folder.</aside>
<p>If you change <strong>Edit access</strong>, the node closes the session. Confirm the change and reconnect with the same token. Adding or removing a contact updates the running worker automatically.</p>
<h2 id="connect">Enable app features</h2>
<aside><strong>Before you publish</strong><br>The snippets below extend the idea with a trail watch. They are excerpts for a new worker. Scout’s original <code>next_event()</code> expects a message ID. Change the <a href="#actions">receive loop</a> to handle account snapshots, actions, read events and receipts before running these snippets. Use a dedicated test bot.</aside>
<p>Start with the <a href="/bots/start">Python quickstart</a>. For the two-hiker example, use the <a href="#run">access settings above</a>.</p>
<p>In <code>bot.py</code>, keep the peer and protocol checks in <code>session()</code>. Replace the options and authentication lines with this request.</p>
${sample("python", `import secrets

features = ["ui.v1", "ui.apps.v1", "ui.activity.v1", "ui.personal.v1"]
if reactions:
    features.append("reactions")
await send.write_all(encode(
    type="auth", token=token, capabilities=features
))`)}
<p>After the existing <code>ready</code> checks, verify what the node accepted on every connection.</p>
${sample("python", `if not set(features).issubset(caps):
    raise StopBot("Scout needs personal apps and all three UI prerequisites.")`)}
<p><code>ui.v1</code> gives Scout native views and actions. <code>ui.apps.v1</code> adds media, menus, prompts and feedback. <code>ui.activity.v1</code> adds local switches, read positions and alerts. Add <code>ui.personal.v1</code> for private account routes. If the node omits it, stop before sending any pages.</p>

<h2 id="accounts">Route by account</h2>
<p>Right after <code>ready</code>, the node sends an <a href="/bots/reference#accounts">accounts snapshot</a>. Here both hikers have access. The IDs below are fictional.</p>
${sample("json", JSON.stringify(hikers, null, 2))}
<details class="example">
<summary>What if the second hiker loses access?</summary>
<p>Scout receives just the owner’s route. Stop sending to <code>hiker2</code>, including retries of the trail alert. The owner can keep using their own page.</p>
${sample("json", JSON.stringify({type: "accounts", accounts: [hikers.accounts[0]]}, null, 2))}
</details>
<p>Within this node, store watches by <code>botId</code> and <code>senderId</code>. Use the latest <code>target</code> to deliver a page. Take a route only from the current snapshot, never from input fields or message text.</p>
${sample("python", `def routes(snapshot):
    return {row["senderId"]: row for row in snapshot["accounts"]}

snapshot = await anext(inbox)
check(snapshot, "accounts")
accounts = routes(snapshot)`)}
<p>Replace the whole map on each new snapshot, even an empty one. A snapshot can arrive while you await a receipt. It needs no acknowledgment. Cancel pending sends and alerts for any removed or changed route. The same hiker can return with a new target. Use a fresh request ID to publish their page again.</p>

<h2 id="publish">Publish a trail guide</h2>
<p>Choose a <code>tab</code> for a page that changes in place. With <code>appOnly</code> enabled, opening Scout takes each hiker straight to Trails, with no chat composer. Personal routes support tabs and notices. For other surfaces, see <a href="/bots/reference#target">Choose an audience</a>.</p>
<p>Save this first page as <code>trails.json</code> beside <code>bot.py</code>. It lets a hiker compare two trails and ask Scout to watch the closed one.</p>
${sample("json", JSON.stringify(trailPage, null, 2))}
<p>Use the page as a template. Give each account a separate copy. The worker’s <code>encode</code> helper writes one compact JSON line. Before restarting Scout, adapt the receive loop as described <a href="#actions">below</a>.</p>
${sample("python", `import copy

def publication(template, account):
    page = copy.deepcopy(template)
    page["target"] = account["target"]
    page["requestId"] = secrets.token_hex(32)
    return page

with open("trails.json", encoding="utf-8") as f:
    template = json.load(f)`)}
<p>For each sender in the latest snapshot, create <code>page = publication(template, accounts[sender])</code>, save it and send <code>await send.write_all(encode(**page))</code>. Match <code>published</code> to the outgoing <code>requestId</code> and keep the returned <code>revision</code>. On <code>rejected</code>, check the content and permissions.</p>
<p>For changes, send the complete view with the same target, surface, view ID and <code>appOnly</code> flag. Give each publication a fresh ID with <code>secrets.token_hex(32)</code>. Persist it with the body so you can replay that exact pair after a lost receipt.</p>
<aside><strong>Try both trails.</strong> A segment switch stays on the device. Its two to five options can hold text, photos and links. The watch button sits outside the options so a tap can reach Scout. Keep the segment and option IDs stable to preserve the selection across refreshes.</aside>

<h2 id="actions">Handle a tap</h2>
<p>In <code>next_event()</code>, keep the heartbeat and return each non-pong frame before the text-message checks. In <code>session()</code>, handle <code>accounts</code> first, then dispatch receipts by <code>type</code> and events by <code>kind</code>. Apply the original message checks only to message events. An action or read event has no <code>messageId</code>.</p>
<p>When the second hiker taps <strong>Watch Bridge Trail</strong>, the node identifies their account and current route.</p>
${sample("json", JSON.stringify(watchEvent, null, 2))}
<p>Match <code>senderId</code>, <code>target</code> and <code>owner</code> against the current map. If access has changed, skip the effect and acknowledge the pending event. Otherwise check the view, revision and action against that account’s page. Treat submitted fields as untrusted strings. Store the watch and its pending response once, keyed by <code>eventId</code>. Acknowledge the event and wait for <code>acked</code>.</p>
${sample("json", `{
  "type": "ack",
  "eventId": "ef434e66-9aeb-47d0-a093-8464246b5580"
}`)}

<h2 id="feedback">Confirm privately</h2>
<p>Send a quiet <code>appNotice</code> with a toast. The outer request ID identifies your publication. Copy the action’s UUID into <code>feedback.requestId</code> so Pepper can match the result to the tap.</p>
${sample("json", `{
  "type": "appNotice",
  "requestId": "66f48c21533c3a9661acfd483e552fce3d73818d85ca5393529ecad8e5e48cb5",
  "target": "${hiker.target}",
  "viewId": "trails",
  "notify": false,
  "text": "Watching Bridge Trail",
  "feedback": {
    "requestId": "c141935c-a978-4134-9f9e-31ece929a0b3",
    "kind": "toast",
    "text": "We’ll let you know when the bridge opens."
  }
}`)}
<p>The node accepts one result within 60 seconds. Only the initiating device shows it while focused and waiting. Update that hiker’s page to show the lasting watch state. A quiet notice requires feedback.</p>
<p>Open <strong>… → Trailheads</strong>. Pepper builds this sheet from the tab’s <code>menu</code> without contacting Scout. A <a href="https://docs.peppermessenger.com/bots/v1/protocol.html#menus-prompts-and-feedback">menu prompt</a> can also ask for a trail name. Canceling sends nothing. Return <code>error</code> to preserve the input for another try, or <code>alert</code> for a result that needs acknowledgment.</p>

<h2 id="notices">Send a trail alert</h2>
<p>When the bridge opens, look up the watcher’s current route again. Only proceed for an active watch with the same route as the saved request. Refresh Trails silently. Start from the original page, update the conditions and remove the watch button.</p>
${sample("python", `import copy
import secrets

update = copy.deepcopy(page)
update["requestId"] = secrets.token_hex(32)
view = update["view"]
view["cursor"] = 2
view["fallback"] = "Both trails are open."
switch = view["blocks"][0]
bridge = switch["options"][1]
bridge["blocks"] = [
    {"type": "text", "text": "Reopened · 5 km", "newSince": 2}
]
view["blocks"] = [switch]
await send.write_all(encode(**update))`)}
<p>Once the node accepts the page, alert the hiker who requested the watch.</p>
${sample("json", JSON.stringify(trailNotice, null, 2))}
<p>A notice targets an approved, accessible tab. It can replace an earlier notice for the same audience and has its own revision. It leaves the page and chat history untouched. Keep the current conditions on the page so a hiker can always find them.</p>
<aside><strong>Write for a lock screen.</strong> Keep <code>text</code> within 256 UTF-8 bytes. Check <code>len(text.encode("utf-8"))</code> in Python. Leave out sensitive details. Alert settings can silence delivery. With previews enabled a tap can open Trails directly. A generic notification may hide your text and open Pepper at the start screen.</aside>

<h2 id="progress">Mark new items</h2>
<p>The reopening text has <code>newSince</code> set to 2. Pepper marks it <strong>New</strong> for a hiker whose last visit was at cursor 1. The mark stays for that visit. Paired devices share the account’s progress.</p>
<p>Use a positive, increasing <code>cursor</code> for fresh material. Keep it steady for cosmetic edits. Omit <code>newSince</code> on the initial backlog and preserve each new text or article block’s original value as later items arrive.</p>
${sample("json", `{
  "type": "event",
  "kind": "seen",
  "eventId": "fc8fba08-9f03-46c6-a584-38455fa8221b",
  "owner": false,
  "senderId": "${hiker.senderId}",
  "target": "${hiker.target}",
  "viewId": "trails",
  "revision": 2,
  "seenCursor": 2
}`)}
<p>Scout can receive a <code>seen</code> event when an eligible hiker views the page. Verify the same account and route before saving progress. Advances can merge. Save the highest position for this live tab and acknowledge by event ID. A visit gives no reply permission and says nothing about which trails the hiker read.</p>

<h2 id="groups">Share with a group</h2>
<p>For a hiking club, have the hosting node owner add Scout to a group they own and choose <strong>Allow updates → Copy destination ID</strong>. Use that ID as <code>target</code>. The group creator can add Trails beside Chat or choose <strong>App only</strong> directly in group settings. <strong>Restore chat</strong> brings the conversation back and preserves previously added tabs.</p>
<p>Keep conditions on the shared page. A group notice reaches the group and cannot contain feedback. To confirm one member’s watch or alert just that member, target the exact <code>actorGrant</code> from their action. Keep grants private. They expire after 24 hours or sooner if access changes. Never redirect a failed private delivery to the group.</p>
<p>Groups send no passive read events. An explicit action can carry that person’s <code>seenCursor</code>. Zero means no recorded visit. An absent field means progress is unavailable.</p>
<aside><strong>Finished testing?</strong> To restore Scout’s direct chat, send <code>withdraw</code> with a fresh <code>requestId</code>, the current account’s original target, surface <code>tab</code> and <code>viewId</code> set to <code>trails</code>. Removing the tab resets its placement and read state.</aside>
<p>Explore the <a href="/bots/reference">Bot API reference</a> for the complete frame shapes, limits and error handling.</p>`;
