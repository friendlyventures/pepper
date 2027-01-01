import { tour } from './platform.js';
// This preview never connects to a node. Product art is shared with the Bushel worker.
const rssSource = 'https://github.com/friendlyventures/pepper-rss';
const install = 'Install Pepper RSS from https://github.com/friendlyventures/pepper-rss on my chosen host for my Pepper node. Read AGENTS.md and use a pinned release. For a new installation, use the bundled portrait and keep access owner-only. For an existing installation, preserve its identity, name, portrait (even if blank), access, preferences and data. Guide me through private credential entry. Verify the connection, Feeds view and persistence. Show me how to open, update and stop the service.';

export const shopping = `<section id="bushel" class="bushel" aria-labelledby="bushel-title">
  <div class="market-copy">
    <h2 id="bushel-title">Meet <em>Bushel</em></h2>
    <p>Share a shopping list with your group or keep your own. Tap a tile to check off an item, or switch to Chat to add a few at once. Try it here with sample data.</p>
    ${tour('bushel', 'Bushel')}
    <div class="market-choices" role="group" aria-label="Bushel examples">
      <button data-tab="shop" aria-pressed="true">List</button>
      <button data-tab="recipe" aria-pressed="false">Recipe</button>
      <button data-tab="chat" aria-pressed="false">Chat</button>
      <button data-tab="alert" aria-pressed="false">Alert</button>
    </div>
    <div class="market-example">
      <p data-hint="shop">Open the JSON below and tap Tomatoes to see the button and the event it sends.</p>
      <p data-hint="recipe" hidden>Turn a recipe into a list in one tap. Bushel skips ingredients you already have.</p>
      <p data-hint="chat" hidden>Add several items in one message. Try changing the quantity or adding a note.</p>
      <p data-hint="alert" hidden>Try a one-time alert for the next item someone else adds to Household. Only you get the notification.</p>
      <details class="inspect">
        <summary>See the JSON</summary>
        <div><b id="wire-title">Worker → Pepper · Button</b><pre tabindex="0" aria-label="Bushel JSON sample"><code></code></pre>
        <button type="button" data-copy><span aria-live="polite">Copy</span></button></div>
      </details>
      <a href="/bots/reference#tiles">Build a searchable grid →</a>
    </div>
  </div>
  <div class="market-stage">
    <div class="m-palette" role="group" aria-label="Preview a Pepper theme">
      <button data-ink="cayenne" aria-pressed="true">Cayenne</button>
      <button data-ink="ember" aria-pressed="false">Ember</button>
      <button data-ink="dracula" aria-pressed="false">Dracula</button>
    </div>
    <div class="market-device">
      <div class="market-bar"><img class="bot-icon m-logo" src="/site/bot-bushel.webp" width="39" height="39" alt="">Bushel
        <div class="market-choices" role="group" aria-label="Shopping list">
          <button data-list="private" aria-pressed="false">My list</button>
          <button data-list="group" aria-pressed="true">Household</button>
        </div>
      </div>
      <div data-scene="shop">
        <span id="progress-text"></span>
        <progress max="6" value="0" aria-labelledby="progress-text"></progress>
        <div class="m-status"><input id="find-food" aria-label="Find items on this list" type="search" placeholder="Find an item" autocomplete="off"><button type="button" id="arrange">List view</button></div>
        <div class="products"></div>
        <div class="m-tools">
          <button data-open="chat">＋ Add items</button>
          <button data-open="recipe">Recipes →</button>
        </div>
      </div>
      <div data-scene="recipe" hidden>
        <div class="recipe-plate" role="img" aria-label="A plate of tomato spaghetti"></div>
        <h3>Market spaghetti</h3>
        <p>3 tomatoes, basil, garlic, 250 g spaghetti, 1 lemon, olive oil</p>
        <button id="cook"></button>
      </div>
      <div data-scene="alert" hidden>
        <div class="m-alert">
          <div class="m-banner" role="status"></div>
          <p>Follow the next addition to Household for up to 23 hours. Your preview and mute settings still apply.</p>
          <button id="watch">Alert me on the next addition</button>
          <button id="simulate">Simulate Sam adding coffee</button>
        </div>
      </div>
      <div data-scene="chat" hidden>
        <div class="m-messages" role="log" aria-label="Shopping messages"></div>
        <form autocomplete="off"><label for="shopping-add">Add items by chat</label>
          <div><input autocomplete="off" id="shopping-add" maxlength="80" placeholder="3 tomatoes, milk: oat, eggs">
          <button type="submit">Send</button></div>
        </form>
        <button data-open="shop">Return to list →</button>
      </div>
      <div class="m-feedback" role="status"></div>
    </div>
    <button id="market-reset">↺ Reset demo</button>
    <span>Local preview</span>
    <noscript>This demo needs JavaScript. <a href="/bots/apps">Explore the examples →</a></noscript>
  </div>
</section>`;

export const reader = `<section id="rss" class="reader-demo" aria-labelledby="reader-title">
  <div class="reader-copy">
    <h2 id="reader-title">Pepper <em>RSS</em></h2>
    <p>Everyone gets a private reader. Your feeds, article history, New markers and alert preferences sync across your paired devices.</p>
    ${tour('rss', 'Pepper RSS')}
    <div class="market-choices" role="group" aria-label="Preview a reader">
      <button data-reader="night" aria-pressed="true">Sam’s feeds</button>
      <button data-reader="market" aria-pressed="false">Jo’s feeds</button>
    </div>
    <p class="reader-description" aria-live="polite">Sam follows Orbit. Jo can’t see Sam’s subscriptions.</p>
    <details class="install-rss">
      <summary>Install with a coding agent</summary>
      <p>Paste this into your agent. Enter credentials only in a private terminal.</p>
      <blockquote>${install}</blockquote>
      <button type="button" hidden>Copy prompt</button>
    </details>
    <details class="clone-rss">
      <summary>Clone the repository</summary>
      <pre><code class="language-bash">git clone ${rssSource}.git
cd pepper-rss</code></pre>
    </details>
    <a href="${rssSource}">View or fork on GitHub ↗</a>
    <a href="/bots/reference#accounts">Route private apps →</a>
  </div>
  <figure>
    <img data-screen="night" loading="lazy" src="/site/reader-night.webp" width="726" height="1068" alt="Sam’s RSS reader with a new story about Saturn’s rings.">
    <img data-screen="market" loading="lazy" src="/site/reader-market.webp" width="726" height="1068" alt="Jo’s RSS reader with a new tomato pasta recipe." hidden>
    <figcaption>Pepper for desktop · Sample feeds</figcaption>
  </figure>
</section>`;
