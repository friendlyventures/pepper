// Two local previews of a single action. No chat traffic or node credentials.
const landscape = camping => `<svg class="lake-scene" viewBox="0 0 360 112" aria-hidden="true">
  <rect width="360" height="112" fill="#ffe5c3"/>
  <circle cx="251" cy="55" r="41" fill="#ffab45"/>
  <path fill="#f48c67" d="M0 68 65 32l29 15 53-36 84 55 78-28 51 12v62H0"/>
  <path fill="#fff5e8" d="m122 28 25-17 29 19-22-6-8 6-8-7Z"/>
  <path fill="#bf4933" d="M0 36q71 3 186 37l123-8 51-17v64H0"/>
  <path fill="#713143" d="M0 54q66 4 119 22h113q89-14 128-39v75H0"/>
  <path fill="#ffb38b" d="M0 76h360v36H0z"/>
  <path stroke="#fff0cf" stroke-width="3" stroke-linecap="round" d="M230 81h49m-39 7h26m-38 8h51M45 89h42m-8-7h53"/>
  ${camping ? `<path fill="#532333" d="M0 77q159-3 280 35H0zM26 90 49 14l21 76zm-22 0L19 41l15 49zm59 0 15-46 16 46z"/>
    <path fill="#f4431b" d="M92 101 130 42h47l45 59z"/>
    <path fill="#ffbe52" d="M92 101 130 42l40 59z"/><path fill="#6b2823" d="M108 101 130 55l20 46z"/>`
    : `<g class="ferry">
    <path fill="#fffaf4" d="M104 79V57h87v22zM122 58V44h42v14z"/>
    <path fill="#592333" d="M132 44V33h8v11zm-19 20h14v9h-14zm20 0h14v9h-14zm20 0h14v9h-14zm20 0h10v9h-10z"/>
    <path fill="#c43119" d="m90 77 129-3-21 18H99Z"/>
    <path stroke="#fff5e9" stroke-width="3" stroke-linecap="round" d="M62 93h141m-107 7h51"/></g>`}
</svg>`;

export function preview(app) {
  return `<section class="sandbox" aria-label="Interactive API example">
    <div class="sample-view">
      <div class="sample-heading">${app ? 'Weekend trip <span>Group tab</span>' : 'Island ferry <span>Bot reply</span>'}</div>
      ${landscape(app)}
      <div class="sample-row">
        <div role="status"><strong>${app ? 'Bring the tent' : '10:20 AM'}</strong>
          <span>${app ? 'Unclaimed' : 'Pier 2 · Ferry to Pine Island'}</span></div>
        <button type="button" disabled>${app ? 'Claim task' : 'Next ferry'}</button>
      </div>
    </div>
    <div class="sample-log">
      <span>${app ? 'Shared tab' : 'Message card'} · Button JSON</span>
      <pre><code>{
  "type": "button",
  "label": "<b>${app ? 'Claim task' : 'Next ferry'}</b>",
  "actionId": "<b>${app ? 'tent.claim' : 'ferry.next'}</b>"
}</code></pre>
      <output>Try the button · Local simulation</output>
    </div>
  </section>`;
}

export function build(app, icons, arrow) {
  const [terminal, cabin, phone] = icons;
  return `<section class="how">
    <h2>Build your own ${app ? 'app' : 'bot'}</h2>
    <p>${app ? 'Pepper handles group membership and notifications. Your code decides what everyone can change together and what each person sees privately.' : 'Start with a text reply. Use the same API to add buttons to a message, open a private ballot or give your bot a full-screen app.'}</p>
    <div class="route">
      <section>${terminal}<h3>Run a worker</h3>
        <p>Run your code on your server or another machine. It connects to Pepper Node over Iroh, so you don’t need a public webhook.</p>
        <a href="${app ? '/bots/start' : '/bots/reference#connection'}">${app ? 'Try the Python starter' : 'Connect a worker'} ${arrow}</a></section>
      <section>${cabin}<h3>Choose who sees it</h3>
        <p>Register under Manage node → Bots. ${app ? 'Give each person a private tab or let the group owner add a shared tab for everyone.' : 'A bot can answer a direct message or a mention. In a group, it can send a private result to the person who tapped.'}</p>
        <a href="${app ? '/bots/apps#groups' : '/bots/reference#target'}">${app ? 'Share with a group' : 'Route a reply'} ${arrow}</a></section>
      <section>${phone}<h3>Respond to a tap</h3>
        <p>Describe the controls in JSON. When someone taps a button, Pepper tells your code who tapped it and which action they chose. Check their access, save the change once and update the same ${app ? 'tab' : 'card'} by ID.</p>
        <a href="/bots/reference#actions">Inspect an action ${arrow}</a></section>
    </div>
  </section>`;
}

const summaries = {
  bushel: 'Search for groceries, check items off, bring them back and edit quantities.',
  rss: 'Mute Sam’s alerts, switch to Jo’s reader, then return to Sam’s feeds.',
  parcel: 'Mute alerts and watch one message update as a package arrives.',
  tally: 'Vote for Saturday and Sunday, then switch to Organizer and close the poll to share totals.',
  home: 'Apply a warmer sound to a simulated speaker, then switch to text and turn a fan off and back on in the same reply.',
};

export function tour(key, title) {
  return `<a class="tour-link" href="/site/tour-${key}.mp4" data-tour="${key}" aria-label="Watch ${title} demo">
      <span aria-hidden="true">▶</span> Watch demo</a>
    <dialog class="tour-player" aria-label="${title} video tour">
      <form method="dialog"><strong>${title}</strong><button aria-label="Close video" autofocus>×</button></form>
      <video playsinline muted controls preload="none" aria-label="${summaries[key]}"></video>
      <p>${summaries[key]} <a href="/site/tour-${key}.mp4">Open video</a></p>
    </dialog>`;
}
