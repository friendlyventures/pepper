import { groceries } from './bushel.js';
import { tour } from './platform.js';
// This preview never connects to a node. Product art is shared with the Bushel worker.
const rssSource = 'https://github.com/friendlyventures/pepper-rss';
const install = 'Install Pepper RSS from https://github.com/friendlyventures/pepper-rss on my chosen host for my Pepper node. Read AGENTS.md and use a pinned release. For a new installation, use the bundled portrait and keep access owner-only. For an existing installation, preserve its identity, name, portrait (even if blank), access, preferences and data. Guide me through private credential entry. Verify the connection, Feeds view and persistence. Show me how to open, update and stop the service.';

export const shopping = `<section id="bushel" class="bushel" aria-labelledby="bushel-title">
  <div class="market-copy">
    <h2 id="bushel-title"><em>Bushel</em></h2>
    <p>Everyone in the group can add groceries to the same list. Check off Tomatoes, then tap it under Recently used to put it back.</p>
    ${tour('bushel', 'Bushel')}
    <div class="market-example">
      <p>Type <strong>Whole milk</strong> and press Return to add Milk with a note. Tap <strong>+</strong> to keep the exact name. Try <strong>2 kg apples, eggs</strong> to add two items at once.</p>
      <details class="inspect">
        <summary>Inspect the JSON</summary>
        <p>Start with the Tomatoes button. Try a tile or add an item to see the event Pepper sends to the worker. The IDs and grant are fictional.</p>
        <div><b id="wire-title">Worker → Pepper · Button</b><pre tabindex="0" aria-label="Bushel JSON sample"><code></code></pre>
        <button type="button" data-copy><span aria-live="polite">Copy</span></button></div>
      </details>
      <a href="/bots/reference#packs">Build a searchable collection →</a><br>
      <a href="/bots/start">Run the Basket starter in Python →</a>
    </div>
  </div>
  <div class="market-stage">
    <div class="m-palette" role="group" aria-label="Preview a Pepper theme">
      <button data-ink="cayenne" aria-pressed="true">Cayenne</button>
      <button data-ink="ember" aria-pressed="false">Ember</button>
      <button data-ink="dracula" aria-pressed="false">Dracula</button>
    </div>
    ${groceries}
    <button id="market-reset">↺ Reset demo</button>
    <span>Browser simulation</span>
  </div>
</section>`;

export const reader = `<section id="rss" class="reader-demo" aria-labelledby="reader-title">
  <div class="reader-copy">
    <h2 id="reader-title">Pepper <em>RSS</em></h2>
    <p>One worker can serve several readers on a node. Each person follows their own RSS and Atom feeds. Their subscriptions, new stories and alerts stay separate.</p>
    ${tour('rss', 'Pepper RSS')}
    <p class="reader-description">Mute Sam’s tab with the bell, then switch to Jo’s feeds. To pause alerts from just one feed, open the menu and choose Subscriptions.</p>
    <details class="install-rss">
      <summary>Install with a coding agent</summary>
      <p>Paste this into your agent. Enter credentials only in a private terminal.</p>
      <blockquote>${install}</blockquote>
      <button type="button" hidden>Copy prompt</button>
    </details>
    <details class="clone-rss">
      <summary>Build Pepper RSS yourself</summary>
      <p>On Linux or macOS, install Go 1.26 or later, Rust with Cargo, Make and a C toolchain.</p>
      <pre><code class="language-bash">git clone --branch v2.0.1 ${rssSource}.git
cd pepper-rss
make check
make build</code></pre>
      <p>Follow the <a href="${rssSource}#install-it-yourself">setup guide</a> to register your bot and connect it to Pepper Node 1.1.16 or later.</p>
    </details>
    <a href="${rssSource}">View or fork on GitHub ↗</a>
    <a href="${rssSource}#invite-other-readers">Invite other readers ↗</a><br>
    <a href="/bots/reference#accounts">Route private apps →</a>
  </div>
  <figure>
    <div class="market-choices" role="group" aria-label="Preview a reader">
      <button data-reader="night" aria-pressed="true">Sam’s feeds</button>
      <button data-reader="market" aria-pressed="false">Jo’s feeds</button>
    </div>
    <div class="rss-device" data-theme="ember" hidden>
      <div class="rss-head">
        <img src="/site/bot-rss.webp" width="30" height="30" alt="">
        <div><b>Pepper RSS</b><small>Feeds</small></div>
        <button class="rss-bell" aria-expanded="false" aria-controls="rss-options" aria-label="Notifications, On">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 21a2.5 2.5 0 0 0 4 0M3 17c5-5 0-14 9-14s4 9 9 14Z"/>
            <path class="rss-slash" d="M2 2l20 20"/>
          </svg>
        </button>
        <button class="rss-more" aria-label="App menu" aria-expanded="false" aria-controls="rss-options">•••</button>
      </div>
      <div id="rss-options" hidden></div>
      <div class="rss-stories"></div>
      <dialog aria-labelledby="rss-title">
        <form method="dialog">
          <strong id="rss-title"></strong>
          <div class="rss-body"></div>
          <div class="rss-actions">
            <button type="button">Cancel</button><button type="submit">Open</button>
          </div>
        </form>
      </dialog>
    </div>
    <noscript><img src="/site/reader-night.webp" width="726" height="1068" alt="Sam’s RSS reader with a new story about Saturn’s rings."></noscript>
    <figcaption>Browser simulation · Sample feeds only</figcaption>
    <div class="rss-result" role="status"></div>
  </figure>
</section>`;
