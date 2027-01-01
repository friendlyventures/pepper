// Keep the playground local. Edited text lives only in the reply and its JSON.
const lab = document.querySelector('.lab');
if (lab) {
  const watch = lab.querySelector('.watch');
  const original = watch.textContent;
  const menu = lab.querySelector('.trailheads');
  const ui = lab.querySelector('[data-frame="ui"] pre');
  function locate(text) {
    const target = [...ui.querySelectorAll('.str')].find(el => el.textContent === JSON.stringify(text));
    ui.querySelector('.selected')?.classList.remove('selected');
    if (!target) return;
    target.classList.add('selected');
    // Scroll only the code pane. Keep the control under the pointer.
    ui.scrollTop = target.offsetTop - ui.offsetTop - ui.clientHeight / 2;
  }
  function show(frame) {
    const demo = frame === 'event' ? 'ui' : frame;
    for (const button of lab.querySelectorAll('[data-demo]')) {
      button.setAttribute('aria-pressed', button.dataset.demo === demo);
    }
    for (const item of lab.querySelectorAll('[data-example]')) item.hidden = item.dataset.example !== demo;
    for (const item of lab.querySelectorAll('[data-frame]')) item.hidden = item.dataset.frame !== frame;
    for (const item of lab.querySelectorAll('[data-info]')) item.hidden = item.dataset.info !== frame;
    lab.querySelector('.flow').textContent = frame === 'event' ? 'Pepper → Worker' : 'Worker → Pepper';
    watch.setAttribute('aria-pressed', frame === 'event');
    watch.textContent = frame === 'event' ? 'Show original view' : original;
    menu.open = false;
    if (demo === 'reply') syncReply();
    ui.querySelector('.selected')?.classList.remove('selected');
    lab.querySelector('[data-frame]:not([hidden]) pre').scrollTop = 0;
  }

  for (const button of lab.querySelectorAll('[data-demo]')) {
    button.onclick = () => show(button.dataset.demo);
  }
  watch.onclick = () => show(watch.getAttribute('aria-pressed') === 'true' ? 'ui' : 'event');
  const switches = lab.querySelectorAll('.segments button');
  const conditions = lab.querySelectorAll('.conditions');
  for (const selected of switches) {
    selected.disabled = false;
    selected.onclick = () => {
      show('ui');
      switches.forEach((button, i) => {
        button.setAttribute('aria-pressed', selected === button);
        conditions[i].hidden = selected !== button;
        if (selected === button) locate(conditions[i].textContent);
      });
    };
  }
  menu.addEventListener('toggle', () => {
    if (menu.open && watch.getAttribute('aria-pressed') === 'false') locate('Trailheads');
  });
  function dismissMenu(event) {
    if (!menu.contains(event.target)) menu.open = false;
  }
  document.addEventListener('click', dismissMenu);
  document.addEventListener('focusin', dismissMenu);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });

  const answer = lab.querySelector('.answer');
  const field = lab.querySelector('.hint input');
  const value = lab.querySelectorAll('[data-frame="reply"] .str')[1];
  function syncReply() {
    const text = field.value.trim() || field.defaultValue;
    answer.textContent = text;
    value.textContent = JSON.stringify(text);
  }
  field.oninput = syncReply;
  window.addEventListener('pageshow', syncReply);
}

const sections = [...document.querySelectorAll('article h2[id]')];
if (sections.length) {
  const contents = document.querySelector('.contents');
  contents.hidden = false;
  contents.onclick = () => contents.setAttribute('aria-expanded', contents.getAttribute('aria-expanded') !== 'true');
  const links = [...document.querySelectorAll('.toc a[href^="#"]')];
  let current;
  const update = () => {
    const bottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 1;
    const active = bottom ? sections.at(-1) : sections.findLast(section => section.getBoundingClientRect().top <= 90);
    if (active === current) return;
    current = active;
    for (const link of links) {
      if (link.hash === '#' + active?.id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  };
  update();
  window.addEventListener('scroll', update, {passive: true});
}

const finder = document.querySelector('.finder');
const findButton = document.querySelector('.find');
if (typeof finder.showModal === 'function') {
  const input = finder.querySelector('input');
  const results = finder.querySelector('ul');
  const items = [...results.children];
  const noMatches = finder.querySelector('p');
  function filter() {
    const query = input.value.trim().toLowerCase();
    const matches = [];
    for (const item of items) {
      const title = item.firstElementChild.firstChild.textContent.toLowerCase();
      const text = (item.textContent + ' ' + item.dataset.fields).toLowerCase();
      if (query.split(/\s+/).every(word => text.includes(word))) {
        matches.push({item, rank: title === query ? 0 : title.startsWith(query) ? 1 : title.includes(query) ? 2 : 3});
      }
    }
    matches.sort((a,b) => a.rank - b.rank);
    results.replaceChildren(...matches.map(m => m.item));
    results.scrollTop = 0;
    noMatches.hidden = matches.length > 0;
  }
  findButton.hidden = false;
  findButton.onclick = () => {
    input.value = '';
    filter();
    finder.showModal();
    input.focus();
  };
  input.oninput = filter;
  finder.onclick = e => {
    if (e.target === finder || e.target.closest('a,button')) finder.close();
  };
  finder.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      finder.close();
    } else if (e.key === 'Enter' && e.target === input) {
      e.preventDefault();
      results.querySelector('a')?.click();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const links = [input, ...results.querySelectorAll('a')];
      const index = links.indexOf(e.target);
      links[(index + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length].focus();
    }
  };
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!finder.open) findButton.click();
    }
  });
}
