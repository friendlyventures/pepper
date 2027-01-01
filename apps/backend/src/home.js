import { deliveryCard } from './parcel.js';

const brand = `<a class="brand" href="#top" aria-label="Pepper home"><svg aria-hidden="true"><use href="#pepper-cayenne"/></svg><svg aria-hidden="true"><use href="#pepper-sans"/></svg></a>`;
const go = `<svg viewBox="0 0 24 24" class="icon go" aria-hidden="true"><path d="M3 12h18m-8-8 8 8-8 8"/></svg>`;
const down = `<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="M12 2v14m-6-6 6 6 6-6M4 16v5h16v-5"/></svg>`;

export const home = linux => /* HTML */ `
  <header>
    <div class="in">
      ${brand}
      <nav id="links" aria-label="Pepper">
        <a href="#tour">Messenger</a>
        <a href="/apps">Apps</a>
        <a href="/bots">Bots</a>
        <a href="#network">How it works</a>
        <a href="/privacy.html">Privacy</a>
        <a href="/setup">Self-host ${go}</a>
        <button class="pw-theme" type="button" aria-label="Use dark theme">
          <svg class="icon">
            <use href="#pw-moon" />
          </svg>
        </button>
      </nav>
      <a class="get action" href="/download">Download ${down}</a>
      <button class="menu" aria-label="Menu" aria-expanded="false" aria-controls="links">
        <span></span>
        <span></span>
      </button>
    </div>
  </header>
  <main>
    <section class="cover">
      <div class="in intro">
        <h1>A messaging app<br />you can <em>host yourself.</em></h1>
        <p>We keep years of our lives in our messages. You should be able to store yours on a computer you own.</p>
        <div class="actions">
          <a class="action watch" href="#watch"><span></span>Watch Pepper</a>
          <a class="line" href="/setup">Host Pepper ${go}</a>
          <a class="line source" href="https://github.com/friendlyventures/pepper">Open source</a>
        </div>
      </div>
      <div class="example">
        <div class="story" role="group" aria-label="A conversation with Maya">
          <div class="firstmsg"><span class="sr">Maya: </span>Who jumped in first?</div>
          <div class="answer">
            <span class="sr">You: </span>
            <img src="/site/splash.webp" width="840" height="560" alt="A dog racing down the dock" />
            <div class="caption">Guess.</div>
            <div class="reaction" role="img" aria-label="Maya reacted with a heart">
              <span aria-hidden="true">❤️</span><span class="initial" aria-hidden="true">M</span>
            </div>
          </div>
          <div class="receipt"><strong>Read</strong> <time datetime="15:45">15:45</time></div>
        </div>
      </div>
      <a class="movie" id="watch" href="/site/overview.mp4" aria-label="Play video" aria-describedby="demo-summary">
        <video muted playsinline preload="none" aria-hidden="true"></video>
        <img loading="lazy" src="/site/overview.webp" width="900" height="1600" alt="" />
      </a>
      <span hidden id="demo-summary">
        “How’s the water?” Maya sends a photo of her dog racing down the dock. “Finn’s testing it.”
        A long press adds a heart. “And he’s back.” Finn shakes himself dry in the next photo.
        A swipe quotes that photo in a reply. “Did you go in too?” Maya answers, “Nope. He brought the lake to me 😂”
      </span>
    </section>
    <section id="tour" class="in">
      <div class="tourtext">
        <h2>Pepper on all<br /><em>your devices</em></h2>
        <p>Talk to friends and family on your server or theirs.</p>

        <small>iOS, Android, macOS${linux ? ', Windows and Linux' : ' and Windows'}</small>
        <a class="line" href="/download">Download Pepper ${down}</a>
      </div>
      <div class="spread">
        <img
          class="wide-screen"
          loading="lazy"
          width="930"
          height="630"
          src="/site/group.webp"
          alt="Pepper on Windows with the Weekend group sharing a sunset album"
        />
        <div class="phone">
          <img
            loading="lazy"
            width="804"
            height="1748"
            src="/site/reply.webp"
            alt="Pepper on iPhone with a reaction to Maya’s photos"
          />
        </div>
      </div>
    </section>
    <div class="discover in" id="discover">
      <div class="discover-intro">
        <h2>A group chat you can <em>build on.</em></h2>
        <p>Ask a bot a question and it can answer in a message. Add buttons for a quick vote, or build a whole app your group can use without leaving the conversation.</p>
      </div>
      <section aria-labelledby="app-story">
        <h3 id="app-story">Shared <em>apps</em></h3>
        <p>An app is a tool that opens in a full-screen tab beside Chat. Check off a grocery and everyone sees what’s left.</p>
        <div class="market-stage">
          <div class="groceries">
            <div class="identity"><img src="/site/bot-bushel.webp" loading="lazy" width="36" height="36" alt="">Bushel <span>Example app</span></div>
            <div role="status" id="in-basket">6 to get · 0 in basket</div>
            <progress max="6" value="0" aria-labelledby="in-basket"></progress>
            <div class="products" role="group" aria-label="Try checking off ingredients">
              ${['Tomatoes', 'Basil', 'Garlic', 'Spaghetti', 'Lemons', 'Olive oil'].map((item, i) =>
                `<button type="button" aria-pressed="false" disabled><span class="produce column-${i}"></span><span><span>${item}</span></span></button>`
              ).join('')}
            </div>
          </div>
        </div>
        <a class="line" href="/apps">Explore Pepper Apps ${go}</a>
      </section>
      <section aria-labelledby="bot-story">
        <h3 id="bot-story">Interactive <em>bots</em></h3>
        <p>A bot can put controls right in a message. Try the next delivery update to see a package move without filling up the chat.</p>
        <div class="delivery-stage">
          <div class="delivery" data-stop="0">
            <div class="identity"><img src="/site/bot-parcel.webp" loading="lazy" width="36" height="36" alt="">Parcel <span>Example bot</span></div>
            <div class="sample-number">1Z8A3V620349273456</div>
            <div class="parcel-reply">${deliveryCard}</div>
            <button type="button" hidden>Next update →</button>
          </div>
        </div>
        <a class="line" href="/bots">Explore Pepper Bots ${go}</a>
      </section>
    </div>
    <section class="friends" id="network">
      <img
        loading="lazy"
        src="/site/friends.webp"
        alt="Two friends framing the sunset with their hands as someone takes a photo"
      />
      <div class="connection">
        <div>
          <h2>Who can I <em>message?</em></h2>
          <p>Anyone on Pepper, even if they use a different server.</p>
          <p>Invite friends and family to join your server. If they already use Pepper, share your contact link.</p>
        </div>
        <div class="notes">
          <div class="hosts">
            <h3>How do servers connect?</h3>
            <p>
              Pepper is decentralized. Each server runs independently and exchanges messages with other servers.
              That’s called federation.
            </p>
            <a class="line" href="/why">Why we built Pepper ${go}</a>
          </div>
          <div class="trust" id="trust">
            <h3>Where are my messages saved?</h3>
            <p>Your Pepper server stores your messages and photos.</p>
            <a class="line" href="/privacy.html">How privacy works ${go}</a>
          </div>
        </div>
      </div>
    </section>
    <section id="start">
      <div class="in">
        <div>
          <h2>Join Pepper</h2>
          <p>Download Pepper on your phone and open your invitation to set up your account.</p>
          <a class="action" href="/download">Download Pepper ${down}</a>
        </div>
        <div>
          <h2>Host Pepper</h2>
          <p>Install Pepper on your computer with Docker, then invite friends and family.</p>
          <a class="action" href="/setup">Set up with Docker ${go}</a>
        </div>
      </div>
      <small
        >Pepper is a new open source project under active development.
        <a href="https://github.com/friendlyventures/pepper">View on GitHub ↗</a>
      </small>
    </section>
  </main>
  <footer>
    <div class="in">
      ${brand}
      <div>
        <a href="/why">Why Pepper?</a>
        <a href="/apps">Apps</a>
        <a href="/bots">Bots</a>
        <a href="/changelog">Changelog</a>
        <a href="/support.html">Support</a>
        <a href="/privacy.html">Privacy</a>
        <span>© Friendly Ventures</span>
      </div>
    </div>
  </footer>`;
