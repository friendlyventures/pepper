// Local demonstration with synthetic shoppers. No storage, messaging or network API.
(() => {
  const root = document.querySelector('.bushel');
  const el = selector => root.querySelector(selector);
  function theme(value) {
    el('.market-stage').dataset.theme = value;
    for (const b of root.querySelectorAll('[data-ink]')) b.setAttribute('aria-pressed', b.dataset.ink === value);
  }
  for (const b of root.querySelectorAll('[data-ink]')) b.onclick = () => theme(b.dataset.ink);
  const followTheme = () => theme(document.body.dataset.theme);
  followTheme();
  new MutationObserver(followTheme).observe(document.body, {attributes:true, attributeFilter:['data-theme']});

  const catalog = [
    ['Tomatoes', '3 · Roma'], ['Basil', 'fresh'], ['Garlic', ''],
    ['Spaghetti', '500 g'], ['Lemons', '1'], ['Olive oil', ''],
    ['Eggs', '6'], ['Milk', 'whole'], ['Bread', '']
  ];
  // Sprite order matches Bushel's artwork. Entered labels never become URLs.
  const glyphs = [
    'tomatoes', 'basil', 'garlic', 'spaghetti', 'lemons', 'olive oil', 'eggs', 'milk',
    'bread', 'coffee', 'apples', 'market', 'avocado', 'cheese', 'mushrooms', 'carrots',
    'groceries', 'fruit', 'vegetables', 'fish', 'meat', 'poultry', 'dairy', 'bakery',
    'snacks', 'drinks', 'cleaning', 'toiletries', 'cereal', 'beans', 'spices', 'rice',
    'frozen', 'bananas', 'grapes', 'strawberries', 'pineapple', 'watermelon', 'oranges', 'cherries',
    'onions', 'peppers', 'cucumbers', 'chili', 'potatoes', 'corn', 'lettuce', 'peas',
    'shrimp', 'canned food', 'jam', 'butter', 'chocolate', 'cookies', 'ice cream', 'cupcakes',
    'water', 'tea', 'wine', 'soda', 'toilet paper', 'toothbrush', 'cat food', 'dog food',
  ];
  const aliases = {pasta:'spaghetti', chicken:'poultry', salmon:'fish', chips:'snacks',
    shampoo:'toiletries', steaks:'meat', oats:'cereal', 'oat milk':'milk', 'dish soap':'cleaning',
    broccoli:'vegetables', 'bell peppers':'peppers', 'tomato sauce':'tomatoes'};
  function ingredient(name) {
    const key = name.trim().toLowerCase();
    return glyphs.find(label => label === key || label === key + 's' ||
      label === key + 'es' || label === key.replace(/y$/, 'ies')) || key;
  }
  function glyph(name) {
    const key = ingredient(name);
    const found = glyphs.indexOf(Object.hasOwn(aliases, key) ? aliases[key] : key);
    const id = found === -1 ? glyphs.indexOf('groceries') : found;
    return 'produce column-' + id % 8 + ' row-' + Math.floor(id / 8);
  }
  const item = ([name, detail], id) => ({name, detail, id, checked: false});
  const recipe = [0, 1, 2, 3, 4, 5];
  let lists, scope, scene, watching, added;
  const current = () => lists[scope];
  function reset() {
    lists = {group: [0, 1, 3, 4, 7, 8], private: [2, 5, 6]};
    for (const [key, ids] of Object.entries(lists)) {
      lists[key] = {items: ids.map(id => item(catalog[id], id)), messages: [], draft: '2 eggs, milk: oat'};
    }
    scope = 'group';
    watching = false;
    added = false;
    el('.products').classList.remove('compact');
    show('shop');
  }
  function packet(label, object) {
    el('#wire-title').textContent = 'Worker → Pepper · ' + label;
    el('.inspect code').textContent = JSON.stringify(object, null, 2);
  }
  function example(product) {
    const {name, detail, id, checked} = product;
    // Omit the optional alpha mask from this sample.
    packet('Button without artwork', {
      type: 'button', label: name, actionId: (checked ? 'undo.' : 'buy.') + id,
      tile: {detail: detail || undefined, checked}
    });
  }
  function filter() {
    const query = el('#find-food').value.trim().toLowerCase();
    let matched = 0;
    for (const tile of el('.products').children) {
      tile.hidden = !tile.textContent.toLowerCase().includes(query);
      if (!tile.hidden) matched++;
    }
    el('.m-feedback').textContent = query && !matched ? 'No matches in this list.' : '';
  }
  el('#find-food').oninput = filter;
  function draw() {
    const products = el('.products');
    const {items} = current();
    const count = items.filter(product => product.checked).length;
    el('progress').max = items.length;
    el('progress').value = count;
    el('#progress-text').textContent = (items.length - count) + ' to get · ' + count + ' in basket';
    el('#arrange').textContent = products.classList.contains('compact') ? 'Grid view' : 'List view';
    products.replaceChildren();
    for (const product of items) {
      const tile = document.createElement('button');
      const image = document.createElement('span');
      const label = document.createElement('span');
      const detail = document.createElement('small');
      image.className = glyph(product.name);
      image.setAttribute('aria-hidden', 'true');
      const title = document.createElement('span');
      title.textContent = product.name;
      label.append(title);
      detail.textContent = product.detail;
      label.append(detail);
      tile.append(image, label);
      tile.setAttribute('aria-pressed', product.checked);
      tile.onclick = () => {
        product.checked = !product.checked;
        tile.setAttribute('aria-pressed', product.checked);
        const change = product.checked ? 1 : -1;
        const progress = el('progress');
        progress.value += change;
        el('#progress-text').textContent = (items.length-progress.value) + ' to get · ' + progress.value + ' in basket';
        el('.m-feedback').textContent = product.name + (product.checked ? ' in basket' : ' back on list');
        el('#wire-title').textContent = 'Pepper → Worker · Action';
        el('.inspect code').textContent = JSON.stringify({
          type: 'event', kind: 'action', surface: 'tab', viewId: 'bushel',
          actionId: (product.checked ? 'buy.' : 'undo.') + product.id, fields: {},
          senderId:'user2', owner:false, chatId:scope === 'group' ? 'chat1' : 'chat2', revision:1,
          eventId:'e408c0d2-f389-4898-9957-dfee86aa53c1',
          requestId:'787b243f-723b-4e7f-9ed2-42abbc20bc6e',
          ...(scope === 'group'
            ? {destinationId:'cng_' + 'a'.repeat(32), actorGrant:'cua_' + 'b'.repeat(43)}
            : {target:'cnp_' + 'c'.repeat(32)})
        }, null, 2);
      };
      products.append(tile);
    }
    example(items[0]);
    filter();
  }
  function show(next, announce = '') {
    scene = next;
    for (const b of root.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', b.dataset.tab === scene);
    for (const b of root.querySelectorAll('[data-list]')) b.setAttribute('aria-pressed', b.dataset.list === scope);
    for (const p of root.querySelectorAll('[data-scene], [data-hint]')) p.hidden = (p.dataset.scene || p.dataset.hint) !== scene;
    el('.m-feedback').textContent = announce;
    const {items, messages, draft} = current();
    if (scene === 'shop') {
      el('#find-food').value = '';
      draw();
      el('.m-feedback').textContent = announce;
    }
    if (scene === 'recipe') {
      const missing = recipe.filter(id => !items.some(x => x.id === id));
      const button = el('#cook');
      button.textContent = missing.length ? 'Add ' + missing.length + ' missing' : 'All on list · View list';
      packet('Recipe button', {type:'button', label:missing.length ? button.textContent : 'All on list', actionId:'cook.market', disabled:!missing.length});
      button.onclick = () => {
        items.push(...missing.map(id => item(catalog[id], id)));
        show('shop', missing.length ? 'Added ' + missing.map(id => catalog[id][0]).join(' and ') : '');
        el('[data-open="recipe"]').focus({preventScroll:true});
      };
    }
    if (scene === 'alert') {
      el('#watch').textContent = watching ? 'Cancel my alert' : 'Alert me on the next addition';
      el('#watch').hidden = added;
      el('#simulate').disabled = !watching || added;
      el('#simulate').hidden = added;
      el('.m-banner').textContent = added ? 'Bushel · Coffee added to Household' : watching ? 'Waiting for another shopper…' : 'Household · Private alerts';
      if (added) packet('Notification', {type:'appNotice', target:'cua_' + 'b'.repeat(43), viewId:'bushel', text:'Coffee added to Household', notify:true, requestId:'d'.repeat(64)});
      else packet('Menu command', {label:el('#watch').textContent, actionId:watching ? 'unwatch' : 'watch'});
    }
    if (scene === 'chat') {
      packet('Add items prompt', {label:'Add items', actionId:'add', prompt:{title:'Add items', field:'items', label:'Items', placeholder:'3 tomatoes, milk: oat, eggs', submit:'Add'}});
      const bubbles = el('.m-messages');
      bubbles.replaceChildren();
      for (const [i, text] of messages.entries()) {
        const bubble = document.createElement('p');
        bubble.className = i % 2 ? 'answer' : 'ask';
        bubble.textContent = text;
        bubbles.append(bubble);
      }
      el('#shopping-add').value = draft;
      bubbles.scrollTop = bubbles.scrollHeight;
    }
  }
  el('#watch').onclick = () => { watching = !watching; show('alert'); };
  el('#simulate').onclick = () => {
    const shared = lists.group.items;
    if (!shared.some(entry => entry.name === 'Coffee')) shared.push(item(['Coffee',''], 50));
    added = true;
    watching = false;
    show('alert');
    el('[data-tab="shop"]').focus({preventScroll:true});
  };
  for (const b of root.querySelectorAll('[data-list]')) b.onclick = () => {
    scope = b.dataset.list;
    show(scene === 'alert' && scope === 'private' ? 'shop' : scene);
  };
  for (const b of root.querySelectorAll('[data-tab], [data-open]')) b.onclick = () => {
    if (b.dataset.tab === 'alert') scope = 'group';
    show(b.dataset.tab || b.dataset.open);
    if (b.dataset.open) el(scene === 'recipe' ? '#cook' : scene === 'chat' ? '#shopping-add' : '#arrange').focus({preventScroll:true});
  };
  el('#arrange').onclick = () => {
    el('.products').classList.toggle('compact');
    draw();
  };
  el('#market-reset').onclick = reset;
  el('#shopping-add').oninput = e => { current().draft = e.target.value; };
  el('#shopping-add').form.onsubmit = e => {
    e.preventDefault();
    const data = current();
    const value = el('#shopping-add').value.trim();
    const rows = value.split(',').map(entry => entry.trim().match(/^(?:(\d+)\s+)?([^:]+)(?::(.+))?$/u));
    if (!value || rows.some(match => !match || !match[2].trim()) || rows.some(match => new TextEncoder().encode([match[1], match[3]].filter(Boolean).join(' · ')).length > 128 ||
      new TextEncoder().encode(match[2]).length > 256) || data.items.length + rows.length > 24) {
      el('.m-feedback').textContent = 'Use short, comma-separated items, up to 24 per demo list.';
      return;
    }
    const changes = [];
    for (const [, amount, raw, note] of rows) {
      const key = ingredient(raw);
      let product = data.items.find(x => ingredient(x.name) === key);
      if (!product) {
        const index = catalog.findIndex(([name]) => name.toLowerCase() === key);
        product = index < 0 ? item([raw.trim()[0].toUpperCase() + raw.trim().slice(1), ''], catalog.length + data.items.length) : item(catalog[index], index);
        data.items.push(product);
      }
      product.checked = false;
      if (note || amount) product.detail = [amount, note?.trim()].filter(Boolean).join(' · ');
      changes.push(product.name);
    }
    data.messages.push(value, 'On the list · ' + changes.join(', '));
    data.draft = '';
    show('chat', 'List updated');
  };
  reset();

  const reader = document.querySelector('.reader-demo');
  const readers = reader.querySelectorAll('[data-reader]');
  for (const b of readers) b.onclick = () => {
    for (const other of readers) other.setAttribute('aria-pressed', b === other);
    for (const screen of reader.querySelectorAll('[data-screen]')) screen.hidden = b.dataset.reader !== screen.dataset.screen;
    reader.querySelector('.reader-description').textContent = b.dataset.reader === 'market'
      ? 'Jo follows The Kitchen Window. Sam’s reading progress stays private.'
      : 'Sam follows Orbit. Jo can’t see Sam’s subscriptions.';
  };
  const copy = reader.querySelector('.install-rss button');
  copy.hidden = !navigator.clipboard?.writeText;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(reader.querySelector('blockquote').textContent);
      copy.textContent = 'Prompt copied';
    } catch { copy.textContent = 'Select the prompt to copy it'; }
  };
})();
