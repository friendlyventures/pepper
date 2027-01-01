// A fictional delivery. No tracking details or provider credentials reach the browser.
const journey = [
  ['In transit', 'Expected Friday, Jan 8', 'Tacoma, WA · Jan 6, 14:00 UTC'],
  ['Out for delivery', 'Expected Friday, Jan 8', 'Seattle, WA · Jan 8, 16:00 UTC'],
  ['Delivered', '', 'Seattle, WA · Jan 8, 22:30 UTC'],
];

const street = `<svg class="parcel-street" viewBox="0 0 560 130" aria-hidden="true">
  <defs>
    <linearGradient id="parcel-sky" x2="0" y2="1">
      <stop stop-color="#a2d3eb"/><stop offset="1" stop-color="#fff1ca"/>
    </linearGradient>
    <g id="parcel-pine">
      <path d="M0 0V-29" stroke="#664636" stroke-width="4"/>
      <path d="M-16-9 0-61 16-9Z" fill="#2b665b"/>
      <path d="M0-9V-61L16-9Z" fill="#23534b"/>
    </g>
    <g id="parcel-wheel">
      <circle r="11" fill="#232d36"/><circle r="5.5" fill="#efe4bb"/><circle r="2.5" fill="#61777c"/>
    </g>
  </defs>
  <rect width="560" height="130" fill="url(#parcel-sky)"/>
  <circle cx="376" cy="42" r="31" fill="#ffce5c"/>
  <path fill="#fffef1" d="M118 33Q116 25 135 25C142 1 176 4 181 24Q198 24 199 33ZM244 22Q246 15 254 15C262 1 279 5 282 16Q291 16 292 22Z"/>
  <g transform="translate(0 5)">
  <path fill="#81b4a8" d="M0 10Q80 10 186 70Q284 93 359 53Q495-4 560 12V120H0Z"/>
  <path fill="#528c78" d="M0 84Q60 31 236 67T560 5V114H0Z"/>
  <path fill="#a5be6a" d="M0 51Q96 95 208 79Q431 41 560 63V109H0Z"/>
  <g transform="translate(72 92)">
    <path fill="#ed9d54" d="M-26-27H40V0H-26Z"/>
    <path fill="#ffe2a3" d="M-26-28 0-50 23-28V0H-26Z"/>
    <path fill="#a74330" d="M0-50H21L46-26H22Z"/>
    <path fill="none" stroke="#d85834" stroke-width="5" d="M-30-24 0-50 26-26"/>
    <path fill="#354548" d="M-20-24H13V0H-20Z"/>
    <path fill="#9c4c29" d="M-17-13H-4V0H-17ZM-1-10H10V0H-1Z"/>
    <path fill="#ffd074" d="M-17-13H-4V-10H-17ZM-1-10H10V-7H-1Z"/>
  </g>
  <use href="#parcel-pine" x="28" y="96"/><use href="#parcel-pine" transform="translate(142 95) scale(.7)"/>
  <use href="#parcel-pine" x="430" y="95"/><use href="#parcel-pine" x="542" y="96"/>
  <path fill="#c4cf6c" d="M0 91Q220 83 350 92T560 82V107H0Z"/>
  <g transform="translate(486 96)">
    <path d="M-27-39H35V0H-27Z" fill="#e6a764"/>
    <path d="M-27-39 0-67 26-39V0H-27Z" fill="#ffecbe"/>
    <path d="M20-47V-65H29V-47Z" fill="#a94432"/>
    <path d="M0-67H18L43-36H23Z" fill="#b9402b"/>
    <path d="M-31-34 0-67 28-35" stroke="#ec5b33" stroke-width="6" fill="none"/>
    <path d="M-10 0V-20A10 10 0 0 1 10-20V0Z" fill="#235456"/>
    <circle cy="-43" r="6" fill="#235456"/><circle cx="5" cy="-11" r="1.5" fill="#ffea98"/>
    <g class="parcel-box"><path fill="#cb6330" d="M-23-12H-6V0H-23Z"/><path fill="#ffc455" d="M-16-12H-12V-6H-16Z"/></g>
  </g>
  <path fill="#46585c" d="M0 101H560V125H0Z"/>
  <path d="M0 117H560" stroke="#ffe6a3" stroke-width="3" stroke-dasharray="16 20"/>
  <g class="parcel-van">
    <ellipse cx="54" cy="110" rx="55" ry="5" fill="#1e2f37" opacity=".45"/>
    <path d="M11 39H64Q71 39 71 45V99H4V46Q4 39 11 39Z" fill="#ef582d"/>
    <path d="M4 46Q4 39 11 39H64Q71 39 71 46Z" fill="#ff9360"/>
    <path d="M71 54H87Q91 54 93 59L102 78Q109 80 109 87V99H71Z" fill="#ffc04d"/>
    <path d="M77 60H88L96 77H77Z" fill="#294952"/><path d="M80 60H85L90 77H86Z" fill="#678889"/>
    <path d="M4 92H71V99H4Z" fill="#ad3c28"/><path d="M1 99H111" stroke="#25383d" stroke-width="6" stroke-linecap="round"/>
    <rect x="102" y="85" width="7" height="6" rx="2" fill="#fff9d7"/>
    <path d="M25 57H53L48 79H20Z" fill="#ffefc2"/><path d="M36 57H42L40 65H34Z" fill="#da732d"/>
    <use href="#parcel-wheel" x="24" y="99"/><use href="#parcel-wheel" x="86" y="99"/>
  </g>
  </g>
</svg>`;

