import { tour } from './platform.js';
// Fictional devices and sample commands. No connection to a real home.
const neighborhood = `<svg class="ha-sky" viewBox="0 0 600 240" fill="none" aria-hidden="true">
  <defs>
    <g id="ha-tree">
      <path d="M-22 0 0-86 22 0" fill="#512644"/>
      <path d="M0 0V-86L22 0" fill="#361d3b"/>
    </g>
    <g id="ha-house">
      <rect x="12" y="8" width="7" height="18" rx="1" fill="#512337"/>
      <path d="M0 0h28l30 31v42H0" fill="#813952"/>
      <path d="M-29 30 0 1l29 29v44h-58Z" fill="#a74b5b"/>
      <path d="M0-2h30l34 33H28Z" fill="#512337"/>
      <path d="m-33 31 33-33 33 33" stroke="#361d3b" stroke-width="5"/>
      <path d="M-6 74V57a6 6 0 0 1 12 0v17" fill="#361d3b"/>
      <g fill="#ffc45b">
        <circle cy="24" r="5"/><rect x="-20" y="40" width="7" height="12"/><rect x="13" y="40" width="7" height="12"/>
        <rect x="39" y="40" width="8" height="12"/>
      </g>
    </g>
  </defs>
  <path d="M0 124Q89 94 212 124T410 108Q523 78 600 94V240H0Z" fill="#a74b5b"/>
  <path d="M0 139Q172 105 336 138T600 119V240H0Z" fill="#813952"/>
  <use href="#ha-tree" x="11" y="171"/><use href="#ha-tree" x="106" y="143"/>
  <use href="#ha-tree" x="500" y="158"/><use href="#ha-tree" x="596" y="144"/>
  <use href="#ha-house" x="53" y="98"/>
  <use href="#ha-house" x="515" y="83"/>
  <path d="M0 158Q142 209 349 170T600 147V240H0Z" fill="#512644"/>
  <use href="#ha-tree" x="138" y="200"/><use href="#ha-tree" x="453" y="172"/>
  <path d="M0 183Q116 169 260 190T600 167V240H0Z" fill="#361d3b"/>
</svg>`;

// On the homepage, start with the fan shortcut so there is no timed request.
export function homeStage(textFirst = false) {
  // Keep the hook for cached ha.js, which toggles it whenever the mode changes.
  const shortcut = textFirst ? '' : 'The owner approved this shortcut in advance.';
  return `<div class="ha-stage">
    ${neighborhood}
    <div class="ha-device">
      <div class="ha-header">
        <img src="/site/bot-home.webp" width="36" height="36" alt="" loading="lazy">
        Pepper Home
      </div>
      <div class="ha-command">
        <div class="ha-note">
          <svg viewBox="0 0 134 22" aria-hidden="true">
            <path d="M9 3v8m-5-3v3a5 5 0 0 0 10 0V8m-5 8v4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"/>
            <path d="M9 4v6" stroke="currentColor" stroke-linecap="round" stroke-width="5"/>
            <path d="M25 10v2m5-5v8m5-12v16m5-13v10m5-7v4m5-9v14m5-8v2m5-6v10m5-8v6m5-12v18m5-16v14m5-11v8m5-5v2m5-6v10m5-7v4m5-9v14m5-16v18m5-13v8m5-7v6m5-4v2m5-3v4m5-3v2" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
          </svg>
          <span>Voice memo</span>
        </div>
        <p>Make the studio sound warmer.</p>
      </div>
      <div class="ha-reply">
        <div role="status" aria-atomic="true">
          <strong>Review change</strong>
          <p>Studio speaker · Adjust
character warm</p>
        </div>
        <div class="ha-actions" hidden></div>
      </div>
      <p class="ha-shortcut" hidden>${shortcut}</p>
      <button class="ha-replay" type="button" hidden>Replay example</button>
    </div>
    <div class="ha-switch" role="group" aria-label="Choose an example" hidden>
      <button type="button" aria-pressed="${!textFirst}">Voice memo</button>
      <button type="button" aria-pressed="${textFirst}">Text message</button>
    </div>
  </div>`;
}

export const ha = `<section id="ha" aria-labelledby="ha-title">
  <div class="ha-about">
    <h2 id="ha-title"><em>Pepper Home</em></h2>
    <p>The node owner can ask about a device by text or voice in a private chat. Pepper Home uses an AI model and checks the device through Home Assistant.</p>
    ${tour('home', 'Pepper Home')}
    <p>Try the voice memo. You have two minutes to approve the speaker adjustment. Switch to Text message to see a shortcut the owner has already approved for the fan.</p>
    <p>This simulation uses no microphone or real devices. To run Pepper Home, use Pepper Node 1.1.18 or later and a compatible client.</p>
    <p><a href="/privacy.html#pepper-home">What can the model see? →</a></p>
    <a href="https://github.com/friendlyventures/pepper-home-assistant#install-it-yourself">Set up Pepper Home ↗</a><br>
    <a href="/bots/reference#voice">Handle a voice message →</a>
  </div>
  ${homeStage()}
</section>`;
