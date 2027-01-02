// The guides describe features available over the same worker connection.
export function capabilities(app) {
  const topics = app ? [
    ['Shared tabs', 'Let a whole group work on the same page. A change by one person updates the tab for everyone.', '/bots/apps#groups', 'M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M9 10a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7M16 4a3 3 0 0 1 0 6m1 3a5 5 0 0 1 4 5v2'],
    ['Personal apps', 'Give each person their own view and keep their data separate, even on the same server.', '/bots/reference#accounts', 'M5 10h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM7 10V7a5 5 0 1 1 10 0v3m-5 4v3'],
    ['Native controls', 'Describe lists, search fields and menus in JSON. Pepper draws them on phones and desktops.', '/bots/reference#blocks', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zm11 3.5h7M17.5 14v7'],
    ['Notifications', 'Refresh a tab quietly or send an alert that can open it.', '/bots/reference#appNotice', 'M4 17h16c-2-3-2-5-2-8a6 6 0 1 0-12 0c0 3 0 5-2 8Zm6 3q2 3 4 0'],
  ] : [
    ['Conversations', 'Handle direct messages, mentions and replies. Write your own responses or connect an AI assistant.', '/bots/reference#events', 'M4 16a9 8 0 1 1 5 3l-6 2ZM8 9h8m-8 4h5'],
    ['Alerts and automation', 'Automate reports for a group that allows updates, or send the server owner a private alert.', '/bots/reference#messages', 'M13 2 4 14h7v8l9-12h-7Z'],
    ['Interactive messages', 'Put a chart, a photo or a progress bar in a message. Add buttons to let people act on what they see.', '/bots/reference#blocks', 'M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM8 15v-2m4 2V8m4 7v-4'],
    ['Private replies in groups', 'Open a form that only the person who tapped can see. Your bot decides what to share with the group.', '/bots/reference#ballot', 'M4 8a9 9 0 0 1 16 0v4M4 8v7l-2 4 6-1m3-5h10v8H11zm2 0v-2a3 3 0 1 1 6 0v2'],
  ];
  return `<nav class="capabilities" aria-label="${app ? 'App' : 'Bot'} API guides">
    ${topics.map(([title, body, href, icon]) => `<a href="${href}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>
      <span><strong>${title} <span aria-hidden="true">→</span></strong>${body}</span></a>`).join('')}
  </nav>`;
}

// Fictional examples shared by the homepage and the interactive API walkthroughs.
// The initial JSON and the visible controls come from the same view.
const list = {
  id: 'groceries', surface: 'tab', title: 'Groceries', fallback: '2 items left',
  blocks: [
    {type: 'button', label: '○ Milk', actionId: 'toggle.milk'},
    {type: 'button', label: '○ Eggs', actionId: 'toggle.eggs'},
    {type: 'button', label: '✓ Bread', actionId: 'toggle.bread'},
  ],
};
const backup = {
  id: 'photos', surface: 'message', title: 'Photo backup', fallback: 'Backup in progress',
  blocks: [
    {type: 'progress', label: 'Backing up photos', value: 0.6},
    {type: 'button', label: 'Pause backup', actionId: 'pause'},
  ],
};

// A second landscape uses the same sky and terrain colors as the village.
const photo = `<svg class="try-sky" aria-hidden="true" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice">
  <path fill="var(--sky)" d="M0 0h360v200H0z"/>
  <circle cx="275" cy="55" r="34" fill="var(--sun)"/>
  <path fill="#fff8dd" opacity="var(--mist)" d="M12 36q8-9 17-8 13-18 31-1 15-2 21 9zM280 72q8-8 16-7 13-14 30 0 12-1 19 7Z"/>
  <path fill="var(--ridge)" d="M0 90 80 45 150 100 270 65 310 89 360 58V200H0Z"/>
  <path fill="var(--hill)" d="M0 77 47 56 173 131 275 86 360 103V200H0Z"/>
  <path fill="var(--land)" d="M0 85 101 128 205 142 360 91V200H0Z"/>
  <path fill="var(--sun)" opacity=".65" d="M0 133H360V200H0Z"/>
  <path stroke="var(--sun)" stroke-width="2" stroke-linecap="round" d="M241 145h58m-41 8h23M60 144h24m-13 10h44M184 186h43"/>
  <path fill="var(--front)" d="M0 130q50 3 184 70H0Zm360 15q-60 3-134 55h134Z"/>
  <path fill="var(--bush)" d="M0 150h17l15-57 15 63h-12v9q50 13 80 35H0ZM360 166l-30 6v-15h12l-15-54-16 54h13v17l-24 8v-9h9l-12-39-10 39h8v11l-36 16h101Z"/>
</svg>`;

export function preview(app) {
  const view = app ? list : backup;
  const controls = view.blocks.map(block => {
    if (block.type === 'progress') return `<div role="status"><strong>${block.label}</strong>
      <progress value="${block.value}" aria-label="Photo backup"></progress>${block.value * 100}%</div>`;
    return `<button type="button" disabled data-action="${block.actionId}"${app ? ` aria-pressed="${block.label.startsWith('✓')}"` : ''}>${block.label}</button>`;
  }).join('');
  return `<div class="try-view" role="group" aria-label="${app ? 'Shared grocery list' : 'Photo backup'} simulation">
    ${app ? '<svg class="try-sky" aria-hidden="true"><use href="#ph-valley"/></svg>' : photo}
    <div class="try-window">
      ${app ? `<div class="try-tabs" role="group" aria-label="Housemates group">
        <button type="button" disabled aria-pressed="false">Chat</button>
        <button type="button" disabled aria-pressed="true">Groceries</button>
      </div>
      <div class="try-chat" hidden><span><b>Sam</b> Can you grab milk?</span><span>Sure, I’m at the store.</span></div>
      <div class="try-list"><div role="status">${view.fallback}</div>${controls}</div>`
      : `<div class="try-chat"><span>How’s my backup going?</span></div><div class="try-card">${controls}</div>`}
    </div>
  </div>`;
}

export function walkthrough(app) {
  const view = app ? list : backup;
  const json = JSON.stringify(view, null, 2).replace(/\{\n      "type"[^{}]*\}/g, block => block.replace(/\n +/g, ' '));
  return `<section class="walk" id="example">
    <h2>${app ? 'Inside a shared <em>tab</em>' : 'Inside an interactive <em>message</em>'}</h2>
    <p>Send a JSON <a href="/bots/reference#ui">view</a> to ${app ? '<a href="/bots/apps#groups">a group that enabled the tab</a>' : '<a href="/bots/reference#direct">someone who messaged your bot</a>'}. In this browser simulation, ${app ? 'check off an item and switch between Chat and Groceries.' : 'pause the backup to see the button change in place.'}</p>
    <div class="walk-pair">
      ${preview(app)}
      <div class="walk-code">
        <pre><code class="language-json">${json}</code></pre>
        <output>${app ? 'Tap an item' : 'Press Pause backup'} to see the JSON change</output>
      </div>
    </div>
    <p>Pepper sends your code an <a href="/bots/reference#actions">action event</a> with the sender and the button’s <code>actionId</code>. Check access and save the change. Send the updated view with the same target, surface and view ID, and a fresh request ID.</p>
  </section>`;
}

export function build(app, icons, arrow) {
  const [terminal, cabin, phone] = icons;
  return `<section class="how">
    <h2>Build your own ${app ? 'app' : 'bot'}</h2>
    <p>${app ? 'Register your app as a bot on your Pepper server, called a node. Your program uses the <a href="/bots">Pepper Bot API</a> to publish the tab.' : 'Register your bot on your Pepper server, called a node. You can also give it a <a href="/apps">full-screen app</a> through the same API.'}</p>
    <div class="route">
      <section>${cabin}<h3>Register on your node</h3>
        <p>Open Manage node → Bots → New bot. ${app ? 'Choose who can use your app. The group owner must enable shared tabs.' : 'Choose who can message your bot and which groups it can join.'}</p>
        <a href="${app ? '/bots/start#create-basket' : 'https://docs.peppermessenger.com/bots/v1/start.html#create-basket'}">Set up access ${arrow}</a></section>
      <section>${terminal}<h3>Run your code</h3>
        <p>Run your program, called a worker, on your laptop or server. It connects to your node, so you don’t need a public webhook.</p>
        <a href="${app ? '/bots/start' : 'https://docs.peppermessenger.com/bots/v1/start.html#run-the-worker'}">Run the Python starter ${arrow}</a></section>
      <section>${phone}<h3>${app ? 'Publish a tab' : 'Send a reply'}</h3>
        <p>${app ? 'Store the data in your worker. Publish the view to an approved destination, update it as people make changes and withdraw it when you’re done.' : 'Match your answer to the incoming message by its event ID. Once the node confirms your reply, save the result and acknowledge the event.'}</p>
        <a href="${app ? '/bots/apps#publish' : '/bots/reference#reply'}">${app ? 'Follow the app guide' : 'See the exchange'} ${arrow}</a></section>
    </div>
  </section>`;
}

const summaries = {
  bushel: 'A shopper checks off three items and adds Milk back from Recently used.',
  rss: 'Sam mutes alerts. Jo’s feeds keep their own settings.',
  parcel: 'The delivery card updates through arrival, even after alerts are muted.',
  tally: 'Sam votes privately. The organizer closes the poll and shares the totals.',
  home: 'A voice request changes the speaker sound. A text reply lets the owner switch a fan off and back on.',
};

export function tour(key, title) {
  const source = key === 'bushel' ? 'Recorded in the iPhone Simulator' :
    key === 'rss' ? 'Browser simulation' : 'Simulated chat with Pepper desktop controls';
  const label = key === 'bushel' ? 'Watch iPhone demo' : 'Watch simulation';
  return `<a class="tour-link" href="/site/tour-${key}.mp4" data-tour="${key}" aria-label="${label} · ${title}">
      <span aria-hidden="true">▶</span> ${label}</a>
    <dialog class="tour-player" aria-label="${title} video tour">
      <form method="dialog"><strong>${title}</strong><button aria-label="Close video" autofocus>×</button></form>
      <video playsinline muted controls preload="none" aria-label="${summaries[key]}"></video>
      <p><strong>${source}.</strong> ${summaries[key]} <a href="/site/tour-${key}.mp4">Open video</a></p>
    </dialog>`;
}
