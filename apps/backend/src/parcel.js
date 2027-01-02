import { tour } from './platform.js';
// A fictional delivery. No tracking details or provider credentials reach the browser.
// The steps, dates and illustrations come from Parcel’s local sample shipment.
const journey = [
  ['transit', 'In transit', 'Expected Friday, Jan 8', 'Tacoma, WA · Jan 6, 14:00 UTC'],
  ['delivery', 'Out for delivery', 'Expected Friday, Jan 8', 'Seattle, WA · Jan 8, 16:00 UTC'],
  ['delivered', 'Delivered', '', 'Seattle, WA · Jan 8, 22:30 UTC'],
];

export const deliveryCard = `<div class="parcel-reply">
  <div role="status" aria-atomic="true">
    <b>UPS (sample) · •••• 3456<span hidden> · Muted</span></b>
    ${journey.map(([image, status, detail, location], index) => `<p${index ? ' hidden' : ''}>
      <img src="/site/parcel-${image}.webp" loading="lazy" width="560" height="130" alt="">
      <strong>${status}</strong>${detail}<small>${location}</small>
    </p>`).join('')}
  </div>
  <div class="parcel-actions" hidden>
    <button type="button" data-mute>Mute</button>
    <span role="alert" hidden>Stop tracking this package?</span>
    <button type="button" data-stop-tracking>Stop tracking</button>
    <button type="button" data-cancel hidden>Cancel</button>
  </div>
</div>
<div class="parcel-stopped" role="status" hidden>
  <b>Tracking stopped</b>
  <p>Parcel will no longer check this shipment.</p>
</div>`;

export const deliveryControls = `<div class="parcel-controls" hidden>
  <span>Sample delivery · <span data-parcel-index>1</span> of ${journey.length}</span>
  <button type="button">Next update <span aria-hidden="true">→</span></button>
</div>`;

export const parcel = `<section id="parcel" aria-labelledby="parcel-title">
  <div class="parcel-about">
    <h2 id="parcel-title"><em>Parcel</em></h2>
    <p>Send a tracking number in a private chat. Parcel updates the same message as the package travels. Mute alerts, then choose Next update to see the card change.</p>
    ${tour('parcel', 'Parcel')}
    <p>To try this delivery in Pepper, send <code>1Z8A3V620349273456</code> to Parcel. For a weather delay, send <code>1Z8A3V620349274321</code>. Parcel never sends these sample numbers to a carrier or tracking service.</p>
    <p>Parcel needs Pepper Node 1.1.17 or later. For live tracking, Parcel asks before sharing a number with EasyPost. Charges may apply.</p>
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
        ${deliveryCard}
      </div>
    </div>
    ${deliveryControls}
  </div>
</section>`;
