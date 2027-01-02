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
    "Soy milk": ["soymilk", "soya milk"],
    "Coffee": ["café", "kaffee", "caffè"],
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
    "Canned coconut milk", "Evaporated coconut milk", "Unsweetened soy milk", "Unsweetened almond milk",
    "Barista oat milk", "Kefir", "AA batteries", "Jasmine rice",
    "Coffee beans", "Ground coffee", "Coconut yogurt", "Rye bread", "White bread", "Multigrain bread",
    "Organic milk", "Chocolate milk", "Mint tea", "Cocoa powder", "Extra large eggs",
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
    'Mini cucumbers','Minced garlic','Mineral water','Mint','Dark chocolate','Milk chocolate','Whole milk','Soy milk','Coconut milk','Lactose-free milk','Skim milk','2% milk','1% milk',
    'Egg whites','Eggplant','Egg substitute','Egg noodles','Egg yolks','Eggnog','Egg salad','Free range eggs','Large eggs','Brown eggs',
    'Button mushrooms','Baby carrots','Bagels','Brown rice','Body wash','Baby potatoes','Blueberry muffins','Basmati rice',
    'Biscuits','Black grapes','Baguette','Buffalo sauce','Black tea',
    'Hot sauce','Hot dogs','Hot chocolate','Hot sauces','Hot dog buns','Hot cereal',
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
  // CSS positions span nine steps. The small sheets use every third step.
  function sheet(name, width, cells) {
    const step = 9 / (width - 1);
    cells.forEach((labels, index) => {
      const column = (index % width) * step;
      const row = Math.floor(index / width) * step;
      const classes = name + ' column-' + column + ' row-' + row;
      for (const label of labels.split('|')) drawings.set(label, classes);
    });
  }
  sheet('produce-extra', 4, [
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
    'salt|table salt|kosher salt|fine salt|iodized salt',
    'zucchini|zucchinis|courgette|courgettes',
  ]);
  const waiting = new WeakMap();
  let ready = false;
  function picture(art, label) {
    const exact = drawings.get(normalize(label.split(':')[0]));
    const index = sprite.indexOf(art);
    const classes = exact || (index >= 0 && 'column-' + (index % 10) + ' row-' + Math.floor(index / 10));
    const icon = classes ? element('span', 'produce ' + classes) : element('span', 'g-letter', art);
    if (!ready) waiting.set(icon, [art, label]);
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
  const amount = /^(?:\d+\s+\d+\/\d+|\d+(?:[.,/]\d+)?|\d*[¼½¾⅓⅔])\s*(?:((?:x|×|g|kg|lbs?|oz|ml|l|gal|pt|qt|fl oz|dozen|bunch(?:es)?|bags?|boxes|box|cartons?|packs?|bottles?|cans?|jars?|pieces?|rolls?)\s+)|\s+)/i;
  const productWithUnit = /^(?:(?:bottle|can)\s+openers?|box\s+of\s+tissues|roll\s+on\s+deodorant)$/i;
  const suffixQuantity = /^(.+?) (\d+(?:[.,/]\d+)?(?: ?(?:kg|g|oz|lbs?|ml|l))?)$/i;
  // A unit can also be the first word in a product name.
  function quantityPrefix(text) {
    const [prefix = '', unit] = text.match(amount) || [];
    if (unit) {
      const number = prefix.slice(0, -unit.length);
      const name = normalize(text.slice(number.length).split(':')[0]);
      if (/\s$/.test(number) && productWithUnit.test(name)) return number;
    }
    return prefix;
  }
  const detail = item => [item.qty, item.note].filter(Boolean).join(' · ');
  const line = item => (item.qty ? item.qty + ' ' : '') + item.label + (item.note ? ': ' + item.note : '');
  function insert(text) {
    const changes = new Map();
    for (const entry of text.split(/(?<!\d),|,(?!\d)|;/)) {
      if (!entry.trim()) continue;
      const [raw, ...notes] = entry.trim().replace(/\s+/g, ' ').split(':');
      const prefix = quantityPrefix(raw);
      const qty = prefix.trim();
      const name = raw.slice(prefix.length).trim();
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
  const move = item => (item.checked ? 'restore.' : 'complete.') + item.id;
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
    update('edit.' + id, {quantity:value}, 'Details saved');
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
          update('choose.' + key.replaceAll(' ', '-'), {}, name + ' added');
          focusItem(items.at(-1));
        }));
      }
      if (grid.childElementCount) {
        row.append(element('summary', '', label), grid);
        sections.append(row);
      }
    }
  }

  // Index the example. A typed quantity replaces the previous one;
  // different notes remain distinct choices for the same product.
  const names = new Map();
  const ambiguous = new Set();
  const catalog = [];
  const productsByKey = new Map();
  // Follow the shelf order for related picks, separating fruit and vegetables.
  const fruits = new Set('apples bananas cherries fruit grapes lemons oranges pineapple strawberries watermelon'.split(' '));
  const family = art => fruits.has(art) ? 'fruit' : aisles.find(row => row.includes(art));
  const excluded = new Set(['shopping', 'groceries', 'drink', 'snack', 'vegetable']);
  const popular = new Set();
  // The client lists regional products after everyday items. A pipe links
  // aliases of one product. A semicolon groups distinct products on one
  // result tile, so an exact match can surface the requested variant.
  const tileNames = new Map();
  function indexCatalog(groups) {
    catalog.length = 0;
    ambiguous.clear();
    names.clear();
    productsByKey.clear();
    tileNames.clear();
    const illustrated = new Map();
    for (const group of groups) {
      for (const product of group.split(';')) {
        const [label, ...aliases] = product.split('|');
        illustrated.set(label, aliases);
        if (group.includes(';')) tileNames.set(normalize(label), group);
      }
    }
    const products = Object.values(artwork).flat().sort().map(key => key[0].toUpperCase() + key.slice(1));
    const aliasesOnly = new Set([...illustrated.values(), ...Object.values(synonyms)].flat().map(normalize));
    for (const label of [...staples, ...Object.keys(synonyms), ...extra, ...illustrated.keys(), ...products]) {
      const key = normalize(label);
      if (excluded.has(key) || names.has(key) || (aliasesOnly.has(key) && !illustrated.has(label))) continue;
      const keys = [...new Set([label, ...(synonyms[label] || []), ...(illustrated.get(label) || [])].map(normalize))];
      names.set(key, key);
      const row = {label, key, keys, art:illustration(label)};
      catalog.push(row);
      productsByKey.set(key, row);
    }
    // Literal names win over aliases. Artwork alone never creates an alias.
    for (const {key, keys} of catalog) {
      for (const alias of keys) {
        if (!names.has(alias)) names.set(alias, key);
        else if (names.get(alias) !== key) ambiguous.add(alias);
      }
    }
    indexFamilies();
  }
  const families = new Map();
  function indexFamilies() {
    families.clear();
    for (const row of catalog) {
      for (let i = row.key.indexOf(' '); i >= 0; i = row.key.indexOf(' ', i + 1)) {
        const tail = row.key.slice(i + 1);
        if (!names.has(tail)) continue;
        if (!families.has(tail)) families.set(tail, []);
        families.get(tail).push(row);
      }
    }
    for (const [name, rows] of families) {
      const strength = row => (families.get(row.key)?.length || 0) * 10 +
        row.keys.filter(key => key.endsWith(' ' + name)).length;
      rows.sort((a, b) => strength(b) - strength(a) || a.label.length - b.label.length);
    }
  }
  indexCatalog([]);
  function lookup(key) {
    if (key.length < 3 || names.has(key)) return names.get(key);
    const singular = /[^aeiou]ies$/.test(key) ? key.slice(0, -3) + 'y'
      : /(ches|shes|xes|sses)$/.test(key) ? key.slice(0, -2)
      : key.length > 3 && /[^siu]s$/.test(key) ? key.slice(0, -1) : key;
    const plural = /[^aeiou]y$/.test(key) ? key.slice(0, -1) + 'ies'
      : /(ch|sh|x|s|z|o)$/.test(key) ? key + 'es' : key + 's';
    return names.get(singular) || names.get(plural);
  }
  const productKey = text => {
    const key = normalize(text.split(':')[0]);
    return lookup(key) || key;
  };
  function score(key, query) {
    if (key === query) return 0;
    if (key.startsWith(query)) return 2;
    if (query.length < 2) return Infinity;
    if (key.includes(' ' + query) || key.includes('-' + query)) return 4;
    return key.includes(query) ? 6 : Infinity;
  }
  // Only recognized qualities may split an exact product. For example,
  // coconut milk stays a product, while whole can describe several milks.
  const qualities = new Set([
    'whole', 'organic', 'free range', 'free-range', 'fair trade', 'fresh', 'ripe', 'seedless',
    'gala', 'fuji', 'granny smith', 'honeycrisp', 'extra firm', 'full fat', 'unsweetened',
    'unsalted', 'unfiltered', 'crisp', 'dark roast', 'extra large', 'medium', 'large', 'small',
  ]);
  const sameNote = (a, b) => a.toLowerCase().normalize() === b.trim().replace(/\s+/g, ' ').toLowerCase().normalize();
  function modifiers(text) {
    const picks = [];
    const prefix = quantityPrefix(text);
    const input = text.slice(prefix.length).trim();
    if (!input.includes(' ') || /[:,;\p{C}]/u.test(input) || input.length > 192 ||
        productWithUnit.test(input) || (!prefix && suffixQuantity.test(input))) return {picks};
    const query = normalize(input);
    const exact = lookup(query);
    const words = input.split(/\s+/);
    if (words.length > 16) return {picks};
    const keys = words.map(normalize);
    const hits = new Map();
    function add(row, note, complete = false) {
      const id = tileNames.get(row.key) || row.key;
      if (hits.has(id) || /\b(and|or|plus|with|for|of|buy|please)\b|[+&/]/iu.test(note) ||
          !/\p{L}/u.test(note) || bytes(note) > 96 ||
          bytes(row.label) > 96 || bytes(prefix.trim() + ' · ' + note) > 128) return;
      hits.set(id, {row, note, complete});
    }
    // Prefer the longest complete name. Keep words on either side as
    // typed, including accents, spelling and punctuation in a brand.
    for (let n = Math.min(6, words.length - 1); n && !hits.size; n--) {
      const aliases = [];
      for (let i = 0; i + n <= words.length; i++) {
        const key = keys.slice(i, i + n).join(' ');
        if (key.length < 2) continue;
        const row = productsByKey.get(names.get(key));
        if (!row) continue;
        if (ambiguous.has(key)) return {picks};
        const note = [...words.slice(0, i), ...words.slice(i + n)].join(' ');
        if (exact && !qualities.has(normalize(note))) continue;
        if (key === row.key) add(row, note, true);
        else aliases.push({row, note});
      }
      for (const {row, note} of aliases) add(row, note, true);
      if (!exact && !hits.size) {
        const key = keys.slice(-n).join(' ');
        if (key.length < 2) continue;
        const note = words.slice(0, -n).join(' ');
        for (const row of catalog) {
          if (row.key.startsWith(key)) add(row, note);
          if (hits.size === 6) break;
        }
      }
    }
    const first = hits.values().next().value;
    if (!first) return {picks};
    const noteKey = normalize(first.note);
    const other = lookup(noteKey);
    const partial = !exact && catalog.some(row => row.key.startsWith(query));
    const uncertain = /^(cups?|tbsp|tsp|tablespoons?|teaspoons?|pounds?|ounces?|cases?|liters?|grams?)\b/.test(noteKey) ||
      /\b(cooker|opener|press|watch|card|pencil|filter|teeth|powder|bar|overnight|less)\b/.test(noteKey);
    const confident = hits.size === 1 && first.complete && !partial && !uncertain &&
      (!other || (other === first.row.key && noteKey !== other) || qualities.has(noteKey));
    for (const row of families.get(first.row.key) || []) {
      if (hits.size >= 6) break;
      if (row.key !== exact && !row.key.startsWith(noteKey + ' ') &&
          !qualities.has(row.key.slice(0, -first.row.key.length).trim())) add(row, first.note);
    }
    let preferred, blocked;
    for (const hit of [...hits.values()].slice(0, 6)) {
      const {row, note} = hit;
      const existing = items.find(item => productKey(item.label) === row.key && sameNote(item.note, note));
      if (existing && !existing.checked && !prefix) {
        if (hit === first && confident) blocked = existing;
        continue;
      }
      const label = existing?.label || row.label;
      const qty = prefix.trim() || existing?.qty;
      const variant = {label, qty, note:existing?.checked ? existing.note : note};
      const value = line(variant);
      if (hit === first && confident) preferred = value;
      picks.push({label, hint:detail(variant), value, preferred:value === preferred, mask:existing?.art || row.art, amount:qty});
    }
    return {picks, preferred, blocked};
  }
  function suggestions(text, last, picks) {
    const prefix = quantityPrefix(text);
    const input = text.slice(prefix.length).trim();
    const query = normalize(input);
    const exact = lookup(query);
    const suffix = !prefix && !exact && !query.includes(':') &&
      query.match(suffixQuantity);
    const adjust = suffix && lookup(suffix[1]);
    const active = new Set(items.filter(item => !item.checked).map(item => productKey(item.label)));
    const history = new Set(recent().map(item => productKey(item.label)));
    const rows = [];
    const related = last && family(last.art);
    function add(label, key, keys, art, item) {
      const qty = key === adjust ? suffix[2] : prefix.trim();
      if (!qty && active.has(key) && !item?.checked) return;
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
      const hint = [qty || (item ? item.qty : details[label]), item?.checked && 'Recent'].filter(Boolean).join(' · ');
      rows.push({label, value, hint, mask:art, rank, group:!item && tileNames.get(key), amount:qty || item?.qty});
    }
    if (text) {
      for (const item of [...items.filter(row => !row.checked), ...recent()]) {
        const key = productKey(item.label);
        const label = [item.label, item.note].filter(Boolean).join(': ');
        const keys = productsByKey.get(key)?.keys || [key];
        add(label, key, [normalize(item.label), normalize(label), ...keys], item.art, item);
      }
    }
    for (const {label, key, keys, art} of catalog) {
      if (!history.has(key) && !active.has(key)) add(label, key, keys, art);
    }
    const matches = [], groups = new Set();
    for (const row of rows.sort((a, b) => a.rank - b.rank)) {
      if (row.group && groups.has(row.group)) continue;
      if (row.group) groups.add(row.group);
      matches.push(row);
      if (matches.length === (query ? 24 : 8)) break;
    }
    if (picks.length) {
      const at = picks[0].preferred || exact ? 0 : matches.length;
      matches.splice(at, 0, ...picks.slice(0, 3));
      matches.push(...picks.slice(3));
      matches.splice(24);
    }
    if (query && !exact && (prefix || !active.has(query)) &&
        !matches.some(row => normalize(row.label) === query || normalize(row.value) === normalize(text))) {
      matches.push({label:input, value:text, hint:[prefix.trim(), 'Custom'].filter(Boolean).join(' · '),
        mask:aliases.get(normalize(input.split(':')[0])) || initial(input), custom:true, amount:prefix});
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
    const {picks, preferred, blocked} = modifiers(text);
    action.setAttribute('aria-label', preferred || blocked ? 'Add as typed, ' + text : 'Add item');
    const entry = preferred || (blocked && line(blocked)) || text || last;
    const [name, ...notes] = entry.slice(quantityPrefix(entry).length).split(':');
    const key = productKey(name);
    const hits = items.filter(item => !item.checked && productKey(item.label) === key &&
      (!notes.length || sameNote(item.note, notes.join(':'))));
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
    results.replaceChildren(...suggestions(text, last && item, picks).map(({label, hint, mask, value, custom, amount}) => {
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
    // Return chooses a confident interpretation. The + button and
    // form submission still add the original text, including compounds.
    if (e.key === 'Enter' && e.target === field) {
      const {preferred, blocked} = modifiers(field.value.trim());
      if (blocked) {
        e.preventDefault();
        get('.g-live').textContent = 'Already on the list';
        return;
      }
      if (!preferred) return;
      e.preventDefault();
      submit(preferred);
    } else if (e.key === 'Escape') {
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
      tile:{checked:false, move:'secondary', edit:{actionId:'edit.' + tomato.id, prompt:{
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

  // Keep the basic list usable even when the extra catalog is unavailable.
  // Upgrade icons in place without disturbing dialog state or list focus.
  let loading;
  function loadCatalog() {
    if (loading) return;
    loading = import('./bushel-catalog.js').then(({sheets, products}) => {
      for (const [name, width, cells] of sheets) sheet(name, width, cells);
      indexCatalog(products);
      ready = true;
      for (const icon of root.querySelectorAll('.produce, .g-letter')) {
        const args = waiting.get(icon);
        if (args) icon.replaceWith(picture(...args));
      }
      if (document.activeElement === field && field.value.trim() && !error.textContent) search(true);
    }, () => { loading = null; });
  }
  root.addEventListener('focusin', loadCatalog);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      loadCatalog();
    }, {rootMargin:'300px'});
    observer.observe(root);
  } else loadCatalog();
})();