export const deliveryCard = `<b>UPS (sample) · •••• 3456<span hidden> · Muted</span></b>
${street}
<div role="status" aria-atomic="true">
  ${journey.map(([status, detail, location], index) => `<p${index ? ' hidden' : ''}><strong>${status}</strong>${detail}<small>${location}</small></p>`).join('')}
</div>`;

export const parcel = `<section id="parcel" aria-labelledby="parcel-title">
  <div class="parcel-about">
    <h2 id="parcel-title">Track a package<br> with <em>Parcel</em></h2>
    <p>Send a tracking number in a private chat. Parcel replies with a delivery card and keeps you posted until your package arrives.</p>
    <p>In sample mode, try <code>1Z8A3V620349273456</code> for the delivery shown here or <code>1Z8A3V620349274321</code> for a weather delay. Both numbers are fictional. Neither contacts a carrier.</p>
    <p>Parcel needs Pepper Node 1.1.17 or later. Live tracking uses EasyPost and may incur charges.</p>
    <a href="https://github.com/friendlyventures/pepper-parcel#setup">Set up Parcel ↗</a><br>
    <a href="/bots/reference#direct">Learn about message cards →</a>
  </div>
  <div>
    <div class="parcel-scene" data-stop="0">
      <div class="parcel-chat">
        <div class="parcel-identity">
          <img class="bot-icon" src="/site/bot-parcel.webp" width="36" height="36" alt="">
          Parcel
        </div>
        <p class="parcel-send">1Z8A3V620349273456</p>
        <div class="parcel-reply">
          ${deliveryCard}
          <div class="parcel-actions" hidden>
            <button type="button">Mute</button>
            <button type="button">Stop tracking</button>
          </div>
          <dialog aria-labelledby="parcel-question" closedby="any">
            <form method="dialog">
              <b id="parcel-question">Stop tracking this package?</b>
              <div class="parcel-actions">
                <button value="cancel" autofocus>Cancel</button>
                <button value="stop">Stop tracking</button>
              </div>
            </form>
          </dialog>
        </div>
        <p class="parcel-stopped" role="status" hidden>Tracking stopped.</p>
      </div>
    </div>
    <div class="parcel-controls" hidden>
      <span>Sample delivery · <span data-parcel-index>1</span> of ${journey.length}</span>
      <button type="button">Next update <span aria-hidden="true">→</span></button>
    </div>
  </div>
</section>`;
