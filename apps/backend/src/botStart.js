export const startLinks = [
  ['try-locally', 'Test Scout locally'],
  ['create-scout', 'Create Scout'],
  ['run-the-worker', 'Connect the worker'],
  ['say-hello', 'Ask for a trail'],
  ['add-a-command', 'Add a command'],
  ['troubleshooting', 'Troubleshooting'],
  ['next', 'Next steps'],
];

export const start = `
<h2 id="try-locally">Test Scout locally</h2>
<p><a href="https://docs.peppermessenger.com/bots/v1/trail-guide.zip">Download Scout for Python and Rust (ZIP)</a>. You can test this trail guide on your laptop before you create a bot or give it a token.</p>
<p>Use Python 3.11 or later. Open Bash in the folder containing <code>trail-guide.zip</code> and run the following commands. If you normally use another shell, type <code>bash</code> first.</p>
<p>On Windows with Git Bash, use <code>py</code> for <code>python3</code> and <code>.venv/Scripts/python.exe</code> for <code>.venv/bin/python</code> throughout this guide.</p>
<pre><code class="language-bash">mkdir scout &amp;&amp;
python3 -m zipfile -e trail-guide.zip scout &amp;&amp;
cd scout/examples/python &amp;&amp;
python3 -m venv .venv &amp;&amp;
.venv/bin/python -m pip install -r requirements.txt &amp;&amp;
.venv/bin/python -m unittest -v</code></pre>
<p>Look for <code>OK</code>. The <a href="https://docs.peppermessenger.com/bots/v1/examples/python/test_bot.py">tests</a> replay a conversation between two local Iroh endpoints and check how Scout handles retries and acknowledgements.</p>
<aside><strong>Prefer Rust?</strong> From the extracted <code>scout/examples/rust</code> folder, run <code>cargo test --locked</code> with stable Rust. In the connection block below, replace the last command with <code>cargo run --locked</code>. The <a href="https://docs.peppermessenger.com/bots/v1/examples.html#rust">Rust example</a> gives the same recommendation every time.</aside>

<h2 id="create-scout">Create Scout</h2>
<p>You’ll need a <a href="/setup">Pepper node</a> you own and a paired device. The node gives Scout its identity. Your Python program, called a worker, decides how Scout replies.</p>
<ol>
  <li>Sign in as the owner at <code>/admin</code> on your node’s private setup address.</li>
  <li>In <strong>Manage node → Bots → New bot</strong>, name the bot <strong>Scout</strong> and choose <strong>Create bot</strong>.</li>
  <li>For this private test, choose <strong>Edit access</strong>. Keep <strong>Direct messages</strong> on, leave <strong>Personal apps</strong> off, turn <strong>Owner alerts</strong> off and select <strong>No groups</strong>. Choose <strong>Save access</strong>.</li>
  <li>Under <strong>Contacts</strong>, choose <strong>Add to contacts</strong>. Select just your account and confirm with <strong>Add</strong>.</li>
</ol>

<h2 id="run-the-worker">Connect the worker</h2>
<p>Keep Scout’s page open. In the same Bash terminal, run this block from <code>scout/examples/python</code>. Copy the <strong>Node ID</strong> when prompted. Press Enter for relays unless Scout’s page shows <strong>Custom relays</strong>, in which case use <strong>Copy URLs</strong>. Paste the <strong>Bot token</strong> at the final prompt. It won’t appear as you type.</p>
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
  .venv/bin/python bot.py
)</code></pre>
<aside><strong>Keep the token private.</strong> Anyone with it can run Scout. Keep it out of chat, logs and source control. If it leaks, choose <strong>Revoke → Revoke and replace</strong> on Scout’s page, then restart the worker with the new token.</aside>

<h2 id="say-hello">Ask for a trail</h2>
<p>Leave the terminal running. Scout connects out to your node, so you don’t need a public port. When the bot page shows <strong>Connected</strong>, start a chat with Scout in Pepper.</p>
<blockquote>
  <p><strong>You</strong> Can you suggest a short walk?</p>
  <p><strong>Scout</strong> Try the Pine Loop. It's a 3 km walk from the trailhead.</p>
</blockquote>
<p>Ask “Where can I park?” to see the second reply. Both answers describe a fictional trail.</p>

<h2 id="add-a-command">Add a command</h2>
<p>Stop the worker with <kbd>Ctrl</kbd> + <kbd>C</kbd>. In your copy of <a href="https://docs.peppermessenger.com/bots/v1/examples/python/bot.py">bot.py</a>, insert these lines immediately below <code>def answer(text):</code>, keeping the indentation.</p>
<pre><code class="language-python">    if text.strip().casefold() == "/distance":
        return "Pine Loop is 3 km round trip."</code></pre>
<p>Check the new command and run the original tests again.</p>
<pre><code class="language-bash">.venv/bin/python -c "from bot import answer; print(answer('/distance'))" &amp;&amp;
.venv/bin/python -m unittest -v</code></pre>
<p>Then <a href="#run-the-worker">reconnect the worker</a> and send <code>/distance</code> to Scout. You should see “Pine Loop is 3 km round trip.”</p>

<h2 id="troubleshooting">Troubleshooting</h2>
<dl>
  <dt>Installation can’t find Iroh</dt>
  <dd>Check your Python version and look for a matching <a href="https://pypi.org/project/iroh/2.0.0/#files">Iroh wheel</a> for your operating system and processor.</dd>
  <dt>Connection interrupted or busy</dt>
  <dd>Only one worker can connect at a time. Stop any other copy of Scout. Check the node ID and custom relay list if the worker keeps retrying.</dd>
  <dt>Bot token rejected or revoked</dt>
  <dd>Copy the current token from the same bot page as the node ID and restart the worker.</dd>
  <dt>Connected, but no reply</dt>
  <dd>Check that your account appears under <strong>Contacts</strong>, direct messages are enabled and Scout isn’t blocked. After changing access, check that Scout reconnects.</dd>
</dl>

<h2 id="next">Next steps</h2>
<p><a href="/bots/apps">Build a bot app</a> to put an interactive trail guide in Pepper. For a personal app, enable <strong>Owner alerts</strong> again and keep direct messages on.</p>
<p>To share a tab with a <a href="https://docs.peppermessenger.com/bots/v1/start.html#groups">test group</a> you own, change <strong>No groups</strong> to <strong>Selected groups</strong>, select your group and save. Add Scout to the group, then choose <strong>Allow updates</strong>. The group creator decides whether to show the tab.</p>
<p>See the <a href="/bots/reference">API reference</a> for the worker protocol. To test another language, <a href="https://docs.peppermessenger.com/bots/v1/examples.html#replay-the-fixtures-in-another-language">replay the sample conversations</a>.</p>
<p>Before using newer features, check <code>ready.capabilities</code>, the <a href="https://docs.peppermessenger.com/bots/v1/changes.md">API changelog</a> and the <a href="https://github.com/friendlyventures/pepper-node#upgrades">node upgrade guide</a>.</p>`;
