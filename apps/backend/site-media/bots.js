// Fragments stay in the browser. Send old gallery bookmarks straight to the app.
if (location.pathname === '/bots') {
  const openApp = () => {
    if (location.hash === '#bushel' || location.hash === '#rss') {
      location.replace('/apps' + location.hash);
    }
  };
  openApp();
  window.addEventListener('hashchange', openApp);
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
