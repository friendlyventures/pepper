'use strict';
const { ipcRenderer } = require('electron');

// This sandboxed preload runs only in the local toolbar. The website has
// no preload and never shares a DOM with these controls.
window.addEventListener('DOMContentLoaded', () => {
  document.body.innerHTML = `
    <style>
      :root { color-scheme: light dark; font: 14px system-ui, sans-serif;
        --accent: light-dark(#ad245c,#ff83b5); --subtle: color-mix(in srgb,CanvasText 8%,transparent); }
      body { background: Canvas; color: CanvasText; margin: 0; user-select: none; }
      nav { height: 52px; display: flex; padding: 0 10px; align-items: center; gap: 3px;
        box-sizing: border-box; border-bottom: 1px solid var(--subtle); }
      button { font: inherit; background: none; border: 0; color: inherit; border-radius: 9px;
        min-width: 36px; height: 36px; display: grid; place-items: center; cursor: pointer; }
      button:focus-visible { outline: 2px solid var(--accent); }
      button:hover:enabled { background: var(--subtle); }
      button:active:enabled { background: color-mix(in srgb,CanvasText 14%,transparent); }
      button:disabled { opacity: .32; cursor: default; }
      button#done { font-weight: 600; color: var(--accent); padding: 0 9px; }
      #address { margin: 0 8px; flex: 1; min-width: 0; display: flex; gap: 6px; justify-content: center;
        align-items: center; font-weight: 550; }
      #host { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; }
      #warning { color: light-dark(#a54b00,#ffbb6b); flex: none; }
      #toast { color: var(--accent); }
      progress { width: 100%; position: absolute; bottom: 0; left: 0; height: 2px;
        accent-color: var(--accent); appearance: none; }
      progress::-webkit-progress-bar { background: var(--subtle); }
      progress::-webkit-progress-value { background: var(--accent); }
      nav { position: relative; }
      main { padding: 32px; text-align: center; }
      h1 { margin-top: 20vh; font-size: 18px; }
      main button { margin: 12px auto; font-weight: 600; color: var(--accent); }
      @media (max-width:519px) {
        nav { height: 80px; padding: 31px 8px 4px; }
        #address { position: absolute; inset: 5px 0 auto; height: 26px; }
        #copy { margin-left: auto; }
      }
    </style>
    <nav aria-label="Browser">
      <button id="back" title="Back (Alt+Left)" aria-label="Back"></button>
      <button id="forward" title="Forward (Alt+Right)" aria-label="Forward"></button>
      <button id="reload" title="Reload (Ctrl+R)" aria-label="Reload"></button>
      <div id="address">
        <span id="warning" title="Not secure" role="img" aria-label="Not secure" hidden></span>
        <span id="host"><bdi dir="ltr"></bdi></span>
        <span id="toast" role="status"></span>
      </div>
      <button id="copy" title="Copy link" aria-label="Copy link"></button>
      <button id="external" title="Open in browser" aria-label="Open in browser"></button>
      <button id="done" title="Done (Esc)">Done</button>
      <progress aria-label="Loading"></progress>
    </nav>
    <main hidden><h1>Couldn’t load this page</h1>
      Check your connection or open the link in your browser.
      <button id="retry">Try again</button>
    </main>`;
  const get = id => document.getElementById(id);
  const icons = {
    back: 'M15 5l-7 7 7 7',
    forward: 'M9 5l7 7-7 7',
    reload: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
    copy: 'M9 9h11v12H9zM5 15H4V3h11v2',
    external: 'M14 4h6v6m0-6L10 14M9 4H4v16h16v-5',
    warning: 'M12 3l10 17H2zM12 10v3m0 3v.1',
  };
  for (const [id, path] of Object.entries(icons)) {
    get(id).innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"
      stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  }
  let revision;
  for (const button of document.querySelectorAll('button')) {
    let pressed;
    button.addEventListener('pointerdown', () => { pressed = revision; });
    button.addEventListener('click', event => {
      if (event.isTrusted) ipcRenderer.send('browser:action', button.id === 'retry' ? 'reload' : button.id,
        event.detail ? pressed : revision);
    });
  }
  let timer;
  ipcRenderer.on('browser:message', (_event, text) => {
    get('toast').textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => { get('toast').textContent = ''; }, 1700);
  });
  ipcRenderer.on('browser:state', (_event, state) => {
    revision = state.revision;
    document.querySelector('bdi').textContent = state.host;
    get('host').title = state.host;
    get('warning').hidden = !state.insecure;
    get('back').disabled = !state.back;
    get('forward').disabled = !state.forward;
    document.querySelector('progress').hidden = !state.loading;
    document.querySelector('main').hidden = !state.failed;
  });
});
