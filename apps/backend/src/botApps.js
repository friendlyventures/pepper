import { scoutExample } from './scoutExample.js';

// Each JSON example is one frame on the worker stream, formatted for reading.
const sample = (language, body) => {
  const text = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<pre><code class="language-${language}">${text}</code></pre>`;
};

export const trailPage = {
  "type": "ui",
  "requestId": "44b9ad4500914e612b75ac20bd818fef9b009dead5594eaa8537211558178aaa",
  "target": "owner",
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
  "owner": true,
  "chatId": "scout-demo",
  "senderId": "hiker",
  "surface": "tab",
  "viewId": "trails",
  "revision": 1,
  "actionId": "watch.bridge",
  "fields": {},
  "seenCursor": 1,
  "actorGrant": "cua_0123456789abcdef0123456789abcdef0123456789a"
};

export const trailNotice = {
  "type": "appNotice",
  "requestId": "7ddab97d13147299e226c168912bf53b1a8ee700ea525fc6b20323f99cb40fbe",
  "target": "owner",
  "viewId": "trails",
  "notify": true,
  "text": "Bridge Trail reopened · 5 km loop clear"
};

export const appLinks = [
  ["run", "Run the app"],
  ["connect", "Enable app features"],
  ["publish", "Publish a trail guide"],
  ["actions", "Handle a tap"],
  ["feedback", "Confirm privately"],
  ["notices", "Send a trail alert"],
  ["progress", "Mark new items"],
  ["groups", "Share with a group"],
];

export const apps = `
<h2 id="run">Run the app</h2>
<p>This small Python demo turns a dedicated test bot into a two-page trail guide. It sends no alerts. Use a fresh test bot so there are no queued messages or other apps.</p>
<ol>
  <li>Complete the <a href="/bots/start">quickstart</a> through setup. Stop the worker. Keep an unchanged copy of <code>bot.py</code>.</li>
  <li>Assign only yourself under <strong>Contacts</strong>. Enable <strong>Direct messages</strong> and <strong>Owner alerts</strong>. Choose <strong>No groups</strong>.</li>
  <li><a href="/bots/scout.py" download="scout.py">Download scout.py</a> and save it beside <code>bot.py</code>. Repeat the <a href="/bots/start#run-the-worker">connection commands</a> with <code>scout.py</code> in place of <code>bot.py</code>.</li>
  <li>Open Scout in Pepper and tap <strong>Show detour</strong>, then <strong>Back to trails</strong>. The worker replaces the page after each tap.</li>
</ol>
<details class="example"><summary>Read scout.py</summary>${sample("python", scoutExample)}</details>
<aside><strong>Restore chat when you finish.</strong> Keep <code>scout.sqlite3</code> beside the script. It saves the last request for retries. Stop the worker with <kbd>Ctrl</kbd> + <kbd>C</kbd> and repeat the connection commands using <code>scout.py --restore</code> to remove the demo. If you force-quit and Scout reports a busy connection, wait a minute and try <code>--restore</code> again from the same folder.</aside>
<h2 id="connect">Enable app features</h2>
<aside><strong>Before you publish</strong><br>The snippets below explain a complete exchange. Scout’s original <code>next_event()</code> expects a message ID. Change the <a href="#actions">receive loop</a> to handle actions, read events and receipts before running these snippets. Use a dedicated test bot.</aside>
<p>Start with the <a href="/bots/start">Python quickstart</a>. In Scout’s <strong>Edit access</strong> settings, assign the owner under <strong>Contacts</strong> and enable <strong>Direct messages</strong> and <strong>Owner alerts</strong>.</p>
<p>In <code>bot.py</code>, keep the peer and protocol checks in <code>session()</code>. Replace the options and authentication lines with this request.</p>
${sample("python", `import secrets

features = ["ui.v1", "ui.apps.v1", "ui.activity.v1"]
if reactions:
    features.append("reactions")
await send.write_all(encode(
    type="auth", token=token, capabilities=features
))`)}
<p>After the existing <code>ready</code> checks, verify what the node accepted on every connection.</p>
${sample("python", `if not set(features).issubset(caps):
    raise StopBot("Scout needs all three UI capabilities.")`)}
<p><code>ui.v1</code> gives Scout native views and actions. <code>ui.apps.v1</code> adds media, menus, prompts and feedback. <code>ui.activity.v1</code> adds local switches, read positions and alerts. For older nodes you can keep a text command or a simpler view using only the negotiated features.</p>

<h2 id="publish">Publish a trail guide</h2>
<p>Choose a <code>tab</code> for a page that changes in place. With <code>appOnly</code> enabled, opening Scout takes the owner straight to Trails, with no chat composer. For a poll in chat use a <code>message</code> card instead. A <code>keyboard</code> puts shortcuts in the empty composer.</p>
<p>Save this first page as <code>trails.json</code> beside <code>bot.py</code>. It lets a hiker compare two trails and ask Scout to watch the closed one.</p>
${sample("json", JSON.stringify(trailPage, null, 2))}
<p>Send the page once after negotiation. The worker’s <code>encode</code> helper writes one compact JSON line. Before restarting Scout, adapt the receive loop as described <a href="#actions">below</a>.</p>
${sample("python", `with open("trails.json", encoding="utf-8") as f:
    page = json.load(f)
await send.write_all(encode(**page))`)}
<p>Match <code>published</code> to the outgoing <code>requestId</code> and keep the returned <code>revision</code>. On <code>rejected</code>, check the content and permissions.</p>
<p>For changes, send the complete view with the same target, surface, view ID and <code>appOnly</code> flag. Give each publication a fresh ID with <code>secrets.token_hex(32)</code>. Persist it with the body so you can replay that exact pair after a lost receipt.</p>
<aside><strong>Try both trails.</strong> A segment switch stays on the device. Its two to five options can hold text, photos and links. The watch button sits outside the options so a tap can reach Scout. Keep the segment and option IDs stable to preserve the selection across refreshes.</aside>

<h2 id="actions">Handle a tap</h2>
<p>In <code>next_event()</code>, keep the heartbeat and return each non-pong frame before the text-message checks. In <code>session()</code>, dispatch receipts by <code>type</code> and events by <code>kind</code>. Apply the original message checks only to message events. An action or read event has no <code>messageId</code>.</p>
<p>When a hiker taps <strong>Watch Bridge Trail</strong>, the node sends an action like this one. The grant below is fictional.</p>
${sample("json", JSON.stringify(watchEvent, null, 2))}
<p>Check the audience, sender, view, revision and action against the watch you offered. Treat submitted fields as untrusted strings. Store the watch and its pending response once, keyed by <code>eventId</code>. Then acknowledge the event and wait for <code>acked</code>.</p>
${sample("json", `{
  "type": "ack",
  "eventId": "ef434e66-9aeb-47d0-a093-8464246b5580"
}`)}

<h2 id="feedback">Confirm privately</h2>
<p>Send a quiet <code>appNotice</code> with a toast. The outer request ID identifies your publication. Copy the action’s UUID into <code>feedback.requestId</code> so Pepper can match the result to the tap.</p>
${sample("json", `{
  "type": "appNotice",
  "requestId": "66f48c21533c3a9661acfd483e552fce3d73818d85ca5393529ecad8e5e48cb5",
  "target": "owner",
  "viewId": "trails",
  "notify": false,
  "text": "Watching Bridge Trail",
  "feedback": {
    "requestId": "c141935c-a978-4134-9f9e-31ece929a0b3",
    "kind": "toast",
    "text": "We’ll let you know when the bridge opens."
  }
}`)}
<p>The node accepts one result within 60 seconds. Only the initiating device shows it while focused and waiting. Update the owner’s page to show the lasting watch state. A quiet notice requires feedback.</p>
<p>Open <strong>… → Trailheads</strong>. Pepper builds this sheet from the tab’s <code>menu</code> without contacting Scout. A <a href="https://docs.peppermessenger.com/bots/v1/protocol.html#menus-prompts-and-feedback">menu prompt</a> can also ask for a trail name. Canceling sends nothing. Return <code>error</code> to preserve the input for another try, or <code>alert</code> for a result that needs acknowledgment.</p>

<h2 id="notices">Send a trail alert</h2>
<p>When the bridge opens, refresh Trails silently. Start from the original page, update the conditions and remove the watch button.</p>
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
  "owner": true,
  "viewId": "trails",
  "revision": 3,
  "seenCursor": 2
}`)}
<p>Scout can receive a <code>seen</code> event when the owner views the page. Advances can merge. Save the highest position for this live tab and acknowledge by event ID. A visit gives no reply permission and says nothing about which trails the hiker read.</p>

<h2 id="groups">Share with a group</h2>
<p>For a hiking club, have the hosting node owner add Scout to a group they own and choose <strong>Allow updates → Copy destination ID</strong>. Use that ID as <code>target</code>. The group creator can add Trails beside Chat or choose <strong>App only</strong> directly in group settings. <strong>Restore chat</strong> brings the conversation back and preserves previously added tabs.</p>
<p>Keep conditions on the shared page. A group notice reaches the group and cannot contain feedback. To confirm one member’s watch or alert just that member, target the exact <code>actorGrant</code> from their action. Keep grants private. They expire after 24 hours or sooner if access changes. Never redirect a failed private delivery to the group.</p>
<p>Groups send no passive read events. An explicit action can carry that person’s <code>seenCursor</code>. Zero means no recorded visit. An absent field means progress is unavailable.</p>
<aside><strong>Finished testing?</strong> To restore Scout’s direct chat, send <code>withdraw</code> with a fresh <code>requestId</code>, target <code>owner</code>, surface <code>tab</code> and <code>viewId</code> set to <code>trails</code>. Removing the tab resets its placement and read state.</aside>
<p>Explore the <a href="/bots/reference">Bot API reference</a> for the complete frame shapes, limits and error handling.</p>`;
