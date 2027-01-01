// Each example is one frame on the worker stream, formatted for reading.
const sample = (language, body) => {
  const text = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<pre><code class="language-${language}">${text}</code></pre>`;
};

export const appLinks = [
  ["connect", "Enable app features"],
  ["publish", "Publish a trail guide"],
  ["actions", "Handle a tap"],
  ["feedback", "Confirm privately"],
  ["notices", "Send a trail alert"],
  ["progress", "Mark new items"],
  ["groups", "Share with a group"],
];

export const apps = `
<h2 id="connect">Enable app features</h2>
<p>Start with the <a href="/bots/start">connected Python worker</a>. Give Scout a test bot assigned to the owner, with direct messages and owner alerts enabled. In <code>session()</code>, keep the peer and protocol checks. Replace the options and authentication lines with this request.</p>
${sample("python", `features = ["ui.v1", "ui.apps.v1", "ui.activity.v1"]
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
<p>Save this first page as <code>trails.json</code>. It lets a hiker compare two trails and ask Scout to watch the closed one.</p>
${sample("json", `{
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
}`)}
<p>Send the page once after negotiation. The worker’s <code>encode</code> helper writes one compact JSON line.</p>
${sample("python", `with open("trails.json", encoding="utf-8") as f:
    page = json.load(f)
await send.write_all(encode(**page))`)}
<p>Match <code>published</code> to the outgoing <code>requestId</code> and keep the returned <code>revision</code>. For a change, send the complete view with the same target, surface and view ID. Create a fresh ID with <code>secrets.token_hex(32)</code> for each new publication and persist it with the body. If a receipt goes missing, replay that exact pair. On <code>rejected</code>, check the content and permissions.</p>
<aside><strong>Try both trails.</strong> A segment switch stays on the device. Its two to five options can hold text, photos and links. The watch button sits outside the options so a tap can reach Scout. Keep the segment and option IDs stable to preserve the selection across refreshes.</aside>

<h2 id="actions">Handle a tap</h2>
<p>Tap <strong>Watch Bridge Trail</strong>. The node sends an action like this one. The grant below is fictional.</p>
${sample("json", `{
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
}`)}
<p>Adapt the sample’s receive loop before testing. Route receipts by <code>type</code> and events by <code>kind</code> before the text-message checks. Actions and read events have no <code>messageId</code>. Keep the heartbeat running.</p>
<p>Check the audience, sender, view, revision and action against the watch you offered. Treat submitted fields as untrusted strings. Store the watch and its pending response once, keyed by <code>eventId</code>. Only then acknowledge that event.</p>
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
<p>Put less frequent actions in the tab’s <code>menu</code>. A sheet can list watched trails. A prompt can ask for a trail name. Canceling sends nothing. Return <code>error</code> to preserve the input for another try, or <code>alert</code> for a result that needs acknowledgment.</p>

<h2 id="notices">Send a trail alert</h2>
<p>When the bridge opens, refresh Trails silently with <code>notify: false</code>. Update the fallback and the Bridge Trail block, raise the cursor to 2 and remove the completed watch. After the page is accepted, send one alert.</p>
${sample("json", `{
  "type": "appNotice",
  "requestId": "7ddab97d13147299e226c168912bf53b1a8ee700ea525fc6b20323f99cb40fbe",
  "target": "owner",
  "viewId": "trails",
  "notify": true,
  "text": "Bridge Trail reopened · 5 km loop clear"
}`)}
<p>A notice targets an approved, accessible tab. It can replace an earlier notice for the same audience and has its own revision. It leaves the page and chat history untouched. Keep the current conditions on the page so a hiker can always find them.</p>
<aside><strong>Write for a lock screen.</strong> Keep <code>text</code> within 256 UTF-8 bytes. Check <code>len(text.encode("utf-8"))</code> in Python. Leave out sensitive details. Alert settings can silence delivery. With previews enabled a tap can open Trails directly. A generic notification may hide your text and open Pepper at the start screen.</aside>

<h2 id="progress">Mark new items</h2>
<p>In the refreshed page, set <code>newSince</code> to 2 on the reopening text. Pepper marks it <strong>New</strong> for a hiker whose last visit was at cursor 1. The mark stays for that visit. Paired devices share the account’s progress.</p>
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
<p>For a hiking club, have the hosting node owner enable <strong>Allow updates</strong> for Scout in a group they own. Use the copied destination ID as <code>target</code>. The group creator can add Trails beside Chat or choose <strong>App only</strong> directly in group settings. <strong>Restore chat</strong> brings the conversation back and preserves previously added tabs.</p>
<p>Keep conditions on the shared page. A group notice reaches the group and cannot contain feedback. To confirm one member’s watch or alert just that member, target the exact <code>actorGrant</code> from their action. Keep grants private. They expire after 24 hours or sooner if access changes. Never redirect a failed private delivery to the group.</p>
<p>Groups send no passive read events. An explicit action can carry that person’s <code>seenCursor</code>. Zero means no recorded visit. An absent field means progress is unavailable.</p>
<p>Explore the <a href="/bots/reference">Bot API reference</a> for the complete frame shapes, limits and error handling.</p>`;
