// Local shopping example. No messages, storage, or requests to a worker.
(() => {
  // A single sample list with a representative catalog. Unlike the connected
  // app, the simulation has no other shoppers, network delays or list menu.
  const shelves = {
    "Produce": ["Avocados", "Apples", "Asparagus", "Tomatoes", "Basil", "Bananas", "Lemons", "Pineapple", "Arugula"],
    "Bakery": ["Bagels", "Croissants"],
    "Meat & seafood": ["Chicken", "Fish", "Shrimp"],
    "Dairy & eggs": ["Milk", "Eggs", "Cheese", "Yogurt", "Butter", "Cream"],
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
    "Apples": ["apple", "manzana", "manzanas", "pomme", "pommes", "apfel", "äpfel"],
    "Pineapple": ["pineapples"],
    "Avocados": ["avocado"],
    "Tomatoes": ["tomato"],
    "Bananas": ["banana"],
    "Bell peppers": ["capsicum"],
    "Carrots": ["carrot"],
    "Lemons": ["lemon"],
    "Basil": ["fresh basil"],
    "Eggs": ["egg"],
    "Milk": ["milks", "leche", "lait", "milch", "leite"],
    "Bread": ["loaf"],
    "Extra virgin olive oil": ["evoo"],
    "Oat milk": ["oatmilk", "leche de avena", "lait d’avoine", "hafermilch"],
    "Almond milk": ["almondmilk", "leche de almendras", "lait d’amande", "mandelmilch"],
    "Cilantro": ["coriander leaves"],
    "Zucchini": ["courgette", "courgettes"],
    "Eggplant": ["aubergine"],
    "Green onions": ["scallions", "spring onions"],
    "Potatoes": ["potato"],
    "Chickpeas": ["garbanzo beans", "garbanzos", "chick peas"],
    "Ground beef": ["mince", "beef mince"],
    "Shrimp": ["prawns"],
    "Yogurt": ["yoghurt"],
    "Arugula": ["rocket"],
    "Aluminum foil": ["aluminium foil", "tin foil"],
    "Apple sauce": ["applesauce"],
    "Blueberries": ["blueberry"],
    "Strawberries": ["strawberry"],
    "Cucumbers": ["cucumber"],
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
  const staples = [
    'Milk','Eggs','Bread','Bananas','Avocados','Apples','Tomatoes','Potatoes','Butter','Chicken','Coffee','Cheese',
    'Lemons','Onions','Carrots','Cucumbers','Asparagus','Spinach','Broccoli','Garlic','Bell peppers','Arugula',
    'Flour','Sugar','Rice','Pasta','Salt','Olive oil','Basil','Aluminum foil','Black pepper','Oats','Cereal','Peanut butter',
    'Water','Apple juice','Orange juice','Sparkling water','Tea','Wine','Beer','Powdered milk','Oat milk','Yogurt','Oranges','Cream',
    'Blueberries','Strawberries','Grapes','Limes','Mushrooms','Salad','Lettuce','Pineapple','Apple sauce','Almonds','Artichokes',
    'Toilet paper','Paper towels','Dish soap','Toothpaste','Trash bags','Laundry detergent','Shampoo','Hand soap','Batteries',
    'Bacon','Ground beef','Shrimp','Tuna','Salmon','Chicken breast','Steak','Ham','Turkey','Sausages','Tofu','Black beans',
    'Ice cream','Pizza','Chips','Cookies','Chocolate','Crackers','Popcorn','Frozen peas','Almond milk','Avocado oil',
    'Unsalted butter','Wrapping paper','Adhesive tape','Apple slices','Apple cider vinegar','Apple pie','Apricot jam',
    'Arborio rice','Aioli','Apricots','Almond butter','Agave syrup','All-purpose cleaner','Anchovies',
    'Apple cider','Almond flour','Apple butter','Apple chips','Applesauce pouches',
    'Gala apples','Fuji apples','Green apples','Honeycrisp apples','Granny Smith apples','Red apples','Pink Lady apples',
    'Dried apples','Crab apples','Baking apples','Pineapple juice','Canned pineapple','Pineapple chunks',
    'Milk chocolate','Whole milk','Soy milk','Coconut milk','Lactose-free milk','Skim milk','2% milk','1% milk',
    'Egg whites','Eggplant','Egg substitute','Egg noodles','Egg yolks','Eggnog','Egg salad','Free range eggs','Large eggs','Brown eggs',
    'Button mushrooms','Baby carrots','Bagels','Brown rice','Body wash','Baby potatoes','Blueberry muffins','Basmati rice',
    'Biscuits','Black grapes','Baguette','Buffalo sauce','Black tea',
    'Banana chips','Banana peppers','Bandages','Banana bread','Green bananas','Ripe bananas','Baby bananas','Red bananas','Frozen bananas',
  ];

  const root = document.querySelector('.groceries');
  const get = selector => root.querySelector(selector);
  const board = get('.g-board');
  const restore = get('.g-restore');
  const finishRestore = restore.querySelector('button');
  const form = get('.g-find');
  const field = form.querySelector('input');
  const action = get('.g-add');
  const cancel = get('.g-input [type=button]');
  const backdrop = get('.g-backdrop');
  const selected = get('.g-selected');
  const ideas = get('.g-ideas');
  const edit = get('.g-edit');
  const quantity = edit.querySelector('input');
  const inspect = document.querySelector('#bushel .inspect');
  const reset = document.querySelector('#market-reset');
  const normalize = text => text.trim().toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ');
  const keyOf = label => {
    const name = label.trim().normalize().toLowerCase();
    if (/^(tomato|potato|sweet potato)$/.test(name)) return name + 'es';
    if (/^(cherry|blueberry|strawberry|raspberry|berry)$/.test(name)) return name.slice(0, -1) + 'ies';
    if (/^(apple|lemon|carrot|egg|avocado|mushroom|banana|pear|grape|orange|cucumber|onion|lime|bell pepper|almond)$/.test(name)) return name + 's';
    return name;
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
    const exact = normalize(label);
    if (exact === 'arugula') return 'lettuce';
    if (exact === 'apple sauce') return 'jam';
    if (exact === 'apple juice') return 'drinks';
    if (exact === 'apple slices') return 'apples';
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
  // Exact product drawings supplement the original sheet. Keep the broader
  // artwork family for aisle sorting and for suggesting related products.
  const drawings = new Map();
  [
    'almond|almonds|raw almonds|roasted almonds|whole almonds|salted almonds',
    'apple juice|apple juices|apple juice box|apple juice boxes|apple juice carton',
    'apple sauce|applesauce|apple sauces|applesauces|unsweetened applesauce',
    'artichoke|artichokes|globe artichoke|globe artichokes',
    'arugula|rocket|rocket salad|rucola|baby arugula|arugula leaves',
    'asparagus|asparagus spear|asparagus spears|green asparagus',
    'bacon|bacon strip|bacon strips|smoked bacon|turkey bacon',
    'blueberries|blueberry|fresh blueberries|frozen blueberries',
    'broccoli|broccoli crown|broccoli crowns|broccoli florets|fresh broccoli|frozen broccoli',
    'croissant|croissants|butter croissant|butter croissants|chocolate croissant|chocolate croissants',
    'eggplant|eggplants|aubergine|aubergines',
    'flour|all-purpose flour|all purpose flour|plain flour|bread flour|whole wheat flour|wheat flour|cake flour|self-rising flour',
    'aluminum foil|aluminium foil|tin foil|tinfoil|kitchen foil|foil|foil roll|aluminum foil roll|aluminium foil roll',
    'gift wrap|wrapping paper|gift wrapping paper|gift wrap roll|wrapping paper roll',
    'salt|table salt|kosher salt|sea salt|fine salt|iodized salt',
    'zucchini|zucchinis|courgette|courgettes',
  ].forEach((labels, index) => {
    for (const name of labels.split('|')) drawings.set(name, index);
  });
  function picture(art, label) {
    const extra = drawings.get(normalize(label.split(':')[0]));
    // The position classes divide each axis into ninths. A four-column
    // sheet uses every third position (0, 3, 6 and 9).
    const index = extra == null ? sprite.indexOf(art) : (extra % 4) * 3 + Math.floor(extra / 4) * 30;
    const icon = index < 0 ? element('span', 'g-letter', art)
      : element('span', 'produce column-' + index % 10 + ' row-' + Math.floor(index / 10));
    if (extra != null) icon.classList.add('produce-extra');
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }
  function tile(label, art, detail, click) {
    const button = element('button', 'g-tile');
    button.type = 'button';
    button.append(picture(art, label), element('span', 'g-name', label));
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
      else if (next[i].checked || (item.qty && item.qty !== next[i].qty)) {
        next[i] = {...next[i], checked:false, qty:item.qty || next[i].qty, id:nextId()};
      }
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

  function saveDetails(item, value) {
    const [raw, ...notes] = value.split(':');
    const part = (v, old) => /^[-–]$/.test(v.trim()) ? '' : v.trim() || old;
    const qty = part(raw, item.qty), note = part(notes.join(':'), item.note);
    const identity = JSON.stringify([item.key, note.toLowerCase().normalize()]);
    if (bytes(detail({qty, note})) > 128 || /\p{C}/u.test(value)) return 'Use a shorter quantity or note.';
    if (items.some(other => other !== item && other.identity === identity)) return 'That variant is already on this list.';
    const id = item.id;
    Object.assign(item, {qty, note, identity, id:nextId()});
    update('quantity.' + id, {quantity:value}, 'Details saved');
  }
  function editQuantity(item) {
    restore.hidden = true;
    get('#g-title').textContent = 'Edit ' + item.label;
    quantity.value = (item.qty || '1') + (item.note ? ': ' + item.note : '');
    const error = edit.querySelector('[role=alert]');
    error.textContent = '';
    edit.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const value = quantity.value.trim().replace(/\s+/g, ' ');
      if (!value) return error.textContent = 'Enter a quantity.';
      const issue = saveDetails(item, value);
      if (issue) return error.textContent = issue;
      edit.close();
      focusItem(item);
    };
    outside = false;
    edit.showModal();
    quantity.select();
  }
  edit.querySelector('button').onclick = () => edit.close();
  // Lifting the finger that opened the prompt is not a backdrop tap.
  let outside;
  edit.onpointerdown = e => { outside = e.target === edit; };
  edit.onclick = e => { if (outside && e.target === edit) edit.close(); };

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
      if (!item.checked) offerQuantity(item);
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
    restore.hidden = true;
    const aisle = item => aisles.findIndex(row => row.includes(item.art)) + 1 || aisles.length;
    const active = items.filter(x => !x.checked).sort((a, b) => aisle(a) - aisle(b));
    get('.g-active').replaceChildren(...active.map(product));
    get('#recent-label').hidden = !recent().length;
    get('.g-recent').replaceChildren(...recent().map(product));
    const sections = get('.g-shelves');
    const open = [...sections.querySelectorAll('details[open] summary')].map(node => node.textContent);
    sections.replaceChildren();
    popular.clear();
    for (const [label, options] of Object.entries(shelves)) {
      const row = element('details', '');
      row.open = open.includes(label);
      const grid = element('div', 'g-grid');
      for (const name of options) {
        const key = keyOf(name);
        if (items.some(item => item.key === key)) continue;
        if (grid.childElementCount === 3) break;
        popular.add(name);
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

  // Index the example once. A typed quantity replaces the previous one;
  // different notes remain distinct choices for the same product.
  const names = new Map();
  const catalog = [];
  // Follow the shelf order for related picks, separating fruit and vegetables.
  const fruits = new Set('apples bananas cherries fruit grapes lemons oranges pineapple strawberries watermelon'.split(' '));
  const family = art => fruits.has(art) ? 'fruit' : aisles.find(row => row.includes(art));
  const excluded = new Set(['shopping', 'groceries', 'fruit', 'drink', 'snack', 'vegetable']);
  const popular = new Set();
  const products = Object.values(artwork).flat().sort().map(key => key[0].toUpperCase() + key.slice(1));
  for (const label of [...staples, ...Object.keys(synonyms), ...extra, ...products]) {
    const key = normalize(label);
    if (excluded.has(key) || names.has(key)) continue;
    const keys = [key, ...(synonyms[label] || []).map(normalize)];
    for (const alias of keys) if (!names.has(alias)) names.set(alias, key);
    catalog.push({label, key, keys, art:illustration(label)});
  }
  const lookup = key => names.get(key) || names.get(key + 's') || key;
  const productKey = text => lookup(normalize(text.split(':')[0]));
  function score(key, query) {
    if (key === query) return 0;
    if (key.startsWith(query)) return 2;
    if (query.length < 2) return Infinity;
    if (key.includes(' ' + query) || key.includes('-' + query)) return 4;
    return key.includes(query) ? 6 : Infinity;
  }
  function suggestions(text, last) {
    const prefix = text.match(amount)?.[0] || '';
    const input = text.slice(prefix.length).trim();
    const query = normalize(input);
    const exact = lookup(query);
    const suffix = !prefix && !names.has(query) && !query.includes(':') &&
      query.match(/^(.+?) (\d+(?:[.,/]\d+)?(?: ?(?:kg|g|oz|lbs?|ml|l))?)$/);
    const adjust = suffix && names.get(suffix[1]);
    const active = new Set(items.filter(item => !item.checked).map(item => productKey(item.label)));
    const history = new Set(recent().map(item => productKey(item.label)));
    const rows = [];
    const related = last && family(last.art);
    function add(label, key, keys, art, item) {
      const qty = key === adjust ? suffix[2] : prefix.trim();
      if (!qty && active.has(key)) return;
      let rank = 0;
      if (!query) {
        rank = Number(!popular.has(label));
        if (related && related === family(art)) rank -= 2;
      } else if (key !== exact && key !== adjust) {
        rank = query.length === 1 ? score(keys[0], query)
          : Math.min(...keys.map((k, i) => score(k, query) + Number(i > 0)));
      }
      if (!Number.isFinite(rank)) return;
      const value = qty ? qty + ' ' + label : item ? line(item) : label;
      const hint = [qty || (item ? item.qty : details[label]), item && 'Recent'].filter(Boolean).join(' · ');
      rows.push({label, value, hint, mask:art, rank, amount:qty || item?.qty});
    }
    if (text) {
      for (const item of recent()) {
        const key = productKey(item.label);
        const label = line(item).replace(amount, '');
        add(label, key, [normalize(item.label), normalize(label), key], item.art, item);
      }
    }
    for (const {label, key, keys, art} of catalog) {
      if (!history.has(key)) add(label, key, keys, art);
    }
    const matches = rows.sort((a, b) => a.rank - b.rank).slice(0, query ? 24 : 8);
    if (query && !names.has(query) && (prefix || !active.has(query)) &&
        !matches.some(row => normalize(row.label) === query || normalize(row.value) === normalize(text))) {
      matches.push({label:input, value:text, hint:[prefix.trim(), 'Custom'].filter(Boolean).join(' · '),
        mask:initial(input), custom:true, amount:prefix});
    }
    return matches;
  }

  const error = form.querySelector('[role=alert]');
  const results = get('.g-results');
  function quantityButtons(item, afterEdit) {
    const quantity = item && !item.note && (item.qty || '1').match(/^(?:\d+\s+\d+\/\d+|\d+(?:[.,/]\d+)?|\d*[¼½¾⅓⅔])\s*(kg|g|lbs?|oz|ml|l|gal|pt|qt|fl oz|dozen|x|×)?$/i);
    if (!quantity) return [];
    const unit = quantity[1] || '';
    const sizes = /^(g|ml)$/i.test(unit) ? [100, 200, 250, 500, 750, 1000] : [1, 2, 3, 4, 5, 6];
    return sizes.map(size => {
      const value = unit ? size + ' ' + unit : String(size);
      const button = element('button', '', value);
      button.type = 'button';
      button.setAttribute('aria-label', 'Set ' + item.label + ' to ' + value);
      button.disabled = value === (item.qty || '1');
      button.setAttribute('aria-pressed', button.disabled);
      button.onclick = () => {
        saveDetails(item, value);
        afterEdit();
      };
      return button;
    });
  }
  // Restoring a purchase keeps the board available and the keyboard closed.
  function offerQuantity(item) {
    const buttons = quantityButtons(item, () => {
      offerQuantity(item);
      focusItem(item);
    });
    if (!buttons.length) return;
    const summary = restore.querySelector('strong');
    summary.replaceChildren(element('span', '', item.label), ' ', element('span', '', item.qty || '1'));
    summary.title = item.label + ' · ' + (item.qty || '1');
    restore.querySelector('.g-amounts').replaceChildren(...buttons);
    finishRestore.setAttribute('aria-label', 'Dismiss quantity for ' + item.label);
    finishRestore.onclick = () => {
      restore.hidden = true;
      focusItem(item);
    };
    restore.hidden = false;
  }
  root.addEventListener('keydown', event => {
    if (!restore.hidden && event.key === 'Escape') {
      event.preventDefault();
      finishRestore.click();
    }
  });
  function search(show, last = '') {
    const text = field.value.trim();
    ideas.hidden = backdrop.hidden = !show;
    board.inert = show;
    action.hidden = !text;
    cancel.hidden = !show;
    cancel.textContent = text ? 'Cancel' : 'Done';
    cancel.setAttribute('aria-label', text ? 'Cancel search' : 'Finish adding');
    error.textContent = '';
    if (!show) return;
    restore.hidden = true;
    const key = productKey((text || last).replace(amount, ''));
    const hits = items.filter(item => !item.checked && productKey(item.label) === key);
    const item = hits.length === 1 && hits[0];
    selected.hidden = !last && !item;
    selected.querySelector('[aria-hidden]')?.remove();
    if (item) selected.prepend(picture(item.art, item.label));
    selected.querySelector('.g-status').textContent = item ? 'On the list' : 'Last entry';
    selected.querySelector('strong').textContent = item ? [item.label, detail(item)].filter(Boolean).join(' · ') : text || last;
    const editButton = selected.querySelector('button');
    editButton.hidden = !item;
    if (item) editButton.setAttribute('aria-label', 'Edit ' + item.label);
    ideas.querySelector('.g-amounts').replaceChildren(...quantityButtons(item, () => {
      field.focus({preventScroll:true});
      search(true, item.label);
    }));
    editButton.onclick = () => {
      dismiss();
      focusItem(item);
      editQuantity(item);
    };
    ideas.querySelector('.g-caption').hidden = !!text || !!last;
    results.classList.toggle('g-chips', !text);
    results.replaceChildren(...suggestions(text, last && item).map(({label, hint, mask, value, custom, amount}) => {
      const button = tile(label, mask, text && hint, () => submit(value));
      if (custom) button.classList.add('g-custom');
      if (amount) button.classList.add('g-with-amount');
      button.setAttribute('aria-label', 'Add ' + label + (hint ? ', ' + hint : ''));
      return button;
    }));
    ideas.scrollTop = 0;
  }
  function dismiss() {
    if (form.contains(document.activeElement)) document.activeElement.blur();
    search(false);
  }
  cancel.onclick = () => {
    field.value = '';
    dismiss();
  };
  backdrop.onclick = dismiss;
  function submit(value) {
    if (!value) return dismiss();
    const issue = insert(value);
    if (issue) return error.textContent = issue;
    field.value = '';
    update('add', {items:value}, 'List updated');
    field.focus({preventScroll:true});
    search(true, value);
  }
  field.oninput = field.onfocus = field.onclick = () => search(true);
  form.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss();
    } else if ((e.target === field || results.contains(e.target)) &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      if (ideas.hidden) search(true);
      const down = e.key === 'ArrowDown';
      const next = e.target === field ? (down ? results.firstElementChild : results.lastElementChild)
        : (down ? e.target.nextElementSibling : e.target.previousElementSibling);
      (next || field).focus();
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
        title:'Edit Tomatoes', label:'Quantity or quantity: details', field:'quantity', value:'1', submit:'Save',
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
