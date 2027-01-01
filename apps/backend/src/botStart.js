export const startLinks = [
  ['try-locally', 'Try Basket offline'],
  ['create-basket', 'Register Basket'],
  ['run-the-worker', 'Connect the worker'],
  ['shop', 'Check off an item'],
  ['restore', 'Return to chat'],
  ['troubleshooting', 'Troubleshooting'],
  ['next', 'Next steps'],
];

export const start = `
<h2 id="try-locally">Try Basket offline</h2>
<p><a href="/bots/basket.py" download="basket.py">Download basket.py</a> into an empty folder. This small shopping list runs in one Python file. You can <a href="/bots/apps#run">read the source</a> first. All you need for the demo is Python 3.11 or later and the Iroh networking library.</p>
<p>Open Bash in that folder. If you use a different shell, run <code>bash</code> first. On Windows with Git Bash, substitute <code>py</code> for <code>python3</code> and <code>.venv/Scripts/python.exe</code> for <code>.venv/bin/python</code> throughout this guide.</p>
<pre><code class="language-bash">python3 -m venv .venv &amp;&amp;
.venv/bin/python -m pip install iroh==2.0.0 &amp;&amp;
.venv/bin/python basket.py --demo</code></pre>
<p>The demo checks off Milk, adds Lemons and prints the JSON that would draw the page. The last line should read <strong>3 left · 1 in basket</strong>. This step uses no credentials and contacts no node.</p>

<h2 id="create-basket">Register Basket</h2>
<p>To tap the buttons yourself, you’ll need a paired device and a <a href="/setup">Pepper node</a> you own running 1.1.16 or later. The Python program is your worker. It connects out to the node, so you don’t need to open a public port.</p>
<aside><strong>Use a separate registration for testing.</strong> Basket replaces the conversation with a list for every eligible account. It ignores chat messages. Start with just your account.</aside>
<p>Apps and bots share a registration process. Both start under <strong>Bots</strong> in the node settings. You can use the same identity for an app and its chat.</p>
<ol>
  <li>Sign in as the owner at <code>/admin</code> on your node’s private setup address.</li>
  <li>Go to <strong>Manage node → Bots → New bot</strong>. Enter <strong>Basket</strong>. If you have a portrait, use <strong>Choose photo</strong>. Select <strong>Create bot</strong>.</li>
  <li>In <strong>Edit access</strong>, turn on <strong>Direct messages</strong> and <strong>Owner alerts</strong>. Leave <strong>Personal apps</strong> off and select <strong>No groups</strong>. Choose <strong>Save access</strong>. The owner needs both permissions for a private tab. Basket sends no alerts.</li>
  <li>Under <strong>Contacts</strong>, choose <strong>Add to contacts</strong>. Select your account and confirm with <strong>Add</strong>.</li>
</ol>
<aside><strong>Installing an app or bot with an agent?</strong> For a new registration, use a bundled portrait in <code>assets/avatar.jpg</code>. Use a 160 × 160 JPEG up to 18,432 bytes. Check that it appears on the saved profile. On a repeat install, keep the same ID, name, portrait and permissions, even if the portrait is blank. Keep owner credentials out of chat, logs and the worker.</aside>

<h2 id="run-the-worker">Connect the worker</h2>
<p>Run this block in the same Bash terminal. Copy the <strong>Node ID</strong> from Basket’s page when prompted. Press Enter at the relay prompt unless the page shows <strong>Custom relays</strong>. In that case, use <strong>Copy URLs</strong>. Paste the <strong>Bot token</strong> at the final prompt. Bash hides it as you type.</p>
<pre><code class="language-bash">(
  set +x
  unset PEPPER_RELAY_URLS
  read -rp 'Node ID: ' PEPPER_NODE_ID || exit 1
  read -rp 'Custom relays (optional): ' relays || exit 1
  if [[ -n "$relays" ]]; then
    export PEPPER_RELAY_URLS="$relays"
  fi
  read -rsp 'Bot token: ' PEPPER_BOT_TOKEN || exit 1
  echo
  export PEPPER_NODE_ID PEPPER_BOT_TOKEN
  .venv/bin/python basket.py
)</code></pre>
<aside><strong>Keep the token private.</strong> Anyone with it can connect as Basket. Keep it out of chat, logs and source control. If it leaks, choose <strong>Revoke → Revoke and replace</strong> on Basket’s page and restart with the new token.</aside>

<h2 id="shop">Check off an item</h2>
<p>Keep the worker running. When Basket’s page shows <strong>Connected</strong>, open Basket in Pepper. The list starts with Milk, Eggs and Bread.</p>
<ol>
  <li>Tap <strong>○ Milk</strong>. The row changes to <strong>✓ Milk</strong> and the count drops to two left.</li>
  <li>Open the app menu, choose <strong>Add item</strong>, enter <strong>Lemons</strong> and press <strong>Add</strong>. Close the sheet. You should see the same count as the offline demo.</li>
  <li>Open Basket on a second device paired to your account. Both devices show the same list. In the menu, <strong>Reset list</strong> asks before replacing it with the starter items.</li>
</ol>
<p>Basket stores the lists and retry data in <code>basket.sqlite3</code> beside the script. Keep that folder private. The person running the worker can read the lists.</p>

<h2 id="restore">Return to chat</h2>
<p>Press <kbd>Ctrl</kbd> + <kbd>C</kbd> to stop the worker. The last page stays visible. To remove it, repeat the <a href="#run-the-worker">connection block</a> in the same folder with <code>basket.py --restore</code> in place of <code>basket.py</code>. Do this before removing access. The worker withdraws the saved tabs it can still reach and clears their saved lists.</p>
<p>Want a different starter list? After restoring, edit this line in <code>basket.py</code>, then reconnect without <code>--restore</code>.</p>
<pre><code class="language-python">START = ["Rice", "Limes", "Coconut milk"]</code></pre>

<h2 id="troubleshooting">Troubleshooting</h2>
<dl>
  <dt>Installation can’t find Iroh</dt>
  <dd>Check your Python version and look for a matching <a href="https://pypi.org/project/iroh/2.0.0/#files">Iroh wheel</a> for your system.</dd>
  <dt>Connection interrupted or busy</dt>
  <dd>Only one worker can use an identity at a time. Stop other copies. After a force quit, wait a minute, then retry the same command. Check the node ID and relays if it fails again.</dd>
  <dt>Connected, but no list</dt>
  <dd>Check your assignment under <strong>Contacts</strong>, both owner permissions and whether you’ve blocked Basket. Check the node version and <a href="/bots/apps#connect">required capabilities</a>. If the worker exited, reconnect it.</dd>
</dl>

<h2 id="next">Next steps</h2>
<p><a href="/bots/apps">Give a second person a private list</a> and follow the events behind each tap. For chat bots, explore the <a href="https://docs.peppermessenger.com/bots/v1/examples.html">Python and Rust examples</a> or <a href="https://docs.peppermessenger.com/bots/v1/examples.html#replay-the-fixtures-in-another-language">replay sample conversations</a>.</p>
<p>Before using newer features, check <code>ready.capabilities</code>, the <a href="https://docs.peppermessenger.com/bots/v1/changes.md">API changelog</a> and the <a href="https://github.com/friendlyventures/pepper-node#upgrades">node upgrade guide</a>.</p>`;
