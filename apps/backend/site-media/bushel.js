// Local shopping example. No messages, storage, or requests to a worker.
(() => {
  // Snapshot of Bushel f1e6b89b, examples/shopping. The shelves are those
  // returned by lists.views for the six sample groceries after budget trimming.
  const shelves = {
    "Produce": ["Bananas", "Lemons", "Pineapple"],
    "Bakery": ["Bagels", "Croissants"],
    "Meat & seafood": ["Chicken", "Fish", "Shrimp"],
    "Dairy & eggs": ["Eggs", "Cheese"],
    "Pantry": ["Olive oil", "Spaghetti", "Rice"],
  };
  const aisles = Object.values({
    "Produce": "fruit vegetables apples avocado basil bananas garlic tomatoes onions garlic lemons peppers grapes mushrooms carrots strawberries pineapple watermelon oranges cherries cucumbers chili potatoes corn lettuce peas",
    "Bakery": "bread bakery cupcakes",
    "Meat & seafood": "meat poultry fish shrimp",
    "Dairy & eggs": "milk dairy eggs cheese butter",
    "Pantry": "beans rice cereal canned-food spices hot-sauce squeeze condiments olive-oil jam spaghetti",
    "Snacks": "snacks chocolate cookies",
    "Drinks": "water wine drinks tea coffee soda",
    "Frozen": "ice-cream frozen",
    "Home & care": "toiletries cleaning toothbrush toilet-paper dog-food cat-food",
    "Other": "",
  }).map(names => names.split(' '));
  // produce.webp packs the worker’s sorted art/*.mask files, 10 per row.
  const sprite = [
    "apples", "avocado", "bakery", "bananas", "basil", "beans", "bread", "butter", "canned-food", "carrots",
    "cat-food", "cereal", "cheese", "cherries", "chili", "chocolate", "cleaning", "coffee", "condiments", "cookies",
    "corn", "cucumbers", "cupcakes", "dairy", "dog-food", "drinks", "eggs", "fish", "frozen", "fruit",
    "garlic", "grapes", "groceries", "hot-sauce", "ice-cream", "initial-a", "initial-b", "initial-c", "initial-d", "initial-e",
    "initial-f", "initial-g", "initial-h", "initial-i", "initial-j", "initial-k", "initial-l", "initial-m", "initial-mark", "initial-n",
    "initial-o", "initial-p", "initial-q", "initial-r", "initial-s", "initial-t", "initial-u", "initial-v", "initial-w", "initial-x",
    "initial-y", "initial-z", "jam", "lemons", "lettuce", "market", "meat", "milk", "mushrooms", "olive-oil",
    "onions", "oranges", "peas", "peppers", "pineapple", "potatoes", "poultry", "rice", "shrimp", "snacks",
    "soda", "spaghetti", "spices", "squeeze", "strawberries", "tea", "toilet-paper", "toiletries", "tomatoes", "toothbrush",
    "vegetables", "water", "watermelon", "wine",
  ];
  const artwork = {
    "apples": ["apple", "apples", "honeycrisp", "granny smith", "pink lady"],
    "avocado": ["avocado", "avocados", "guacamole"],
    "bakery": ["bakery", "tortillas", "buns", "rolls", "bagel", "bagels", "croissants", "crumpets", "naan", "cakes", "cake", "flour", "yeast", "sugar", "baking", "pancakes", "waffles", "wraps", "pastry"],
    "bananas": ["bananas", "banana", "plantain", "plantains"],
    "basil": ["basil", "parsley", "cilantro", "chives", "mint", "dill", "tarragon", "sage", "oregano", "coriander", "rosemary", "thyme", "herbs", "pesto"],
    "beans": ["beans", "bean", "lentils", "lentil", "chickpeas", "garbanzos", "hummus", "tofu", "tempeh"],
    "bread": ["bread", "loaf", "sourdough", "toast", "ciabatta", "baguette", "pita", "flatbread", "rye"],
    "butter": ["butter", "margarine", "ghee"],
    "canned-food": ["can", "cans", "tinned", "canned", "soup", "chowder", "stew"],
    "carrots": ["carrot", "carrots", "parsnip", "parsnips"],
    "cat-food": ["cat food", "cat treats", "cat litter", "kitten food", "kitty litter"],
    "cereal": ["cereal", "oatmeal", "oats", "muesli", "cornflakes", "granola", "cheerios", "porridge"],
    "cheese": ["cheese", "gouda", "mozzarella", "cheddar", "ricotta", "feta", "parmesan", "pecorino", "brie", "gruyere", "halloumi", "paneer"],
    "cherries": ["cherries", "cherry"],
    "chili": ["jalapenos", "chiles", "chili", "chilies", "chilli", "chillies", "jalapeno", "habanero"],
    "chocolate": ["cocoa", "chocolate", "cacao"],
    "cleaning": ["cleaner", "cleaning", "sponges", "detergent", "laundry", "bleach", "foil", "towels", "dishwasher", "trash", "garbage", "bags", "napkins", "wipes", "dish soap"],
    "coffee": ["coffee", "espresso", "decaf", "latte"],
    "condiments": ["salsa", "tahini", "miso", "pickles", "olives", "relish", "capers", "chutney", "pasta sauce", "tomato sauce", "peanut butter", "almond butter", "nut butter", "hazelnut spread"],
    "cookies": ["cookies", "biscuits", "cookie", "oreos", "shortbread"],
    "corn": ["corn", "sweetcorn"],
    "cucumbers": ["cucumber", "cucumbers", "gherkin", "gherkins"],
    "cupcakes": ["muffins", "cupcake", "cupcakes", "muffin"],
    "dairy": ["dairy", "cream", "yogurt", "yoghurt", "kefir", "buttermilk", "creamer", "skyr"],
    "dog-food": ["dog food", "dog treats", "puppy food", "kibble"],
    "drinks": ["drink", "drinks", "juice", "kombucha", "beer", "smoothie", "cider", "lager", "tonic"],
    "eggs": ["egg", "eggs"],
    "fish": ["fish", "tuna", "salmon", "tilapia", "seafood", "crab", "lobster", "mussels", "cod", "trout", "sardines", "scallops", "anchovies", "oysters", "clams"],
    "frozen": ["frozen", "pizza", "fries", "ice", "dumplings"],
    "fruit": ["fruit", "pears", "peaches", "plums", "berries", "blueberries", "raspberries", "blackberries", "grapefruit", "apricots", "mango", "melon", "kiwi", "pear", "peach", "plum", "berry", "dates", "figs", "coconut", "papaya", "nectarines", "raisins"],
    "garlic": ["garlic", "leeks"],
    "grapes": ["grapes", "grape"],
    "hot-sauce": ["hot sauce", "hot sauces", "pepper sauce", "chili sauce", "chilli sauce", "buffalo sauce", "wing sauce", "sriracha", "tabasco", "redhot", "cholula", "tapatio", "harissa", "piripiri", "periperi", "sambal oelek", "salsa picante", "sauce piquante"],
    "ice-cream": ["ice cream", "sorbet", "popsicles", "gelato"],
    "jam": ["jam", "honey", "jelly", "marmalade", "preserves"],
    "lemons": ["lemon", "lemons", "lime", "limes", "citrus"],
    "lettuce": ["lettuce", "salad", "greens", "arugula", "romaine", "iceberg", "rocket"],
    "market": ["groceries", "shopping"],
    "meat": ["meat", "beef", "steak", "pork", "chops", "ham", "bacon", "brisket", "sausage", "sausages", "chorizo", "lamb", "veal", "ribs", "pancetta", "prosciutto", "salami", "pepperoni", "burgers"],
    "milk": ["milk", "milks", "almondmilk", "oatmilk"],
    "mushrooms": ["mushroom", "mushrooms", "shiitake", "cremini", "portobello"],
    "olive-oil": ["oil", "evoo", "vinegar", "balsamic", "dressing"],
    "onions": ["shallot", "shallots", "onion", "onions", "scallions", "scallion"],
    "oranges": ["orange", "oranges", "clementines", "tangerines", "mandarins"],
    "peas": ["peas", "edamame", "pea", "snap peas"],
    "peppers": ["peppers", "bell pepper", "bell peppers", "capsicum", "capsicums"],
    "pineapple": ["pineapple", "pineapples"],
    "potatoes": ["potatoes", "potato", "yams", "sweet potato", "sweet potatoes"],
    "poultry": ["chicken", "poultry", "turkey", "duck", "wings", "drumsticks", "thighs", "nuggets"],
    "rice": ["rice", "basmati", "quinoa", "arborio", "farro", "barley", "couscous", "bulgur", "grains"],
    "shrimp": ["shrimp", "prawns", "prawn"],
    "snacks": ["snack", "snacks", "almonds", "cashews", "nuts", "peanuts", "chips", "crisps", "crackers", "candy", "bars", "popcorn", "trail mix", "seeds", "walnuts", "pretzels", "pistachios"],
    "soda": ["soda", "cola", "lemonade", "pop", "coke", "ginger ale"],
    "spaghetti": ["spaghetti", "pasta", "macaroni", "linguine", "fettuccine", "ravioli", "penne", "farfalle", "fusilli", "lasagna", "rigatoni", "noodles", "ramen", "tortellini", "orzo"],
    "spices": ["spices", "salt", "pepper", "paprika", "cumin", "curry", "cinnamon", "turmeric", "vanilla", "nutmeg", "sauce", "stock", "broth", "syrup", "seasoning"],
    "squeeze": ["ketchup", "mustard", "mayo", "mayonnaise", "catsup", "dijon", "aioli", "bbq sauce", "barbecue sauce", "ranch dressing"],
    "strawberries": ["strawberries", "strawberry"],
    "tea": ["tea", "oolong", "matcha", "chai", "teabags", "earl grey"],
    "toilet-paper": ["toilet paper", "toilet roll", "toilet rolls", "tp"],
    "toiletries": ["toiletries", "tissues", "toilet", "shampoo", "conditioner", "soap", "diapers", "deodorant", "razors", "lotion", "sunscreen", "tampons", "pads", "bandages"],
    "tomatoes": ["tomato", "tomatoes", "passata", "marinara"],
    "toothbrush": ["toothpaste", "toothbrush", "floss", "toothbrushes"],
    "vegetables": ["vegetables", "vegetable", "veggies", "broccoli", "zucchini", "butternut", "squash", "cabbage", "kale", "spinach", "celery", "eggplant", "asparagus", "beets", "radishes", "cauliflower", "ginger", "sprouts", "pumpkin", "courgettes", "aubergine", "chard", "artichokes", "turnips"],
    "water": ["water", "seltzer", "sparkling water", "mineral water", "club soda"],
    "watermelon": ["watermelon", "watermelons"],
    "wine": ["wine", "merlot", "rose wine", "chardonnay", "champagne", "prosecco"],
  };
  const synonyms = {
    "Apples": ["apple"],
    "Pineapple": ["pineapples"],
    "Avocados": ["avocado"],
    "Tomatoes": ["tomato"],
    "Bananas": ["banana"],
    "Bell peppers": ["capsicum"],
    "Carrots": ["carrot"],
    "Lemons": ["lemon"],
    "Basil": ["fresh basil"],
    "Eggs": ["egg"],
    "Milk": ["milks"],
    "Bread": ["loaf"],
    "Olive oil": ["evoo", "extra virgin olive oil"],
    "Oat milk": ["oatmilk"],
    "Almond milk": ["almondmilk"],
    "Cilantro": ["coriander leaves"],
    "Zucchini": ["courgette", "courgettes"],
    "Eggplant": ["aubergine"],
    "Green onions": ["scallions", "spring onions"],
    "Potatoes": ["potato"],
    "Garbanzo beans": ["chickpeas", "chick peas"],
    "Ground beef": ["mince", "beef mince"],
    "Shrimp": ["prawns"],
    "Yogurt": ["yoghurt"],
    "Butter": ["unsalted butter"],
    "Mushrooms": ["mushroom"],
    "Toilet paper": ["tp", "toilet roll", "toilet rolls"],
    "Paper towels": ["kitchen roll"],
    "Dish soap": ["washing up liquid"],
    "Soda": ["pop"],
    "Sparkling water": ["seltzer"],
    "Peanut butter": ["pb"],
    "Baking soda": ["bicarbonate"],
    "Ketchup": ["catsup"],
  };
  const details = {
    "Apples": "Gala, Granny Smith",
    "Milk": "Whole, 2%, oat",
    "Eggs": "6 or 12",
    "Bananas": "Green or ripe",
    "Coffee": "Ground or whole bean",
    "Yogurt": "Greek or plain",
    "Rice": "Basmati or jasmine",
    "Bread": "Sourdough or whole wheat",
    "Cheese": "Cheddar or mozzarella",
  };
  const extra = [
    "Whole milk", "Half and half", "Soy milk", "Coconut milk", "Heavy cream", "Sour cream",
    "Cream cheese", "Greek yogurt", "Orange juice", "Apple juice", "Iced tea", "Mineral water",
    "Chicken stock", "Chicken thighs", "Chicken breast", "Salmon fillets", "Pork chops", "Steak",
    "Sandwich bread", "Whole wheat bread", "English muffins", "Hot dog buns", "Pita bread", "Black beans",
    "Brown rice", "Pasta sauce", "Tomato paste", "Tomato sauce", "Diced tomatoes", "Sun dried tomatoes",
    "Cherry tomatoes", "Sweet potatoes", "Red onions", "Yellow onions", "Baby spinach", "Salad mix",
    "Fresh ginger", "Lemon juice", "Maple syrup", "Black pepper", "Hot sauce", "Sea salt",
    "Baking powder", "Brown sugar", "Vanilla extract", "Chocolate chips", "Tortilla chips", "Frozen peas",
    "Frozen berries", "Granola bars", "Laundry detergent", "Trash bags", "Hand soap", "Dishwasher tablets",
    "Dish towels", "Batteries", "Plastic wrap", "Paper plates", "Toothpaste", "Dog treats",
    "Cat treats", "Aluminum foil", "Baby wipes", "Parchment paper", "Facial tissues", "Trash liners",
  ];
  // Mirror catalog.build, keeping the worker's order for equally ranked matches.
  const catalog = [...Object.keys(synonyms), ...extra];
  const used = new Set([...catalog.map(x => x.toLowerCase()), ...Object.values(synonyms).flat(),
    'shopping', 'groceries', 'fruit', 'drink', 'snack', 'vegetable']);
  for (const key of Object.values(artwork).flat().sort()) {
    if (!used.has(key)) catalog.push(key[0].toUpperCase() + key.slice(1));
  }

  const root = document.querySelector('.groceries');
  const get = selector => root.querySelector(selector);
  const board = get('.g-board');
  const form = get('.g-find');
  const field = form.querySelector('input');
  const action = form.querySelector('button');
  const ideas = get('.g-ideas');
  const edit = get('.g-edit');
  const quantity = edit.querySelector('input');
  const inspect = document.querySelector('#bushel .inspect');
  const reset = document.querySelector('#market-reset');
  const normalize = text => text.trim().toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ');
  const keyOf = label => {
    const name = label.trim().normalize().toLowerCase();
    if (name === 'tomato') return 'tomatoes';
    return /^(apple|lemon|carrot|egg|avocado|mushroom)$/.test(name) ? name + 's' : name;
  };
  const aliases = new Map();
  for (const [kind, entries] of Object.entries(artwork)) {
    for (const entry of entries) {
      aliases.set(entry, kind);
      aliases.set(entry.replaceAll(' ', ''), kind);
    }
  }
  function initial(label) {
    const letter = normalize(label).match(/[\p{L}\p{N}]/u)?.[0];
    if (!letter) return 'initial-mark';
    return /[a-z]/.test(letter) ? 'initial-' + letter : letter;
  }
  function illustration(label) {
    const words = normalize(label).match(/[\p{L}\p{N}]+/gu) || [];
    for (let i = words.length - 1; i >= 0; i--) {
      const word = words[i], previous = words[i-1];
      if (previous) {
        const phrase = aliases.get(previous + ' ' + word) ||
          (Math.min(previous.length, word.length) >= 3 && aliases.get(previous + word));
        if (phrase) return phrase;
      }
      if (aliases.has(word)) return aliases.get(word);
    }
    return initial(label);
  }
  function element(tag, css, text = '') {
    const el = document.createElement(tag);
    el.className = css;
    el.textContent = text;
    return el;
  }
  function tile(label, art, detail, click) {
    const button = element('button', 'g-tile');
    button.type = 'button';
    const index = sprite.indexOf(art);
    const icon = index < 0 ? element('span', 'g-letter', art)
      : element('span', 'produce column-' + index % 10 + ' row-' + Math.floor(index / 10));
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, element('span', 'g-name', label));
    if (detail) button.append(element('span', 'g-detail', detail));
    button.onclick = click;
    return button;
  }

  // Bushel uses the note to distinguish variants. Quantity changes in place.
  let items, sequence, revision;
  const nextId = () => (++sequence).toString(16).padStart(16, '0');
  const bytes = text => new TextEncoder().encode(text).length;
  const amount = /^(?:\d+\s+\d+\/\d+|\d+(?:[.,/]\d+)?|\d*[¼½¾⅓⅔])\s*(?:(?:x|×|g|kg|lbs?|oz|ml|l|gal|pt|qt|fl oz|dozen|bunch(?:es)?|bags?|boxes|box|cartons?|packs?|bottles?|cans?|jars?|pieces?|rolls?)\s+|\s+)/i;
  const detail = item => [item.qty, item.note].filter(Boolean).join(' · ');
  const line = item => (item.qty ? item.qty + ' ' : '') + item.label + (item.note ? ': ' + item.note : '');
  function insert(text) {
    const changes = new Map();
    for (const entry of text.split(/(?<!\d),|,(?!\d)|;/)) {
      if (!entry.trim()) continue;
      const [raw, ...notes] = entry.trim().replace(/\s+/g, ' ').split(':');
      const qty = raw.match(amount)?.[0].trim() || '';
      const name = raw.replace(amount, '').trim();
      const label = name.slice(0, 1).toUpperCase() + name.slice(1);
      const note = notes.join(':').trim();
      if (!label) return 'Give this item a name.';
      if (bytes(text) > 4096 || bytes(label) > 96 || bytes(note) > 96 || bytes(detail({qty, note})) > 128 ||
        /[\p{C}]/u.test(entry.replaceAll('\u200d', ''))) return 'Use a shorter name or detail without control characters.';
      const key = keyOf(name);
      const identity = JSON.stringify([key, note.toLowerCase().normalize()]);
      changes.set(identity, {label, key, identity, qty, note, checked:false, art:illustration(label)});
    }
    if (!changes.size) return 'Enter a grocery name.';
    const next = items.slice();
    for (const item of changes.values()) {
      const i = next.findIndex(x => x.identity === item.identity);
      if (i < 0) next.push({...item, id:nextId()});
      else if (item.qty && item.qty !== next[i].qty) next[i] = {...item, id:nextId()};
      else if (next[i].checked) next[i] = {...next[i], checked:false, id:nextId()};
    }
    if (next.length > 36) return 'This demo holds 36 items. Reload to start over.';
    items = next;
  }

  function packet(title, value) {
    if (!inspect) return;
    inspect.querySelector('b').textContent = title;
    inspect.querySelector('code').textContent = JSON.stringify(value, null, 2);
  }
  const move = item => (item.checked ? 'move.v1.primary.undo.' : 'move.v1.secondary.recent.buy.') + item.id;
  // Both fields identify the shared tab. The temporary participant grant
  // only addresses a private keyboard.
  const target = 'cga_' + 'a'.repeat(32);
  function update(actionId, fields, feedback) {
    packet('Pepper → Worker · Action', {
      type:'event', kind:'action', surface:'tab', viewId:'bushel', actionId, fields,
      senderId:'shopper1', owner:false, chatId:'group1', revision:revision++,
      eventId:'e408c0d2-f389-4898-9957-' + nextId().slice(-12),
      requestId:'787b243f-723b-4e7f-9ed2-' + nextId().slice(-12),
      target, destinationId:target, actorGrant:'cua_' + 'b'.repeat(43),
    });
    draw();
    get('.g-live').textContent = feedback;
  }

  function editQuantity(item) {
    get('#g-title').textContent = 'Edit ' + item.label;
    quantity.value = item.qty || '1';
    const error = edit.querySelector('[role=alert]');
    error.textContent = '';
    edit.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const value = quantity.value.trim().replace(/\s+/g, ' ');
      if (!value) return error.textContent = 'Enter a quantity.';
      const qty = /^[-–]$/.test(value) ? '' : value;
      if (bytes(detail({...item, qty})) > 128 || /\p{C}/u.test(qty)) return error.textContent = 'Use a shorter quantity.';
      const id = item.id;
      item.qty = qty;
      item.id = nextId();
      edit.close();
      update('quantity.' + id, {quantity:value}, 'Details saved');
      focusItem(item);
    };
    backdrop = false;
    edit.showModal();
    quantity.select();
  }
  edit.querySelector('button').onclick = () => edit.close();
  // Lifting the finger that opened the prompt is not a backdrop tap.
  let backdrop;
  edit.onpointerdown = e => { backdrop = e.target === edit; };
  edit.onclick = e => { if (backdrop && e.target === edit) edit.close(); };

  function focusItem(item) {
    const button = get('[data-item="' + item.id + '"]');
    button.focus({preventScroll:true});
    const rect = button.getBoundingClientRect(), clip = board.getBoundingClientRect();
    if (rect.bottom > clip.bottom || rect.top < clip.top) board.scrollTop += rect.top - clip.top - 14;
  }
  function product(item) {
    const cell = element('div', 'g-cell');
    const button = tile(item.label, item.art, detail(item), () => {
      const actionId = move(item);
      items.splice(items.indexOf(item), 1);
      item.checked = !item.checked;
      item.id = nextId();
      items.push(item);
      update(actionId, {}, item.label + (item.checked ? ' checked off' : ' back on the list'));
      focusItem(item);
    });
    button.dataset.item = item.id;
    button.setAttribute('role', 'checkbox');
    button.setAttribute('aria-checked', item.checked);
    const pencil = get('template').content.firstElementChild.cloneNode(true);
    pencil.setAttribute('aria-label', 'Edit ' + item.label);
    pencil.onclick = () => editQuantity(item);
    button.onkeydown = event => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        editQuantity(item);
      }
    };
    let hold;
    button.onpointerdown = e => {
      if (e.button === 0) hold = setTimeout(pencil.onclick, 500);
    };
    button.onpointerleave = button.onpointercancel = button.onpointerup = () => clearTimeout(hold);
    button.oncontextmenu = e => {
      e.preventDefault();
      clearTimeout(hold);
      if (!edit.open) editQuantity(item);
    };
    cell.append(button, pencil);
    return cell;
  }
  const recent = () => items.filter(item => item.checked).reverse();
  function draw() {
    const aisle = item => aisles.findIndex(row => row.includes(item.art)) + 1 || aisles.length;
    const active = items.filter(x => !x.checked).sort((a, b) => aisle(a) - aisle(b));
    get('.g-active').replaceChildren(...active.map(product));
    get('#recent-label').hidden = !recent().length;
    get('.g-recent').replaceChildren(...recent().map(product));
    const sections = get('.g-shelves');
    const open = [...sections.querySelectorAll('details[open] summary')].map(node => node.textContent);
    sections.replaceChildren();
    for (const [label, options] of Object.entries(shelves)) {
      const row = element('details', '');
      row.open = open.includes(label);
      const grid = element('div', 'g-grid');
      for (const name of options) {
        const key = keyOf(name);
        if (items.some(item => item.key === key)) continue;
        grid.append(tile(name, illustration(name), '', () => {
          const error = insert(name);
          if (error) return get('.g-find [role=alert]').textContent = error;
          update('move.v1.primary.shelf.' + key.replaceAll(' ', '-'), {}, name + ' added');
          focusItem(items.at(-1));
        }));
      }
      if (grid.childElementCount) {
        row.append(element('summary', '', label), grid);
        sections.append(row);
      }
    }
  }

  // QuickAdd reuses only the illustrations present in the tab. The worker
  // supplies the final product art after an entry has been submitted.
  function suggestions(text) {
    const prefix = text.match(amount)?.[0] || '';
    const query = normalize(text.slice(prefix.length));
    const art = new Map(Object.values(shelves).flat().map(name => [normalize(name), illustration(name)]));
    const occupied = new Set();
    for (const item of items) {
      art.set(normalize(item.label), item.art);
      occupied.add(normalize(item.label));
    }
    const rows = [];
    function add(label, value, keys, hint) {
      const score = !query || keys.includes(query) ? 0 : keys.some(k => k.startsWith(query)) ? 1 :
        keys.some(k => k.includes(' ' + query)) ? 2 : keys.some(k => k.includes(query)) ? 3 : -1;
      const name = normalize(label.split(':')[0]);
      const words = name.split(' ');
      const mask = art.get(name) || art.get(words.at(-1)) || art.get(words[0]) || art.get(words[0] + 's');
      if (score >= 0) rows.push({label, value, hint, mask:mask || initial(label), score});
    }
    if (text && !prefix) {
      for (const item of recent()) {
        const label = line(item).replace(amount, '');
        add(label, line(item), [normalize(label), normalize(line(item))], item.qty);
      }
    }
    for (const label of catalog) {
      const keys = [normalize(label), ...(synonyms[label] || [])];
      if (!text && keys.some(key => occupied.has(key))) continue;
      if (!text) keys.forEach(key => occupied.add(key));
      add(label, prefix + label, keys, prefix.trim() || details[label]);
    }
    const drawn = row => Number(art.has(normalize(row.label)));
    rows.sort((a, b) => text ? a.score - b.score : drawn(b) - drawn(a));
    const matches = new Map();
    for (const row of rows) {
      const key = normalize(row.value);
      if (!matches.has(key)) matches.set(key, row);
      if (matches.size === (query ? 11 : 6)) break;
    }
    if (query && !matches.has(normalize(text))) {
      const label = text.slice(prefix.length).trim();
      const name = label.split(':')[0];
      matches.set(normalize(text), {label, value:text, hint:prefix.trim(), mask:art.get(normalize(name)) || initial(name)});
    }
    return [...matches.values()];
  }

  const error = form.querySelector('[role=alert]');
  function search(show) {
    const text = field.value.trim();
    ideas.hidden = !show;
    board.hidden = show;
    action.hidden = !text && !form.contains(document.activeElement);
    action.textContent = text ? '+' : 'Done';
    action.setAttribute('aria-label', text ? 'Add item' : 'Done');
    action.classList.toggle('g-add', !!text);
    error.textContent = '';
    if (!show) return;
    ideas.querySelector('.g-caption').hidden = !!text;
    const results = get('.g-results');
    results.classList.toggle('g-chips', !text);
    results.replaceChildren(...suggestions(text).map(({label, hint, mask, value}) => {
      const button = tile(label, mask, text && hint, () => submit(value));
      button.setAttribute('aria-label', 'Add ' + label + (hint ? ', ' + hint : ''));
      return button;
    }));
    ideas.scrollTop = 0;
  }
  function dismiss(keepFocus = false) {
    if (keepFocus) field.focus({preventScroll:true});
    else if (form.contains(document.activeElement)) document.activeElement.blur();
    search(false);
  }
  function submit(value) {
    if (!value) return dismiss();
    const issue = insert(value);
    if (issue) return error.textContent = issue;
    field.value = '';
    field.focus({preventScroll:true});
    search(false);
    update('add', {items:value}, 'List updated');
    board.scrollTop = 0;
  }
  field.oninput = field.onfocus = field.onclick = () => search(true);
  form.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss(true);
    } else if (e.target === field && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (ideas.hidden) search(true);
      const choices = get('.g-results').children;
      (e.key === 'ArrowDown' ? choices[0] : choices[choices.length - 1])?.focus();
    }
  };
  form.onsubmit = e => {
    e.preventDefault();
    submit(field.value.trim());
  };
  // Keep the input focused when pointing at a suggestion, including on Safari.
  form.onmousedown = e => { if (e.target.closest('button')) e.preventDefault(); };
  form.onfocusout = e => { if (!form.contains(e.relatedTarget)) requestAnimationFrame(() => {
    if (!form.contains(document.activeElement)) search(false);
  }); };

  function start() {
    items = [];
    sequence = 0;
    revision = 1;
    insert('Tomatoes, Bread, Milk, Apples, Spinach, Basil');
    for (const item of items.slice(3)) item.checked = true;
    get('.g-shelves').replaceChildren();
    field.value = '';
    search(false);
    draw();
    board.scrollTop = 0;
    const tomato = items[0];
    packet('Worker → Pepper · Button without artwork', {
      type:'button', label:tomato.label, actionId:move(tomato), style:'primary',
      tile:{checked:false, edit:{actionId:'quantity.' + tomato.id, prompt:{
        title:'Edit Tomatoes', label:'Quantity', field:'quantity', value:'1', submit:'Save',
      }}},
    });
  }
  if (reset) {
    reset.onclick = start;
    const controls = document.querySelectorAll('.market-stage [data-ink]');
    function theme(value) {
      root.parentElement.dataset.theme = value;
      for (const b of controls) b.setAttribute('aria-pressed', b.dataset.ink === value);
    }
    for (const b of controls) b.onclick = () => theme(b.dataset.ink);
    const follow = () => theme(document.body.dataset.theme);
    follow();
    new MutationObserver(follow).observe(document.body, {attributeFilter:['data-theme']});
  }
  start();
  root.hidden = false;
})();
