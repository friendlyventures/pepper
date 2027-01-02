// Separate sample accounts on one RSS worker. Nothing persists across visits.
(() => {
  const reader = document.querySelector('.reader-demo');
  const find = selector => reader.querySelector(selector);
  const device = find('.rss-device');
  const screens = reader.querySelectorAll('[data-reader]');
  const bell = find('.rss-bell');
  const more = find('.rss-more');
  const options = find('#rss-options');
  const result = find('.rss-result');
  const dialog = find('.rss-device dialog');
  const form = dialog.querySelector('form');
  const cancel = form.querySelector('button[type=button]');
  const submit = form.querySelector('button[type=submit]');

  // Only the two bundled examples resolve. Never request a visitor's URL.
  const sources = {
    night: { name:'Orbit', path:'orbit', stories: [
      ['When to look for Saturn’s rings', 'A clear horizon, dark skies and a little patience can bring a distant world into focus.',
        'saturn', 'Look for Saturn high above the horizon on a clear night. A small telescope on a steady tripod can show the rings as two thin slivers of light on either side of the planet.'],
      ['A guide to the moons of Jupiter', '', 'jupiter', 'The four brightest moons line up like tiny dots. Sketch their positions, then look again tomorrow to see how far they’ve moved.'],
    ] },
    market: { name:'The Kitchen Window', path:'kitchen', stories: [
      ['Tomato pasta for two', 'A handful of basil, a squeeze of lemon and a generous splash of olive oil bring this market supper together.',
        'pasta', 'Salt three chopped tomatoes and let them sit while the pasta cooks. Toss the hot pasta with the tomatoes and their juices. Add olive oil, torn basil and lemon to taste.'],
      ['The best way to keep herbs fresh', '', 'herbs', 'Trim the stems and stand the herbs in a glass of water. Keep basil on the counter, out of direct sunlight, and change the water every day.'],
    ] },
  };
  const sampleURL = key => 'https://example.org/' + sources[key].path;
  const users = {};
  for (const key of Object.keys(sources)) {
    users[key] = { feeds:new Map([[key, { fresh:true, paused:false }]]), until:0, alerts:true };
  }
  let active = 'night', user = users[active], expiry;
  let feedbackTimer;
  function feedback(text) {
    clearTimeout(feedbackTimer);
    result.textContent = text;
    feedbackTimer = setTimeout(() => { result.textContent = ''; }, 3500);
  }
  function part(tag, text, action) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (action) { node.type = 'button'; node.onclick = action; }
    return node;
  }

  function sheet(title, content, label, run, back = () => dialog.close()) {
    clearTimeout(timer);
    cancel.onclick = back;
    find('#rss-title').textContent = title;
    find('.rss-body').replaceChildren(...content);
    cancel.textContent = run ? 'Cancel' : 'Close';
    submit.hidden = !run;
    submit.textContent = label || '';
    form.onsubmit = event => {
      event.preventDefault();
      if (run) run();
      else dialog.close();
    };
    if (!dialog.open) dialog.showModal();
    (dialog.querySelector('input') || (run ? submit : cancel)).focus();
  }
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  };

  function read([title, , path, text]) {
    sheet('Open example.org?', [part('p', 'https://example.org/' + path), part('small', 'Sample article · Opens in this demo')], 'Open',
      () => sheet(title, [part('small', 'example.org · Sample article'), part('p', text)]));
  }
  function addFeed(first = false) {
    const input = part('input', '');
    input.type = 'url';
    input.required = true;
    input.placeholder = 'https://example.com';
    input.autocomplete = 'off';
    const label = part('label', 'Feed or website URL');
    label.append(input);
    const error = part('p', '');
    error.setAttribute('role', 'alert');
    const choices = Object.keys(sources).map(key => part('button', sources[key].name, () => {
      input.value = sampleURL(key);
      input.focus();
    }));
    const content = [label, part('small', 'Choose a sample feed. Only these addresses work here.'), ...choices, error];
    function subscribe() {
      const key = Object.keys(sources).find(k => sampleURL(k) === input.value.trim());
      if (!key) { error.textContent = 'Choose one of the two sample feeds.'; return; }
      if (user.feeds.has(key)) { error.textContent = 'You already follow this feed.'; return; }
      user.feeds.set(key, { fresh:false, paused:false });
      if (!first) dialog.close();
      renderStories();
      if (first) find('.rss-stories button')?.focus();
      feedback('Now following ' + sources[key].name);
    }
    if (first) {
      const entry = part('form', '');
      const add = part('button', 'Add feed');
      add.type = 'submit';
      entry.append(part('strong', 'Add your first feed'), ...content, add);
      entry.onsubmit = event => { event.preventDefault(); subscribe(); };
      find('.rss-stories').append(entry);
    } else sheet('Add feed', content, 'Subscribe', subscribe);
  }
  function subscriptions() {
    const sections = [];
    for (const [key, feed] of user.feeds) {
      const name = sources[key].name;
      const section = part('details', '');
      const summary = part('summary', '');
      const status = part('p', '');
      const pause = part('button', '', () => {
        feed.paused = !feed.paused;
        refresh();
      });
      function refresh() {
        summary.textContent = name + (feed.paused ? ' · Paused' : '');
        status.textContent = 'example.org · Alerts ' + (feed.paused ? 'paused' : 'on');
        pause.textContent = feed.paused ? 'Resume alerts' : 'Pause alerts';
      }
      refresh();
      section.append(summary, status, pause, part('button', 'Unsubscribe', () => {
        sheet('Unsubscribe', [part('p', 'Unsubscribe from ' + name + '?')], 'Unsubscribe', () => {
          user.feeds.delete(key);
          renderStories();
          subscriptions();
          feedback('Unsubscribed from ' + name);
        }, subscriptions);
      }));
      sections.push(section);
    }
    if (!sections.length) sections.push(part('p', 'No subscriptions yet.'));
    sheet('Subscriptions', sections);
  }

  function renderStories() {
    const list = find('.rss-stories');
    list.replaceChildren();
    if (!user.feeds.size) return addFeed(true);
    for (const index of [0, 1]) for (const [key, feed] of user.feeds) {
      const source = sources[key];
      const story = source.stories[index];
      const open = () => read(story);
      const row = part('div', '');
      if (!list.childElementCount) {
        const art = part('button', '', open);
        art.dataset.screen = key;
        art.setAttribute('aria-label', 'Read article: ' + story[0]);
        row.append(art);
      }
      const byline = part('small', source.name + (index ? ' · 31 Dec 2026' : ' · 1 Jan 2027'));
      if (!index && feed.fresh) byline.prepend(part('b', 'New'));
      row.append(byline, part('button', story[0], open));
      if (story[1]) row.append(part('p', story[1]));
      const link = part('button', 'Read article ↗ ', open);
      link.append(part('span', '· example.org'));
      row.append(link);
      list.append(row);
    }
  }

  // The app's bell combines timed conversation mutes with a separate tab toggle.
  const muted = () => user.until === -1 || user.until > Date.now();
  function renderBell() {
    clearTimeout(expiry);
    if (user.until > Date.now()) expiry = setTimeout(renderBell, user.until - Date.now() + 1);
    const state = user.until === -1 ? 'Muted forever' : muted() ?
      'Muted until ' + new Date(user.until).toLocaleString() : user.alerts ? 'On' : 'Tab muted';
    bell.classList.toggle('quiet', !user.alerts || muted());
    bell.title = 'Notifications, ' + state;
    bell.setAttribute('aria-label', bell.title);
  }
  function closeOptions() {
    options.hidden = true;
    options.replaceChildren();
    for (const button of [bell, more]) button.setAttribute('aria-expanded', 'false');
  }
  function choose(trigger, items) {
    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    closeOptions();
    if (wasOpen) return;
    options.replaceChildren(...items.map(([label, run]) => part('button', label, () => {
      closeOptions();
      trigger.focus({preventScroll:true});
      run();
    })));
    options.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    options.firstChild.focus({preventScroll:true});
    device.onkeydown = event => {
      if (options.hidden) return;
      const backward = event.key === 'Tab' && event.shiftKey && event.target === options.firstChild;
      if (event.key === 'Escape' || backward) {
        event.preventDefault();
        closeOptions();
        trigger.focus();
        return;
      }
      if (!options.contains(event.target)) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? event.target.nextSibling || options.firstChild : event.target.previousSibling || options.lastChild;
        next.focus();
      }
    };
  }
  for (const type of ['click', 'focusin']) document.addEventListener(type, event => {
    if (!options.hidden && !options.contains(event.target) && !event.target.closest('.rss-head button')) closeOptions();
  });
  more.onclick = () => choose(more, [['Add feed', addFeed], ['Subscriptions', subscriptions]]);
  bell.onclick = () => {
    const durations = [['Mute for 1 hour',1], ['Mute for 8 hours',8], ['Mute for 1 day',24], ['Mute for 1 week',168], ['Mute forever',-1]];
    const items = (muted() ? [['Unmute',0]] : durations).map(([label, hours]) => [label, () => {
      user.until = hours > 0 ? Date.now() + hours * 3600000 : hours;
      renderBell();
      feedback(bell.title);
    }]);
    choose(bell, [...items, [user.alerts ? 'Mute tab notifications' : 'Enable tab notifications', () => {
      user.alerts = !user.alerts;
      renderBell();
      feedback('Tab notifications ' + (user.alerts ? 'on' : 'muted'));
    }]]);
  };

  // Keep New badges until the next visit. Only count a settled, visible visit.
  let visible = false, settled = false, timer;
  function trackVisit() {
    clearTimeout(timer);
    if (visible && !document.hidden && options.hidden && !dialog.open) timer = setTimeout(() => { settled = true; }, 450);
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= .5;
    trackVisit();
  }, {threshold:0.5}).observe(device);
  document.addEventListener('visibilitychange', trackVisit);
  dialog.addEventListener('close', trackVisit);
  new MutationObserver(trackVisit).observe(options, { attributes:true, attributeFilter:['hidden'] });
  for (const button of screens) button.onclick = () => {
    if (button.dataset.reader === active) return;
    for (const other of screens) other.setAttribute('aria-pressed', button === other);
    if (settled) for (const feed of user.feeds.values()) feed.fresh = false;
    settled = false;
    trackVisit();
    active = button.dataset.reader;
    user = users[active];
    device.dataset.theme = active === 'market' ? 'cayenne' : 'ember';
    result.textContent = '';
    renderStories();
    renderBell();
  };
  renderStories();
  renderBell();
  device.hidden = false;
  const copy = reader.querySelector('.install-rss button');
  copy.hidden = !navigator.clipboard?.writeText;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(reader.querySelector('blockquote').textContent);
      copy.textContent = 'Prompt copied';
    } catch { copy.textContent = 'Select the prompt to copy it'; }
  };
})();
