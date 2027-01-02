import { basketExample } from './basketExample.js';

// Each JSON example is one frame on the worker stream, formatted for reading.
const sample = (language, body) => {
  const text = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<pre><code class="language-${language}">${text}</code></pre>`;
};

export const shoppers = {
  "type": "accounts",
  "accounts": [
    {"senderId":"shopper1","target":"cnp_0123456789abcdef0123456789abcdef","owner":true},
    {"senderId":"shopper2","target":"cnp_fedcba9876543210fedcba9876543210","owner":false}
  ]
};
const shopper = shoppers.accounts[1];

const frame = obj => sample("json", JSON.stringify(obj, null, 2));
const viewId = "basket.7fa03eb040d313055fafbdb8";
const target = shopper.target;
const action = {
  type: "event", kind: "action", eventId: "ef434e66-9aeb-47d0-a093-8464246b5580",
  requestId: "c141935c-a978-4134-9f9e-31ece929a0b3",
  ...shopper, chatId: "chat2", surface: "tab", viewId,
  revision: 1, actionId: "toggle.0", fields: {},
};

export const appLinks = [
  ["run", "Run the app"],
  ["native-sdk", "Python SDK"],
  ["connect", "Enable app features"],
  ["accounts", "Route by account"],
  ["publish", "Draw a shopping list"],
  ["actions", "Handle a tap"],
  ["feedback", "Confirm privately"],
  ["notices", "Send a reminder"],
  ["progress", "Mark new items"],
  ["groups", "Share with a group"],
];

export const apps = `
<h2 id="run">Run the app</h2>
<p><a href="/bots/basket.py" download="basket.py">Download basket.py</a> and follow the <a href="/bots/start">quickstart</a> with a new registration. Each person gets an independent shopping list. Their paired devices share that list. The worker keeps the data in a local SQLite file.</p>
<details class="example"><summary>Read basket.py</summary>${sample("python", basketExample)}</details>
<aside><strong>Before inviting anyone</strong>, explain that Basket replaces the chat with a list and the worker operator can read it. Use two consenting test accounts on the same node.</aside>
<ol>
  <li>In <strong>Manage node → Bots → Basket → Edit access</strong>, keep <strong>Direct messages</strong> and <strong>Owner alerts</strong> on. Enable <strong>Personal apps</strong> and choose <strong>Save access</strong>.</li>
  <li>Under <strong>Contacts → Add to contacts</strong>, choose the second local account and press <strong>Add</strong>. If the worker disconnected, <a href="/bots/start#run-the-worker">restart it</a> in the same folder.</li>
  <li>Tap Milk on one account. Open Basket on its paired device and on the other account. Only the first shopper’s devices should show the change.</li>
</ol>
<p>When you’re done, <a href="/bots/start#restore">restore the chats</a> before removing access. Use <strong>Remove from contacts</strong> to revoke one assignment. Turn off <strong>Personal apps</strong> to revoke all guest routes. The owner has separate permissions.</p>

<h2 id="native-sdk">Build native views with the Python SDK</h2>
<p>In this lighting panel, moving the slider to zero shows a warning on the device. Only <strong>Apply</strong> sends an action to the worker. Save the example as <code>lights.py</code> beside <a href="https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/pepper_ui.py">pepper_ui.py</a>. Run <code>python3 lights.py</code> to see the view as JSON.</p>
${sample("python", `import json
import pepper_ui as ui

lights = ui.Panel(
    ui.Range(
        "level", "Brightness",
        min=0, max=100,
        value=60, step=5, unit="%",
    ),
    ui.When(
        "level", "0",
        ui.Text("Lights will turn off."),
    ),
    ui.Button("apply", "Apply"),
)
view = ui.View(
    "lights", "Studio", lights,
    fallback="Set the brightness",
)
print(json.dumps(view.wire()))`)}
<p>The <a href="/bots/reference#actions">action</a> carries the brightness in <code>fields.level</code>. Check the sender’s access and validate the value in your worker before changing the lights.</p>
<p>From the root of a <a href="https://github.com/friendlyventures/pepper/tree/main/examples/bots/python">Pepper checkout</a>, run <a href="https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/studio.py">studio.py</a> to print the views locally. You don’t need credentials.</p>
${sample("shell", `cd examples/bots/python
python3 studio.py gear
python3 studio.py home`)}
<p>Compare the <a href="https://github.com/friendlyventures/pepper/blob/main/docs/bots/v1/fixtures/gear.json">equipment tab</a> with its <a href="/bots/reference#packs">search data</a>. Then compare the <a href="https://github.com/friendlyventures/pepper/blob/main/docs/bots/v1/fixtures/home.json">home panel</a> with its <a href="https://github.com/friendlyventures/pepper/blob/main/docs/bots/v1/fixtures/home-active.json">active state</a>. See the <a href="/bots/reference#blocks">block reference</a> for layout, visibility and input controls.</p>

<h2 id="connect">Enable app features</h2>
<p>Look at <code>session</code> in the download. After checking the node identity, it sends the following capabilities. These examples use fictional values. Send each JSON object on one line followed by a newline.</p>
${frame({ type:"auth", token:"example-only", capabilities:["ui.v1","ui.apps.v1","ui.activity.v1","ui.personal.v1"] })}
<p>Check <code>ready.capabilities</code> for all four names and <code>ack</code>. Stop if any are missing. A personal app needs Pepper Node 1.1.16 or later. A worker that also sends private chat cards needs <a href="/bots/reference#direct">ui.direct.v1</a>.</p>

<h2 id="accounts">Route by account</h2>
<p>The node sends a full <code>accounts</code> snapshot after <code>ready</code>. It lists only local accounts eligible for this app. No one else needs to share a profile or a device ID.</p>
${frame(shoppers)}
<p>Key a list by node, <code>botId</code> and <code>senderId</code>. Use the current <code>target</code> to publish it. A target can change even when the same person returns.</p>
<p>Replace the whole routing table on every snapshot, even while waiting for a response. Stop using missing or changed routes immediately. A revoked request can return <code>forbidden</code>. If access returns, use a fresh publication key and the new route. Never replay an old alert. Basket keeps the saved list for that shopper across a regrant.</p>

<h2 id="publish">Draw a shopping list</h2>
<p>The worker describes the page. Pepper draws the buttons and handles the menu, keyboard and confirmation. Here’s a compact version of the second shopper’s first page, with the menu omitted.</p>
${frame({
  type:"ui", target, notify:false,
  view:{id:viewId, surface:"tab", title:"Basket", appOnly:true,
    fallback:"3 left · 0 in basket",
    blocks:[
      {type:"text", style:"title", text:"3 left · 0 in basket"},
      {type:"button", label:"○ Milk", actionId:"toggle.0"},
      {type:"button", label:"○ Eggs", actionId:"toggle.1"},
      {type:"button", label:"○ Bread", actionId:"toggle.2"},
    ]},
  requestId:"44b9ad4500914e612b75ac20bd818fef9b009dead5594eaa8537211558178aaa",
})}
<p>With <code>appOnly</code> the list fills the conversation. The node replies with <code>published</code>. Save its revision. Keep the target, surface and view ID stable to update this page in place. For an app with chat, omit <code>appOnly</code> when publishing the tab and <a href="/bots/reference#messages">handle messages</a> as well as taps. To return to just the chat, <a href="/bots/reference#withdraw">withdraw the tab</a>.</p>

<h2 id="actions">Handle a tap</h2>
<p>Tapping Milk sends an <code>action</code> event. Check the account, target, owner flag, view ID and revision before interpreting the button. A tap on an older page could refer to a different item.</p>
${frame(action)}
<p>Basket’s <code>change</code> function validates the fields and flips Milk’s checked state. The worker saves the changed list and exact next request together, then publishes the complete page with “✓ Milk” and “2 left · 1 in basket”. On a lost receipt, retry that same request with the same key on the same active route.</p>
<p>After saving the outcome, acknowledge the event. Even if access vanished in the meantime, acknowledge the delivered event if still connected. Wait for <code>acked</code> before considering it complete.</p>
${frame({type:"ack", eventId:action.eventId})}

<h2 id="feedback">Confirm privately</h2>
<p>The remaining examples extend the starter. Basket itself sends no notifications. For a quiet confirmation on the device that made the tap, copy the action’s <code>requestId</code> into <code>feedback</code>. Give the notice its own request ID. Send feedback only once, within 60 seconds.</p>
${frame({type:"appNotice",target,viewId,notify:false,text:"Milk checked off",
  feedback:{kind:"toast",text:"Milk checked off",requestId:action.requestId},
  requestId:"7ddab97d13147299e226c168912bf53b1a8ee700ea525fc6b20323f99cb40fbe"})}

<h2 id="notices">Send a reminder</h2>
<p>Suppose the shopper asked for a reminder before dinner. Send an <a href="/bots/reference#appNotice">appNotice</a> to their current tab with a short summary. It leaves the list intact and adds nothing to the chat.</p>
${frame({type:"appNotice",target,viewId,notify:true,text:"2 items left · Eggs and bread",
  requestId:"34e0b01d790f584613928a281ca26b4a9dbee6cc19068198593c7d95cff4100a"})}
<p>Keep text within 256 UTF-8 bytes. Pepper respects mutes and preview preferences. With previews off, a generic push may open Pepper without a destination. Avoid putting sensitive information in reminders.</p>

<h2 id="progress">Mark new items</h2>
<p>For a list that updates on a schedule, publish a nondecreasing <code>cursor</code> on the tab and put <code>newSince</code> on new text or article blocks. Use the cursor at which the item first appeared. A visible page can advance the shopper’s progress across paired devices.</p>
${frame({type:"event",kind:"seen",eventId:"13b079be-9863-45a1-b944-842f55eea889",...shopper,viewId,revision:3,seenCursor:8})}
<p>Keep the highest seen cursor for this shopper and tab. Acknowledge the event without repainting. Pepper can combine several advances. Seeing the page doesn’t prove someone read each item. See <a href="/bots/reference#activity">activity and alerts</a>.</p>

<h2 id="groups">Share with a group</h2>
<p>To offer a shared grocery list, negotiate <code>ui.group.v1</code> with <code>ui.v1</code> and <code>ui.apps.v1</code> and send a <a href="https://docs.peppermessenger.com/bots/v1/protocol.html#shared-group-apps"><code>groupApp</code> declaration</a>. The group owner who hosts the app can set it up when adding the app or later from its member profile. A shared tab is visible to everyone in the group. Posting updates needs separate permission.</p>
<p>Use the <a href="/bots/reference#groupApp">approved destination from <code>groupApps</code></a>. Keep private lists separate. With <code>ui.instances.v1</code>, one installation can offer a named tab for each store. To answer a member privately, use the action’s temporary grant for a silent keyboard. Group visits don’t send passive read progress to the worker.</p>
<p>Try <a href="/bots#tally">Tally’s private ballot</a> to compare what each member sees, then read about <a href="https://docs.peppermessenger.com/bots/v1/start.html#groups">setting up groups</a> and <a href="/bots/reference#actions">action feedback</a>.</p>`;
