import { initials } from './quickAddInitials';
import type { BotBlock } from './botBlock';

type Options = Extract<BotBlock, { type: 'quickAdd' }>['options'];
type Icon = keyof typeof masks;

// Each group shares a drawing, never an identity or an action. The first
// spelling is the suggested item. A pipe introduces an alias. A semicolon
// introduces a second valid product label in the same suggestion tile.
const groups: [Icon, ...string[]][] = [
  ['avocado', 'Avocados|avocado|aguacate|aguacates|avocat', 'Guacamole'],
  ['apples', 'Apples|apple|manzana|manzanas|pomme|pommes|apfel|mela|mele|maçã|maçãs'],
  ['vegetables', 'Asparagus|asparagus spears|espárragos|asperges|spargel', 'Broccoli|brócoli|brokkoli'],
  [
    'lettuce', 'Arugula|rocket|rucola|roquette|rúcula', 'Lettuce|lechuga|laitue|kopfsalat',
    'Spinach|espinaca|espinacas|épinards|spinat',
  ],
  ['bananas', 'Bananas|banana|plátano|plátanos|banane|bananes|bananen', 'Plantains;Plantain'],
  [
    'bread', 'Bread|pan|pain|brot|pane|pão|loaf', 'Baguette|baguettes', 'Sourdough;Sourdough bread',
    'Sandwich bread',
  ],
  [
    'butter', 'Butter|mantequilla|beurre|burro|manteiga', 'Unsalted butter', 'Salted butter',
    'Margarine|margarina',
  ],
  [
    'milk', 'Milk|milks|leche|lait|milch|leite', 'Oat milk|oatmilk|leche de avena|lait d’avoine|hafermilch',
    'Almond milk|almondmilk|leche de almendras|mandelmilch',
  ],
  [
    'eggs', 'Eggs|egg|huevo|huevos|oeuf|œuf|œufs|oeufs|eier|uova|ovos', 'Egg whites', 'Egg yolks',
    'Free range eggs|free-range eggs', 'Duck eggs',
  ],
  [
    'tomatoes', 'Tomatoes|tomato|tomate|tomates|tomaten|pomodoro|pomodori', 'Cherry tomatoes|cherry tomato',
    'Roma tomatoes', 'Plum tomatoes', 'Grape tomatoes',
  ],
  [
    'cheese', 'Cheese|queso|fromage|käse|formaggio|queijo', 'Cheddar|cheddar cheese', 'Mozzarella',
    'Parmesan|parmigiano reggiano', 'Cream cheese|queso crema',
  ],
  [
    'poultry', 'Chicken|pollo|poulet|hähnchen|frango', 'Chicken breast|chicken breasts',
    'Chicken thighs|chicken thigh;Thighs', 'Chicken wings;Wings', 'Turkey|pavo|dinde',
  ],
  [
    'rice', 'Rice|arroz|riz|reis|riso', 'Brown rice|arroz integral', 'White rice', 'Basmati rice;Basmati',
    'Jasmine rice', 'Sushi rice',
  ],
  [
    'water', 'Water|agua|eau|wasser|acqua', 'Sparkling water|fizzy water|seltzer|soda water|agua con gas',
    'Bottled water', 'Mineral water', 'Still water',
  ],
  [
    'coffee', 'Coffee|café|kaffee|caffè', 'Coffee beans|whole bean coffee', 'Ground coffee', 'Espresso',
    'Instant coffee', 'Decaf coffee;Decaf',
  ],
  [
    'dairy', 'Yogurt|yoghurt|yogur|yaourt|joghurt|iogurte', 'Greek yogurt|greek yoghurt', 'Sour cream',
    'Heavy cream|heavy whipping cream', 'Plain yogurt|plain yoghurt',
  ],
  [
    'drinks', 'Apple juice|jugo de manzana|jus de pomme|apfelsaft',
    'Orange juice|jugo de naranja|zumo de naranja|jus d’orange|orangensaft|oj', 'Juice|jugo|zumo|jus|saft',
  ],
  [
    'jam', 'Apple sauce|applesauce|compote de pommes|apfelmus', 'Jam|mermelada|confiture|marmelade',
    'Strawberry jam', 'Raspberry jam', 'Marmalade',
  ],
  ['carrots', 'Carrots|carrot|zanahoria|zanahorias|carottes|karotten', 'Baby carrots', 'Parsnips;Parsnip'],
  [
    'strawberries', 'Strawberries|strawberry|fresas|fraise|fraises|erdbeeren',
    'Blueberries|blueberry|arándanos|myrtilles|heidelbeeren',
    'Raspberries|raspberry|frambuesas|framboises|himbeeren', 'Blackberries|blackberry',
    'Mixed berries', 'Berries;Berry',
  ],
  [
    'potatoes', 'Potatoes|potato|patatas|papas|pommes de terre|kartoffeln|patate',
    'Sweet potatoes|sweet potato|batatas', 'Baby potatoes', 'Russet potatoes', 'Red potatoes',
  ],
  [
    'onions', 'Onions|cebolla|cebollas|oignon|oignons|zwiebeln;Onion', 'Red onions|red onion',
    'Green onions|green onion|scallions|spring onions;Scallion', 'Shallots;Shallot',
  ],
  ['garlic', 'Garlic|ajo|ail|knoblauch|aglio|alho', 'Minced garlic', 'Garlic paste', 'Peeled garlic'],
  [
    'lemons', 'Lemons|lemon|limón|limones|citrons|zitronen|limoni', 'Limes|citron vert|limetten;Lime',
    'Lemon juice', 'Lime juice',
  ],
  [
    'cucumbers', 'Cucumbers|cucumber|pepino|pepinos|concombre|gurke|gurken',
    'Zucchini|zucchinis|courgette|courgettes|calabacín', 'English cucumber',
  ],
  [
    'peppers', 'Bell peppers|capsicum|pimientos|poivrons;Peppers;Capsicums;Bell pepper;Sweet peppers',
    'Red bell peppers|red bell pepper;Red peppers', 'Green bell peppers|green bell pepper;Green peppers',
    'Yellow peppers|yellow bell pepper',
  ],
  [
    'mushrooms', 'Mushrooms|mushroom|champiñones|champignons|pilze|funghi', 'Button mushrooms',
    'Cremini mushrooms|crimini mushrooms;Cremini', 'Shiitake mushrooms;Shiitake',
    'Portobello mushrooms|portabella mushrooms;Portobello',
  ],
  [
    'oranges', 'Oranges|naranjas|orangen|arance;Orange', 'Clementines|clementine',
    'Mandarins|mandarin oranges', 'Tangerines|tangerine', 'Grapefruit|grapefruits',
  ],
  [
    'grapes', 'Grapes|uvas|raisins frais|weintrauben|uva;Grape', 'Green grapes|white grapes', 'Red grapes',
    'Seedless grapes',
  ],
  ['pineapple', 'Pineapple|pineapples|piña|ananas', 'Pineapple chunks', 'Pineapple juice'],
  ['cherries', 'Cherries|cherry|cerezas|cerises|kirschen', 'Sour cherries', 'Maraschino cherries'],
  [
    'watermelon', 'Watermelon|sandía|pastèque|wassermelone;Watermelons', 'Cantaloupe|rockmelon',
    'Honeydew melon;Honeydew', 'Melon|melons',
  ],
  [
    'fruit', 'Fruit|fruits|fruta|obst', 'Pears|peras|poires|birnen;Pear',
    'Peaches|peach|melocotones|pêches|pfirsiche', 'Mango|mangoes|mangos', 'Kiwi|kiwis|kiwifruit',
    'Apricots|apricot', 'Plums;Plum',
  ],
  ['corn', 'Corn|maize|maíz|mais', 'Sweet corn|sweetcorn', 'Corn on the cob|corncobs', 'Corn kernels', 'Baby corn'],
  [
    'peas', 'Peas|guisantes|petits pois|erbsen;Pea', 'Green peas|garden peas', 'Snap peas;Sugar snap peas',
    'Snow peas|mangetout', 'Split peas',
  ],
  [
    'basil', 'Basil|fresh basil|albahaca|basilic|basilikum|basilico',
    'Cilantro|fresh coriander|coriander leaves|coriandre', 'Parsley|perejil|persil|petersilie',
    'Mint|fresh mint|menta|menthe|minze',
  ],
  [
    'beans', 'Beans|frijoles|haricots|bohnen|fagioli;Bean', 'Black beans', 'Kidney beans',
    'Chickpeas|garbanzo beans|chick peas|garbanzos|pois chiches|kichererbsen',
    'Lentils|lentejas|lentilles|linsen;Lentil',
  ],
  [
    'olive-oil', 'Olive oil|aceite de oliva|huile d’olive|olivenöl', 'Extra virgin olive oil|evoo',
    'Vegetable oil', 'Sunflower oil', 'Canola oil', 'Rapeseed oil|colza oil', 'Sesame oil',
  ],
  [
    'spaghetti', 'Pasta|pâtes|nudeln', 'Spaghetti|espaguetis', 'Penne', 'Macaroni', 'Lasagna|lasagne',
    'Noodles|fideos', 'Ramen|ramen noodles',
  ],
  [
    'cereal', 'Cereal|cereales', 'Oats|avena|flocons d’avoine|haferflocken', 'Oatmeal;Porridge', 'Granola',
    'Muesli|müsli', 'Corn flakes|cornflakes',
  ],
  [
    'meat', 'Beef|carne de res|boeuf|bœuf|rindfleisch', 'Ground beef|mince|beef mince|minced beef',
    'Bacon|tocino', 'Sausages|salchichas|saucisses|würstchen;Sausage', 'Ham|jamón|jambon|schinken',
    'Steak|steaks',
  ],
  [
    'fish', 'Fish|pescado|poisson|fisch|pesce', 'Salmon|saumon|lachs', 'Salmon fillets', 'Smoked salmon',
    'Tuna|atún|thon|thunfisch', 'Cod|cod fillets',
  ],
  [
    'shrimp', 'Shrimp|prawns|camarones|gambas|crevettes|garnelen;Prawn', 'Crab', 'Crab meat', 'Lobster',
    'Scallops', 'Mussels', 'Clams',
  ],
  [
    'tea', 'Tea|té|thé|tee', 'Tea bags|teabags', 'Green tea|té verde|thé vert', 'Black tea', 'Herbal tea',
    'Chamomile tea', 'Matcha|matcha powder',
  ],
  [
    'canned-food', 'Canned tomatoes|tinned tomatoes', 'Diced tomatoes', 'Tomato paste',
    'Canned tuna|tinned tuna', 'Soup|sopa|soupe|suppe', 'Chicken broth|chicken bouillon', 'Chicken stock',
  ],
  [
    'spices', 'Salt|sal|sel|salz|sale', 'Black pepper|pimienta|poivre|pfeffer;Pepper',
    'Cinnamon|ground cinnamon|canela|cannelle|zimt', 'Paprika', 'Cumin|comino', 'Chili powder|chilli powder',
  ],
  [
    'chili', 'Chili peppers|chili pepper|chilli peppers;Chiles;Chili;Chilli;Chillies;Chilies',
    'Jalapeños|jalapeño', 'Serrano peppers', 'Habaneros|habanero peppers;Habanero', 'Poblano peppers',
  ],
  [
    'squeeze', 'Ketchup|catsup|tomato ketchup', 'Mustard|mostaza|moutarde|senf', 'Mayonnaise|mayo|mayonesa',
    'Dijon mustard;Dijon', 'BBQ sauce|barbeque sauce|barbecue sauce',
  ],
  [
    'hot-sauce',
    'Hot sauce|hotsauce|pepper sauce;Hot sauces;Salsa picante;Sauce piquante',
    'Tabasco', 'Cholula', 'Redhot', 'Tapatio',
    'Chili sauce|chilli sauce',
    'Sriracha', 'Buffalo sauce', 'Harissa', 'Chili oil|chilli oil',
  ],
  [
    'condiments', 'Peanut butter|pb|crema de cacahuete|beurre de cacahuète', 'Almond butter',
    'Soy sauce|soya sauce|salsa de soja|sauce soja|sojasauce', 'Pasta sauce', 'Tomato sauce', 'Pesto', 'Salsa',
    'Hummus|houmous', 'Pickles;Gherkin;Gherkins',
  ],
  [
    'bakery', 'Bagels;Bagel', 'Buns;Bread rolls', 'Croissants|croissant', 'Flour|harina|farine|mehl|farina',
    'Sugar|azúcar|sucre|zucker|zucchero', 'Baking powder|bakingpowder',
    'Baking soda|bicarbonate|bicarbonate of soda|sodium bicarbonate',
  ],
  [
    'snacks', 'Almonds|almond|almendras|amandes|mandeln', 'Chips;Potato chips|crisps', 'Popcorn|pop corn',
    'Nuts|nueces mixtas', 'Pretzels', 'Peanuts|cacahuetes', 'Crackers',
  ],
  [
    'chocolate', 'Chocolate|chocolat|schokolade|cioccolato', 'Dark chocolate', 'Milk chocolate',
    'Chocolate chips', 'Cocoa powder|cacao powder',
  ],
  [
    'cookies', 'Cookies|galletas|kekse;Cookie', 'Biscuits', 'Chocolate chip cookies', 'Shortbread',
    'Oatmeal cookies', 'Graham crackers',
  ],
  [
    'cupcakes', 'Cupcakes;Cupcake', 'Cake|pastel|gâteau|kuchen;Cakes', 'Muffins;Muffin', 'Brownies',
    'Donuts|doughnuts',
  ],
  [
    'frozen', 'Frozen pizza', 'Frozen peas', 'Frozen vegetables|frozen veggies', 'Frozen berries',
    'French fries|frozen fries|fries', 'Ice;Ice cubes',
  ],
  [
    'ice-cream', 'Ice cream|icecream|helado|glace|eiscreme', 'Gelato', 'Vanilla ice cream', 'Chocolate ice cream',
    'Sorbet', 'Popsicles|ice pops|ice lollies',
  ],
  [
    'soda', 'Soda|soda pop|pop|soft drinks|fizzy drinks|refresco', 'Cola', 'Coke', 'Diet cola', 'Ginger ale',
    'Tonic water;Tonic', 'Lemonade',
  ],
  [
    'wine', 'Wine|vino|vin|wein', 'Red wine|vino tinto', 'White wine|vino blanco', 'Sparkling wine',
    'Rose wine;Rosé', 'Beer|cerveza|bière|bier|birra',
  ],
  [
    'cleaning',
    'Dish soap|washing-up liquid|dishwashing liquid|washing up liquid|liquide vaisselle|spülmittel',
    'Laundry detergent|washing powder|lessive|waschmittel;Detergent', 'Sponges|scrubbing sponges|sponge',
    'Dishwasher tablets|dishwasher pods|dishwasher tabs',
    'All-purpose cleaner|all purpose cleaner|multipurpose cleaner|multi-purpose cleaner;Cleaner',
  ],
  [
    'toilet-paper',
    'Toilet paper|toilet rolls|tp|toilet roll|papel higiénico|papier toilette|toilettenpapier;Bath tissue',
    'Paper towels|kitchen roll|paper towel', 'Tissues|paper tissues|facial tissues', 'Tissue boxes',
  ],
  [
    'toothbrush', 'Toothbrush|cepillo de dientes|brosse à dents|zahnbürste;Toothbrushes',
    'Toothpaste|pasta de dientes|dentifrice|zahnpasta', 'Dental floss|floss', 'Mouthwash',
  ],
  [
    'toiletries', 'Shampoo|champú|shampoing', 'Soap|jabón|savon|seife', 'Conditioner;Hair conditioner',
    'Deodorant', 'Body wash;Shower gel', 'Hand soap;Hand wash',
  ],
  [
    'market', 'Aluminum foil|aluminium foil|tin foil;Foil', 'Trash bags|garbage bags|bin bags|trash liners|bin liners',
    'Batteries|battery|pilas|batterien', 'Light bulbs|lightbulbs|light bulb', 'Wrapping paper|gift wrap',
  ],
  [
    'groceries', 'Shopping bags|reusable bags|grocery bags', 'Sandwich bags', 'Sandwich wrap',
    'Freezer bags', 'Resealable bags', 'Paper bags', 'Parchment paper|baking paper',
  ],
  [
    'cat-food', 'Cat food|comida para gatos|nourriture pour chat|katzenfutter', 'Cat litter|kitty litter',
    'Cat treats',
  ],
  [
    'dog-food', 'Dog food|comida para perros|nourriture pour chien|hundefutter', 'Dog treats', 'Dog biscuits',
    'Puppy food',
  ],

  // Produce, herbs and specialty ingredients.
  [
    'vegetables', 'Vegetables|verduras|légumes|gemüse;Veggies', 'Artichokes|artichoke|alcachofas|artichauts',
    'Artichoke hearts', 'Cauliflower|coliflor|chou-fleur|blumenkohl', 'Cabbage|col|chou|kohl', 'Red cabbage',
    'Napa cabbage;Chinese cabbage', 'Brussels sprouts|brussel sprouts',
  ],
  [
    'vegetables', 'Eggplant|aubergine|eggplants|aubergines|berenjena|melanzana', 'Celery|apio|céleri|sellerie',
    'Leeks|leek|puerros|poireaux|lauch', 'Radishes|radish|rábanos|radis|radieschen',
    'Beets|beetroot|beet|remolacha|betteraves|rote bete', 'Turnips|turnip', 'Rutabaga|swede',
  ],
  [
    'vegetables', 'Butternut squash|butternut pumpkin;Butternut', 'Squash|calabaza', 'Yellow squash', 'Acorn squash',
    'Spaghetti squash', 'Pumpkin|citrouille|kürbis', 'Okra', 'Fennel|fennel bulb|hinojo|fenouil|fenchel',
    'Bok choy|pak choi', 'Bamboo shoots', 'Water chestnuts',
  ],
  [
    'vegetables', 'Ginger|ginger root|jengibre|gingembre|ingwer', 'Fresh ginger', 'Galangal', 'Horseradish',
    'Jicama', 'Tomatillos', 'Bean sprouts', 'Alfalfa sprouts', 'Daikon', 'Kohlrabi', 'Cassava|yuca',
    'Lotus root', 'Taro', 'Chayote', 'Jackfruit',
  ],
  [
    'lettuce', 'Salad|ensalada|salade|salat', 'Salad mix;Mixed greens', 'Spring mix', 'Greens', 'Baby spinach',
    'Kale|col rizada|chou frisé|grünkohl', 'Chard;Swiss chard', 'Collard greens',
    'Romaine lettuce|cos lettuce;Romaine', 'Iceberg lettuce;Iceberg', 'Butter lettuce', 'Endive', 'Radicchio',
    'Microgreens', 'Watercress', 'Coleslaw|coleslaw mix',
  ],
  [
    'basil', 'Herbs;Fresh herbs', 'Dill|eneldo|aneth;Dill weed', 'Rosemary|romero|romarin|rosmarin',
    'Thyme|tomillo|thym|thymian', 'Oregano|orégano fresco|origan', 'Tarragon|estragón', 'Sage|salvia|sauge',
    'Chives|cebollino|ciboulette|schnittlauch', 'Lemongrass|lemon grass', 'Thai basil', 'Bay leaves|bay leaf',
  ],
  [
    'beans', 'Green beans|french beans|string beans|judías verdes|haricots verts|grüne bohnen',
    'Edamame', 'Soybeans', 'Pinto beans', 'Black-eyed peas', 'Navy beans',
    'Cannellini beans;Cannellini', 'White beans', 'Butter beans;Lima beans', 'Baked beans', 'Refried beans',
    'Mung beans', 'Fava beans|broad beans', 'Red lentils', 'Green lentils',
  ],
  [
    'onions', 'Yellow onions|yellow onion', 'White onions|white onion', 'Sweet onions|sweet onion',
    'Pearl onions', 'Pickled onions',
  ],
  [
    'potatoes', 'Yukon gold potatoes|gold potatoes', 'Fingerling potatoes', 'Baking potatoes', 'Yams',
    'Mashed potatoes', 'Potato salad',
  ],
  [
    'peppers', 'Mini sweet peppers', 'Roasted red peppers', 'Banana peppers', 'Orange bell pepper',
    'Shishito peppers',
  ],
  ['mushrooms', 'Oyster mushrooms', 'Enoki mushrooms', 'Porcini mushrooms', 'Dried mushrooms', 'Chanterelles'],
  [
    'tomatoes', 'Beefsteak tomatoes', 'Heirloom tomatoes', 'Sun dried tomatoes|sun-dried tomatoes',
    'Vine tomatoes|tomatoes on the vine', 'Green tomatoes',
  ],
  [
    'fruit', 'Fruit snacks', 'Fruit bars', 'Black plums', 'Nectarines|nectarine', 'Pomegranate|pomegranates',
    'Pomegranate seeds', 'Coconut|coconuts|coco', 'Dragon fruit|pitaya', 'Figs|fig', 'Dates|medjool dates',
    'Dried fruit', 'Raisins|dried grapes', 'Dried apricots', 'Dried cranberries', 'Cranberries',
    'Passion fruit|passionfruit', 'Papaya', 'Persimmons', 'Lychees|lychee', 'Guava', 'Star fruit|carambola',
    'Blood oranges|blood orange', 'Fruit salad', 'Fruit cups',
  ],
  [
    'apples', 'Granny Smith apples;Granny smith', 'Honeycrisp apples;Honeycrisp', 'Gala apples',
    'Pink Lady apples;Pink lady', 'Fuji apples', 'Green apples', 'Red apples',
  ],
  ['lemons', 'Lemon zest', 'Key limes', 'Citrus fruit;Citrus'],
  ['bananas', 'Banana chips', 'Baby bananas'],

  // Bakery, dairy and breakfast.
  [
    'bread', 'Whole wheat bread|wholemeal bread', 'Rye bread;Rye', 'White bread', 'Multigrain bread',
    'Gluten-free bread|gluten free bread', 'Brioche', 'Ciabatta', 'Flatbread', 'Pita bread;Pita',
    'Naan|naan bread', 'Garlic bread', 'Focaccia', 'Texas toast', 'French bread', 'Cornbread', 'Challah',
    'Potato bread', 'Breadsticks', 'Breadcrumbs|bread crumbs', 'Panko',
  ],
  [
    'bakery', 'English muffins', 'Hamburger buns|burger buns', 'Hot dog buns', 'Dinner rolls;Rolls',
    'Brioche buns', 'Crumpets', 'Wraps', 'Tortillas', 'Corn tortillas', 'Flour tortillas', 'Taco shells',
    'Lavash', 'Pizza dough', 'Pie crust', 'Phyllo dough|filo pastry', 'Puff pastry', 'Pastry|pastries',
    'Cinnamon rolls', 'Scones', 'Pancakes', 'Waffles',
  ],
  [
    'bakery', 'All-purpose flour|all purpose flour|plain flour', 'Bread flour', 'Whole wheat flour',
    'Almond flour', 'Rice flour', 'Self-rising flour|self raising flour', 'Cornmeal',
    'Cornstarch|corn starch|cornflour', 'Yeast', 'Active dry yeast', 'Baking chocolate', 'Brown sugar',
    'Powdered sugar|icing sugar|confectioners sugar', 'Cane sugar', 'Coconut sugar', 'Sugar substitute',
    'Cake mix', 'Pancake mix|pancakes mix', 'Vanilla extract|vanilla essence', 'Almond extract',
    'Food coloring|food colouring', 'Gelatin|gelatine', 'Sprinkles',
  ],
  [
    'milk', 'Whole milk|full cream milk', 'Skim milk|skimmed milk|fat-free milk', '2% milk|reduced fat milk',
    'Low-fat milk|low fat milk', 'Lactose-free milk|lactose free milk', 'Chocolate milk',
    'Soy milk|soymilk|soya milk', 'Coconut milk', 'Cashew milk', 'Rice milk', 'Plant milk|plant-based milk',
    'Condensed milk|sweetened condensed milk', 'Evaporated milk', 'Powdered milk|milk powder', 'Goat milk', 'Buttermilk',
  ],
  [
    'dairy', 'Cream|crema|sahne', 'Half and half|half & half|half-and-half', 'Whipping cream', 'Whipped cream',
    'Coffee creamer;Creamer', 'Crème fraîche', 'Clotted cream', 'Kefir', 'Skyr', 'Vanilla yogurt',
    'Fruit yogurt', 'Coconut yogurt', 'Sour milk', 'Pudding', 'Custard', 'Eggnog',
  ],
  [
    'cheese', 'Shredded cheese', 'Grated cheese', 'Cheese slices|sliced cheese', 'Cheese sticks', 'String cheese',
    'Cottage cheese', 'Goat cheese|chèvre', 'Blue cheese', 'Feta|feta cheese', 'Brie', 'Camembert', 'Ricotta',
    'Mascarpone', 'Gouda', 'Gruyère', 'Swiss cheese', 'Provolone', 'Monterey Jack', 'Pepper Jack', 'Pecorino',
    'Halloumi', 'Paneer', 'Manchego', 'Burrata', 'Queso fresco', 'Vegan cheese',
  ],
  ['butter', 'Ghee|clarified butter', 'Vegan butter|plant butter'],
  [
    'cereal', 'Rolled oats|old fashioned oats', 'Steel cut oats|steel-cut oats', 'Instant oatmeal',
    'Overnight oats', 'Bran flakes', 'Rice cereal', 'Wheat cereal', 'Puffed rice', 'Granola bars|cereal bars',
    'Oat bran', 'Wheat germ',
  ],

  // Meat, seafood, vegetarian proteins and prepared meals.
  [
    'meat', 'Meat|carne|viande|fleisch', 'Pork|cerdo|porc|schweinefleisch', 'Pork chops',
    'Ground pork|minced pork', 'Pork loin', 'Pork belly', 'Pork tenderloin', 'Pulled pork', 'Ribs|spare ribs',
    'Beef ribs', 'Beef stew meat', 'Beef tenderloin', 'Sirloin steak', 'Ribeye steak|rib-eye steak', 'Brisket',
    'Chuck roast', 'Roast beef', 'Burgers|burger patties', 'Hot dogs|frankfurters|hot dog', 'Lamb|cordero|agneau|lamm',
    'Lamb chops', 'Ground lamb', 'Veal', 'Liver',
  ],
  [
    'meat', 'Deli meat|lunch meat;Cold cuts', 'Salami', 'Prosciutto', 'Pepperoni', 'Chorizo', 'Pancetta',
    'Pastrami', 'Bologna', 'Breakfast sausage', 'Italian sausage', 'Smoked sausage', 'Bratwurst', 'Beef jerky',
    'Corned beef',
  ],
  [
    'poultry', 'Poultry|volaille|geflügel', 'Chicken drumsticks;Drumsticks', 'Whole chicken',
    'Rotisserie chicken', 'Ground chicken', 'Chicken tenders', 'Chicken nuggets;Nuggets', 'Chicken sausage',
    'Turkey breast', 'Ground turkey|turkey mince', 'Turkey bacon', 'Duck|duck breast',
  ],
  [
    'fish', 'Seafood|mariscos|fruits de mer|meeresfrüchte', 'Tilapia', 'Trout', 'Halibut', 'Haddock',
    'Sea bass', 'Mackerel', 'Sardines', 'Anchovies|anchovy', 'Fish sticks|fish fingers', 'Fish cakes',
    'Tuna steak', 'Sushi', 'Smoked fish',
  ],
  ['shrimp', 'King prawns', 'Frozen shrimp', 'Squid;Calamari', 'Octopus', 'Oysters'],
  [
    'beans', 'Tofu|bean curd', 'Firm tofu', 'Silken tofu', 'Tempeh', 'Seitan',
    'Veggie burgers|vegetable burgers', 'Plant-based meat|meat substitute', 'Falafel',
  ],
  [
    'frozen', 'Pizza|pizzas', 'Ice packs', 'Frozen fruit', 'Frozen mango', 'Frozen spinach', 'Frozen broccoli',
    'Frozen corn', 'Frozen meals|ready meals', 'Hash browns', 'Potato wedges', 'Tater tots', 'Frozen waffles',
    'Dumplings|potstickers|gyoza', 'Spring rolls', 'Frozen yogurt', 'Frozen fish',
  ],
  [
    'ice-cream', 'Ice cream cones', 'Ice cream sandwiches', 'Ice cream bars', 'Strawberry ice cream',
    'Sherbet',
  ],

  // Pantry staples, flavorings and snacks.
  [
    'rice', 'Arborio rice|risotto rice;Arborio', 'Wild rice', 'Sticky rice|glutinous rice', 'Rice cakes',
    'Rice paper', 'Quinoa', 'Barley', 'Pearl barley', 'Couscous', 'Bulgur|bulgur wheat', 'Millet', 'Farro',
    'Polenta', 'Buckwheat', 'Grains',
  ],
  [
    'spaghetti', 'Linguine', 'Fettuccine', 'Farfalle;Bow tie pasta', 'Fusilli', 'Rigatoni', 'Rotini', 'Orzo',
    'Tortellini', 'Ravioli', 'Gnocchi', 'Angel hair pasta', 'Whole wheat pasta',
    'Gluten-free pasta|gluten free pasta', 'Rice noodles', 'Udon noodles|udon', 'Soba noodles|soba',
    'Egg noodles', 'Vermicelli', 'Instant noodles', 'Mac and cheese|macaroni and cheese',
  ],
  [
    'canned-food', 'Canned beans|tinned beans', 'Canned corn|tinned sweetcorn', 'Canned salmon',
    'Canned peaches', 'Crushed tomatoes', 'Whole peeled tomatoes', 'Tomato puree', 'Tomato soup',
    'Chicken noodle soup', 'Mushroom soup', 'Lentil soup', 'Chowder', 'Stew', 'Broth', 'Stock',
    'Vegetable broth', 'Vegetable stock', 'Beef broth', 'Beef stock', 'Bouillon cubes|stock cubes', 'Coconut cream',
    'Pumpkin puree',
  ],
  [
    'olive-oil', 'Oil|cooking oil', 'Avocado oil', 'Peanut oil|groundnut oil', 'Coconut oil', 'Corn oil',
    'Grapeseed oil', 'Cooking spray', 'Vinegar|vinagre|vinaigre|essig', 'Apple cider vinegar|acv',
    'Balsamic vinegar;Balsamic', 'Rice vinegar', 'White vinegar', 'Red wine vinegar', 'White wine vinegar',
  ],
  [
    'spices', 'Sea salt', 'Kosher salt', 'Table salt', 'Peppercorns', 'White pepper', 'Cayenne pepper|cayenne',
    'Smoked paprika', 'Turmeric|cúrcuma|kurkuma', 'Ground ginger', 'Coriander', 'Ground coriander',
    'Curry powder', 'Curry', 'Curry paste', 'Nutmeg', 'Cloves', 'Allspice', 'Cardamom', 'Star anise', 'Saffron',
    'Vanilla|vanilla bean', 'Anise', 'Fennel seeds', 'Mustard seeds', 'Dried basil', 'Dried oregano',
    'Garlic powder', 'Onion powder', 'Chili flakes;Red pepper flakes|crushed red pepper', 'Taco seasoning',
    'Italian seasoning', 'Seasoning', 'Spices', 'Nutritional yeast',
  ],
  [
    'condiments', 'Sauce', 'Teriyaki sauce', 'Fish sauce', 'Oyster sauce', 'Worcestershire sauce',
    'Hoisin sauce', 'Tamari', 'Tartar sauce', 'Marinara sauce;Marinara', 'Alfredo sauce', 'Passata',
    'Tahini;Sesame paste', 'Miso;Miso paste', 'Salad dressing;Dressing', 'Ranch dressing', 'Caesar dressing',
    'Vinaigrette', 'Tzatziki', 'Olives', 'Black olives', 'Green olives', 'Capers', 'Relish', 'Kimchi',
    'Sauerkraut', 'Chutney', 'Sunflower butter', 'Nut butter', 'Cashew butter', 'Hazelnut spread',
  ],
  ['hot-sauce', 'Sambal oelek|sambal', 'Piripiri|piri piri sauce;Periperi', 'Gochujang'],
  [
    'squeeze', 'Aioli', 'Yellow mustard', 'Honey mustard', 'Brown mustard',
    'Sweet chili sauce|sweet chilli sauce',
  ],
  [
    'jam', 'Jelly', 'Preserves', 'Honey|miel|honig|miele', 'Maple syrup|sirop d’érable',
    'Agave syrup|agave nectar', 'Syrup', 'Molasses', 'Orange marmalade', 'Lemon curd', 'Apple butter',
  ],
  [
    'snacks', 'Tortilla chips', 'Corn chips', 'Pita chips', 'Cheese straws', 'Trail mix', 'Mixed nuts',
    'Walnuts', 'Pecans', 'Hazelnuts', 'Cashews', 'Pistachios|pistachio', 'Macadamia nuts', 'Pine nuts', 'Brazil nuts',
    'Sunflower seeds', 'Pumpkin seeds', 'Sesame seeds', 'Chia seeds', 'Flax seeds|flaxseed|linseed|flax seed',
    'Protein bars', 'Energy bars', 'Rice crackers', 'Seaweed|nori', 'Dried mango', 'Coconut flakes',
  ],
  [
    'chocolate', 'White chocolate', 'Candy|sweets', 'Bonbons', 'Candy bars', 'Gummy bears', 'Chewing gum|gum',
    'Mints', 'Marshmallows', 'Caramel', 'Fudge',
  ],
  [
    'cupcakes', 'Blueberry muffins', 'Pie', 'Apple pie', 'Cheesecake', 'Birthday cake', 'Frosting;Icing',
    'Pound cake', 'Banana bread', 'Chocolate cake',
  ],
  ['cookies', 'Wafers', 'Gingerbread', 'Sugar cookies', 'Sandwich cookies', 'Oreos', 'Fig bars', 'Vanilla wafers'],

  // Beverages.
  [
    'drinks', 'Cranberry juice', 'Grape juice', 'Grapefruit juice', 'Pomegranate juice', 'Tomato juice',
    'Carrot juice', 'Mango juice', 'Fruit punch', 'Apple cider', 'Smoothie;Smoothies', 'Kombucha',
    'Energy drinks|energy drink', 'Sports drinks|sports drink', 'Protein shakes', 'Coconut water',
    'Non-alcoholic beer|alcohol free beer',
  ],
  [
    'tea', 'Iced tea|ice tea', 'Earl Grey', 'Chai|chai tea', 'Jasmine tea', 'Oolong tea;Oolong',
    'Loose leaf tea', 'Peppermint tea', 'Rooibos',
  ],
  [
    'coffee', 'Coffee pods', 'Coffee capsules', 'Coffee filters', 'Cold brew|cold brew coffee', 'Iced coffee',
    'Cappuccino', 'Latte|caffè latte', 'Hot chocolate|hot cocoa',
  ],
  [
    'soda', 'Club soda', 'Ginger beer', 'Lemon-lime soda', 'Orange soda', 'Root beer', 'Diet soda',
    'Sparkling lemonade',
  ],
  [
    'wine', 'Prosecco', 'Champagne', 'Chardonnay', 'Merlot', 'Lager', 'Cider|hard cider', 'Ale',
    'IPA|india pale ale', 'Rum', 'Gin', 'Vodka', 'Whiskey|whisky', 'Tequila',
  ],

  // Household, bath, baby and pet supplies.
  [
    'cleaning', 'Dishwasher detergent', 'Dishwasher salt', 'Dishwasher rinse aid|rinse aid',
    'Dishwasher cleaner', 'Dish brush', 'Dish towels|tea towels', 'Scrub brush', 'Bleach',
    'Disinfectant spray', 'Disinfecting wipes', 'Glass cleaner|window cleaner', 'Floor cleaner',
    'Bathroom cleaner|bath cleaner', 'Toilet cleaner', 'Oven cleaner', 'Kitchen cleaner', 'Stain remover',
    'Fabric softener', 'Dryer sheets', 'Laundry pods', 'Dishwashing gloves', 'Rubber gloves|cleaning gloves',
    'Microfiber cloths|microfibre cloths', 'Mop', 'Broom', 'Dustpan', 'Air freshener',
  ],
  [
    'toilet-paper', 'Paper napkins|napkins', 'Wet wipes', 'Pocket tissues', 'Toilet brush', 'Paper plates',
    'Paper cups',
  ],
  [
    'toiletries', 'Baby wipes', 'Diapers|nappies|pañales|couches|windeln', 'Baby shampoo', 'Baby lotion',
    'Baby powder', 'Diaper cream|nappy cream', 'Cotton swabs|cotton buds', 'Cotton balls', 'Cotton pads',
    'Feminine wipes', 'Tampons', 'Sanitary pads|period pads;Pads', 'Panty liners',
  ],
  [
    'toiletries', 'Bar soap', 'Liquid soap', 'Hand sanitizer|hand sanitiser', 'Hand cream',
    'Body lotion;Lotion', 'Face wash|facial cleanser', 'Moisturizer|moisturiser',
    'Sunscreen|sun cream|sunblock', 'Lip balm', 'Shaving cream;Shaving foam', 'Razors|razor', 'Razor blades',
    'Hair spray|hairspray', 'Hair gel', 'Dry shampoo', 'Makeup remover', 'Nail polish remover',
    'Contact lens solution', 'Bandages|band aids|plasters|bandaids|band-aids', 'First aid kit', 'Vitamins', 'Eye drops',
    'Cough drops|cough sweet',
  ],
  ['toothbrush', 'Electric toothbrush heads', 'Kids toothpaste', 'Denture cleaner', 'Floss picks'],
  [
    'groceries', 'Paper lunch bags', 'Zip bags|food storage bags',
    'Plastic wrap|cling film|cling wrap', 'Wax paper|waxed paper', 'Paper straws', 'Water filters',
    'Ice cube trays', 'Reusable containers|food containers', 'Lunch boxes', 'Plastic cups',
    'Disposable cutlery', 'Charcoal', 'Firewood', 'Floor wipes', 'Compost bags',
  ],
  [
    'market', 'AA batteries', 'AAA batteries', 'LED bulbs', 'Matches', 'Lighter', 'Candles',
    'Birthday candles', 'Adhesive tape|sticky tape|tape', 'Packing tape', 'Envelopes', 'Pens', 'Pencils',
    'Notebooks', 'Printer paper', 'Scissors', 'Glue', 'Gift bags', 'Greeting cards', 'Flowers', 'Plants',
    'Potting soil',
  ],
  ['milk', 'Baby formula|infant formula|formula milk'],
  ['fruit', 'Baby food', 'Fruit purée'],
  ['cat-food', 'Kitten food', 'Wet cat food', 'Dry cat food', 'Litter bags'],
  [
    'dog-food', 'Kibble', 'Dry dog food', 'Wet dog food', 'Dog waste bags|dog poop bags', 'Chew sticks',
    'Pet shampoo',
  ],

  // Other formats, cuts, sizes, dietary choices and household refills.
  ['apples', 'Apple slices', 'Dried apples', 'Apple chips', 'Crab apples', 'Baking apples', 'Applesauce pouches'],
  ['bananas', 'Green bananas', 'Ripe bananas', 'Red bananas'],
  ['garlic', 'Garlic cloves', 'Roasted garlic', 'Garlic bulbs'],
  ['carrots', 'Shredded carrots', 'Rainbow carrots', 'Carrot sticks'],
  ['cucumbers', 'Mini cucumbers', 'Persian cucumbers', 'Pickling cucumbers'],
  ['grapes', 'Black grapes', 'Concord grapes', 'Cotton candy grapes'],
  ['peppers', 'Mini peppers', 'Roasted peppers', 'Orange peppers', 'Fresh peppers', 'Cubanelle peppers'],
  ['oranges', 'Navel oranges', 'Satsumas', 'Tangelos', 'Kumquats', 'Cara Cara oranges'],
  ['mushrooms', 'Chestnut mushrooms', 'Brown mushrooms', 'Mixed mushrooms', 'White mushrooms', 'Dried shiitake'],
  [
    'lettuce', 'Romaine hearts', 'Caesar salad', 'Kale salad', 'Lettuce wraps', 'Mustard greens',
    'Little gem lettuce', 'Frisée',
  ],
  ['potatoes', 'New potatoes', 'Purple potatoes', 'Roast potatoes', 'White potatoes', 'Potato starch'],
  [
    'vegetables', 'Rhubarb', 'Green cabbage', 'White cabbage', 'Chinese broccoli', 'Broccoli florets',
    'Celery hearts', 'Spiralized vegetables', 'Savoy cabbage', 'Celeriac', 'Baby bok choy', 'Fresh turmeric',
    'Green chilies', 'Red radishes', 'Pea shoots', 'Sugar beets', 'Zucchini noodles|zoodles',
  ],
  [
    'chili', 'Chipotle peppers', 'Thai chilies', 'Red chilies', 'Chili crisp', 'Dried chilies',
    'Ancho chilies', 'Chipotle paste',
  ],
  [
    'fruit', 'Gooseberries', 'Red currants', 'Blackcurrants', 'Boysenberries', 'Mulberries', 'Black cherries',
    'Prunes|dried plums', 'Passion fruit pulp', 'Sweetened coconut flakes', 'Guava paste', 'Tamarind',
    'Nashi pears|asian pears', 'Cactus pears|prickly pears', 'Yellow peaches', 'White peaches', 'Pluots',
    'Dried figs', 'Dried dates', 'Dried cherries',
  ],
  [
    'basil', 'Marjoram', 'Italian parsley|flat-leaf parsley;Flat leaf parsley', 'Curly parsley',
    'Basil leaves', 'Mint leaves', 'Chervil', 'Lemon balm', 'Curry leaves', 'Dried thyme', 'Fresh sage',
  ],
  [
    'beans', 'Brown lentils', 'Black lentils', 'French lentils', 'Great northern beans', 'Adzuki beans',
    'Soy curls', 'Canned chickpeas', 'Canned lentils',
  ],
  [
    'rice', 'Long grain rice|long-grain rice', 'Short grain rice|short-grain rice', 'Saffron rice',
    'Yellow rice', 'Risotto', 'Rice pudding', 'Red rice', 'Black rice', 'Rice flour noodles',
    'Rice vermicelli', 'Rice bran', 'Puffed quinoa', 'Spelt', 'Grits', 'Teff', 'Amaranth',
  ],
  [
    'butter', 'Spreadable butter', 'Garlic butter', 'Whipped butter', 'Cultured butter', 'Butter sticks',
    'European butter',
  ],
  [
    'eggs', 'Large eggs', 'Brown eggs', 'Hard boiled eggs|hard-boiled eggs', 'Egg substitute', 'Quail eggs',
    'Liquid eggs', 'Organic eggs', 'White eggs', 'Extra large eggs', 'Egg salad',
  ],
  [
    'milk', '1% milk', 'Pea milk', 'Hemp milk', 'Oat drink', 'Strawberry milk',
    'Unsweetened almond milk', 'Skim milk powder', 'Canned coconut milk', 'Evaporated coconut milk',
    'Soy creamer', 'Unsweetened soy milk', 'Barista oat milk', 'Buffalo milk', 'Organic milk',
  ],
  [
    'dairy', 'Double cream', 'Single cream', 'Oat cream', 'Quark', 'Yogurt drinks|drinking yogurt',
    'Strawberry yogurt', 'Protein yogurt', 'Dairy-free yogurt|non dairy yogurt', 'Low-fat yogurt',
    'Full-fat yogurt', 'Blueberry yogurt', 'Vegan yogurt', 'Coconut cream yogurt', 'Chocolate pudding',
    'Vanilla pudding', 'Half cream',
  ],
  [
    'cheese', 'Cheese curds', 'Smoked cheese', 'Smoked gouda', 'Brie cheese wheel', 'Sharp cheddar',
    'White cheddar', 'Cheese spread', 'Mozzarella sticks', 'Fresh mozzarella', 'Shredded mozzarella',
    'Shredded cheddar', 'Dairy-free cheese', 'Soft cheese', 'Grated Parmesan', 'Fontina', 'Havarti', 'Edam',
    'Gorgonzola', 'Raclette', 'Cotija',
  ],
  [
    'poultry', 'Chicken legs', 'Chicken cutlets', 'Turkey slices', 'Turkey burgers', 'Chicken strips',
    'Boneless chicken thighs', 'Skinless chicken breasts', 'Chicken liver', 'Turkey sausage',
    'Chicken stock cubes', 'Chicken salad', 'Whole turkey', 'Duck legs', 'Duck fat', 'Split chicken breasts',
  ],
  [
    'shrimp', 'Jumbo shrimp', 'Cooked shrimp', 'Raw shrimp', 'Shrimp cocktail', 'Breaded shrimp', 'Snow crab',
    'Lobster tails', 'Crab cakes', 'Peeled shrimp',
  ],
  [
    'fish', 'Pollock', 'White fish', 'Herring', 'Tuna steaks', 'Sole', 'Catfish', 'Sardine fillets',
    'Mahi mahi', 'Swordfish', 'Rainbow trout', 'Flounder', 'Red snapper', 'Smoked mackerel', 'Canned fish',
  ],
  [
    'meat', 'Meatballs', 'Hamburger patties', 'Short ribs', 'Pork shoulder', 'Pork ribs', 'Pork roast',
    'Pork sausage', 'Stew beef', 'Lean ground beef', 'Beef tenderloin steaks', 'Beef bones', 'Back bacon',
    'Canadian bacon', 'Bacon bits', 'Diced ham', 'Smoked ham', 'Sliced ham', 'Corned beef brisket',
    'Lamb shoulder', 'Lamb leg', 'Rack of lamb', 'Beef sausages', 'Venison', 'Jerky',
  ],
  [
    'frozen', 'Frozen strawberries', 'Frozen blueberries', 'Frozen bananas', 'Frozen chicken',
    'Frozen dumplings', 'Frozen yogurt bars', 'Frozen pineapple', 'Frozen salmon', 'Frozen carrots',
    'Frozen meatballs', 'Frozen corn dogs', 'Frozen lasagna', 'Frozen burritos', 'Frozen pancakes',
    'Frozen edamame', 'Pizza rolls', 'Cauliflower rice', 'Frozen smoothie mix', 'Frozen scallops',
  ],
  [
    'bread', 'Pumpernickel', 'Toast', 'Artisan bread', 'Brown bread', 'Seeded bread', 'French loaf',
    'Whole grain bread|wholegrain bread', 'Sliced bread', 'Potato rolls', 'Crispbread', 'Rye crispbread',
    'Bread cubes', 'Croutons', 'Gluten-free rolls',
  ],
  [
    'bakery', 'Cake flour', 'Pastry flour', 'Buckwheat flour', 'Coconut flour', 'Rye flour',
    'Chickpea flour|gram flour', 'Tapioca flour|tapioca starch', 'Custard powder', 'Baking yeast', 'Dry milk',
    'Dark brown sugar', 'Light brown sugar', 'Icing mix', 'Pancake syrup', 'Danish pastries', 'Morning rolls',
    'Raising agent', 'Gluten-free flour', 'Pizza crust', 'Biscuit dough', 'Brioche rolls', 'Cornbread mix',
    'Brownie mix',
  ],
  [
    'cereal', 'Chocolate cereal', 'Bircher muesli', 'Quick oats', 'Wheat flakes', 'Fruit granola',
    'Bran cereal', 'Oat flakes', 'Oat rings', 'Cheerios', 'Protein granola', 'Hot cereal',
  ],
  [
    'spaghetti', 'Tagliatelle', 'Pasta shells', 'Capellini', 'Pappardelle', 'Dried pasta', 'Fresh pasta',
    'Lentil pasta', 'Chickpea pasta', 'Tortelloni', 'Lasagna noodles', 'Glass noodles', 'Instant ramen',
    'Ramen broth',
  ],
  [
    'olive-oil', 'Truffle oil', 'Rice wine vinegar', 'Malt vinegar', 'Balsamic glaze', 'Walnut oil',
    'Toasted sesame oil', 'Chili garlic oil',
  ],
  [
    'jam', 'Grape jelly', 'Apricot jam', 'Fruit preserves', 'Blackberry jam', 'Blueberry jam', 'Fig jam',
    'Ginger preserves', 'Cranberry sauce', 'Mint jelly', 'Orange jam',
  ],
  ['squeeze', 'Chocolate syrup', 'Chocolate sauce', 'Maple butter', 'Ranch dip', 'Spicy mustard', 'Burger sauce'],
  [
    'hot-sauce', 'Wing sauce', 'Chipotle sauce', 'Chili garlic sauce', 'Green hot sauce', 'Habanero sauce',
    'Peri-peri sauce',
  ],
  [
    'condiments', 'Chocolate spread', 'Thousand island dressing', 'Dill pickles', 'Creamy peanut butter',
    'Crunchy peanut butter', 'Hot mustard', 'Lemon dressing', 'French dressing', 'Curry sauce',
    'Hollandaise sauce', 'Tonkatsu sauce', 'Peanut sauce', 'Taco sauce', 'Enchilada sauce', 'Tomato salsa',
    'Salsa verde', 'Black bean dip', 'Sun-dried tomato pesto', 'Basil pesto',
  ],
  [
    'canned-food', 'Chicken soup', 'Cream of mushroom soup', 'Bone broth', 'Canned pineapple', 'Canned fruit',
    'Canned chicken', 'Canned mushrooms', 'Canned pumpkin', 'Canned olives', 'Canned green beans',
    'Canned crab', 'Vegetable soup', 'Bean soup', 'Miso soup', 'Onion soup', 'Coconut soup', 'Beef stew',
    'Tomato juice concentrate',
  ],
  [
    'spices', 'Ground cloves', 'Cinnamon sticks', 'Ground cumin', 'Cumin seeds', 'Sumac',
    'Turmeric powder', 'Dried basil leaves', 'Ground nutmeg', 'Ground black pepper', 'Red curry paste',
    'Green curry paste', 'Cajun seasoning', 'Seasoned salt', 'Garam masala',
    'Chinese five spice|five spice powder', 'Caraway seeds', 'Dill seeds', 'Poppy seeds', 'Dried mint',
    'Rose water',
  ],
  [
    'snacks', 'Nachos', 'Saltines', 'Cheese crackers', 'Veggie chips', 'Corn nuts', 'Corn puffs',
    'Sliced almonds|almond slices', 'Salted peanuts', 'Roasted cashews', 'Roasted almonds', 'Hazelnut pieces',
    'Salted popcorn', 'Dried seaweed', 'Bread chips', 'Cheese puffs', 'Jerky sticks', 'Tortilla strips',
  ],
  [
    'cookies', 'Wafer cookies', 'Chocolate biscuits', 'Peanut butter cookies', 'Butter cookies',
    'Ginger snaps', 'Chocolate wafers', 'Digestive biscuits', 'Animal crackers', 'Almond cookies',
  ],
  [
    'chocolate', 'Chocolate truffles', 'Chocolate bars|chocolate bar', 'Bars', 'Chocolate chunks', 'Chocolate-covered almonds',
    'Chocolate sprinkles', 'Caramel sauce', 'Cocoa nibs|cacao nibs', 'Gummy worms', 'Candy canes',
    'Dark chocolate chips',
  ],
  [
    'cupcakes', 'Lemon cake', 'Fruit tart', 'Pumpkin pie', 'Pecan pie', 'Coffee cake', 'Carrot cake',
    'Cookie dough', 'Cake candles', 'Chocolate muffins', 'Pastry cream',
  ],
  [
    'water', 'Distilled water', 'Spring water', 'Sparkling mineral water', 'Flavored water|flavoured water',
    'Purified water', 'Sparkling spring water',
  ],
  [
    'drinks', 'Ginger shots', 'Fruit juice', 'Protein powder', 'Whey protein', 'Plant protein',
    'Watermelon juice', 'Beet juice', 'Grape soda', 'Pear juice', 'Mixed fruit juice', 'Cranberry cocktail',
    'Mango nectar', 'Electrolyte powder',
  ],
  ['soda', 'Lemon soda', 'Lime soda', 'Sparkling cider', 'Cream soda', 'Orangeade', 'Fruit punch soda'],
  [
    'tea', 'Ginger tea', 'Sweet tea', 'Iced green tea', 'English breakfast tea', 'Lemon tea', 'Mint tea',
    'Decaf tea', 'Black tea bags',
  ],
  ['coffee', 'Espresso beans', 'Espresso powder', 'Ground espresso', 'Decaf coffee beans', 'Filter coffee'],
  [
    'wine', 'Pinot noir', 'Pinot grigio', 'Sauvignon blanc', 'Cabernet sauvignon', 'Malbec', 'Red blend',
    'Pale ale', 'Stout', 'Pilsner', 'Brandy', 'Port wine', 'Gin and tonic', 'Vermouth', 'Cooking wine',
  ],
  ['cherries', 'Cocktail cherries', 'Candied cherries'],
  [
    'cleaning', 'Cleaning wipes', 'Disinfectant', 'Antibacterial soap', 'Toilet bowl cleaner',
    'Dishwasher powder', 'Oven mitts', 'Scrub pads', 'Lint roller', 'Laundry bags', 'Bathroom wipes',
    'Kitchen towels', 'Steel wool', 'Microfiber mop', 'Dish soap refill', 'Duster', 'Dishwasher liquid',
    'Carpet cleaner', 'Trash can', 'Toilet cleaner refill',
  ],
  ['toothbrush', 'Toothbrush heads', 'Denture tablets', 'Toothpicks', 'Interdental brushes', 'Dental wax'],
  [
    'toiletries', 'Pain reliever', 'Body scrub', 'Hand wipes', 'Sanitizer wipes', 'Diaper wipes', 'Hair ties',
    'Baby oil', 'Aftershave', 'Comb', 'Hair brush|hairbrush', 'Tweezers', 'Nail clippers', 'Hand lotion',
    'Blister plasters', 'Lipstick', 'Lip gloss', 'Shower cap', 'Diaper bags',
  ],
  ['dog-food', 'Dog toys', 'Dog chews', 'Dog shampoo', 'Dog leash'],
  ['cat-food', 'Cat toys', 'Catnip', 'Clumping cat litter'],

  // Regional names and common refill, bulk and travel sizes.
  ['vegetables', 'Broccolini', 'Marinated artichokes', 'Sprouts', 'Sugar pumpkin', 'Root vegetables'],
  ['rice', 'Couscous salad', 'Semolina'],
  ['peas', 'Canned peas'],
  ['drinks', 'Peach juice', 'Drinks;Beverages'],
  ['cheese', 'American cheese', 'Mexican cheese blend', 'Nacho cheese'],
  ['chocolate', 'Dark chocolate almonds', 'Cocoa', 'Cacao'],
  ['chili', 'Green chiles', 'Pickled jalapeños'],
  ['fish', 'Seafood mix'],
  ['spaghetti', 'Lasagna sheets', 'Bucatini'],
  ['beans', 'Chili beans', 'Plant-based burgers'],
  ['condiments', 'Gravy', 'Coconut aminos', 'Mirin'],
  ['meat', 'Flank steak', 'Beef roast', 'Kielbasa', 'Filet mignon', 'Chops'],
  [
    'spices', 'Garlic salt', 'Dried parsley', 'Poultry seasoning', 'Ground mustard', "Za'atar|zaatar",
    'Seafood seasoning', 'Old Bay seasoning',
  ],
  [
    'snacks', 'Roasted peanuts', 'Kettle chips', 'Mint gum', 'Popcorn kernels', 'Sesame sticks', 'Snacks',
    'Seeds|seed',
  ],
  ['bread', 'Bao buns', 'Bagel thins', 'Pretzel rolls', 'Sourdough starter'],
  ['fruit', 'Sultanas', 'Currants', 'Baby food pouches'],
  ['lettuce', 'Chicory'],
  ['wine', 'Bitters', 'Bourbon'],
  ['bakery', 'Maple sugar'],
  [
    'groceries', 'Recycling bags', 'Produce bags', 'Trash bags with handles', 'Compostable bags',
    'Vacuum seal bags', 'Reusable snack bags', 'Bags',
  ],
  [
    'market', 'Straws', 'Tea lights', 'Cutlery', 'Duct tape', 'Extension cord', 'Charging cable',
    'Envelopes with stamps', 'Postage stamps', 'Paper clips|paperclips', 'Erasers', 'Birthday cards', 'Gift tags',
    'Rubber bands', 'Permanent markers', 'Highlighters', 'LED candles', 'Shoe polish', 'Shoe laces',
    'Candles for cakes', 'Coffee cups', 'Coffee stirrers', 'Bottle opener', 'Paper bowls', 'Serving trays',
    'Plastic plates', 'Toothpick flags', 'Skewers', 'Ice cube bags', 'Aluminum trays', 'Potholders',
    'Oven cleaner sponges',
  ],
  [
    'cleaning', 'Sponge cloths', 'Drain cleaner', 'Dish cloths', 'Stainless steel cleaner', 'Dust bags',
    'Laundry soap', 'Cleaning cloths', 'Scouring pads', 'Cleaning', 'Dishwasher', 'Laundry', 'Toilet',
    'Baking sheet liners', 'Antibacterial wipes', 'Window wipes', 'Bleach wipes', 'Scrubbing brush',
    'Liquid detergent', 'Wool detergent', 'Color catcher sheets', 'Dryer balls', 'Laundry basket', 'Hangers',
    'Clothes pegs|clothespins', 'Lint roller refill', 'Garbage disposal cleaner', 'Dishwasher cleaner tablets',
    'Dishwasher cleaner liquid', 'Dishwasher descaler', 'Descaling solution', 'Dishwasher salt refill',
    'Dish rack', 'Oxygen bleach', 'Kitchen degreaser', 'Grout cleaner', 'Shower cleaner', 'Limescale remover',
    'Drain opener', 'Bathroom spray', 'Glass cleaner refill', 'Furniture polish', 'Wood cleaner',
    'Car wash soap', 'Trash can liners', 'Air freshener refill', 'Mop heads', 'Floor cleaner refill',
    'Microfiber towels', 'Pet stain remover',
  ],
  [
    'toiletries', 'Bath salts|bath salt', 'Shaving gel', 'Aloe vera', 'Bath foam', 'Face masks|face mask', 'Face cream', 'Loofah',
    'Cotton towels', 'Towels', 'Toiletries', 'Wipes', 'Shampoo refill', 'Hand soap refill', 'Bar shampoo',
    'Hair dye', 'Hair conditioner refill', 'Hair mousse', 'Hair gel for curls', 'Hair clips', 'Hair elastics',
    'Bobby pins', 'Shower curtain', 'Body scrub brush', 'Shower oil', 'Washcloths', 'Facial toner',
    'Micellar water', 'Cleansing oil', 'Face serum', 'Day cream', 'Night cream', 'Foot cream',
    'Sunscreen spray', 'After sun lotion', 'Insect repellent|bug spray', 'Hand sanitizer gel', 'Earplugs',
    'Overnight pads', 'Menstrual cup', 'Nursing pads', 'Swim diapers', 'Pacifiers', 'Baby bottles',
    'Baby cereal', 'Baby soap', 'Baby snacks', 'Baby wash', 'Training pants', 'Thermometer', 'Gauze',
    'Medical tape', 'Disposable gloves', 'Cotton wool', 'Antiseptic', 'Reusable face mask', 'Saline spray',
    'Saline solution', 'Reading glasses', 'Nail polish', 'Nail file', 'Mascara', 'Makeup wipes', 'Socks',
  ],
  [
    'toothbrush', 'Soft toothbrush', 'Kids toothbrush', 'Electric toothbrush', 'Fluoride toothpaste',
    'Sensitive toothpaste', 'Travel toothpaste', 'Floss threaders', 'Water flosser tips', 'Retainer cleaner',
  ],
  [
    'cat-food', 'Catnip toys', 'Cat grass', 'Hairball treats', 'Litter scoop', 'Litter box liners',
    'Unscented cat litter', 'Wood pellet litter', 'Crystal cat litter', 'Cat collar', 'Cat brush', 'Cat milk',
    'Cat food pouches', 'Canned cat food', 'Senior cat food', 'Cat scratching pad', 'Cat bowl',
  ],
  [
    'dog-food', 'Dog collar', 'Dog harness', 'Training treats', 'Dental chews', 'Puppy pads', 'Puppy treats',
    'Dog bed', 'Canned dog food', 'Senior dog food', 'Pet food', 'Pet wipes', 'Pet treats', 'Pet bowls',
    'Dog brush', 'Tennis balls', 'Chew toys', 'Small dog food',
  ],
  ['market', 'Fish food', 'Rabbit food', 'Hamster food', 'Pet bedding', 'Hay', 'Bird food|bird seed|birdseed', 'Bird treats'],

  ['canned-food', 'Can|canned goods;Canned;Cans;Tinned'],
  ['bakery', 'Baking supplies;Baking', 'Bakery'],
  ['dairy', 'Dairy'],
  ['frozen', 'Frozen foods;Frozen'],
  ['cleaning', 'Garbage bags with ties', 'Trash;Garbage'],
  ['cleaning', 'Cleaning supplies', 'Vacuum cleaner bags|vacuum bags', 'Feather duster', 'Cleaning rags', 'Descaler|descaling agent', 'Carpet shampoo'],
  ['cleaning', 'Mold remover', 'Stove cleaner', 'Floor polish', 'Brass polish'],
  ['toiletries', 'Bath oil|bath essence', 'Beard oil', 'Blister bandages|blister plaster', 'After-sun lotion|after sun', 'Hair oil', 'Ointment'],
  ['toiletries', 'Nasal ointment', 'Antiseptic cream|antiseptic creme', 'Compresses', 'Cooling gel', 'Muscle cream', 'Condoms'],
  ['toiletries', 'Perfume', 'Exfoliating scrub|peeling', 'Charcoal tablets', 'Powder', 'Toner', 'Heat packs'],
  ['toiletries', 'Decongestant', 'Hand warmers'],
  ['fruit', 'Açaí berries|acai', 'Goji berries', 'Mirabelle plums|mirabelles', 'Quinces|quince', 'Black currants', 'Star apples'],
  ['vegetables', 'Pea eggplant|turkey berry', 'Carving pumpkin|halloween pumpkin', 'Hokkaido squash|hokkaido pumpkin', 'Boiled potatoes', 'Black salsify', 'Sunchokes'],
  ['vegetables', 'Globe artichokes'],
  ['lettuce', 'Cress', 'Lamb\'s lettuce|mache', 'Purslane', 'Wheatgrass', 'Sorrel'],
  ['mushrooms', 'Truffle', 'Morels'],
  ['spices', 'Grilling seasoning|meat spice', 'Makrut lime leaves|kaffir lime leaves', 'Rum extract', 'Bourbon vanilla|vanilla bourbon', 'Vanilla bean paste', 'Fennel pollen'],
  ['condiments', 'Marinade', 'Dip', 'Tamarind paste', 'Mint sauce'],
  ['dairy', 'Soy yogurt', 'Kefir yogurt'],
  ['coffee', 'Coffee pads', 'Espresso capsules'],
  ['meat', 'Ground meat', 'Hamburger', 'Sliced beef', 'Game meat'],
  ['bread', 'Cornbread stuffing', 'Grilled cheese'],
  ['cereal', 'Spelt flour', 'Ground almonds', 'Hemp seeds'],
  ['bakery', 'Dessert', 'Panettone', 'Cream puffs', 'Vegan cake'],
  ['cookies', 'Christmas cookies', 'Cinnamon stars', 'Shortbread fingers'],
  ['snacks', 'Chestnuts', 'Lollipops|lollis', 'Gelatin dessert|jello', 'Cereal bar'],
  ['chocolate', 'Nougat spread|nougat cream'],
  ['frozen', 'Burritos', 'TV dinner', 'Frozen breakfast sandwiches', 'Frozen pizza dough'],
  ['drinks', 'Punch', 'Green juice'],
  ['wine', 'Spirits'],
  ['groceries', 'Fertilizer', 'Seedlings', 'Pesticides', 'Plant pots|pots', 'Planter box', 'Garden tool'],
  ['groceries', 'Garden trowel|flower trowel', 'Hoe|garden hoe', 'Hedge shears', 'Watering can', 'Gardening gloves', 'Plant dibber|dibble'],
  ['groceries', 'Lawnmower|lawn mower', 'Fir branches|fir green', 'Parasol', 'Garden hose', 'Lawn seed', 'Compost'],
  ['groceries', 'Mulch', 'Snow shovel', 'Snow chains', 'Road salt', 'Reflectors', 'Flashlight'],
  ['groceries', 'Bolts', 'Nails', 'Brush', 'Propane', 'Briquettes', 'Grill'],
  ['groceries', 'Barbecue tongs|grill tongs', 'Barbecue lighter', 'Pastry brush', 'Cookie cutters', 'Bowl', 'Whisk'],
  ['groceries', 'Spatula', 'Juicer', 'Scarf', 'Gloves', 'Cap', 'Wool socks'],
  ['groceries', 'Pen', 'Pencil', 'Pencil sharpener|sharpener', 'Eraser', 'Notepad', 'Paper'],
  ['groceries', 'Sticky notes|post-it’s|post-its', 'Marker', 'Gift', 'Gift ribbon', 'Thank you cards|thank you', 'Balloon'],
  ['groceries', 'Cocktail umbrellas', 'Tinsel', 'Party poppers|table bomb', 'Costume', 'Face paint|children\'s face painting', 'Christmas tree candles'],
  ['groceries', 'Christmas tree ornaments', 'Chinese food', 'Indian food', 'Italian food', 'Mexican food', 'Thai food'],
  ['groceries', 'Cigarettes', 'Spirulina', 'Tape measure'],
];

function key(label: string) {
  return label.normalize('NFKD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// Search for other items in the same aisle after a selection. Individual
// products keep their own drawings even when the suggestions share an aisle.
const aisles: Partial<Record<Icon, string>> = {
  apples: 'fruit', bananas: 'fruit', cherries: 'fruit', grapes: 'fruit', lemons: 'fruit',
  oranges: 'fruit', pineapple: 'fruit', strawberries: 'fruit', watermelon: 'fruit',
  avocado: 'vegetables', basil: 'vegetables', carrots: 'vegetables', chili: 'vegetables',
  corn: 'vegetables', cucumbers: 'vegetables', garlic: 'vegetables', lettuce: 'vegetables',
  mushrooms: 'vegetables', onions: 'vegetables', peas: 'vegetables', peppers: 'vegetables',
  potatoes: 'vegetables', tomatoes: 'vegetables',
  bread: 'bakery', cupcakes: 'bakery', cookies: 'bakery',
  butter: 'dairy', cheese: 'dairy', eggs: 'dairy', milk: 'dairy',
  coffee: 'drinks', soda: 'drinks', tea: 'drinks', water: 'drinks',
  poultry: 'meat', shrimp: 'fish', 'ice-cream': 'frozen',
  beans: 'pantry', 'canned-food': 'pantry', rice: 'pantry', spaghetti: 'pantry',
  'hot-sauce': 'condiments', 'olive-oil': 'condiments', squeeze: 'condiments', spices: 'condiments',
  chocolate: 'snacks', 'cat-food': 'pets', 'dog-food': 'pets',
  'toilet-paper': 'household', market: 'household', groceries: 'household', toothbrush: 'toiletries',
};

// Some aisle drawings depict a specific product. Prefer an illustrated
// initial to a misleading picture, e.g. spaghetti on a box of batteries.
const specific: Partial<Record<Icon, RegExp>> = {
  market: /pasta|spaghetti/,
  fruit: /pear/,
  vegetables: /broccoli/,
  carrots: /carrot/,
  avocado: /avocado/,
  strawberries: /strawberr/,
  snacks: /popcorn/,
  bakery: /croissant|pastr/,
  bread: /bread|loaf|toast|rye|sourdough|ciabatta|baguette|brioche|focaccia|challah|pumpernickel/,
  cleaning: /cleaner|spray|disinfectant|detergent|bleach|remover|degreaser|wash soap|conditioner|softener/,
  toiletries: /cream|shampoo|soap|wash|oil|gel|lotion|sanitizer|cleanser|conditioner|serum|moisturizer|shaving|sunscreen/,
  'toilet-paper': /paper towel|toilet paper/,
  toothbrush: /toothbrush/,
  chocolate: /chocolate|cocoa/,
  cookies: /cookies|biscuits/,
  jam: /jam|preserves|marmalade|jelly|applesauce|honey|curd/,
  cupcakes: /cake|muffin/,
  rice: /rice|quinoa|millet|polenta|barley|couscous|grits|farro/,
  'olive-oil': /oil|vinegar|glaze/,
  water: /water/,
  spaghetti: /noodle|spaghetti|linguine|fettuccine|tagliatelle|bucatini|pappardelle|capellini|angel hair|vermicelli|pasta|ramen/,
  groceries: /bag/,
};

function drawing(icon: Icon, name: string) {
  if (name === 'pasta') return masks.market;
  const rule = specific[icon];
  return rule && !rule.test(name) ? initials[name[0].toUpperCase()] ?? masks[icon] : masks[icon];
}

// Decode the vocabulary only for apps that opt in, once per process.
// Never cache app data, search text or the user's list in the index.
function index() {
  const icons = new Map<string, { category: string; mask: string }>();
  const items = [];
  for (const [icon, ...entries] of groups) {
    for (const entry of entries) {
      // Only pipe aliases share an edit target. Separate product names can
      // still share artwork and one suggestion while typing a prefix.
      const products = entry.split(';');
      const tile = products.length > 1 ? key(products[0].split('|')[0]) : undefined;
      for (const product of products) {
        const names = product.split('|');
        // Search keeps punctuation literal. Match both physical and smart keyboards.
        if (/['’]/.test(product)) {
          for (const term of names.slice()) {
            if (term.includes('’')) names.push(term.replace(/’/g, "'"));
            else if (term.includes("'")) names.push(term.replace(/'/g, '’'));
          }
        }
        const keys = names.map(key);
        const picture = tile ?? keys[0];
        const art = { category: aisles[icon] ?? icon, mask: exact.get(picture) ?? drawing(icon, picture) };
        for (const name of keys) icons.set(name, art);
        items.push({ names, keys, tile });
      }
    }
  }
  return { icons, items };
}

let catalog: ReturnType<typeof index> | undefined;

export function groceryCategory(label: string): string | undefined {
  return (catalog ??= index()).icons.get(key(label))?.category;
}

export function groceryMask(label: string): string | undefined {
  const name = key(label);
  return exact.get(name) ?? (catalog ??= index()).icons.get(name)?.mask;
}

// The app owns its labels, aliases, values and order. Fill gaps without
// turning an app's custom submission into a free-text item.
export function groceryChoices(options: Options) {
  const tileNames = new Map<string, string>();
  const taken = new Set<string>();
  const labels = new Map<string, number>();
  options.forEach(({ label, aliases, value }, i) => {
    const name = key(label);
    taken.add(name);
    if (!labels.has(name)) labels.set(name, i);
    if (value) taken.add(key(value));
    for (const alias of aliases ?? []) taken.add(key(alias));
  });
  const result = options.slice();
  for (const { names, keys, tile } of (catalog ??= index()).items) {
    const name = keys[0];
    if (taken.has(name) && !labels.has(name)) continue;
    const match = keys.find(k => labels.has(k));
    if (match) {
      // Enrich a matching free-text label, including when the app prefers
      // a regional spelling. Opaque values keep only the app's own terms.
      const i = labels.get(match)!;
      const app = options[i];
      if (app.value !== undefined) continue;
      if (tile && !app.detail && match === name) tileNames.set(name, '\u0001' + tile);
      const extra = names.filter((_, j) => !taken.has(keys[j]));
      if (extra.length) result[i] = { ...app, aliases: [...app.aliases ?? [], ...extra] };
    } else {
      if (tile) tileNames.set(name, '\u0001' + tile);
      const aliases = names.slice(1).filter((_, j) => !taken.has(keys[j + 1]));
      result.push(aliases.length ? { label: names[0], aliases } : { label: names[0] });
    }
  }
  return { options: result, tileNames };
}

export function groceryOptions(options: Options): Options {
  return groceryChoices(options).options;
}

// Original Pepper tile masks, in the order of produce.webp, excluding
// the alphabet already bundled in quickAddInitials.ts.
const masks = {
  "apples": "Pz8/Pz8/Pz8/Pz8/Pz8VTT8mQIHNgUA/IECA1IA/HUCA1oA/HIDYgD8aQNmAQD8ZQIDZgD8HQBBAgNpAPwVAg0ANgNqAPwVAxUALgNtAPwRAgMZACUDbgD8FQMhAB0DcQD8FgMlABoDbgD8GQMmABUDcPwiAyUAEgNtAPwlAyUACQNtAPwtAyIABQIDagD8NQMhAAIDagD8PgMeAAIDZgD8RgMeA2UA/E4DfgEA/FEDegEA/FkDbgEA/GYDYgEA/G0DVgUA/HoDHiEI/IkDGgD8uQMaAPx1EDIDGDUGGQj5Bg8OCQQdAxkAJQYDLgEE5QIHMgUAGxkAHQIHPgEE1QIDSgEAEgMVABUCA1YBAMUDXgEACQMWAA0CA2YBALUCA2oBAAECAxIABQIDcgEArQN2AQACAxIAAQOBAKYDggMaA4oAngP/OgCWA/9BAI0D/0kAhQNKA/4AhgM+ARID9QB9AzoBABUD+H4DNQAiA/UAdQMyAQAmA/YAcQIDMQAqA/kAbQMuAQApA/4AbgMtACkCA/4BAGUDLgApAgP/BQBmAyoAKQP/DgBhAgMpACYD/xIBAF0DKgEAIgP/FgEAXgMpACED/x0AXgMmAQAdAgP/HQBeAyYAIgP/IgBeAyYAHQID/yIAXykAHgP/JgBfKQAf/yoAXykAGQP/KgBfKQAaA/8qAF8pABUD/y4AXykAFQP/LQBeAyUAFQP/LQBeAyUAFgP/LQBeAyYAFgP/KgEAXgMmABYD/yoBAF4DKQANA/8tAGEDKgEACgP/LQBhAgMqAQYD/y4BAGYD/2oAaQP/aQBpA/9pAG4D/2IAcgP/YQBxA/9hAHYD/1oAegP/WQB5A/9ZAH//VgCCA/9RAIED/04AigP/SQCJAgP/QgCRA/9BAJf/PgCZA/85AJ4D/zIAoQP/MKoD/ykAqQP/JgCyA/8hALECA/8aALkD/xUAwQP/DgDJA/8GAQDOA/4BANYD+QDeA/IA5gPqAOkCA+IA8QID2gD5AgPSAQD8AgNeC10A/A0CA0oFAAkCB0oBAPwVBgM6AQAhAgM6AQD8KQYHGgUEMQYHGgUE/D0gSSD8/Pz8/Pz8/Pz8/Pz8x",
  "avocado": "Pz8/Pz8/Pz8/Pz8/Pz8MRz8rQYHHgUA/JkCAz4BAPyFAgNKAQD8eQIDWgEA/G0CA2YA/GUDcgD8XQN6APxVAzYTNgD8Uy4BBBEGAy0A/EoDJgEAKQIDJgD8RQMlADUCAyUA/EIDIgA9AgMiAPw+AyIARQMk/DkDIgBOAyEA/DYDHgEATQMiAPwxAyEAVgMeAQD8LgMeAFkDIQD8KgMhAFkDIQD8JQMiAGIDHgD8JgMhAGIDHgD8IQMiAGYDHgEA/BkDJGkDIQD8GgMhAGkDIQD8FQMiAG0DIgD8EQIDIQBtAgMeAPwSAyIAdgMeAPwOAyUAdgMhAPwGAyUAegMhAPwCAyUAfgMhAP4DJgCBAyIA9QIDJgCFAyIA9gMmAQCFAyUA7gMpAIkDJQDqAykAkgMiAOYDKQCWAyIA4gMqAJkDJQDaAyoAnQMlANUDKgEAnQMmANIDKgEApgMlAMoDKgCuAyYAxQMqAEUGCQhJAyYAwQMqAD0CBx4BAEEDKQC+AyYBADUCAzIAQgMlALoDKQA1AgM6AD4DJgC2AykANgNGADkDKQCtAyoANgNNADUDKQCuAykAMgNVADECAyYAqgMpAC0CA1oBADIDKQChAyoAMgNiADEDKQCdAyoAMgNoMQMqAJ4DKQAtA20ALQMqAJkDKgAtAgNuAC0DLQCWAykALgNyADMuAJEDKgAtAgN1AC4DKgCSAykALQN5AC4DLJMqAC0CA3kALgMtAIoDKQAuA30ALgMtAIUCAyYAMgN9AC4DLQCFAykALQOBAC4DLgCGAykALQOBAC4DLgCBAywyA4EALgMuAIEDKgAyA34BAC4DLgCCAykALQIDfgAzMgCCAykALQIDfQAtAzIAgy0ALQOBAC0DMgB9Ay0ALQIDegAyAzIAfQMtAC0CA3kAMgMyAH0DLQAyA3YAMQM2AH0DLQAyA3UAMQM2AH4DLQAxA3EANgM1AH4DLQA2A2w1AzkAfgMuADUDaQA2AzkAfgMuADoDYQA1AzyBAzA5AgNWAQA6AzoAgQMxADkCA00APQM9AIEDMgA9AgNCAQBCAzoBAIc1AEECAzIBAEUDPgCKAzIASQIHFgkATgM9AIoDNQBRGFYDPgEAiQM2AMIDQgCNAzkAuQNFAJIDOQCxAgNCAJUDPQCqA0kAmgM9AKIDSgCdA0EAlQIDTQCiA0EAjQNSAKUDRgEAfQIDUgEAqgNKAQBtAgNWAQCtA1IBAF0GA1kAtQNWAQRFBgNiAL0DXgUIIQYHagDFA3oHhgDNA/8BANUD+QDdA/EA5QID4gEA8QID1gD9AgPKAQD8CQIDugEA/BkCB6YBAPwtAgeKBQD8QQYHcgUE/FkGB1IJAPx5CjkI/KUY/Pz8/Pz8/Pz8/Pz8/PwE=",
  "bakery": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8TQ4ZDPyRBgc2CQT8dQIHWgEA/GECA3YBAPxNAgOGAQD8QQIDkgD8OQOdAPwxA6IA/DIDogD8LQIDogD8MgOhAPwyA54A/DUDnQARAgMCAQD8DQOaABYDDgEE5QIBABIDlgARAxoBANkCAwkADQOVABIDIgEAzQMRAA0DkgARAy4AwQIDFgASA40AEgMyALkDIQAOA4oAEQM6AQCuAyYADQOKABEDPgEAoQIDKgEADgOFABIDQgEAmQM2AA4DggARA0oAlQIDNgANA4IAEgNOAI0CAz0ACQIDfQANA1UAigNBAA4DegASA1YAhQNGAA0DegANAgNZAH0CA0kACQN5AA0DXgB+A00ADgNyAQAOA14AfgNOAA4DcgANA2IAeQNVAAkDcQANA2IAeQNVAA4DbQAOA1oBAH0CA1IADgNqAA0DWgEAhQIDUA0DagAOA1UAlgNNAAkCA2UACQIDTgEAngNKAA4DYgANA04AqgNGAQAJA2IADgNKABkGAQCGA0UACQNhAA9KABoDCgEAYQIFAA0CA0IACQNhAAkDRgAVAgMSAF0CAwkADQNCAQAKA1oADgNCABUDHQBaAxEADQNBAAoDWQAJAgM+ABYDJQBRAxkADgM+AAkDWQAJAz4BABIDKgBNAyEADgM6AAkCA1QOAz0AEgMxAEoDJQAJAgM5AAoDUgAOAzoAEgM2AEUDKgEACQM5AAkDUgAJAzoAEgM6AEYDLgEACgM2AAkDUQAJAzYBAA4DQQBDNgAOAzUACgNKAA4DNQANA0UAPQM5AAkCAzEACQNKAA4DMgANA0oAPgM6AQAKAzIACQNJAAkDMgEACQIDSgA+Az4ADgMuAA4DQgEACQMxAA4DTgEANQNFAAkDLgANAgM9AA0DLgANA1UANQNGAA4DKQARBgsKGQQVAykACQIDVQA1A0oACQIDFgUAfQIHEgEADgNZADUDSgEACQYJBJEKBQQNA10ANQNOAOUDXQA1A0oBAOoDVgEANQNGAQDxAgNOADkDQQD8AQIDRgA+AzYA/BIDQQA+AzIA/BkCAzhBAy4A/CECAzEARQMlAPwuAyoATQMaAQD8NQMiAFUCAw4BAPw9AgMSAQBlBPxREPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Py0=",
  "bananas": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PUCBwYBBPy1AgMaBQD8qgMqBQD8ngM6AQD8kgNCAQD8j00A/IUDTgD8hQNRAPyBA1EA/IEDUQD8hgNNAPyFA0oA/I4DRQD8jgNFAPyOA0T8kgNE/JIDRQD8jgNFAPyJA0oA/IoDTPyKA00A/IEDFgEDNQD8fgMWAQMSBxoA/HkDGQcRAgMdAPxxAxoAAQMRByEA/G4DGQACAxEAAgMeAPxpAxoABgMRAAEDIQD8YQMaAAoDEQABAyIBAPxZAgMZAAoDEQAGAyIA/FUCAxoADxUABQMlAPxSAxoBAA8VAAUDJgD8TQMdAA0DFQAKAyUA/EYDHgARAxIADgMlAPxBAx4AFgMSAA0DJgD8PgMhABECAxEADQMpAPwxAgMeAQAVAxUAEgMmAPwtAgMhABoDEgAWAyYA/CkDJQAZAxYAFgMpAPwhAgMhAB4DFQAVAykA/B4DJQAjFgEAFQMqAPwVAgMlACEDFgAZAyoA/A0CAyYBACECAxUAGQMqAQD9BgMqACoDFgAdAy0A9QIHLQApAxkAHQMtAO0CAzIBAC4DGQAdAy0ATRB5Bgc2ADEDGgAhAy0ARQIHDgUMUQYLOgEANgMZACEDLQBBAy4JGA0WC0YBADUDGgAmAy0APQPOAQA5AxwqAy0AOQPGAQBBAgMZACoDLQA6A74BAEoDGgApAzEANQIDsgEETgMdACkDMQA1A6oFAFUDHgAuAy4BADUDJQ4LTgkIXQMeADIDLgA5AyQVDjEQbQMhAC0DMgA5AyIA3yEAMQMxADkCAx0A1QMhADYDMQA9Ax4A0QMiADUCAzBGAx4AygMiADkDMgBFAyEAvQIDIgA+AzEASgMhALUCAyIBADkDNQBOAyIBAKUCAyYAQgMyAFECAyIBAJ4HJgBBAzUAVQIDJgEAiQIDLQBGAzUAWQIDKgEAeQIDMQBFAzYAYQIDLgEEYQIHNQBKAzUAagM6AQg1Cgc+AQBJAzYAcgNCDRoTSgBNAgM1AHUDwgEAUgM2AQB5AgOyAQBVAzkAigOiAQBZAzoAlgOSAQBdAgM2AQCZBgN+AQBmAzkApQYDbgEAaQM6ALIDWgkAcgM9AK0DTgkEegM+AK0DPgkEigNAsgMiAQihAgNBALMiAQCpA0UAsQMiAKoDRQC1AyIAoQIDRQC5AyIAmQIDSgDDIgEAjQIDTQDGAyIBAIECA1EAyQMqAQBtAgNZANEDLgUAVQIHXQDaAzYFADkGB2IBAOIDRit2AO0D3gEA9gPWAQD9AgPGAQD8DgO6AQD8HgOqAQD8KQIDmgEA/DkCB4IBBPxNAgdmBQT8ZQYHRgUI/IEKKQz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pxs=",
  "basil": "Pz8/Pz8/Pz8/Pz8/Pz8kQj8wQYHBgEA/K0GAx4A/KEGAy0A/JEGAzoA/IUCB0kA/HkCA1UA/HECB1oA/GkCA2kA/F0CA3IA/FUCA3z8UQOFAPxFAgOKAPxBA5IA/D4DmQD8NgOdAPwyA6IA/CkCA6YA/CoDqgEA/CEDsQD8HQNqB0EA/BkCA2IBAAEDQgD8GgNiAQAGA0IA/BUDYgAJA0YA/BECA14ACQIDSPwRA10ADgNM/BIDWgANA1EA/AkDWgANAgNRAPwKA1YAEgNVAPwLWQANA1kA/AUDVgANA1z8CQNSAQAOA1oA/AoDUQANA14A/AoDLQcWAA0DYgD8CgMtBgMRAA4DYgD8CgMtAAIDDgANA2UA/AoDLQABAw0ADgNiAQD8CgMtAAcKAA0DZgD8DQMtAAYDBQAOA2UA/A0DLgAFAwUACQNmAQD8EgMqAAUCBA4DZgD8FgMqAAoBAAkDaQD8FQIDKQAaA2YA2RwhAykAGgMOCQYDPQDJBgceBQQWAyYAFQMGAQQNAz4AwQIHPgEAEgMiABUIEQIDPgEAuQIHTgEACQIDHgEAKQIDRQC5A2IBAAUDIQAhAgNKALUCA20ABQMdABkCA04AtgN5AAYDFgEAEQIDUQCxAgOBAAEDFgASA1UAsQONAAIDEgAOA1IBALEDlQcSAAkDTgEAtQIDlQcSAAoDSgEAtQOiAxIABQNCBQC5A70AAQIDLgkEwQNKBS4HNgECAx4JCNNGAQA9AgcuAxoBBN0CAz4BLCUCAz4BAOoDRgMmCQAhAzYAEQ4VBKkDfgEAJQMuAAUGCyoFAJkDegEACQIdAgMqC0oFAI4DdgEAAQYDtgUAgQN5BgfGAQB9AgP/VgEAeQID4hddAHkCA90AEQYDVgB9A6IBBgMpBBkCA04AfQIDlgEAAQMSAxoBABkCGzYAfQIDjgAKAw4BAgMeAQAtCgcpAIIDhgAJAxEAAgMmAQA5AgMiAQCBAgN5AA4DDgAGAy4AIRoDIgCJAgNtAA0DEQAGAzEAHQNBAI0CA14BAAkCAxUABgMyACEDPgCRBgNOBA0CAxYACgM1AAUEEQM9AJkCBzoFAA4DHgAKAzYABQIEEQM6AKUGCw4JCBECAyIACgM2AQABAwYBAA0DOQCxFCEDKgAKAzkAAQMOAQAJAzYA6QMuAAoDOQABAxIBAAkDMgEA4gMyAAoDOgABAxkACQMxAN0DNgAJAzoAAgMdAAoDLgDZAzoACQM9AgMhAAUCAyoA2gM6AA4DOgMqAAUDLQDRAz4ADQNtAAYDKQDSAz4AE3EAAQMqAM0DQQARA24BAAIDJgDOA0EAFgNuAQIDJgEAxQNEGQNyAQMpAMYDQgAeA3IDKQDGA0EAIgOdAMdCACUCA5kAwQNBACkCA5UAwQM+ADEDlQDCAzoAOQIDjQDCAzkAPQIDiQDCAzUASgOFAMIDMQBRAgN9AMIDLQBdAgN1AMIDJgEAaQIDbQDCAyIBAHUCA2UAwgMeAQCBAgdZAMIDFgEAlQIHSgDFAw4FAKUGBzoAxQMKAQC9AgctAMkE2QoPCgD8yQz8/Pz8/Pz8/Pz8/Pz8T",
  "beans": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/F0GIQT8nQYHKgUA/IkCB0YBAPx5AgdWAPxtAgNmAQD8YQIDbgD8XQN6APxRAgOBAPxJAgOGAPxBBzoDUQD8PgMuBQ4DSgD8NQIDKgEAGgNGAPwxAy0AIQNJAPwpAyoBACUDSgD8JgMqAC0DSgD8HQIDKQAyA0oA/B4DKQAxA04A/BoDKQAtAgNSAPwVAykALQIDVgD8EQMpAC4DXgD8DQIDJgApAgNiAPwJAgMmACkDagD8BQIDJgAlAgNtAPwGAykAIQIDbgEA/AEDKQAhAgNyAPwBAyoBAB0CA3UA/QIDKQAeA3oA/AIDKgAdA30A/QMqAQAZA4D9AgMqABkCA34A/gMtABUCA34BAPkCAy0AFgOCAP4DMQARA4IBAPkDNgEACgOCAQBZDgkIegM6AQYDhQBRBgceBQBtA9EATQIDOgEEYQPOAEkGA0YBAF/OAEkDVgEAVQPKAQBFAgNdAFIDyQBGA2kATgPCAQBGA3EARQPCAQBBAgN2AQBCA74BAEYDfQBCA70ARgOCAQA+A7kARQOJADkDugBFA44AOQO2AEUCA5EANQOyAEoDlQA1A64BAEYDKgthADUDrQBFAykOA10ANQOpAEUCAyIBAA0DXQA1A6YASgMiAQARAgNZADUDpEoDIgEAFQIDWgA1A6EARgMlABkCA1kANQIDmgBBAgMlAB0DXQA6A5YBAD0CAyUAIgNdADoDlQA9AgMmACEDYQA5A5IAPQIDJgAmA2EAOQIDigEAOQMqACUDZQA+A4YBADUCAyoAJQNmAQA9A4UANQIDKgAlAgNmAEYDfgAxAgMqAQAqA2oARQN6ADECAyoBACkDbQBJA3EAMQMuAC4DbgEATQNqADIDLgEAKQNyAFUDYQAyAy0ALgN1AFkCA1EAMQIDLgApAgN2AGECA0YBADYDMgAlA30AaQIHMgEAOgM5ABkCA34AdQILGgUAPQM+AQAJBgOFAIUYRQIDRg+KAO4D4gEA6QPlAO4D4gEA6QPlAO4D4gDyA94BAPID3QDxA90A9QPZAPkD1QD9A9EA/AEDzQD8BQPJAPwJA8UA/BIDvQD8FQO2AQD8GQIDrQD8JgOmAQD8KQIDngEA/DEDlgEA/D4DjgD8SgN+BPxWA3IFAPxdAgNeBQT8aQIHTgUA/IECBzIFBPyVCiEI/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8W",
  "bread": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/MkU/K0GNQj8eQYHVgEE/FUGB3YFAPw5BgeWAQD8IQYHqgEA/BECB74A/AUCA2YBABEGBz0A8QIDegAdAgM6AQDhAgMyC0YBACIDOQDVAgMuAQQJBgc6AQAhAzYBAM4DLgEAIQc9ACEDNgEAvQIDMgA2AzkAIQM2AQC2Az4BADECAzYAIQM2AK0CA0oANQM2ACIDNgCmA1YBADEDNgAdAzkAmQIDYgAyAzUAHgM2AJUDbgEALgM1ABkDOQCJAgN5AC4DNgAaAzYAhgOGAC4DNgAVAzYBAH4DIgESB0oAKQIDNQARAzkAegMhAB0CA0YAKQM5AA0DOQBxAgMeAQApAgNCACoDOQAJAzkAbQIDHgEANQIDPgAlAgM6AQYDOQBpAy4AOQM+AQAiA4UAZQM2AQA2Az4AIQOFAGECAz4ANgM+ACIDgQBdAgNGAQAyAz4AHgOBAFkCA1IAMgM9ABkDgQBaA1oAMgM9ABUDgQBWA2IBACkDQQARA34AVQNqAQAqAz4BAA0DfgBWA3EAJQNFAAoDfQBSA3kAJgNGC34AUQOBACED0QBSA4UAIgPKAFEDigEAHgPJAE0DkgAdA8YAUgOWABkDwgBRA54AFQO+AFUDogEADQO6AFoDpgEACgO5AFUDsgu5AFkD/3IBAF4D/20AYQID/2kAZQP/ZgEAaQP/YgBxA/9aAQB1A/9SAQB9A/9KBQCBA/9GAQCJA/86BQCRAgP/LgEAogP/JgEAqQP/GgUAtgP/DgEAx/8CAQTNA+4FAOECA9oFAPECA8oFBPwCA7YJAPwVAgOeBQT8LQYDegkE/E0GC0oNCPxxVPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/MQ==",
  "butter": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8hRz8sQYHGgUA/JUGBzoBBPx5AgNaBQD8YQIDcgUA/EUGBzIBEgcyAQT8KQYDNgEEJQIHMgEE/A0CBzIFBD0CBy4FAPUGBzIFBFUGByoFAN0CBzYBBHUCBykAzQIHNgEEjQIHHgC9AgcyBQStAgMWALECAzIFAMYDEgCtAyoFBMkGAxUApQMpBMkGBx0ApgMuAQC5AgMxAKEDOgEEoQIHOQChAxILJgEEhQoDRQChAw4ACQYDJgEEbQYDVQChAw4AFQIDJgUAXQIDYQChAw4AIQYDJgEEPQIHbQChAw4ALQIDKgEAKQYDeQChAw4AOQIDKgEAEQYDhQChAw4AQQYDJgUCB5EAoQMOAE0CB8IAoQMOAFkCB7oBBJYDDgBlAgO+AQR9BgMSAG4DxgEAbQIDHgBtA8oBAF0CAyoAbQOqBx0AUgcyAG0DqQABBgMSAEoDPgBtA6kADgMRAD0CAyIBAgMSAG0DogEAEQMRAD8iAQAGAxIAbQOaAQAVAgMRADoDFgUADgMSAG0DkgEAFQYDFQA1AxUAGgMVBGUDhgEAGQIDIQA1AxIAHgMaBQBdA34BABkCAyYAOQMSAB0CAyIBBFEDcgEEFQIHLQA5AxYAIgMqAQBJA2oBABUGAzg9AxoEHQIDKgUAPQNeBQAZAgM9AD0DJgEAGQcuAQQxA1YBABkCA0UARgMqAQAdAgMuAQQlA0oBBBkCA0YBAEoDNgEAHQIHKgEAHQNCAQAZBgNGAQBRAz4FABkGAyoBBBEDOgEAGQYDRgEAXgNKAQAdAgMuAQoDLgEAHQIDRgEAaQIDTgEAHQIHWgUAGQIHRgEAegNSBQAdBgNGAQQZAgdGAQCFAgNWAQQdAgcuBQAdAgNKAQCVAgNWBQAdBgMiAQAeB0oBAKkCA1oBACEGCQQdAgNKAQC9AgNaAQBNAgNKAQDRAgNWBQA1BgNKAQDhAgNaAQQhAgdGBQD1AgNaBQ4HTgEA/AkCB7YBAPwZBgeiAQD8LQYDjgEE/EECA34BAPxZAgNqAQD8aQIDWgEA/HkGA0YBAPyNAgcuAQT8oQIHGgEA/LkY/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pxs=",
  "canned-food": "Pz8/Pz8/Pz8/Pz8/PzVZPxZDhtKFRT8IQoTihUI+QYLzgkE2QYH7gUEwQIH/w4FAKkGA3I7dgUAlQIDUg0MUQ4PVgEAhQIDRgkEkQ4LQgEAegM6BQTFBgc6AQBpAgMyAQTlBgcuAQBhAgMmBQA1FhcSFTwxAgcmAQBZAyYFACkKC5IFDCUGAyIBAFECAyIBACUGB7oFBCEGAx4BAEkCAx4BACEGB9YBBB0CAx4BAEUDHgAhAgc6JQoHcgUAHQIDGQBGAxYBAB0CAyoJEC4DKgkODyoAHQIDFgBBAxkAHQIDIgUIQQMiBQQdCgMmAB0DGQA9AxYBAB4DGgUEUgMeAQA1AgMlABkCAxUAPQMWAQAZAxYFAF4DHQA9AgMhABkCAxUAPQMWAQAfFQBnIgA9AgMhABkCAxUAPQMZAB4DDgBqAyIBAC0CByIAHQMZAEMaAQAeAwoBAGUDJgUIDQYHKgEAGQIDGQBCAxoBAB0CCQBqAzIXMgEAGQIDGgBGAyEEHQhtAgNqBQAdAyIARgMqAQCaA1oFACEDKgBGAzIBAJUGAz4FBCEHMgBGAzoFAJUGIRAlBgM6AEYDRgEE5QIHRgBGA1YFDK0OB1YARgMWB0oFFHUSD0ILFgBGAxYBBgNaDWIPXgEAAQMWAEYDFgAFBgf/JgUACgMWAEYDFgARBgf/CgkEEgMWAEYDFgAdBgfyBQgeAxYARgMWACkGC9IJCCoDFgBGAxYANQ4Ppg0IOgMWAEYDFgEARRITahEURQIDFgBGAxoBAGlobQIDGgBGAyIA/DkCAyIARgMmAQD8KQIHJgBGAy4BAPwZBgMuAEYDOgEA/AECAz4ARgNGAQTlAgdGAEYDUgEIxQYHUgBGA2IFBKEKA2YARgN6CRg5Ig96AEYDnkuiAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGA/+OAEYD/44ARgP/jgBGAxYH/24ARgMWAAECA/8+AQYDFgBGAxYABQIH/y4FAAYDFgBGAxYADQYD/x4BBA4DFgBGAxYAFQYH/wYFBBYDFgBGAxYAIQYH7gUEIgMWAEYDFgEALQYLxgkELQIDFgBFAxoAOQoPng0IOgMaAEUDHgBFDhdmFQxGAx0ASgMdAF0SURhVAgMeAQBJAgMeAQD8KQYDHgEAUQMmAQD8HQIDJQBaAyYFBPwFAgcqAGIDLgUE7QYHLgBqAzYFBNEKBzYAcQIDQgUErQYHQgEAeQIDTgUIgQoLTgEAhQIDVg0MQRITWgEAlQIDakd6AQClAgf/EgUAvQIH+gUE0QYH3gUE6QYLwgUE/AkKD4YRCPwtDh86HQz8XVz8/Pz8/Pz8/Pz8/Pz83",
  "carrots": "Pz8/Pz8/Pz8/Pz8/Pz8PQz8xQIDDgEA/LoDHgD8sgMlAPypAyoA/KoDLQD8oQMxAPyhAy4BAPyiAy4A/KEDMQD8aQIJACEDLgEA/GECAxIBABoDLQD8YQMhABYDLPxmAyIAFgMqAPxmAyUADQMtACUM/CkCAyYADQMqAB0CAxYA/CYDKQAJAykAGQIDHgEA/B4DKQAKAyYAGgMqAPwdAyoACgMlABEDNQD8HgMmAQAGAyIAEgM6APwdAgMlAAEDJQAJAgM+APwhAyYAAQMkCQNFAPwmAyQCAyIABgNGAQD8JQMlAgMhBgNJAPwuA0oBAgNKAPw2A0YDSgEA/DkDjgEA/EYDfgUA/E0DegEA/FoDbgD8RR4DYgUA/D0CA4IBAPxBAgOCAQD8RQOFBPxBAgOBAPxJAgN+AQD8SQIDgQD8SQIDhgEA/EYDkQD8PQOWAQD8OgOdAPwxA6IBAPwuAxoFAgd2APwpAxoAFQIHaPwqAxkAIQIDYQD8Jx4BACUCB1YA/CEDIgEAKQIDVQD8HgMuAQAqA00A/BkCAzYFAB0CA0kA/BkDRgUAFQNJAPwaA1IFBAUDSQD8GgNeD0kA/BUCA7kA/BUDugD8GgO5APwaA7kA/Bu8/BkDugD8GQMWD5EA/BoDEgARBgN9APweAxEAHQIDcgD8HQMWACUGA2UA/B0DGgEAJQIDXgD8IgMiBQAmA1IA/CYDLgEEGQIDTQD8IQM6BQAVA0kA/CUDRgUOA0YA/CoDpgEA/CoDpQD8KQOlAPwtA6EA/DEDngD8NgOaAPw6A5YA/D+WAPw9AxIBAAEGB2IBAPw9AxEAFQIDVgEA/EEDEgAdAgNNAPxGAxYAIQNFAPxKAx4BABkCAzkA/EkCAyIFABYDNQD8TQMyBQ81APxRA30A/FYDeQD8WgN1APxeA3EA/F0CA20A/GEDbQD8ZQNpAPxpA2UA/G0DYQD8cgNaAQD8dgNWAQD8egNSAPyCA04BAPyCA0oA/IoDRgD8jgNCAPySAzoBAPyWAzYBAPyaAzIA/KIDLQD8pQMmAQD8rgMdAPy5AgcCBQD8yQj8/Pz8/Pz8/Pz8/Pz8/IQ==",
  "cat-food": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8iQYBBPwdBgkAjgMSAQT8CQIDFgCFAx4BAPwCBx0AfQIDJgEA8QIDKH4DLgEA6QMyAHUDOgDdAgM4dQM+AQDRA0EAcgNCAQDJA0UAbQNKAQDCA0oAbQMeAyoBALoDTgBtAxoAAQIHJgCtAgMqAQcdAGoDGQAJAyoApQIDJgEACgMZAGoDGQANAgMmAQCZAgMmAQANAxkAagMWABUCAyYAlQIDJgEAEQMaAGUCAxYAHQMmAQCJAgMiAQAfGgBlAxoAIQMmAIUCAyIBACIDFgEAYQMZACUCAyIAITwZAyYAKgMWAQBhAxkAKQMmAQAFCg8qERMmAC4DFgEAYQMZAC0CAyILkgEALgMWAQBiAxkAMQO+AQAxAxkAYgMZADUDuQA1AxkAYgMZAC0GA7oBADEDGQBdAgMZACkCA8oBACkDGQBdAgMZACECA9oBACIDGQBdAgMZABkCB+IBBBoDGQBdAgMZABUCA/IBABYDGQBdAgMZAA0CA/8CAQAOAxkAXQIDGQAJAgP/CgEACgMZAF0CAxkAAQID/xoABgMZAF0CAxoBAgP/IgEDHQBiA/9xAGID/24BAGED/24BAGED/24BAGED/24BAGED/24BAGED/24AZQP/bgBlA/9uAQBdAgP/cgBeA/95AFUD/34AVgP/gQBNA2YFBguCBQoHZE4DWgUAGQIDbgUAGQIDXQBFA1oBACkCA2IBACkDWgBGA1YANQIDWgA1A1kAPQNWAD0DVgA+A1YAPgNVABUCCQAWA1AVAg0AFgNSAD4DUgARAgMSAQANAgNKABIDFgEADQNVADUDVQANAgMaABIDSQANAx4AEgNRADUDVQAJAgMiAA0DSQAJAyUADgNRADUDVQAKAykACgNJAAoDJgAJAgNRADUDVgEKAyoBCgNKAQstCgNVADUD/54ANQP/ngA1A/+eADUD/50ANQMeH3oFHgN6JxEANQINCCkCA2YAKgNlCC0GBQCJA14ALQNhANUCA14ALQNiAQC1EgtiAC0DZg0QgQYLhQAlA4oNBF0GB50AIgOeCQBKA7UAGgOyAQBCAz4PZgEAEgNmDz4ARQMyBQQKAzYDKQANAgMqBy4ACQoHLQBKAyYBBBYDLgEGAyYADQIDJgEGAyoAFQYHJQBJAxoFAB0DMQAKAx4BABIDIQAJAy4AIQIHFgBSAw4FAB0CAzUACQIDGgAVAgMaAA0DMgQhBgMMVQIDAgEAIQIDPgASBwoBAB0CBwoBABIDPgEAIQIFAFkEIQIDRgAVBgEEKRARA0oBAKkCA1IANQIBADEDVgEAmQIDXgEAKQIDAgEAKQIDWgSRA2oBACECAwoBAB0CB2YAiQN2AQQFBgMeARYDdgEAfQID/04BAIECA/9GAQCJAgP/PgEAkQID/zYAnQID/y0AqQID/x4BALUCA/8OAQDFAgP+AQDVAgPuAQDlAgfZBPkCA8YBAPwRAgemBQT8JQYLfgkI/D0KD1IRCPxpFh0Y/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8B",
  "cereal": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/HEGGQT8qQIDKgEA/J4DOgD8kQIDQgD8iQIDSgD8hgMaAQ4HGQD8fgMWAB0CAxUAHRT8QgMSACUCAxIAEQIHFgUA/A0QDQMSAQApAxQNAy4A+QYHFg8RAA0MEgMRCz0A7QIDQgANAgMGAQANA2EA2QYHSQAOAw4ADQM6ByEAyQIHWQAJAgMOAQAJAy4BAA0CAxoBBLECBzIPIQAOAw4ADQMmAQAiAx4BBJ0CBy4BBAkGBxYADQIMEQMlACoDIgUAjQM5ACYDFQAtAyYAEQQRAy4BAH0CAzkAKQIDEgApAgMpAAoHAgASAzIBAG0CAz4ADQwRAxYBBBkCAy4BAAcNAA4DOgEAYQMqCw4ADgMKABIDGgUSAxoHGQcOAA4DDgcpAFkDJgEABgMOAQILEQAOA0oBBAUHFQMOAQoDEQoDJQBSAyEEDgM2AAUCA0YBAB0DRgANAgMhAEkDHgEAFgM5B00AJQNCAQARAgMdAEceABkDXhMeAC4DRQAWAxoAQgMaABkCAxIBFgMiAQQJBgMVAA0CBQAOAxoTGQAWAxkAOQMaAB8SAQAeAxkAIQMRAAoDDQAJAxIBABUDEgEAFgMWADkDGB0DEQAmAxIAKgMNAAoDDgAJAw4AIQIDDgAVAxYBADUDFgAeAw4AKQMOAQANBBECAwkACgMNAAkDCgEAJQMRABcZADUDFgAeAw0ADgkADw4ADQMGAQANAwoACQIJAA4DCQARBBIDDQAXGQA1AxgZAxEACQMKAA8NAAkDDgEACQMKAC8NAAkCAwIBAA0DDQARAxkANQMZABUDEgAKAw0AAQIDDQAJAxEACQMOACYDDA4DDQAJAwYBABYDFgA5AxoBABUDEgEHEgcVAAkDEQAJAxEAGQIDEA4DDgAJAgEAGQMaADkDHgEAFQIHRgAOAwoADQMWAQAJBxkACgMOAC0DHgA5AyIBAB0CAz4AEgUAEgNOAA4DAgEALgMhADkCAyYBACECBzEAKQNWAEEDKQA+AyoFACUGByIBACEDTgkAOQIDLEIDMgUALQ4ZABkCAzIRBD0GAzRBAz4FAEkAHTxJAgc+AEdKAQThAgdJAEYDVgkEsQYLWQBGA2YJBIkKC2oASQOGEVIPiQBOA/+CAFED/4IAUQP/gQBWA/96AFkD/3kAXgP/cgBhA/9xAGf/bgBpA/9pAG4D/2IAcQP/XgEAdgP/WQB+A/9SAIED/1EAhgP/SQCOA/9BAJECA/86AJkD/zYAoQP/LgCpA/8mALID/yEAtQP/FgDCA/8OAMkCA/8CANECA/kA3QPuAQDlAgPhAPUD1gEA/AIDxgEA/BIDtgEA/B0DrgD8JQOuAPwlA64A/CUDrgD8JQOuAPwqA6kA/CkDpgEA/C4DngEA/DkCA4oBAPxJBgNuBQD8YQoTLhEI/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8W",
  "cheese": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/J0M/MECBw4JCPyhAgMuCQD8kgNKAQD8fQIDWgEE/GkDagUA/FkHdgEE/E0CA4YBAPxBA5YA/DoDogEA/CUCA6oBBPwZAgO2AQD8EgNqE0IBAPwFA2IFABUGA0EA+QNiAQAqA0EA7QIDYgEAMgNCAQDhAgNlADUDRgEA2gNqAQA1AgNGAQDNA3IBADUCA00AxQN5ADUDVQC5AgN+AQAtA10AsQIDhgEAIQIDZQCpAgOSAQQNBgNqAQCdAgP/MgCZAgP/OQCRA/9CAQCFAgP/SgCBA/9SAH4D/1kAcQID/10AbQID/yINAgchAGUCA/8KCRQRAgMdAGED9gkIQgMZAFkH1g0MXgMZAFUCA7YRDH4DGQBRA54JFJ4DGQBNA4oJELoDGQBKA2YNDOIDGQBGA04NDP4DGQBCAzINDPweAxkAPQMmAQj8PgMZAD4DIgEA/EoDGQA6Ax4BAPxSAxkAOgMdAM0UbgMZADUCAxoAyQIHEgEAZgMZADUDHQDFAyIBAGIDGQA1AxoBAMEDKgEAXgMZADUDGgEUqQIDLgBZAgMZADUDHgcKCQCeAzUARQYLHQA1Az4BAJoDNQA9BgMtADUDRgCRAzkAOgM5ADUDSgCNAzoAMQIDPQA1A00AiQM5AC0CA0EANQNQiQIDNQAuA0UANQNRAIoDMgAtA0kANQNSAIkDLgEALgNJADUDUgCNAyYBAC0DTQA1A1IAkgMeAQAyA00ANQNSAD0UPQYRADoDTQA1A1EANQIDEgUAkgNNADUDUQAtAgMiAQCOA00ANQNOAC4DMgCJA00ANQNNACoDOgCFAgNJADUDSgApA0EAhQNJADUDRgAuA0IAigNFADUDQgAtA0kAhQIDQQA1Az0AM04AiQIDPQA1AzIFADEDTgCRAgcxADUDHg0EOQNOAJUKDx0ANQMaAFIDTgCtAgMZADUDGgBSA04ArQIDGQA1AxoAUQNNAK0CAxkANQMaAFEDSgBFAhUASQIDGQA1AxoAV0kAPQIDGgRFAgMZADUDGgBWA0IAPQIDJgBBAx0ANQMaAFoDOgEAOQIDLgA9Ax0ANQMaAFkDOQA+AzIBADkDHQA1AxoAXQIDKgEAPQM6ADUCAx0ANQMaAGECAyIBAEEDOgApBgMiAQA1AxoAZQYHBgkASgM6ABEODyYAOQMaANUCAz4PRgEAOQMaANUCA5YAPQMaAMkPlgBBAxoAsQ4LngEAQQMaAJUOE64ASQMaAHUOC8YFAFEDGgBRDhPGEQhZAxoBADESE8YNEG0DHgEEBRYPyg0MlgMiC9IJELYD3g0Q1QIDthUM+QOeERD8FgN6EQz8PgNWDQz8ZQIDLhEM/IUGGRD8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PA==",
  "cherries": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/A0KHQj8lQYHNgUE/H0CB04FAPxpBgNmAQD8XQIDdgEA/E0CA4YA/EUCA44BAPw5AgOWAQD8NgMqE14BAPwtAx4FIgNWAPwuAx0AKQIDUgD8KgMiDQQZAgNNAPwmAzoJCAoDSgEA/CIDSgkKA0oA/B0CA14HSgEA/BUCA7oA/BECA8EA/AkCAyIHmgD8CgMmAQIDmPwGAyoBBgOVAP4DMQABA5YA+QM1AAYDkgD1AgMaAxUACgORAO0DHgEDFgAOA44A7gMdAAIDEgANAgOKAOoDGgEABgMSABECA4YBAOEDGgEACgMVABYDhQDdAgMZAA0DFQAVAgOBANkCAxoAEQMWAB0CA3kA2gMaABoDEgAhAgNyANkDGgEAGgMSAQAlAgNiAQTVAgMZAB0DFgAtAgdKBQTeAxoAIQMWADUGCyoJBOUDGgEAIQIDFEUKFQz2AxkAKgMVAPxpAxoALQMWAPxqAxYBAC0CAxIBAPxiAxYBADYDFQD8XQMaADkDFgD8XgMWAD0DFgEA/FUDGQBDGQD8UQIDFgBGAxUA/FEDGQBFAxYA/FIDFgBJAgMVAPxJAxkATgMWAPxKAxYAUQMWAPxFAxkAUQIDFQD8QgMWAFoDFgD8PQMZAFkDGQD8OgMWAGIDFQD8NQMZAGEDFgD8NQMWAGUCAxUA/C0CAxUAagMWAPwtAxkAaQMWAQD8KgMWAHIDFgAZIMUAGQMZAHEDGQASBxoFBKUGCwIFBAoDFgEAcQIDFgAJAgMuAQCZAgceAQAGAxYAegMZAAYDOgCNAgMxBxkABRBdAgMWAQIDQgEAgQIDVgEGBwoFAFoDGgNKAQB6A2IDIgEAUQNuAHYDlQA1BhNyAG4DmgEALgeNAGUDogEAIQIDmGECAyoHcgAdA6EAXgMiARIDbQAVA6YAWQMiABUCA2oAFgOpAFYDHgAdA2oAEgOuAFEDHgAhA20ACQMiD34AUgMdAB0CA20ACgMaAQANAgN5AE4DHQAZAgNyAAUCAxkAFQN5AEkDIQAVAgN2AAUDGgAZA3kASgMhABEDfgAGAxYBABoDegBKAyIBAAUCA4IAAQIDFgAZA34ASgMqC4YAAQIDFgAaA34ARQIDvgABAgMWABUDggBFAgO+AAECAxYBAA0CA4IARQIDvgABAgMaAQ4DhgBFAgO9AAECAyIHjgBFAgO9AAECA7kARQIDugAFAgO5AEoDugAKA7kASgO5AAoDtgBNA7YBAAkDtgBNAgOyAA0CA7EAUgOxABIDsQBRA64BABEDrgBVA60AGgOpAFoDpQAdA6YAXQOiAQAiA6EAYgOdACUDnQBqA5UALgOWAG0DkgAxAgOOAQByA4oBADUCA4kAegOCAQA9A4YAggN6AQBFA34AigNyAQBNA3UAkgNpAFkCA2YBAJkCA1oBAGEHXQCpAgNKAQBxAgNKAQS1AgM6AQCBAgc2AQTJBh0InQYdBPz8/Pz8/Pz8/Pz8/Pz8/Pz8V",
  "chili": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/NkU/L0CBxIBAPytAgMlAPyhAgMuAPydAzkA/JUDPQD8kQNBAPySAz4BAPyOA0EA/I0DNgUE/I0CAy4BAPyeAyoBAPyhAyoA/KUDKgD8fQYZAgco/HUCA1kA/G0CA14A/G4DZQD8agNmAPxqA2oA/GYDcQD8XQN5APxaA30A/FEDIgEOA0YBAPxOAx4BAA4DSgD8TgMdABEDTQD8RQMdABUDTgD8RQMdABECA1D8RgMaABYDVQD8PQMdABEDWgD8PQMdABIDWgD8PgMaABEDXgD8PgMZAA0DYgEA/DUCAxkADgNiAQD8NQMcDgNmAQD8NgMdCgNqAQD8MQOeAPw2A54A/DehAPwxA6EA/DIDngD8MQOiAPwyA6EA/C0DogD8MgOhAPwtA6IA/C0CA6EA/C4DogD8LQOlAPwuA6EA/C0DogD8LQOlAPwpA6YA/CkDpgD8KQOpAPwlAgOlAPwlA6oA/CUCA6YA/CUCA6YBAPwhAgOpAPwhAgOpAPwhA64A/B0CA64A/B0DsgD8HgOyAPwZAgOyAPwVAgO1APwVAgO1APwVA7oA/BECA7oA/A0CA7oBAPwJAgO+AQD8BQIDwgD8BQIDxQD8AQIDxgEA+QYDygD5AgPOAQD1AgPSAPEGA9IBAO0CA9oBAOkCA9oBAO0D2gEA9gPSAQD5AgPKAQD8BgO+BQD8DQO2BQD8GgOqAQT8JQIDlgUA/DkCB3oFBPxNBgdeBQT8bQoLJhEI/JUo/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8k",
  "chocolate": "Pz8/Pz8/Pz8/Pz8/Pz8/PUE/M0CAwYFBPy5Ax4BBPypAgMmBQD8nQIDOgEE/I4DEgcuAQT8fgMRAAUCBy4BBPxtAxIBAA0GAy4FAPxhAgMOACUCByoFBPxNAgMRADECByoFBPxBAxIAPgM2AQT8NQMSAQA5AgNCAQD8KQMSAQA+AxYBAgcqAQT8GgMRAD0DGQAFAgcqAQT8DgMRAEIDFgARBgcqBQD9AxIAQgMZACEGAyoBAPEDEgEAPQMaADUCByIA7gMRAEIDGQA9AgMiAOYDEgBBAxoASQMiAN0DFgEENQIDFgEASQMlANUDJgEALgMZAE4DKQDNAgMuBQAdAxoATQMuAMkCAz4FABIDGQBOAy4BAMYDTgUAAgMaAE0DNQDBA14DGgEASQIDNQC9AxYLXQBOAzkAuQIDEQAFBgdRAEkDPQC1AgMRABkCA04BAEIDOgC6AxIAJQIHSgUAMQM9ALUDEgA1AgdKBQQiAzoAtQMSAQBBAgNOBQQRAz0AsQIDEQBKA1oBBAoDOgC2AxEASQNqAQc9ALIDEgBJAx0GB4YAsQMSAQBKAxoACQYDfQCtAgMRAEkDGgEAFQYDbgCtAgMSAEkDHQAlBgNhAK4DEgBOAxoANQIHUgCtAxIBAEkDGgEAPQIHSQCpAxIBAEkCAxkATQIDPgCpAgMSAQBKAxoAVQM9AKoDHgEAPQMaAQBWAzoAqQMqAQQyAxkAVQM9AKUDOgEEIQMaAFoDOgCqA0YBABUDHQBVAz0ApgNSBQAFAgMaAFUCAzoApgNmBxoBAFYDPQChAxYHbQBVAz4ApgMSAAUGA14AWgM9AKEDEgARBgNWAQBRAgM6AKIDEgEAIQIHUgEARgM6AQCdAxUALQYDUgUANQM9AKIDEgA5BgNSBQAuAz0AngMVAEUCA1YFAB0DPgCeAxUAUgNiAQQOAz0AmQMWAFEDcgEAAQM+AJ4DEgEAUgMeA1YDQQCaAxUAUQMeAQoDjgCaAxUAUQMeAQARAgd6AJkCAxIAVgMdAB0CB3EAlQIDEgBVAx4ALQIHYgEAlgMSAQBRAgMdADUGA1kAlQMVAFYDHgBJAgNKAJUCAxEAVQMeAFUCA0EAkQIDEgBaAx0AWQM+AJYDEgBZAx4AXgM9AJEDFQBVAgMdAFkDPgEAkgMWAQBNAgMdAF4DPQCSAyIFAEIDHgBdAz4BAI0DMgUAMQMhAF4DPQCRAzoFACoDHgBdAz4AlgNGBQAZAx4AXQIDPQCWA1IFBAUCAx0AXQM+AJUCA14FAgMeAGIDPQCVAgONAF0DPgCZAgOKAF0CAz0AmQIDhgEAXQM+AJ0CA4oBAFoDOgEAogOSAQBOAz4ApQOeAQQ5A0EAqgOiAQQyAz4ArQIDqgEEIQNBALEGA64BBBYDPgDBAgOyAQAJAz4BAMkCB64LQQDZAgfuAQDhBgPlAO0GA90A/QIDzgD8CQYHugEA/BUGA7EA/CEGA6YBAPwtBgOZAPw9AgeKAPxJBgOBAPxVBgNyAPxpAgNiAQD8cQIDWgD8fQYHRgEA/I0CBzkA/J0CByoA/KkGAx4BAPy1BhUA/Pz8/Pz8/Pz8/Pz8/Pz8/PyY=",
  "cleaning": "Pz8/Pz8/Pz8/Pz8/Py5jPwlBg0ABQOKCQD8EQIDFgEAAgOaAQT8BQMaAQACA6IBAPwCAxoBAAIDqQD+AxoBAAIDrgEA9gMaAQACA7IA9gMaAQACA7YA8gMaAQACA7kA7gMaAQACA7oA7gMaAQACA70A6gMaAQACA74A6gMaAQACA74A6gMaAQACA8DuBxIABgO+APUQCQIHtgD8IQIDqgD8JQOiCQD8JgOKAQj8PgMeAQYDVQD8SQMhAAUCA00A/E4DHgAOA0kA/FIDHQAOA0j8UQMgEgNI/FIDHQASA0j8TQMeABYDSPxOAx0AFgNI/EkDHgAaTPxKAxwhAPyNAx0A/LEDHgAhKhkE/EIDGgEAHgNOAQD8NQMdAB4DVgEA/DIDGgAdA14A/C4DGgEAHgNg/CkDHQAdA2UA/CYDFgEAIgNmAPwhAxYBACEDbQD8IxIAKQNw/CECAwIBAC0DcQD8JQA1A3IA/GYDcgD8YQN1APxdA3YA/GIDdPxiA3YA/F4DeQD8VQN9APxVA34A/FYDgQD8TQOGAPxOA4kA/EUDjgD8QQOVAPw5AgOWAPw6A5oA/DYDoQD8LgOmAPwqA00CA1T8JQNOAAEDVQD8HQIDTQABA1YA/B4DTgAKA1T8GQNRAAkDVQD8EQNSAQAOA1IA/BIDUgASA1IA/A4DUgEAF1UA/AUDVgAaA1EA/AYDVB0DUgD8AgNSAQAhAgNKAP0CA04BACkCA0kA+QNKAQA5AgNBAPoDPgEAUQIDNgD1AzYBBGEGAyoA9gM1AHEDKgDxAzoBAG4DKgEA7gNCAQRVAgcxAOkCA0oFBD0CBz0A6QNeADECA0kA6gNiACoDUQDqA2YAIgNWAOttABkDWgDlA24AG14A5QNxABEDXgDlA3IAEgNeAOUDdQAJA2IA5gN2AAoDYgDmA3YACgNiAOYDeQABA2YA5gN6AAIDZgDmA34DagDmA+4A5gPtAOYD7QDmA+0A5gPtAOYD7QDlA+0A5QPqAOkD6gDuA+UA7QPlAPID3QD1AgPWAP0CA84BAPwGB8IA/BEOETJlBPz8/Pz8/Pz8/Pz8/Pyg=",
  "coffee": "Pz8/Pz8/Pz8/Pz8/Pz8BQj8zQIDBQD8xgMOAPzCAxEA/IkGAQAhAxUAMQIBAPxBAgMKAB0DFQAtAw0A/DkDEgAeAxIALgMRAPw1AxUAGQMVACkDEgD8NQMWAB4DFQAlAgMRAPw2AxUAHgMVACYDEgD8NQMWAB0CAxUAIQMVAPw1AxUAHQMZACEDEgD8OgMUIQMZACIDEgD8OgMUIQIDFgAdAgMSAPw1AxgmAxgdAxYA/DUDGQAiAxkAGQMWAPw6AxYAIQMdABUDGQD8NgMZACIDGgAaAxYA/DUDGgEAIgMaABUDGgD8NgMaACECAxkAFgMaAPwxAx4AIQMcFQMdAPwyAx0AIQMZABUDHQD8LQIDGgEAIgMWABoDGgD8NgMaACECAxUAFQIDGQD8MQIDGCUDFQAZAxoA/DUDGQAnFgAdAxkA/DYDFgAmAxIAIgMVAPw7FgAmAxIAIgMVAPw6AxIAJgMSACEDFQD8OQMSACYDEQAhAxUA/DkDEgAmAxEAIQMVAPw5AxEAJxIAJQMSAQD8OgMRACEDEQAlAxIA/D4DECYDDgAqAxEA/DkDEgAhAw4BACUDEgD8PgMOAQAdAw4BACoDDgD8PQMOAQAiAwoBACkDDgEA/D4DDQAmAwYBAC4DCgEA/EECCDEENQII/E0EfQD8/Pz8/PzFRBksAQApHNUCG0YbLgMCKx4EyQID/woAxgP/EQDCA/8SAMID/xIAwgP/EgECGQCeA/86AQCWA/9CAQCOA/9JAIoD/00AhgP/UIYD/xoTIQCCA/8SAQANBgMaAIID/w4AIgMZAH0D/w4AIQMZAH0D/w4AJgMVAH0D/w0AJgMWAH0CA/8JACUDFgCCA/8JACUDFgCCA/8GACoDFgCBA/8GACoDFgCBA/8FACUDGQCH/wUAJgMZAIYD/gArGgCKA/4AJgMaAIkD/QAiAx0AjgP2ACIDHgCSA/YAGQIDIQCRA/UAEQcmAJvyAQAFBgcmAQCaA/ILMgEAnQP/LgCqA/8iAQCtA/8eAQC2A/8SAQDCA/8CAQTJA9YhBNoDzgEABQD6A8YBAPwJA8UA/BEDvgD8GQO2APwhA64A/CkDpgD8MQIDlgEA/D4HhgThWgEGA4YBBgVGBQB9A/9WAQB6A/9aAHoD/1kAegP/VgEAeQP/VQCCA/9NAIoD/0YAkgP/PQCaA/8yAQChAgP/IgEAsQID/xIBAMECB/4BANEGA+YFBOkGF5IhCPwNrPz8/Pz8/Pz8/Pz8/PzQ=",
  "condiments": "Pz8/Pz8/Pz8/Pz8/HYDAgEE/MoDDgEA/MIDFQD8vx4A/LshAPy3JQD8sgMiAC0Q/G4DJQAhAgMSAPxpAyYAGQMeAPxpAygRAgMiAPxuAyUACQMpAPxtAyUABQMs/HYDIQABAy4A/HUDIQACAy0A/HkDGgABAy4A/IEDFQADMPyJAxABAy0A/ShmAwUAAgMpAMkKG1IVDCkEBykAtQYLqgUEIQMlAK0CB84BABkDHgCtAgM6Z0EAEQMOBQCyAx4FFHEWBx0AEQy5AxkAuQMZANseAQidCgcaANUDMh1aGzTWA+oDEQDSAw0GA8YBAAIDDQDSAwkABQMKAAEDDgcSAxYDKgECAw4ABgMJAAsNANIDCQALBgAKAwYABQMJAAYDCQABAwoAAQIDBgALDAkDCQALDQDSAwkABQMGAAoDBQAFAwgJAwYACgMFAAUDBQAKAwgJAwkACw0A0gMJAAUDBgAKAwUABQMICQMGAAoDBQAFAwUACgMICQMJAAsNANIDCQAFAwYACgMFAAUDCAkDBgAJAwUABQMFAAoDCAkDCQALDQDSAwkABQMGAAoDBQAFAwYACQMGAAkDBQAFAwUACgMIDwkACw0A0gMJAAUDBgAKAwUABQMGAAkDBgAJAwUABQMFAAoDCAkDCQAFAw0A0gMJAAUDBgAKAwUABQMGAAkDBgAKAwUABQMFAAoDCAkDCQALDQDSAwoABQMGAAoDBQAFAwYACQMGAAoDBQAFAwUACgMJAAUDCQAFAwzVAw4BAgMICgMFAAUDCAkDBgAKAwUABQMFAAoDCQAFAw0CAw4A2yYBAgMKAAYDCQAGAwYACgMFAAYDBQAKAwoBBykA2QM+Bw4BAgMOAQIDDgcOC0IA4QPuAOkD2gcCAO0DBAEGD5oNBAUDAgDuAwUAGRpZGCIDBgDhAxIFALUGAxIBANYDJgkMcRYLJQDOA0prUgDGA/8SAL4D/xoAtgP/IQCtA/8orzYBDgPdAKYDLQAaA9ynKgAhA90AnQMmACYD3gCeAyIAJQPlAJsiACUD6QCVAyEAHQID7QCVAx4AHgP2AJYDHBkD/gCWAxoAFQP/AgCWAxkAEQP/BgCWAxgWA/8IlgMWABID/wyWAxYAE/8OAJcZAA0D/w4AlxkADgP/DgCXGBID/w4AlxYAE/8SAJcWABP/EgCXFgAT/xIAlxYAE/8SAJcWAA0D/xIAlxgNA/8SAJcaAAv/FgCXHgf/GgCX/0IAl/9CAJf/QgCX/0IAl/9CAJf/QgCX/0IAl/9CAJf/QgCX/0IAl/9CAJf/QgCX/0IAl/9CAJYD/z4AlgP/PgCWA/8+AJUD/z4AlQP/PQCaA/85AJoD/zYAnQP/NQCiA/8wpQP/LQCqA/8mALID/x4AugP/FgDCA/8OAMkCA/4BANUCA+oFAOkGB8IJBPwJDg96EQz8/Pz8/Pz8/Pz8/Og==",
  "cookies": "Pz8/Pz8/Pz8/Pz8/Pz8/NEOHQj8kQYLNgkE/G0GA2UA/FkCB3YA/EkCB4IBAPw9AgeNAPw1AgOZAPwtAgOeAPwuA04FJgcdAPwlAgM6CQQ6AxkA/B0CAzYFBEoDGQD8GQIDMgUAVgMaAPwVAgMuBQBeAxoA/BEDMgEAZQMaAQD8BQIDKgRxAx4A/AECAyoBAHoDHQD+AykAgQMhAPYDJgEAiyYBAOoDJgEAjgMqBQjRAyYBAJECAzYBAMoDJQCdAgM5AMEDJQBxBgUEGQIDNQDCAyIAbQIDFgEAFQIDMQC9AyIAbQIDHgEAFQIDLQC5AyIAcgMmAB0CAyUAugMeAQBtAy0AIQIDHQC2Ax4BAHEDLQAqAxkAsQMiAHUDLgAqAxoAsgMeAHkDLgApAxoBAKkCAx0AeQMtACkDHQCqAx4AfQIDKQAvHgEAoQIDGgEAgQMmADIDIQApAgUEXQMdAIkDHgA1AyYBABUGAxIBAFYDGgCRAgcKAQA+AyoBDgceAFEDHgA1BFkMRQNpAE0DGgEAKQIHBgUAqgNmAE4DGgAqBxoApQIDZQBFAx0AJgMmAKoDYgBFAxoBACEDLgCpA14BAEIDGgAmAy4BAKkCA1kAQgMZACc1ALECByYHHQA9Ax0AJzUAvQoNCAYDGgA9AxoAKzUA7gMaAD4DGgArNQDtAx0AOgMZACoDLgEA8gMZADoDGQApAy4A9gMZADoDGQAtAyYBAPYDGQA1Axw1AgMZAP4DGQA1Axw5BhEA/AIDGQA1AxyxAKYDGQA1AxoApQYNBJUDGQA1AxoAogcWBJEDGQA1AxoAnQMlAI0DGQA1AxoAmQIDKQCJAxkANQMaAJoDLgCKAxkANQMclQIDMQCGAxkANQMclQM2AD0MNgMZADUDHJUDNgA2Bw4BAC4DGQA6AxkAkQM2ADIDGgEAKgMZADoDGQCWAzEALgMiAQAmAxkAOgMaAJYDLgAtAgMmACEDHQA6AxoAmgMmAQAtAyoAIQMaAD0DHJkCAx4BADEDKgAiAxoAPQIDGQCZBgcGCQA1AyoAIgMZAEIDGQChFD0DKgAdAx0AQQMaAPkCAyUAHQMaAQBBAx0AQQIDCgEAmgMiACIDGQBLHQA5AgMaAQCVAgMWACEDHQBKAxoBADYDIgCZAgcCBQAlAxoATQMdADEDKgChBCkCAxoAUgMaADMxANIDHQBSAx0AKQMyAM0CAxoAVQMeACkDMgDOAx0AWgMdACUDMgDJAx4BAFkCAxoAJQMyAMoDHgBiAx0AJgMtAMUDHgEAYQMeAQAhAyoAxQIDHQBqAx4AJgMlAFUAagMeAQBpAgMdACUDGgEATQIDCgEAWgMhAHEDIQApAg0AUQIDFQBSAyIAegMhAI0CAx0ASgMiAH0CAx4BAIkDIgBGAyUAgQMlAIYDIgBBAyUAigMiAQCCAyIAPQMmAJEDJQB9AyEANQIDJgCaAyYAeQIDGgEAMQIDJgEAngMmAQB1AgMSAQAxAgMmAQCmAyYBAHUCEQAxAy0AqQIDKgC5AgMqAQCxAgMqAQCpAgcqAQC5AgMuAQCZAgMyAQDGAzIBBIUCBzIA0QM6AQRtBgM2AQDZAgM6BQRVBgc6AQDmA0YFBDEKC0IA8QIDUitWAQD9AgPGAQD8CQYDtgUA/BUGA6YBBPwlBgOWAQT8OQYDfgEE/FUCA2YBBPxtCgsuCQj8kTT8/Pz8/Pz8/Pz8/Pz8/PzQ=",
  "corn": "Pz8/Pz8/Pz8/Pz8/Pz8FQj8vQYPAg0A/KUCAzIBAPyNBgNCAQD8gQIDUgD8dQIDXgEA/GkCA2kA/GEDdgD8WQM2AQABAgMyAPxRAxYLEgANAxYDGQD8TxYACQMNABIDDQABAgMVAPxGAxIADQMKABUDCgAPFgD8QgMVAA0DCgAVAwoADQMWAPw5AxYAEQMKABUDCgASAxUA/DEDHgEABQMQFgMKAQAOAxYA/DIDJgcWCQIHEgEKAx0A/CkDqgD8JQOxAPwhA7EA/CIDGhMiC1IA/B0DGQANAgMWARceCyEA/BsZABoDDgAZAxIAEQIDFgD8FQMYHgMNAB4DDBkDFgD8FgMWAB4DDQAeAwoAHgMVAPwNAxoAHgMKACIDCgAdAxUA/A4DGgAZAgMKACIDCgAdAxYA/A4DHQAWAxEAGQMQHgMY/AkDWRoDEgEECQcdAPwGA5oLJQD8B9IA/AED0gD8AgMiF5kA/gMdABUDGgESBx4PKQD5Ax4AHgMRAB4DEgEAEQcdAPkDGgEAHQMQIQMQIgMaAPoDGgAhAw4AIQMOACEDGgD6AxoAIQMOACEDDgAhAxoA9QMeACIDDgAhAw4AIQMaAPUDHgEAHgMQIQMOACEDGgD1AyYFEgMWAQAVAxUAHgMaAQDyA2YXGgEaAx4BAPID4QDz5QCpAgkAM+UAJQxzEgEAJQMiARYDoQAdAgcGAQBvGgEAHQMeAB0DFgEaAxofHgEAGQIDFgBvHgEAGQMdACIDDgEAHgMSAQAZAgMOAQAZBx0AbgMiABkCAxIAJgMNACEDEQAiAwoBABkCAx4BAHIDIgEAGgMOACYDDQAhAxEAIQMGABkCAyUAdQMpABoDCgAhAgMKAQAhAxEAIQIBABUCAyoAfgMqABoDBgAhAxEAIQMRACEEFQIDLQB9Ay4BABYDBQAeAxEAIQMRADkCAzEAhzIBABYDAgEaAxYBBBUCAxIANQIDMgCKAzIAFQIDBg8qCQoHGQwhAzkAiQM2ABUDhgUAGgM6AJIDNgEAEQOFABUCAz0AkQM6ABUDfQAVAgM+AJUDPgAVA3UAFQIDQQCaAz4AFQMqBRIHHQAVA0YAnQNCABYDIgEAGQIDFQAVA0kAnQNFABYDHQAhAxEAFgNKAKYDRQARAgMYJQMNABECA00ApgNGAQARAxglAwkAFgNOAKkDSgAWAxQlAwUAFgNRAKkDTQARAxQmAwEAEQIDUgCyA0oBABIDEgAdAgQWA1UAsgNOABEDFgEaBBYDWQCxA1EAEgMyABYDWgC1A1IBAA0DMQARA10AugNSABIDKQARA14AvgNUEQMmABECA10AvgNVABIDHgAWA14BAL0DVgARAx0AEgNiAMdZABIDFgARA2UAx1oAEgMSAQANAgNiAMoDVgEADQMRABIDZQDKA1kAEgMKABEDZgDNA1oAEgMJABNpAM0DXQANAwYAEgNpANIDWgATAgARA2oA1gNaABIBABIDaQDVA10ADQARA2oA3gNZACdtAN4DWgAiA2oA4QNaAB0DbQDmA1YBABoDagDpA1kAFQNqAQDpAgNVABYDaQDyA1UAF2oA9QNVABEDaQD6A1IAEgNlAPwDUgANA2YA/AUDTQAOA2IA/A4DSQAJA2IBAPwSA0IADQNeAQD8GgM9AA4DWgD8IQIDOQAJA1kA/CkCAzIADQNVAPw2Ay0ADgNOAQD8PQMpAAkCA0oA/EkCAyANA0YBAPxVAgMWAA4DPgEA/GUCBwkADgM2AQD8eQIBABIDLgEA/KECAxYJAPyxHPz8/Pz8/Pz8/Pz8/Pz8C",
  "cucumbers": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Py1Bh0E/KECBy4FAPyJAgNKAQD8eQIDWgEA/GkCA2oA/F0CA3YA/FECA4IBAPxBAgOOAPw5AgM6C1EA/C0CAzoBAAoDTgEA/B0GAzYBBA4DVgD8GQIDNgEAFQNdAPwNAgM2AQAaA2EA/AECAzoBABkCA2YA+QIDOgEAGQIDMgEHMQDpBgM6AQAZAgM1AAYDMQDhAgM6AQQZAgMyAQAJAzUA2QIDOgEAHQIDNgANAzkA0QIDNgEEHQIDNgEADQM+AMUCAzoBAB0CAzoBABIDQgC9AgM2BQAZAgc6AQARAgNGALEGAzIFABkGBzoBABECA00AqQYDMgEEGQIDQgEAFQIDUQClAgMyAQAdAgNCAQAaA1kAnQIDMgEAEQYHRgEAFQdhAJUCAzIBABECB0oBABkCA2IAkQIDNgANAgNOBB0CA2oAiQIDOQoHUgEAGQIDQgEHJQCBAgOiAQAZAgNCAQAGAyIAfQIDogEAGQIDQgEACQMlAHoDngEAGQIHRQAOAyYAdQIDngEAEQYDSgEACQIDKQBxAgOaAQAJCgdKAQANAgMqAG0CA6EKC1IBAA0CAy4AcgMuBRoHSgNiABIDMgBtAgMiAQQxAgOeAQAJAgM2AG0DIgEARQIDlgEKAzoBAGkDHgEAVgPeAQBpAxoBAGED1gBtAgMWAQBpA80AcgMWAHYDPhtmAQBxAxYAeQMuAQgdBgdOAHoDFCEEGQwlAyIFAD0CAz4BAHkDFQAZAgMGAQANAw0AHgMeAQBWAy4BAIIDEgAeAw0ADgMNABoDGgEAYQMiBIUDEgAiAw0ACQIDDQAWAxoBAGkCAxkAiQMRACECAwYBAAkCAwoAFgMWAQB1AxkAigMRACUMEQIFABUDFgEAOgUANQMWAIoDDgBxAxYAOQMNADYDEgEAgQIDDgByAxIAPgMOADUDFQCBAxEAbgMVAD0DCgEAOgMSAIEDEQAdAgg5AxUAHQIFABUCBQA9AxSBAxEAGQMOADYDEgAdAw4AMQIFAB0DFIEDEQAaAw4ADQIIFgMRABkCAw4ALgMNABkDFIEDEQAZAw0ACQMNAA0DEgAiAw4AKQMSABkDFIEDEgAeAwYADgMOAA4DEgAlAgUALQMRABkDFIYDDgAhBBIDDQAJAgMRAGkCCQAdAxSGAxEAOQIDAgEADQMVAJ0DFIYDEgA9CBEDFQCeAxSFAxUAWQMVAC4HBQANAgkANxYAigMVAFUDFQAqAw4ADgMKAQAtAxYAiQMZAFEDFQAlAxEADxEALgMVAI4DGgEASQMWACUDDgATDgEAKgMWAJceAQQ5BgMZACUCBQAVAgkAKQMZAJUDIgEEJQYHIgBVAC0DHQCZAy4fOgCBAx0AoQOJAHoDHgCpAgOGAQBlBgMeAQCtAgOJAFkCByUAuQIDWgMmAQBJAgMuAMUCBz4FBAEDLgUIGQoHNQDVAgciCQQSAz4bRgDpGC4DlgEA/D0CA4oA/E4DfgEA/FkCA2YBAPxtBgdGBQT8gQYPHgkI/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/BA==",
  "cupcakes": "Pz8/Pz8/Pz8/Pz8/Pz8CRT8wQIDEgUA/LUDHgUA/K4DKgEA/KUDMgEA/J0DOgEA/JUDPgEA/JIDQgEA/I4DSQD8hQMeBykA/IIDGgABByYBAPx5Ax4ACQIDIgD8dgMhAA0CAyEA/GkDJgAaAx4A/FUKAy0AGQIDHQD8QQYLNQAhAgMaAPw1AgtCACoDGgEA/CUCB04ALQMdAPwdAgdRADYDGQD8FQIDUgEEOQMaAQj8BQIDTgUAQQMmAQT5AgNCBQRNAy4FAO0DNgUIXgM6AQDhAgMuAQRuAz4BANkCAyYBAHkDSgDWAyIBAIEDTQDNAyIAhQIDGgctAMoDHgEAhQMeAQYDJgDKAxoBAIYDHgEACQIDIgDBAx0AhQMhABYDHgEAvQMdAH0CAyIAHQMeAL0DGgB5AgciAQAiAxoAvgMaAHECByYBACUDGgEArQYDHgBhBgcuAQApAx0ApQIDKgBBEgs6ADcdAJ0CAzIBADUCA1IBADsdAJUCAz0ANgNOAQBDHQCRAgNCADYDQgUEQQMeAQSFAgNJADUCByIJBFEDJgEAfQIDTgA9DgUQYgMqAQB6AyYFDgMNAMkDNQBxAyYBABEGBQDJAgM2AQBpAgMeAQD6Az4BAGYDHgEA+gNGAGYDHQD6Ax0GAyBhAx4A9QIDGgEACQMeAF0DHQD1AxYEFgMaAF4DGgD5Aw4BBBkDHF4DGgD9AgUEIQMcXgMaAPw1AgMYXgMaAPw1AxxeAx0A/DEDHF0DHgBREGEMUQIDGgBdAyEARQIHCgUAUQIHBgUASQMeAGIDIQA5AgMhAEUCAx4BAD4DIQBhAyYALQIDMgA1AgMuAQAtAgMiAGoDKgEiA0IBJgc+AQQVBgMpAG4D/xYXMgBxAgP/WgEAdQID/1IBAH0CA/9KAQCJAgP/PgCWA/85AJkDOgUGBz4TPg8+AJ0DNgEADQIDMgEADQIDNQANAgM1AJ0CAy4BABUDLgEAFQIDLgAVAgMxAKIDLQAeAykAHQMqAQAZAy4BAKIDLgAeAykAHQMqAQAaAy4ApQMuAQAaAykAHQMqAB4DLgClAgMtABkDKQAdAyoAGQIDLQClAgMtABkDKQAdAyoAGQMuAQCqAy4AGQMpAB0DKQAZAy4ArQMuABkDKQAdAykAGgMuAK0DLgEAGgMlAB0DKQAaAy0ArQMxABoDJgAdAykAFQIDLLYDLQAaAyYAHQMmABkDLgC2Ay0AGQMmAB0DJgAZAy4AtQMuABkDJgAdAyYAGgMtALoDKgAZAyYAHQMmABoDLL4DKgAZAyYAHQMlABoDKgC+AyoAHgMiAB0DJQAaAyoAvQMtABoDIgEAGQMlABUCAykAvQMtABoDIgEAGQMkGQMtAMIDKQAaAyIBABkDIgAZAyoAxgMqABoDIgEAGQMiABkDKgDGAyoBABYDIgEAGgMiABoDKQDFAy0AFQMiAQAaAyIAFQIDKQDFAgMpABUDJQAaAyEAFQMqAQDFAgMqABUDJQAaAyEAFQMqAM4DKgAVAgMhABUCAyEAFgMpAM0DKgAaAyEAFQIDIQAWAykAzQMsGgMhABUDIgAbKgEAzQIDKQAWAyEAFQMiABUDKgDWAykAFgMhABUDIgAVAykA1QMqABYDIQAVAyIAEQIDKQDVAyoBBAkCAyEAFQMiAA0CAyzeAy4TJgEAEgMmDzIA3QNuAQ4DbOYD7QDlAgPmAO0CA90A+QIDzgEA/AECB74BAPwZAgeaCQD8MQYHegkI/EkmISz8/Pz8/Pz8/Pz8/Pz80",
  "dairy": "Pz8/Pz8/Pz8/Pz8/Pz8kQz8xQIHCgEA/LoDHQD8rQIDIgD8qQMtAPyhAgMtAPydAgMuAQD8mQM2APyeAzIBAPyaAzUA/JoDMgEA/JkDMgD8nQMyAPyiAy4A/KEDLgD8oQMqAQD8oQIDJgEA/KYDJgEA/KYDJgD8qQMlAPypAgMeAQD8rgMeAQD8eQYYDQMeAQD8aQYHIgAOAxoA/GEGBy4BAAkDHQD8EQYPEhtFAAkDHQAOCQTlBgOKAA4DGQANAw4FANUCA3YFGAkDGgANAx4BAMUCA2oFBC0DGgANAy0AuQIDZgUAOgMWAA0CAzIBAK4DZgEAQQMZAA4DOgEApgNiAQA5DxkAEQYHNQCeAyoBCBUQJQYHMgApBgMpAJYDJgEAVQIHQQA1AgMkkQMlAFUCA1IBADUDIQCNAyEAUQIDYgA1Ax4AjgMdAE0CA24BADIDHI8eAE0CA3YAMQMdAIseAEoDIgUqAyYALQMdAIseAEIDGgEEQQYPBgAtAx0Aix4APgMSAQRhCDIDHQCKAx0AOQIFBK0DII4DIQD1AyIAjQMmAO4DJQCSAyoA3QIDKJUDLgEExQYDLQCZAgMyAQStAgc1AKEDPgEIkQYDPgCpA0YJBG0KB0YAsQIDVgkYDSILVgEAvgN6E34BAMUD/wYAzQP/BgDNA/8GANID/wEA0gMaB7YHHQDSAxkAAQYDngEEBxzWAxkAEQYLcgUEEQMc1QMaACUKEy4RDCEDGgDVAxoAQTRBAxoA1QIDFgC+AxkA2gMWAQC6AxkA2gMZALoDGQDaAxkAtQMdANoDGQC1AxoA3QMaALUDGgDdAxoAtQMaAN0DGgC2AxkA4gMWALYDGQDiAxkAsgMZAOIDGQCtAxoA5QMZAK0DGgDlAxkArQMaAOUDGgCuAxkA5QMaAEEGFQBGAxkA6gMWADkCAyIBAD8c7gMYMQIDMgA1AxzuAxkAKQIDOgEAKQMeAO4DGgAhAgNKAQAdAyIA7QMdABUGA1YBFgMlAO0DIgUKB2oHMQDtAgPhAPID3gD2A94A9gPeAPUD3gD1A90A9QPdAPvc/9z+A9j+A9YA/QPWAP0D1QD9A9UA/AID0QD8AgPOAPwFA80A/AoDxgEA/A4DwQD8EQIDuQD8GQIDrgEA/CUCA54BAPw1AgeGBQD8SQYLYgUE/Glg/Pz8/Pz8/Pz8/Pz8/Ng==",
  "dog-food": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PxhGPyxBgMeBQD8oQIDMgEA/JECA0IA/IkCA0oA/IEDVgD8eQNeAPx2A2EA/G4DZgD8bgNpAPxlA20A/GYDbgD8YQIDbgD8YQNyAQD8WQIDdQD8WQN5APxaA3YBAPxWA3oA/FECA34A/EkCA4UA/D0GB4j8NQYDlgB9BhEEiQIHmgEAcQIHJgEAbQYHpQBtAgM6AQBVBge2AQBlAgNCAQBJBgfCAQBdAgNOAQA1BgPZAFUDXQAhBgfqAQBOA2IBAAkGB/4ASQNuD/8NAEECA/+OAEID/5UAPgP/lgA5A/+dADUD/50ANQP/nQA1A/+dADUD/50ANQP/nQA1AgP/mQA6A/+WAD4D/5YAPQID/w4LcgBFA/oFCAkCA2kASgPuAQQdAgNiAE0CA9YFBDYDWgEAUQIDwgUESQNSAQBZAgO2BQRVAgNGAQBmA6YBBGkCAz4AcQOSBQCFAgciBQB2A4oBBJUGGQR5A4IBBPxKA34BAPxSA3YBAPxVA3kA/FkDdgD8XQN1APxdA3IBAPxdA3IA/GEDcQD8Z24BAPxmA2oA/GkDaQD8aQIDYgD8cQNeAQD8dgNZAPx5AgNRAPyBAgNGAQD8jgM+AQD8lQIDLgEA/KUCBxoBAPy9EPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pxg=",
  "drinks": "Pz8/Pz8/Pz8/Pz8/Pz8cRT8tQoHEQD8mQoHLPyJBgdBAPx5AgNVAPx2A1z8dQNaAQD8dgNKCQT8ezoJCPyFAyoFCPyaAx4FAPyuAxYBAPy1AxoA/LoDGQD8ugMZAPy1AxoA/LoDGgD8ugMZAPy1AxoA/LkDGgD8ugMZAPy1Axz8ugMaAPy6AxoA/LUDHQD8tgMaAQD8RQZnIkEE9gPiBQDmA+4A4gP2ANkD/QDWAxbPFgDRAxUAzgMVAM4DEgDWAxIAyQMSAQDVAxUAxgMSAN4DEgDHFQDdAxIAxxUA3gMUxx7bFgDGA/8OAMUCA/8GAQDJAgP+AQDVBgPmAQTlA+UA8gPhAPID4QDyA94A9gPeAPYD3gD1A90A9QPdAPUD3QD1A90A9QPaAP4D1gD+A5ofGgD+A4oFBB0CAxEA/QOCAQAxAxEA/QN6AQA6AxEA/QNuAQBGAw4A/AECA2YBAEUCAw4A/AYDXgEATQMRAPwGA1YBAFUDEQD8BgNKAQBhAxD8CQMSCxoJAGoDEPwJAxEAASB2Aw4A/AkDEgCeAw4A/A8SAJkDEgD8DxIAmQMSAPwPEgCaAxEA/A4DDgCaAxEA/A4DEQB9FgMOAPwSAxEAbQIDMgD8EgMRAGECBzoA/BEDEQBZAgNFAPwRAxIAUQIDTQD8EQMSAEkCA1T8GgMQQQIDWgD8GgMQOQIDYgD8GgMRACkCA24A/BkDEgUeB3UA/BkDIguJAPwZA7YBAPwftgD8IgOyAPwiA7EA/CIDsQD8IQOxAPwhA7D8JQOuAPwlA64A/CoDqgD8KgOpAPwqA6kA/CkDpgEA/CkDpgD8LQOmAPwtA6YA/C0DpQD8M6UA/DOlAPwzogD8NgOdAPw1AgOY/EIDjgEA/EWM/Pz8/Pz8/Pz8/Pz8/Mg==",
  "eggs": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PxxBiEE/J0GByoBBPyNAgdCAQD8gQIDTgEA/HUCA14BAPxpA2oBAPxiA3UA/FUCA34A/E0CA4UA/EUCA4oBAPw9A5YBAPw1AgOaAPwxA6YA/CkCA6kA/CECA7D8IgO1APwZA70A/BECA74A/A0CA8UA/AoDygD8BQPOAQD9A9IBAP4DzgEA/QPKAQD8AQIDxgEAMRyyA8UALQILGgUAoQPCAQAlAgM6AQCVAgO+ACUCA0oBAI0DugEAIQIDVgEAigO2AQAdAgdeAQCBA7YBAB0CA20Af7YAIgN5AHYDsgAdAgOBAG0DsgAdAgOGAG4DrgEAGQIDjQBlAgOqAB0DlgEAYQOtABkDnQBdAgOmAB4DogEAWQOpABoDqQBaA6YAGQOuAQBRA6YAGQO1AFIDogEAFQO6AE0DogAZA8BOA6EAFQIDwQBKA54AGgPFAEUDngEAFQPKAEUDnQAVA84ARgOaABvVAD0CA5YBABYD1QA9A5oAFQPaAD4DlgEAEQID2gA+A5UAFgPeAD4DlBUD5QA1AgORABECA+UANQOSAQARA+kANQORABYD6QA1A44BABED7QA1A44AFgPtADUDigEAEQPxADUDigEAEgPxADUDiQARA/UANQOJABED9QA1A4YBABID9QA1A4YAEQID9QA1A4YAEQP5ADUDhQARA/kAOgOBABID9gA+A34AEQID9gA9A34AEQID9gA9AgN6ABED+QBCA3oAEQP5AEEDegARA/YAS3oAEQP2AEoDdgARA/UASQIDcgARA/RRA3IAEQPyAFYDbgARA/IAVQIDbBECA+0AWgNtABID6gBiA2oAEQPpAGEDagARA+YAaQNmAQASA+EAbQIDYQARA94AdQIDXQARA90AfgNaAQASA9UAhgNZABED0gCNAgNSAQASA8oAlQIDUQARA8kAnQIDSgEAEQPBAK0CA0QVA7kAuQYHLgUAFgOuAQDNMCEDpgEA/C4DngEA/DUDlQD8QQIDhgEA/E0CA3YBAPxdAgNiBQD8aQYDUgUA/H0GBy4JBPyZChkI/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/FA==",
  "fish": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PylBiEA/JkCBzYA/I4HRQD8fQIDUPx5AgNWAPxxAgNeAPxtAgNhAPxlAgNmAPxqA2kA/GECA2oA/GECA20A/FUCB3UA/EkGA4YBAPw+B5YEhQIJAI0CA64BAHECAxEAhQO+AQBlAxkAfQPOAQBVAgMdAHUCA9YBAE0DJQBxA+YARQMmAQBuA/EANQIDKgBpAzoAAQIDsgEAKQIDLQBlAz0ABQIDsgAlAgMxAGIDQgAOAx4HjQAZAzYAYQNJAA4DGgABAgOJABECAzYAXgNOAA0DGgEABgMWB2kACQM9AFkDVQAOAxkABQMWAAIDaQABAz4AWQNZAA0DGgAJAxUAAQNqA0EAVQNeABIDFgAOAxEABQOsVQIDJgEKAyIAEgMWAQAJAxIACgOoVgMlABEDHgARAxkADxIADgOiAFEDJgAbHgEAExkADgMRAAoDoQBNAyoAGgMdABMZAA4DEQAJA54AUgMqABshABIDFQAOAxEACQOeAE0DLgAVAyEAEgMWAA0DEQAOA5kATgMyABIDIQASAxYADQMRAA4DmQBJAzoBBgMmABYDFgANAxEACQIDmgBJA3IAFxkADgMRAAkDngBJAgNuABcZAA4DEQAJA6EASgNuABEDGQAPFQAKA6IASQIDaQARAxYADQMSAAkDqE0DZgEAEgMWAA4DEgAFAgOpAE0DYgARAxkACQMVAAECA60AUgNdABEDGQAFAgMVBgNmAQIDPgBRAgNWAQANAgMWAAoDGgNqAAUCAz0AVgNRABIDGQABAgOKABIDOQBaA0oAEQMeC4kAFQIDNgBeA0UADQIDrgEAIgM1AF4DPgASA64ALgMxAGIDOgAJAgOtADYDLgBlAzYBBgOuAQA9AyoAbgPmAQBJAgMiAHECA9oAVQIDHgB5AgPGAQBlAgMWAH0CA74BAHECAw4AiQIDpgEAhQYBAJUCA5IFAPw9Bgd2BQT8VQILVgUE/HEKC0EA/JUDPgD8mQM8/J0CAzUA/J0CAzIA/KYDLgEA/KUDLQD8qQIDJQD8sQIDGgEA/L0GCQD8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8p",
  "frozen": "Pz8/Pz8/Pz8/Pz8/Pz9FPzBAgMOAQD8uQMdAPy1Ax4A/LYDHgD8tgMeAPy2Ax4A/LECAx4A/I0IFQIDHgAVDPxhAgMCBQANAgMeABIHCgD8WgMSAQAJAgMeAA4DFgD8UQMeAAUCAx4ABQIDHPxRAyIBBgMeAAECAyEA/E4DJgECAx4HKQD8TQMqA1UA/E0DggD8VgN6AQD8WQNyAQAxAO0ILgNqAQAtAgkA3QIDCgEAKgNiAC0CAxIA1QIDFQApAgNWAQAuAxkA0gMaAC0CA04BADMdANIDGgEALQNKADUDHQDSAx0AMQIDPgA5Ax0AIQxtCCIDHgA5AzYAPgMdABkCBwoBAF0CAwoBABoDHgA9Ay0AQgMdABECAxoAXgMWAQASAyBBAgMhAEECAx0ACQYDIQBVAyIBAAoDIQBBAx4ARQMhAAEHLQBWAyoBAAEDIQBBAx4ARQMhBgMxAFYDMgchAEEDHgBGAyIDOQBWAzYDIgBBAx4ARgNeAFkCA1oAQQMeAEYDVgEAYQIDWQA9Ax4AQQNSAQRtAgNRAD0DHgBBA04BAH4DTQA9Ax4AQQNGAQCOA0YAPQMeAD0CAz4BAJkCAz4BADkDHgA5AgM+AQCmA0IBADEDHgAxAgNGAQSdAgNGAQAtAx4ALQIDUgUAiQIDWgQlAx4AJQIDZgUAdQIHZgEAHQMeAB0CA3oBAGUCB3YBABUDHgAZAgOCAGECA4UAEQMeABECA40AWQOSBQAFAx4ACQIDOgECB0kAWgNKAQYDPgUHHgEGAzoBAAkGCzkAWgM+BQQFAgc+Bx4HOgUAGQYHLgEAWQMyBQAdAgeeAQAxBgcdAGIDIgEENQIDjgEASQYHBgEAagMOBQRJAgN+AQBdCHUCBQhVBgNyAQD8XQIHYgEA/HECA1IBAPx9AgNGAQD8iQNGAQD8gQIDUgEA/HECA2IBAPxmA3IBAFkCCQThAgN6BQBFBgcOAQBxCFUCA44BADUCAyIBAGECAxIBAEEHngEAHQYDMgBiAx4FBC4HNgceB0IBAAkCCzoAXQMuAQQdAgM6AQceAQYDPgEGB0YAXQM6AQANAgc6AAUDHgAJAgORAF0DRgECAzoBAA0DHgARAgOCAQBmA4YBABEDHgAZAgNyAQRpA34BABkDHgAdAgNmAQR1AgNyAQAdAx4AJQIDVgEAjQIDXgEAJQMeAC0CA0YBAJkGA04BAC0DHgA1AgM+AQSdB0YBADEDHgA9A0IBAJkCAz4BADkDHgBCA0YBAI4DRQA9Ax4AQgNOAQB9AgNJAD0DHgBBA1YBAHECA00APQMeAEEDXgBlAgNVAD0DHgBBAgNdAF4DWgBBAx4ARgMiBzIAWQNeAEEDHgBGAx4AAQIDLgBaAzIBAgMeAEEDHgBFAyAJAgchAFoDKgEAAQIDHQBBAyEAQQMhAA0CAxoBAFoDIgEACQMhADkCAykAQgMdABoHCgEAXQMeABEDID4DMQA+Ax0AHQIJAGYDEgEAFQMgNQIDOgA5Ax0AnQIJAB0DHgAxAgNCADUDHQDSAx4ALQNOAQAzHQDSAx4AKQNWAQAuAxkA0gMdACYDYQApAgMSANUCAxYBACIDagAtAgkA3QIDDgAmA3IA/CECCQAmA3oA/FYDgPxRAgOBAPxNAykHHgECAyUA/E0DJgABAx4ABgMhAPxNAx4BAAUDHgAJAxoA/FYDFgEACQMeAA0CAxEA/FoDDgARAx4AFQIJAPxhDBUDHgD8tQMeAPy1Ax4A/LUCAxoA/LUDHgD8tQIDGgD8ugMaAPy5AxkA/L0CAwoBAPzFDPz8/Pz8/Pz8/Pz8/Pz8C",
  "fruit": "Pz8/Pz8/Pz8/Pz8/Pz8ZSD8qQILIgkE/IkCA04BBPxxAgNhAPwhCDoDagD8GQIDCQAtA3IA/BUDFgAmA3YA/BYDGQAeA3YBAPwRAgMaABoDeQD8GgMdABIDegD8IgMaAA0DfQD8IQMdAAUCA3oA/CoDGgAGA3oBAPwpAxoBB30A/DIDGQIDeQD8NQMaA3kA/DkDlQD8QgOKAQD8RgOGAPxNA4EA/FEDegEA/FUDcgEA/F0CAxYLPgUA/GUCAxYAAQYLIgUA/G0HGgEAFRT8cQYHJgUA/JYHPgEA/IUDUgEA/HoDWgEA/G0CA2IBAPxlAgNtAPxiA3T8XQN6APxaA30A/FEDggD8UgOFAPxPigD8SQOKAPxKA4z8RQIDjQD8QQORAPxCA5IA/D0CA5IA/D0DmQD8OgOZAPw7ngD8NgOg/DECA6EA/C4DpgD8KQOtAPwmA64A/CEDtQD8GQO9APwRA8IBAPwJA8oBAPwGA84A/AID1gD6A94A8gMuBQuhAOkDLgEADgOeAOUDLgAVA6IA3QIDKQAeA6EA2gMqAB0DpgDVAykAIQOpANMqACEDrgDOAyYAIQO2AMUDJgAhAgO2AQDCAyUAIgO9AL0DJgAhA8IAvgMkIQPJALUDJgAiA8kAtgMlAB0DzgC2AyIAHQIDzgCxAyYAHgPVAK0DJQAZA9kArQMlABkD2QCuAyQeA9oArgMkGQPeAK4DIgAZA94ArgMiABoD3gCuAyQaA94ArgMkGgPdAK4DJQAWA90ArgMlABYD3QCuAyYAFgPdAK0DKQANA94AsQMqAQAFAgPdALYDKgUCA+EAtQP/GgC//xkAvgP/EgDBA/8RAMYD/woAyQID/wUAzQP/AQDWA/oA3gP1AN0CA+0A5QID5QDyA9oBAPkCA80A/AoDwgEA/BECA7IBAPwhAgNGBQYHQgEA/DEGAyoFAB0GAyYFAPxFKDUk/Pz8/Pz8/Pz8/Pz8/NQ==",
  "garlic": "Pz8/Pz8/Pz8/Pz8/Pz8ART8uQIHFgUA/KUCAy4BAPyaAz4A/JEDRQD8iQNNAPyFA00A/IUDTQD8hQNNAPyFA00A/IUDTQD8hQNNAPyFA00A/IUCAx4HIQD8hQIDHQYDHQD8hQIDHQACAx0A/IUCAxoBAAIDHQD8hQMeAAYDHQD8hQMeAAYDHQD8hQMeAAUDHQD8hQMeAAUDHgD8hgMeAAUDHgD8hgMdAAUDHgEA/H0DIQAKAx0A/H4DIQAKAx4A/H8lAAoDIPx5AyIADQMhAPxxAyYADQMiAQD8bgMlABMmAPxqAykAEgMmAPxhAywWAykA/FoDLgAVAy4A/FIDMgAVAzIA/EUCAzUAGgMyAQD8NQIDOgAdAzoBAPwqA0EAHQNCAQD8GQIDRQAiA0IBAPwNAgMyAxIAJQNKAQD9AgcuAQIDEQAqAxECAzIBAPECAzIBBxIALQMSAQc2AQDhAgMyAQABAxUAMgMSAAECAzYA2gM2AQABAgMSADUDFQAFAzYBAMkCAzIBAAoDEgEAOgMSAAkCAzUAwQM2AA0DFQBDFQANAgMyALoDMgEADQIDEgBFAxUADQIDMgEArgMyABYDFQBKAxIAFQIDLgEAoQIDLgEAFQMWAE0CAxEAGgMxAJkCAy4AHgMSAQBRAxIBABoDMQCWAy0AHQMVAFsWAB0CAy0AiQIDLQAdAxYAXQMVACIDLQCBAgMqAQAiAxUAYgMVACEDLQB+AyoBACEDFgBlAxYAJQMqAQB2AyoAJQMZAGoDFgAlAyoAcQMqACoDFgBtAxkAJQIDJgBpAyoAKgMZAHIDFgApAykAZgMmACkDGgB1AxkAKQMmAGEDKQAqAxkAegMWAC4DJQBZAgMlACkDGgB9AxkALgMiAQBVAyYALgMZAIIDFgAtAyUAUQIDJQApAgMWAQCCAxkALgMiAFIDJgAuAxoAhQMaAC0CAyEATgMiAQAvHQCKAxkALQMiAEkDJQAtAx0AigMZAC0CAyBKAyIAMgMaAI0DGgAyAyEAQQMlAC0DHQCNAgMZAC0DIgBBAyQxAx0AkgMZADIDHgBCAyIAMgMaAQCSAxoAMgMhAD4DIQAyAxoAlQMaAQAtAyEAPgMhAC0DHgCVAx0ALQMiADkDIgAxAx4AlQMdAC0DIgA5AyIAMQMdAJseADIDHgA5AyIAMgMdAJseADIDHgA5AyIAMgMdAJseADIDHgA5AyIAMgMdAJseADIDHgA5AyIAMgMdAJseADIDHgA5AyIAMgMdAJseAC0DIgA5AyIAMgMdAJseAC0DIgA5AyUALgMdAJUDHgAtAyIAPgMhAC4DHQCVAx4ALgMhAD4DIgAuAx4AlQMdAC8lAD4DJC4DHgCWAx0AKQMiAEEDJgApAx4BAJIDHQAlAgMhAEYDJQAlAyEAjQMhACYDJEkDJgAlAgMdAI0DHgAlAyYATgMmACYDHgCOAx4AIQMmAQBNAykAIQMhAIUDIQAdAgMmAFYDKQAdAyIAhgMhABkCAyYBAFUCAyoBABoDHgEAfQMiABUCAy0AXQMyAQARAyIAfgMhAA0CAzIAZQM2AQQKAyEAdQMiAAUGAzYAbQM+BQciAHclBgc6AHUDcgBuA24AfQIDbQBmA2oBAIUCA20AXQNqAQCRAgNpAFUDZgEAoQIDZgEAFQINABUCA2IBALEGA14BDgcWAQ4HXgEAxQIH8gUE3QoflhkI/B0DjQD8SgOGAPxSA30A/FkDcgEA/GECAyoPKgEA/HECGQARAgsKBQD8iQgpEPz8/Pz8/Pz8/Pz8/Pzk=",
  "grapes": "Pz8/Pz8/Pz8/Pz8/PztAPzRAg0A/MIDFgEAVQYHFgkE/CEDIgEARQIHNgUE/BIDKQA5AgNOBQD8BQMyAC0CA2IBAP0DNgAlAgNs/QIDNQAdAgNw/AECAzUAFQN1APwNAgMtAA0DdgD8GQIDJgAJA3YBAPwdAgMlAAYDdQD8KQMiAAEDdgD8MQIDHgd1APw1A5kA/D0DkgD8RgONAPxFA4kA/EkDhgD8UgN9APxVA3oA/BEQMQN1APwJAgcSBQAlAxoHSgEA/AUCAyoAIQMWAQYDPgUA/AUDNgEAGQIDEgEABQIDMgEA/AkDQQAVAgMSABECBxYFAPwRA0YBABECFQAdGPwVA04A/IYDUQD8g1YAHRD8SQNSAQARAgcSBQD8PgNRAA0CAyYEGQYZAPYDTQANAgMyAQAOAyYBAO4DSgANAz4BAAkDLgDqA0kACQIDQgAOAy4A5gNGAA4DSQAKAzIA4QNFAA9OAAkDNQDdA0UACQNRAAUDNgDiAz4ADgNRAAoDNOEDPgAOA1EACgM1AOIDOgAJA1UACgM2AL0QEgM2AAkDVQAKAzYAsQIHFgAOAy4BAA4DUQAFAzoArgMmAA0CBxoBBBIDTgAJAzoApQIDLgEADRwdA00ACgM5AKEDOgEAT0oADgM5AJ0CAz4BAEoDRQAJAzoAogNKAB0GCQQOAzoBAA89AJ0CA0oAEQYDGQAJAgMyAQAOAzoAoQNKABECAyUADgMqAQASAzYApgNJAA4DLgEADQIDFgEAIQMuAKoDRgANAzYBABEULQIDIgCuA0UACQM+AQA5AgUADQIDFgEAsgNCAQAKA0YAKQYDDgEADRC+A0IAD04AEQoHHgEA3QNCAAkDTgAOAzYBANkCAz0ACgNNAAkDPgDdAz0ACgNNAAoDQQDeAzkACgNMCQNGAN0DOQAKA0oACgNI4QIDMQAJA0oACgNI5QIDKQATSQALTO0CBxIBBBYDQgAPTPkQIQIDPQAPSgD8NQIDNgASA0UA/BEGCQANAzIAFgNCAPwNAgMVAA0CAyIBABkCAz0A/AkDIQARAhkAJQM6APwJAykAGQg1AzIA/AkDMgA5DBEDKgD8CQM9ACUCBw4BABIHEgUA/A4DQgEAFQIDIgEADRj8FgNIEgMuAQD8OQNKAA4DOQD8NQNKAAoDQQD8MQNJAAtGAPwxA0YACQNJAPwtA0YACgNJAPwtA0YACgNJAPwyA0IABQNNAPwxA0IABQNNAPw1AzoADgNGAPw+AzIAEgNGAPxBAyoAFQNFAPxJAgcOBQAeAz0A/FUQKQIDNgD8hQARAgMuAPx5AgcJAA0CAyIBAPxtBgcaAQANAgsCCQD8cQMxABkA/H0DOgEA/JdCAPyRA0UA/I4DRQD8jgNGAPyOA0YA/I4DRQD8jgNFAPyOA0IA/JEDQgD8l0EA/JUDOQD8nQMxAPylAgMiAQD8sQILAgkA/MUI/Pz8/Pz8/Pz8/Pz8/PxM=",
  "groceries": "Pz8/Pz8/Pz8/Pz8/Pz8CSz8oQYDLgUA/I0CA0YBAPx9AgNWAQD8bQIDZgD8YQIDcgEA/FECA4EA/EkDVQIHKQD8QQNaAQABAgMlAPw6A2IBAAUDIgD8NQMqAQAFBgMlAAUCAx4A/C0CAyIBABkCAx4BAAoDHQD8KgMiACoDHgAOAxoA/CUDHgEAMQMdAAkDHQD8HQIDHQA5AxoADgMaAPweAx0AQgMZAAkDGgD8GQMeAEUCAxYADgMZAPwWAxoBAEkDGQAJAxoA/BcdAFIDFgAJAxoA/BEDGgBWAxYADgMY/BIDGQBVAxYBAAoDGQD8CQIDFgBeAxUACgMZAPwJAxoAXgMVAAkDGQD8CQMZAF4DFgAJAxkA/AkDGQBeAxYACQMZAPwKAxYAYgMWAAkDGQD8CgMWAGIDFgAJAxkA/AoDFgBiAxYACQMZAPwKAxUAYgMVAAkDGQD8BQMZAGIDFQAJAxkAxQYlAAkDGQAJFi0CCxkACQMZAAkCJQCFAy4ACQMZAAoDbgAJAxkACgMpAIIDLgAKAxkACgNuAAkDGQAKAykAggMuAAoDGQAKA20ACgMZAAoDKQCCAy4ACgMYCQNxAAoDGQAFAy0AfQIDLgAKAxgJA3EACgMZAAUDLgB9AzIACgMWAAkDcQAKAxkABQMuAH0DMQAKAxYACQNxAAoDGQAFAy4AfQMxAAoDFgAKA3EACgMZAAUDLgB+AzEACgMWAAoDcQAKAxYACQMuAQB6AzEACQMSAQAKA3EACgMSAQAKAzEAegMxADYDcQA2AzEAdQM1ADYDcQA2AzEAdQM1ADEDdQA2AzEAdQM2AQANHgN2AQARHzUAdgM6H5IrQgB2A/9eAHf/YgB3/2IAcQP/YgBxA/9iAHED/2UAbgP/ZQBuA/9lAG4D/2YAaQP/agBpA/9qAGkD/2oAagP/agBqA/9sagP/bGoD/20AYQP/cQBhA/9xAGED/3EAYgP/cgBiA/9yAGP/dgBj/3YAXQP/dgEAWQP/eQBZA/95AFoD/3kAWgP/eQBaA/95AFUCA/95AFUD/34AVQP/fgBVA/9+AFYD/34AVgP/fgBWA/+BAE0D/4UATQP/hQBNA/+FAE4D/4UATgP/hgBOA/+GAE//igBJA/+KAEkD/4xJA/+MSgP/jQBGA/+NAEYD/40ARgP/jQBGA/+NAEYD/4xKA/+KAEoD/4kAT/+GAFED/34BAFUD/3YBAF0D/24BAGkCE8IXZgUEhcgNbPz8/Pz8/Pz8/Pz8/Pxk=",
  "hot-sauce": "Pz8/Pz8/Pz8/Pz86QYPChEAJQT8aQIDPgAfBgEA/GNKABUDDgD8WQNMFgMSAPxWA00AEgMWAPxSA00AEx4A/E4DTQATIQD8SgNNABMhAPxKA00AEgMeACEGAQT8EgNNABIDIBUCAxT8EgNNABEDIA0DIPwRA0wbIAoDJPwVAgU6AQAaAxoABgMmAPwZBDUAJxkAAgMpAPwaAwIvCQAhAxQCAyoA/B4DPQAlAw0HLQD8HgM9ACoDBgACAykA/CIDPQAtAgABAyoA/CYDCAEDKQA6AyYA/CoDBQAGAyUAOyIBAPwuAwUABgMlADUDGgEA/DYDBQAGAyUAORj8PgMFAAYDJQD8lgMFAAYDJQD8lgMFAAYDJQD8lgMFAAYDJQD8lgMFAAYDJQD8lgMFAAYDJQD8lwkABgMlAPyXCQAGAyYA/JcJAAYDJgD8kQMJAAcqAPySAwgLLQD8iQMKAAsuAPyKAwkABQMxAPyCAw0ABQM1APx6Aw4ACgM6APxtAxUAC0IA/GUDFQAJA0YBAPxZAxUAD1EA/FEDFgAOA1UA/EkDFgANA1oA/EUDFgATYgD8QgMSABIDZQD8OQMVAA4DbPw6AxEADgNyAPwxAxIADQN4/DIDEQAPfQD8LxQOA34A/CkDEgAPggD8KgMSAAkDhPwqAxQKA4UA/CYDGgONAPwmA60A/CexAPwnsQD8Jw4BigMNAPwnCgCWAwUA/CcJAJUDBQD8JwkAcgQZAwUA/CcJAHIDAgAVAwUA/CcJAHcEFQMFAPwnCQBxAwQVAwUA/CcJAGEIAgMCABUDBQD8JgMFAGIDEgAVAwUA/CcJAF0GAxEAEQMFAPwnCQBaAwYHEBEDBQD8JwkAVgMWCwIADQMFAPwnCQBRAx4BAgQNAwUA/CcJAFMpBA0DBQD8JwkATQMsEQMFAPwnCQBPMBEDBQD8JwkASQMwEQMFAPwnCQBFAzIAEQMFAPwnCQBGAzEAEQMFAPwnCQBBAzIAFQMFAPwnCQA9AzUAFQMFAPwnCQA/NgAZAwUA/CcJADoDMgAdAwUA/CcJADYDNQAdAwUA/CcJADIDNQAhAwUA/CcJAC4DMgEAJQMFAPwnCQAqAzIALQMFAPwnCQAmAzIAMQMFAPwnCQAiAzEANQMFAPwnCQAeAy4APQMFAPwnCQAZAyoBAEEDBQD8JwkAGgMiAQBJAwUA/CcJABoDFgEAVQMFAPwnCQAdAgUEYQMFAPwnCQCWAwUA/CcNAI4DCQD8JxIBBHUCAxEA/CciCRApEg8dAPwnsQD8J7EA/CexAPwmA60A/CYDrQD8JgOqAPwpA6oA/C4DpQD8LQOiAPw2A5oA/D4DkgD8RQIDhQD8UQIHagUA/GkORQj8/Pz8/Pz8/Pz8/Pwg=",
  "ice-cream": "Pz8/Pz8/Pz8/Pz8/Pz9GPytBgsaCQT8jQIHPgUA/HkCA14BAPxlAgNuAQD8WQIDdgUA/EkCA4YBAPxBA5YA/DkCA5oA/DEDpgD8KQOuAPwhA7UA/BkCA7kA/BYDvgEA/A0DxgD8DgPJAPwGA9D8AQPVAP0D1gD+A9kA9QPeAPUD3gD2A+EA8gPlAOkD7gEA4QP1AN4D+gEA0QID/gDNAgP/BQDFA/8RAL4D/xYBALUD/x0AsQP/IgCtA/8pAKoD/ykApQID/yoApQP/LgCmA/8uAKYDmhd6AKeWAQARAgN2AKeSAQAeA3EAp0YBDgMuAQAmAx0GA0EApz4BABECAykAKQMZAAkDOgCqAzkAGQMmADIDFBIDNQCqAzYAIgMhADEDEgARAzIArQM1ACEDHgA1AgMNABUCAyUAtgMuACUDHQAZABoDCgAdAgMdAL4DJgAuAxYAFQIDBQARAgMCAQAmFQDJAx4AMQMVABECAw0AFQT8FQIHCgEAOgMOABYDEgD8PQwdAgQZAgUAGxYA/GoDCgA9AxkA/GEDEQA6AxkAMQIBBPwZAgMSADUDHQAyAwYBDPwBAgMaAQAyAx0ALgMaAPkCAyYALgMhAC4DGgD6Ay0AJgMlACkDHQD6AzIBABEGAykAKgMaAP0DOhcyACoDGQD8AgOFACEDGgD8BQOGACIDGQD8C4oAGgMc/A4DigUOAx4A/A0DkgslAPwSA0oLZgD8FQMeAQcdAAIDZQD8FQIDGgAFAxoBAgNiAQD8GQMaAAoDPgc9APwiAxkACgM2AAYDNgD8JgMaAAkCAzAJAgMxAPwlAx0ACQMtAA0DMPwuAxoADgMmABYDKgD8LQMcDQIDIQAVAgMlAPwyAxkACQIDHgAdAgMeAPw1AxoBAAYDIgAhAx0A/DoDGQAGAyIBABkCAxoA/D0DGgEHKgAaAx0A/EIDGgcuABEDHgD8RQNWAA4DHQD8RQNZAAUDHgD8TgM2Ax0GAx0A/E0DMgABAx4DHgD8VgMtAAUDPQD8VQMpAA4DNgD8XgMiABYDMQD8XQMhABUCAyoBAPxiAxoAHQMpAPxlAxoAIQMiAPxpAgMZAB0DIQD8bQMaAB0DIPx3HQAVAgMdAPx2AxoAFQMhAPx1Ax0ADQIDHgD8fgMaAQAKAx4BAPx9Ax4ABQMhAPyBAgMdBgMeAPyJA0kA/I4DQgD8kQNBAPyWAzoA/JkCAzIBAPydAzIA/KYDKgEA/KkDIgEA/LECAxYBAPy9FPz8/Pz8/Pz8/Pz8/Pz8A",
  "jam": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8bRaJGPwBCgvKCQjRBgf6BQDBAgP/DgS1AgP/HgEAqQID/yYBAKECA/8uAQCdA/82AJ4DOhWOGzYAmQMiBQzNCgMhAJYDHgEA8QMdAJECAxoA/gMaAJECAxoA/gMaAJECAxkA/gMaAJECAxoA/gMaAJECAx0A8QcdAJYDHgEMzRIDIQCVAy4RHGUeGzIBAJUDTkUGP1oAngP/MgEAnQID/y4BAJ4D/zkAkQID/0EAjgP/SQCBAgMiE9oJBgMlAHkCAyIBAAEWE5oVDAkCAyUAcQIDIgA1HlUgOQIDIQBpAgMiAPwVAyUAYQIDHgEA/B0CAyIAWQIDHgEA/CUCAyIAUQIDHgEA/C0CAyEATgMeAQD8NQIDIQBFAx4BAPw9AgMeAQA9AgMdAPxFAyIAPgMdADkEbQhVAgUAJQMhADUCAxoALQYDDgEAVQIHDgEAQQIDEgEAHQMdADUDGgEAKQIDHQBOAyEAOQIDHQAZAgMZADUDGgAlAgMqAEECAyoANgMmAQARAgMZADUDGgEAGQIDNQA+AzIALQMyARMdADUDHgEEAQYHQQAxAgM6AQAmA2kANQMmC04BACkCA0IBAB0DagEANQIDhQAhA1IAFQNuAD0DigEECQdiD3IARQOSC+oATgP/fgEAVQIH/2IFBGUGB/9WAQB5A8YHhQB9A74BAAUCA30AfQO+AA0CA3kAfgO+ABEDeQB+A74AFgN1AH4DvgAWA3UAfgOWARoDBQARAgMKE1EAfgOOAQAlABoFABUDTQB+A4YBAHUDSQB+A4IBAHkDSQB+A34AfQIDSQB+A3oBACEGAQBFAgNNAH4DeQAmAwkAOQIDVQB+A3YAJQMNADoDWQB+A3IBACUDCgA9AgNVAH4DcQApAwYAFQApA1UAfQNxAC0EEQIIKgNRAH0DbgBJAgwpA1EAfgNuAEkDAgUAKQIDTQB+A24ASQIFAAkEHgNNAH4DbQAZCDoJABoDTQB+A2oBABUCAwIANQIJABoDTQB+A2oAFQIDBgA2DQAaA00AfgNqABUDCgA2CQAZA1EAfgNqABUCAwIBACUEBQgeA1EAfgNqABkEJQIJACkDVQB+A2oASQIJACkDVQB+A2oASQIIKQNZAH4DagAtCBEEKQIDWQB+A2oBACYDBgBBAgNdAH4DagEAIQMKAEIDYQB+A20AHQMNAD4DZQB+A24AHQMKADkCA2kAfgNuACEIOQNxAH4DbgEAXQIDdQB+A3EAWQIDeQB+A3IAUQIDgQB9A3IBAEEGA4kAfQN2AQA1AgeQgQN6AQAlBgeWAIYDfgEECQYHpgCFA/9NAIoD/0YAjQP/RQCSA/8+AJUD/zoBAJkD/zIBAKED/yoBAKoD/yUAsQID/xYBALkCA/8KBQDFBgP2AQTVBgfiAQTtCgu2BQT8GToRXPz8/Pz8/Pz8/Pz8/Pz8/Pz8c",
  "lemons": "Pz8/Pz8/Pz8/Pz8/Pz8ETRJDPw9BgcuCQQxAgMOAQD8KQIDWgEAIQIDGQD8HQIDagEEFgMeAPwVAgN6AQANAyIA/BECA4YTIgD8CQPJAPwBAgPNAP0CA84A/QPVAPkD1QD5A9YA+QOuAyYA9QOpBAIDIQDxA6YBAAoDHgEA7QOmAQAJAyYA6QIDogARAyoBAOIDngEAFgMxANkDngEAFQM5ANYDmgAeAz0A0gORACEDRgDRAgN+BQAmA0oA1QYDagEEKQNRAOEGB0IFBDUDWQDtCikMQgNaAQD8ARRVA2IA/G0DGgdFAPxdBgMdAgNGAPkcMQYHJgACA0kA4QY5GgcyAQACA0oAzQYHnQABAgNNAL0GB6YBAAECA00AtQYDsgEAAQIDTgCtAgO+AQABAgNOAKUCA8YACgNRAJkCA84ACgNRAJYD1gAKA1IAjQPdAAkDUgCFAgPhAAkDUgCBAgPlAAkDUgB9Az4PnQAOA1B5AzYBBA0DmgANA1B2AzIBAB4DlgANA1ByAzEAJQOWAQAOA0xuAy4BACoDmQANA0xqAy0AMgOaABIDRgBlAy0AMQOeABEDRgBhAyoBADEDpQASA0IAYgMmAQAtAgOpABECAz4AXgMmADIDsgAVAz0AWQMmAC0CA7YAGgM5AFUDJgAtA8EAFQIDMgBaAyIAKQIDxQAZAgMtAFUDJQAqA8kAHQMtAFYDIgAlAgPNACIDJgEAUQMiACUD1QAlAyIAVgMhACECA9YAKQMdAFEDIgAmA9kALQMWAFYDICYD3QAxAgMNAFciACED4QA6AwYAVQMhAB0CA+EAPQRaAx4AIgPlAJ0DIQAeA+kAnQMhABkD7QCeAx4BABoD6gCiAx4AGQPuAJ0DIgAaA+4AnQMiABUD8QCdAyUADQP1AJ4DKgEGA/YAogP/MQCiA/8xAKID/y4ApgP/LQCmA/8qAKoD/yoAqgP/JgCuA/8lAK4D/yIBAK0D/yEAsQP/HgC1A/8dALoD/xYAvgP/EgEAvQP/EQDGA/8JAMkD/wUA0/8CANYD+gEA1QP2AQDeA+4A5gPqAQDlA+YBAOoD4gDyA9oBAPYD1gEA9QPWAQD5A84BAPwCA8oBAPwGA8IBAPwNA7oBAPwVA7IBAPwiA6YBBPwlAyYFDgdSAQT8NQIDDgUEHQYLJgkE/E0QOSz8/Pz8/Pz8/Pz8/Pz8/EA==",
  "lettuce": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PzdAgcOBQT8qQIDKgEA/J4DOgD8kQIDRQApBhUE/DECA04BABEGByYBBPwhAgNaBQILOgEA/B4DugD8FQPCAPwSA8YA/AoDzgD8AgPVANEGB/jJAgP/CQDBAgP/DgC9A/8YuQID/xkAtgOiBQoHXgCxA5YBBCEGA1EArgORADkCA0oAqQNCA0YBAEECA0oAoQNCAQIDPQAdEB0DTQSNAgNFAAIDOQAVBgMSBQAVA1IBAIIDTQABAzUAFgcmABYDVgEAcQNSAAUDEgMWAQARAgMyAQANAgNaAGkDVgAKASgVAgM9AA0DXgEAXQNaAE0DRgEADgNeAF4DWgBKA04ADQIDXgBVA1oBAEECA1UADQYDWQBSA1kAFQYJEgdgGQYDTgBNA1kAEQIDkgAhB0kASQNWABECA5oBACECA0IASgNVAA0CA6YBBBkCAz4ASgNSABIDtgUAFgM8SgNSAA0DxgEADQIDOEoDUQAOA80ADQM4SQNRAA4D0QAOAzRJA1EACQPWAQAKAzRJAgNNAAkD2QAJAzIATgNKAA0DigEHQgAOAy4ATQNJAA4DSgECAy0ABQNCAQAKAy0ATQNGABIDSgAGAyUACgNFAAoDKgEAUgM6AQARA04ABQMhAAoDSQAKAyoAVgM2AQAWA04BAAYDGQAJA00ACgMpAFEDMgEAGgNVAAYDFQAOA00ACgMpAFEDLgEAFQIDWQAFAxIADgNOAA4DKQBNAy4BABECA2IACw0ADQNSAAkDLgBJAgMtAA0CA2oACgMGAA0DVQAJAy4BAEYDLgANAgNxAAUDAgASA1IADQMxAEcxAAkCA3UABQIBAA0DVgANAzIAQQMuAA4DeQAJABIDVgANAzUAPgMtAAkDfQAdA10ADgMyADkCAy0ACQN+AB9hAA0DMgA5Ay4ADgN+ABoDYgASAzEANQMuAA4DfgAVA2oAEgMtADUDLgAOAz4BAgMyABYDbQANAy0ANQMwDQM+AQABAy4AEQN0EgMpADUDMQAJA0EABQMpABIDdQANAykANQIDLQAOAz4ACgMiABEDfBIDJQA6Ay4ADQNBAAoDHQASA30ADgMlADkDMQAOAz4ACQMaAQANA4IADQMlAD4DLgANA0EACgMWABIDhQAJAyIAQQIDLQANAz4ADxUADQIDKgUKA0EADyEARQMxAA4DPQAKAw4AEQMmAQQJAgNBAA8gTQMuAA0CAzoACQMNABIDHgEAEQIDRQAJAx4AUQMtAA0DOgAOAwYBAA0DGgEAEQIDTQAJAxoAWQIDJgASAzkACQMGABEDEgEAEQYDTgEACQMZAF0CAyUADQM6AA4DAQASAw0AFQIDVgAOAxYAagMiAA0DOgANAgEAEwoBABECA10ACQMWAHECAxoBAA89AA0AEQMCAQAVAgNeAA4DEgEAeQMZAA4DOQAlAgEAFQNlAAkCAw4BAIYDEQAOAzoAJQAaA2YADgMOAJECAwoADgM9ADkCA2kACQMOAQCaAwYADQM9ADUCA2kADgMJAKUCBQAJAgM6ADEDbQAOAwYBAK0IDgM6AC0DbQANAgUA0QM6ACkCA2oAEQTeAzYAJQNuAP0DNgAmA2oA/AYDMgAhA2oA/AkDMgAjagD8EQMuAB4DZQD8GQMqABkDYgEA/CIDJQAaA10A/C0DIQAVA1oBAPw1AgMZABYDUgEA/EUCAw4AGgNKAQD8UQIHBgAbQgUA/GUIFQM2BQD8lQMmBQT8oQMSCQT8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz89",
  "market": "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",
  "meat": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PypEjkU/E0OD3YFCPwdCguiCQT8AQIHzgEA5QoD6gEAzQYH/QDBAgP/EgEArQIDwgUEEQYLKQChAgPCAQQtBgMmAJUGA74FAD0GAyIAjQIDvgEAVQMiAIECA74BAGECAx4AegO+AQBtAgMdAHIDvQA9AgkEIQMeAGkDugQ1BgMeAQAZAx0AYQMyF24BADUCAy4BABYDGgBdAy4BBBEKC04BADUCAzoBABEDHQBWAykAPQYLJgUAOQIDRgAWAxoAUQMmAQBVChEIOQIDUQARAxoATQMiAQDBAgNWABcdAEUDJMYDXgAWAxkARgMhAL0DaBYDGQBBAyEAuQIDbBYDGQBCAx4AHQYRCHECA3AWAxkAPQMgGQIDKgUIVgN2ABcdAD4DHQAVA0IJBD0CA3kAEQMdAD8hABECA1YBADYDegAVAx0AOQMeABECA2UAKQN9ABECAx0AOgMeABEDbQAmA3YBABUDIQA6Ax0AEgNxACIDcgEAFQIDIQA6Ax0AEgNyACIDbgEAGgMlADUCAx0AEgN1AB4DagAeAykANQMhABEDdQAeA2YAHgMtADUDIgARA3YAHQNiAQAZAzEANQMiABYDcgAdA14AHQM1ADUDIgEAEQIDcB0DWgAdAzkANQMlABUDcQAZA1YAHQM9ADUDKBkDbQAZA1IAHgNBADUDKgAZAgNlABkDUQAaA0IAOQMtAB4DYgAZA00AGgNGADkDMQAdAgNaABkDSQAaA0kAOQM1AB0CA1YAGQIDQQAaA00AOQIDNgAhAgNRABUCAz4AGQNOAEIDOgEAIgNNABoDPQAVA1EAQgM+AQAhAgNFABoDOgAaA1EAQgNFACYDQQAaAzYBABUDUgBGA0oBACEDPgAaAzYAFQIDUQBGA1IAIQIDNgAaAzIBABYDUQBJA1YBAB0DNgAaAzIAFQNSAFNaAQAdAzIAGgMxABYDTgEAUgNeAB0DLgEAFgMuABUDTgEAVQNiAB4DLQAWAy0AFgNNAF4DYgEAGgMpABUDKgEAEQNNAGEDZgEAFQMpABUDKgARAgNJAGoDZgEAFgMmABUDKQARA0oAbQNqAQARAgMiABUDJgAWA0YAdgNqABYDIgAVAyYAEQIDQgB9A2kAFgMeABUDJQASA0IAhgNoFQMeABUDIgAWAz4BAIoDZQAWAxoAFQMiABEDQQCRA2UAEgMcFQMhABIDPQCZAgNdABEDHBUDHgAWAzoAoQIDWgAWAxkAEQMeABEDOgCuA1kAEgMZABEDHQASAzYBALEDVgARAxkAEQMaAQASAzUAuQIDUQANAgMVABEDGgARAzYAxgNNABIDFQARAxkAEgMyAM0DSgARAxYAEgMWABYDMQDRAgNCABEDFgEACQIDFQARAzIA2QIDQQASAxYBAAECAxkAEgMxAOIDPQASA0IAEQMyAOUCAzoAEQM+AQASAzEA6QIDNgARAz4AFgMuAPEDNgEAEgM2ABYDMQD2AzUAEgMyAQAXMgEA9QIDMQARAy4BABUDMgD9AzIAFgMmABkDNQD8AgMuABUCAxoBABkCAzIA/AUDMQAZAhEAIgM1APwFAzIAVgM5APwKAzEATgM6APwNAzUAQQIDPQD8DQM5ADkCA0EA/BIDOgEAJQIHRgD8FgNCBRYHUQD8FQO6APwZAgO1APweA7IA/CEDrgEA/CYDpgEA/CkDpQD8MgOeAPw1A5oA/D0DkgD8RQOJAPxNA34BAPxVAgNuAQD8ZQIDWgUA/HUCBz4JBPyJCh0Q/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/JQ==",
  "milk": "Pz8/Pz8/Pz8/Pz8/Py5qPwpAgdOQwIRAPwZAgO6AQD8EgPCAPwNAgPE/A0DyQD8CQPJAPwJA8kA/AkDyQD8CQPJAPwJA8kA/AkDyQD8CQPJAPwKA8oA/AUD0gD9AgPVAPoDGaIDFgD2AxkAogMaAO0DGgChAgMdAOoDGQCiAyIA5QMaAKEDKgDdAxoApgMtANoDGQChAzUA0gMaAKECAzYAzQMaAKYDPgEAwQMdAKEDRgC9AgMZAKYDSQC6AxoApQNOAQCyAxoBAKECA1IArQMdAKYDWQClAx4ApQNhAKIDGgEApgNiAJ0DHQClA2kAlQMeAKUDbgCWAx4tegNxAJID/0EAkgP/Dg0CAxkAkgPmFQwRAxkAkgPiAQQxAxkAkgPhADkDGQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQIDFQCSA+EAOQMZAJID4QA5AxkAkgPhADkDGQCSA+EAOQMZAJIDlgs9ADkDGQCSA44BBAUGAzEAOQMZAJIDiQAdAy0AOQMWAQCSA4IBACUDKQA5AxYBAJIDgQAtAyUAOQMWAJYDFgUSA0UANQIDHQA5AxYAlgMVABkCAzoAPQIDGQA5AxYBAJIDEgAhAgMyAEoDFQA5AxYBAJIDEgAqAyoATgMVADkDFgEAkgMSAC0CAx4AUgMVADkDGQCSAxIAMQIHDgEAVgMVADkDGQCSAxIAPQhiAxUAOQMZAJIDEgCuAxUAOQMZAJIDEgCuAxUAOQMZAJIDEgEAqgMVADkCAxUAkgMSAQCqAxUAOQIDFQCSAxIBAKoDFQA5AgMVAJIDEgEAqgMVADkDGQCSAxIBAKoDFQA5AxkAkgMSAQCqAxUAOQMZAJIDEgEAqgMVADkDGQCSAxIBAKoDFQA5AxkAkgMSAQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAOQMZAJIDFQCqAxUAKQYHHQCSAxUAqgMVABUGCy0AkgMVAKoDFQABBgs+AJYDFQClAgMWB1EAlgNGGxpDdgCaA/82AJ4D/yYFBKID/w4JBLUCA/4BCMkD6gUI3QbVBPwBwPz8/Pz8/Pz8/Pz8/PzY=",
  "mushrooms": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PyhGPylBhsOFQj8cQIHYgUE/FEGA34BBPw5AgeWAQT8IQIHrgEA/BECB74A/AUCA9IBAPECA+EE5gfqAQDZAgP6AQDNAgP/AgEAwQID/xIBALUD/x4BAK0CA/8iAQCmA/8xAJ4D/zkAlgP/QQCOA/9JAIUD/04BAH0D/1YBAHUD/14AdgP/YgBuA/9pAGUD/3EAXQID/3IAXgP/eQBVA/9+AFECA/+BAE0D/4YATgP/iEkD/40ARgP/jgBBAgP/kQA9A/+WAD4D/5YAPgP/lgA5A/+dADUDniEWH6EANQOOBQhRDgeNADUDegUEhQYDfQA1A2oFBKUCB20ANQNiAQDBAgNlADYDWgEEzQIDXQA2A1IBAOECA1UANQNKAQDxAgNNADUDRgBpKGkDSQA1Az4BAFUGDyoNCFECA0EANQM9AFECA1oFAE0CAzoAOQM5AFEDbgBNAzoAOQM2AFEDdQBOAzUAPgMyAFEDdQBNAzIBAD0DMQBRA3UATQMyAEECAy0AUgN1AE0DMQBGAy4AUgN1AE4DLgBPMQBPegBJAy4BAE0DLgEARQN6AEUCAy0AUQIDLgEAQQN6AEECAy4AWQIDMgEAOQN8OQIDMgBhAgM2AQAyA30ALQIDNgBpAgM6AQQngQAdBgc6AHECA0IBCBEDggAJCgdGAHkCA0YJE4UGC0oBAIUCA/9CAQCRA/82AQCdBgP/IgEAsQIH/woFAMEGB+4FBNkGC9IFBPkKC6YFCPwZC5YBCPwxA5YBAPw5A5kA/DoDmQD8OgOaAPw1A54A/DYDngD8N6UA/C0DpQD8LgOmAPwuA6YA/CkDqgD8KQOs/CoDrPwqA60A/CYDrQD8JgOtAPwmA6z8KgOqAPwpA6oA/CkCA6UA/C4DogD8MQOeAQD8NQOWAQD8PQORAPxFAgOCAQD8UQIDcgEA/F0CB2IFAPxtBgs2DQT8iTz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8l",
  "olive-oil": "Pz8/Pz8/Pz8/Pz8/PzVXPx5A1oBAPxxA2IA/HIDZQD8bgNlAPxuA2UA/G0DYgD8d2IA/HdiAPx2A10A/HUDWgEA/HoDUgT8gVT8/PxVdPxdAgN2APxVA4IA/FIDhPxTiPxTiPxRA4EA/FUDegD8XQIDagEA/GkDYQD8dgNdABEGGQT8NQNdAAUCBy4BAPwpA10GA0IBAPwhA7YBAPwZA7oBAPwVA74A/BUDwgD8EQPFAPwNA3oFEgMtAPwJA3IBAB0CAyYA/AoDaQAxAgMhAPwGA2IBADkDIQD8B2IARgMeAPwBA2UARgMaAPwCA2YARQMdAPkDbQBBAx0A+gNuAEEDHQD1A3YAPQIDGQD2A3kAOQIDGQDyA34AOQIDGQDuA4kAMQMdAOoDkQAtAxoA6QOZACoDGgDlA6IAJgMaAOIDqgEAGQMdAN0DsgEAFgMaAQDZA7oBAA0DHgDZA8YACgMdANUDzgACAx4A1QPWAyEA1gNyI2IA1gNmBQQlBgNOANYDZgEAPQIDRQDRA2kASQM+ANYDagEASQIDMgDWA3YATQMqAQDRA4IASQMmANYDhgUAPQIDJQDOA5oJAB0GAy4AyQOmAQAVAgc5AMUDZhseABUCA0YAx1YFBCEGAwIBBAkGA1UAvQNSAQA5BA0CA14AvgNKAQA9BA0DaLkDSQA9AggJA20AtgNCAD0CAwYACQMSAQ4DRQCxA0IAPQMNAAUCAw4BABEDQgCxAz4AOQIDDgAKAxEAGQNAsgM6ADUCAxUABQMRACEDPQCuAzkAKQIHEgUACgMOAQAmAzkArgM6DQ4PFgEAEQIDDgApAzkAqQN+AQAeAw0AKQM6AKkDegAlAwwzOgCpA3YALgMIMgM2AKkDcgEALgMIMgM2AKkDbgA2AwgyAzYAqQNtADUDCDIDNgCpA2oAOgMIMzoAqQNpADoDCQApAzoAqQNmAD4DCgApAzkAqQNlADkDEQAmAzkAqQNkPQMSACEDPLIDXgA+AxUAGQM+ALIDXgA5AgMZABECAz0AsgNeADoDIgEKA0UAsQNeADUDfgC1A2AxA4EAugNdACkCA4EAuQNeACoDggDCA14BABUCA4YBAMEDYgEEAQYDjQDKA/8GAM0D/wUA0QP9ANoD9QDdAgPuAOoD5gDtAgPeAPoD1QD8AQIDxgEA/A0GC6IFAPwlrPz8/Pz8/Pz8/Pz8/Py8=",
  "onions": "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",
  "oranges": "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",
  "peas": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8xRD8xgMOAQD8vgMWAPy5Ax0A/LYDHQD8sgMhAPytAyIA/I0OBQAFAgMdAPyBBgsOAAoDGgD8dQYHIgAKAxkA/GkCBzUABQMVAPxlAgNBAAUDFQD8XQIDSQALFQD8VQIDUQALFgD8TQIDWQALGQD8QQIDYQALGgD8PQIDZQALGgD8OQIDaQALHQD8LQIDcQALHQD8KQN4Dx4A/CYDKgUKBzIACQMeAPwiAykEEQIDLgAJAx4A/BkCAyYAJQMqAAoDHgEA/BECAyYALQIDIQAKAyEA/AkCAyoANQMeAAkCAyEA/AUCAy0AOgMaAAkDJQD8AQIDLgA9AxYBAAoDJQD9AgMyAD0DFgAJAykA+gM5AEIDEQAJAykA8QIDPQBCAw4ADgMpAO0DRQBCAw0ACQMqAQDlAgNKAD0DEA0DKgDlAgNOAQA5Aw4ADgMqAN0CA1kAOgMKAQAJAy4A2QIDXgEAMQMOAA4DLQDVA2oALQMOAQAJAzEAzQIDcgEAIQMRAAkCAzEAxQIDNgUOAy4BBAkGAxEADgMyAMUCAzIBBBUCAy4PGgANAzYAvQIDNgAlAgNVAA4DNQC5AgM2AQAuA04ADQM2ALUCAzoBADYDRgANAgM1AK0CA0EAOQNCAQAJAgM5AKkCA0IBAD4DPQANAzoAqQNKAEIDOQANAz0AoQIDTQBBAzUADQM+AKEDVQBBAzIAEgM+AJ0DWQBBAy4AEQNBAJkDXQBCAyoAEQNCAJUCA2IBADkCAyYAEgNCAQCWAyoTKQA5AyYAEQNFAJYDIgEEDQYDIgEAMQIDIQARA0YAlQMiAQAdAgMiADIDIgARAgNFAJIDIgAtAyIAJQIDIQARA0oAkQMiADUDIgEEEQIHIQARA00AjQMiAQA6AyoTKQARA04AkgMiAD0DZQARA04BAI4DJQA9A14BABIDTgEAjQMpAENaABECA1EAjQIDKQBDUgEAEQIDUgCSAy0APQNOABUDVgCRAzEAPQNGBBYDWQCNAgMyAD4DQgEAEQIDWQCSAzYAOQIDOgEAFQIDWQCRAz0ANgM6AQAVA14AkQIDQQAtAzYBABUCA14AlgNJACUDNgAZAgNeAQCXUgEEDQYDMgEAFQIDYgEAlQNeDzYBABUCA2YAngOeAQAZAgNmAKIDkgUAGQIDagCqB34FBBkCA20AtQIDagEEIQIDbgEAnQIBABEGC04FBCECA3IBAKIDBgEAGQo5CCUCB3YApQMSAQQpFDkGA30AqQMeAQRhBgeCAQCtAgMmBQwxDgeKAQC6AzINKg+SAQDCA/8GAQDNAgP2AQDZAgPqAQDpAgPaBQD1AgPKBQD8BQIHsgUA/BkGA54FBPwtBgOGBQT8RQILagUE/GEOEx4VCPyVKPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8P",
  "peppers": "Pz8/Pz8/Pz8/Pz8/Pz8MQj8xQILBgUA/LECAyEA/KkDKgD8oQIDMQD8mQM6APyVAz4A/JEDQgD8kgNCAPyNA0UA/IkDRgD8jgM+BPyTNgEE/JUDMQD8ogMtAPymAykA/KUDKgD8qQMpAPyqAykA/KoDKQD8qgMpAPyqAykA/KUCAyoA/EkgNQMxADEODQjVBgciBQAlAgM1ACUCByYFAMECAz4BABkDPQAZAgc+AQC2A04AFQIDNgEAFQIDTgEApQIDVgAZAgceBQAZA10AnQIDXQAdJCIDXgEAlQNiAQBpAgNhAI0DYgEAdQNeAQCKA10AFQIZDhUEGQIDWgEAggNaAQARAgNOAQQWA1oAfQNaABUCA1oBABYDWQB6A1YBAA0CA2oAEQIDVgB1A1kAEgNyABEDWQByA1YAEgN6ABEDVQBzVgARA4EAEgNSAG0DVQASA4IBAA0DUgEAaQNSABEDigASA1EAagNRAA0DkQANA1EAagNOABIDkgANAgNNAGUDUgANA5YAEgNNAGUDUQANA5kADgNNAGUDTgEADgOaAA0DTQBlA04ADQIDmgANA00AZQNOAA0DngANA00AZQNOAA0DngEAD00AZQNNAA0DoQAOA0kAZQNNAA0DoQAOA0kAZQNNAA0DoQAOA0kAZQIDSQAOA6EADgNJAGoDSQAOA6EADgNGAQBqA0kADgOhAA9KAG4DSQAOA54BAA9KAG0DSQANA54AE0kAbQNJAA0DngANA0kAbQNJAA0DngANA0kAc0oADQOeAA0DSHYDRgANA54ADQNGAHYDRgANA50ADgNGAHUDRgANA50ADgNFAHUDRgANAgOZAA4DQgB+A0UADgOZAA4DQgB+A0UADgOWAA0CA0EAfQNFAA4DlgANA0UAfQNFAA4DlgANA0IAhgNCAA0DlQAOA0IAhgNCAA0DlQAOA0EAhQNCABOVAA4DPgEAhQIDQQAOA5ANA0IAjgNBAA4DjgANA0EAjQNBAA4DjQAOA0EAjQNCAA0DjQAOAz4AlgM+AA0DjQAPQgCVA0ASA4YBAAkDQQCVA0EADgOGAA4DPgCeAz4ADQOFAA4DPgCeA0ANA4UACQNBAJ0DQQAJAgN+AQAJA0EAnQNBAA4DfgAOAz4ApgM+AA4DfgAJAgM9AKUDQQAJA30ACQNBAKUDQQAJA30ACQM+AK4DPgAOA3YADgM9AK0DPgAOA3YACQM+ALYDPQAJA3UACgM9ALUDPgAJA3QOAzoBALoDPA9yAA8+AL0DPQAKA20ACgM9AMIDOgEABQNtAAUCAzoAxQM+AAUDagAKAz0AygM9AAYDZgAFAz4AzQM+AAUDZQAGAzoBANIDPQABA2UAAgM9ANoDPQACA14AAQM+AN0CAz4HXgc+AQDhA+0A6QPlAPED3QD5AgM6A04DOgEA/AUCByIBBAIDRgEGByIFAPwVBhUEEQM+ABECGQT8LQghAgMxAPylAgMeAQD8tRz8/Pz8/Pz8/Pz8/Pz8/",
  "pineapple": "Pz8/Pz8/Pz8/Pz8/Pz8LQD80QIDAgD8xQIDDPzBAgMOAPy9AxUA/GEISQMZAPxeAw4BBDUCAxj8YgMaAQAuAxoA/GECAyIAIgMeADEOBQT8EQIDIgEAFQMiACEGBx4A/BECAyYAEgMhABkCByoA/BUDKgEACyUAEQIDLgEA/B4DKgEAAQMlAAkCAzIA/CoDLQIDJQABAgMyAQD8M10HNgD8OgNaAzYA/D0CA40A/EUDiQD8TgOBAPxRA30A/BEKHQQNAgN2APwRAgMuAQQGA3IA/BYDPgUDbgEABSDpAgO2AQYHHgUA5QIDrgM+AOUCA+0A6QID4gEA7QID0gUE+QIDvgUE/A0DsgEA/CEDpgEA/C0CA5YBAPw5A44BAPxFA4YA/FIDegEA/FUDdgD8YgMiBRIDKgEA/GYDFgEAIgMdAPxtAxIALQIDEgD8dgMGAQARAgUAFgMKAQD8XgQRBBECAw4AFQIEEQT8RgMFACYDGgEAEQASAwUA/DkCAw0AGQIDJQAiAw0A/DYDDgAaAzIAGgMWAPwuAwoBAB4DMgEAFQIDFgD8JQMKACoDKgEAIQMVAPwdAgUAFQIFAA0DIgEAEQARAgMRAPwZAgEAFgMKABIDGgEAEgUAEQIDDgD8NQIDEgASAxIBAA0CAwoAFgMKAPwtAgMeABIDCgARAgMSAQARAgT8LQMpABIDAgARAgMeABEE/CoDMgApAyoBAPw6AzkAIQM1ABkE/BEDPQAZAz0AFgEA/BYDOQAaAzoBABkA+QIBAA0CAy4AIQIDMgD8GQIDCQANAyoBACoDKgEAEQT+AxEADQMiABUCAQASAyUAEgMCAQD7FgEADgMWAQARAgMGAQARAx0AEgMOAPEDGgASAw4BABECAw4BABEDFQASAxYBAOoDHgASAwIBABYDHQAWAwkAEgMhAOEDJQARBBECAyYAFgUAEgMlAOEDKQAlAzIALQMqAOIDLQAdAzoBACIDLgEA3gMtABkDQgAdAzUA2QMqAQAdA0UAGQM1ANkDJgApAzoBACECAy0A2QMeAQAyAzIBACkCAykA3gMWAQAVAgQWAy0AEQIBABECAyIA5gMKAQAVAgMKAQARAyIBABEDCQAWAxoA7gMCAQAVAgMSABYDHQARAxEAFQMSAPECABoDHgEAEQMSAQASAxoAFQIDBgD8EQIDKQARAwkAFgMiAQAVBOkEHQM1ABECAQARAgMtACkA1QIAGQM9ACkCAzUAIQT1A0YAIgNCAQAVAwEA+gNFABkDSQAaAQDlABIDPgAdA0UA/AUCAwIADQIDNQAlAgM5APwFAgMJAA0CAy0ALQIDMQARAgEA6gMRAA0CAyIBABUCAQAWAykAEQMKAOYDFQANAgMaABoDCQAVAyEAEQMVAN0DGgASAxIAFQIDEQAWAxYBABEDGQDdAx0AEgMJABUDHgAVAw4BABIDHQDdAyEAEQIAFQIDJgEAFgMCABECAx4A5gMhACkCAy4BABUAEQIDIgDmAyUAIQIDOQAlAgMlAOUDJgAeA0YAHQMs7gMhABkDTQAZAyoA7QMaAQAhAgM+AQAiAyUA8xYBACkDOgEAKQMeAPYDDgAVAgQRAgMuAQAVABUCAxIBAPoDBQAVAwoBABIDJgEAFgMCABoDDQD8AQAVAgMSAQASAx4AFQIDDQAVAwUA/B0CAxoBABIDFgEAEQMaABUE/B0CAyIBABECAwYBABECAyIBAPwxAzEAEQIFABECAy0A/CkCAzUAMgM1APwqAzoBACECAzoA/C4DOgAdAz4A/DUDNgAeAzoA/D0CAykAJgMuAQD8TgcZAC4DIgEA/FkGAw0AFgQWAxYBAPx1BBYDBgAVAgUE/J0U/Pz8/Pz8/Pz8/Pz8/PwM=",
  "potatoes": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/EESDQj8mQYHOgUI/G0GB14FBPxVAgN6BQD8QQIDkgEA/C0GA6IFAPwZAge2AQD8CQIDygEA+QID1gEA7QID5gDhAgPyANUCA1oHmgEAxQIDWgEOA5YBALkCA1oAG50AsgdaAB4DmgEApQIDYQAeA54AogNpABkDpgCVAgNtABUCA6kAjQIDcgEADQIDrgEAhgOCC74AfQID/1UAdQID/1oAcQID/2BtA/9pAGUCA/8aAQ4DNgBhA/8hABEDMgBdAgP/HgAaAzEAWgP/IgAZAzEAVgP/JgAZAzEAUQM6D+EAFQMxAE0CAzIBAAkGA9oBAA0CAzEATgM1ABoD2gEOAzUASQM2AB0D/ykASgM2AB0D/ykARQM6AB0D/ykAQQNCAQARA/8tAEIDSgEKA/8xAD0CA/+OAEED/5IAQgPaD6UAQ9oBAAkCA5oAQQPZABYDlQBCA9YBABUCA44BAEID2QAaA40AQQPeABkDigBFA+EAFgOJAEUD4gARAgOGAEkD5gEPigBNA/+CAQBNA/+BAFED/3oBAFUD/3YBAFkD/3IAYQP/agEAagP/YgByA24P2gEAdQNqAQQBBgPKAQCDZgEAFgO6AQSKA2IAGQOqBQSVA2IAHgOSCQSqA14BABUDhgEIvQIDXgEAEgN6AQTRA2IFBgd2AQDiA+YBAO4D3QD1AgPSAQD8AgPJAPwJAgO+AQD8FgO2APwhAgOmAQD8LQIDlgEA/DkGA4YBAPxNAgduAQT8YQIHVgEE/HkGCy4JBPyZLPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/GA==",
  "poultry": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8uRz8qQYLHgkE/IkGA0YBBPx1AgNeAQD8ZQIDbgEA/FUCA34A/E0DigEA/D0CA5UA/DUDoQD8LQOqAPwhAgOxAPweA7kA/BECA8EA/A4DjgsqAPwKA44ACQIDJQD8AgOSAA0CAyIA/gOZABIDIQD1A54AEQIDHgD3pQARAyEA7gOmABYDHgDpA60AEQMeAOUDsgAXIQDiA7QWAx0A3QO5ABEDHgDeA7kAEQMeANkDvgAWAx0A1gO+ABYDHQDRA8IAFgMdANIDwgAWAx0AzQPFABECAx0AzgPFABEDIQDJAgPFABEDIQDJA8gWAx4BAMoDxgAWAx4AzgPFABEDIgDJA8YBABEDIQDKA8UAFgMhAMoDwgAVAyIAz8UAEQIDIgDJA8IAFgMlAMoDwQASAyYAzgO+ABEDKQDJAgO9AA0DKgDNA74BAAUCAy0AzgPCAQIDMgDSA/4BAM0D/wEA0gP+ANf/AQDSA/0A0QP+ANECA/oA1gP6ANYD+gDRAgP5ANECA/kA0QP6AQDNAgP2AQDRAgP2AQChAgsOD/oBAKECA1YBB74BAKECA1kACQOyAQClA1oBABEDogEArQNZAB4DjgUEsQIDUgEAJgN6BQi+AyIbDgEAMQNWDQjRAx4BABkMOQM+CQjuAxoAaQIDLgUE/AYDFgBpAy4BAPwRAxkAZQMqAQD8GQMWAGUDJgEA/CEDFgBiAyUA/CkDGF4DIgEA/C0DGQBWAyIA/DoDFgBSAyIA/D4DGgEARQMhAPxBAx4FCDYDHQD8SgMuAC0DGgEA/E0CAy0AKgMZAPxVAy0AKgMVAPxdAgMiAC4DFQD8YQIDHgAuAxUA/GkDGgAuAxUA/G4DGQAlAxYA/HEDGQAmAxYA/HEDGgAhAxkA/HECAxoAGQIDGQD8dQMiAQ4DHgD8eQIDVQD8fQNRAPyGA0kA/I4DQQD8lgM2AQD8nQIDJgEA/K0GGQT8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8t",
  "rice": "Pz8/Pz8/Pz8/Pz8/Pz5FPy5AgsSBQD8pgcuAQD8lQIDPgD8jQIDRgD8hQIDTQD8ggNWAAEc/FYDIgEOAyIDHgUA/CUjHgEAFQIDSgEA/BUCAz4AJgNOAQD8BQIDQgApAgNOAQD9A0kALQNSAPoDSgEAMgNSAPIDUgEIJQMWARIDIQDpA14JBBoDEgEAEQceAOUCAx4FBgc6BQoHFQAdAx0A2QYDGgEAFgNpACECAxkExQYHHQAdA2oBACEDIgUAsQIHJgAiAx4DSgAmAyoBAKECAy4AIQMWAQAJAgNFAB0DNQCWAzUAHQMVABUDFhMdAB4DNgEAigM5ABkCAxEAGQMSAQAJAgMeAQAWAz0AggM6ABkDFgAeAxEAFQMmAQAFAgNBAHoDPgANBgMZABkCAw4AHQIDKgNNAHEDRQoHHgAeAxIAIQN+AHIDJgNNABUCAxYAJgNJAgMpAGkDJQABA0oADQIDIQAhA0IBAAUCAyIAagMhAAUCA0oPLgEAHgMOAQIPDgUADQMiAGUCAx4BAAkCAyIFAgNWBQARAxEAEQweAyEAYQMiABkGCQgJAgNiDxUAPQIDIQBhAyUARQIDLgECA0YAQgMlAGEDJgBJAgcWBQgBAgNBAD0DKQBhAykAURQdAgcxAD0CAykAYQMuAQCNCh0APQIDLgEAYQIDMgEAmQhFAgM2AGoDOgEA2QYDPgBpA0YBBLUKB0kAaQNSBQiRBgtWAHIDYgkIYQoLaQBxA34dFhuKAHoD/1kAeQP/VgCBA/9RAIYD/0YBAI4D/0IBAJID/0EAkgP/QgCNAgP/RI0D/0kAiQP/SQCKA/9KAIUCA/9NAIED/1EAggP/UgCCA/9SAIP/WQB5A/9ZAHkD/1oAegP/WgB6A/9aAHUCA/9cdQP/YQBxA/9hAHED/2IAcQP/YgByA/9iAHID/2IAcgP/YgEAbgP/ZQBuA/9lAGkCA/9lAGkD/2kAaQP/aQBpA/9qAGkD/2oAaQP/agBpA/9qAGkD/2oAaQP/agBpA/9qAGkD/2oAaQP/aQBpA/9pAGkD/2kAaQP/aQBpA/9pAGkD/2oAagP/bgBhA/91AFkCA/92AQBWA/9+AQBNA/+GAEkCA/+JAEYD/44AQQP/lQA+A/+WADkD/5oBADUD/50ANQP/nQA1A/+dADUDRgEAAQIH3gEAAQIHRQA1Az4BABEGA8oFABECAz4APgMuBQAlBgemCQQlAgM1AEIDHgUEPQYHigUEPQYDJQBJBg0EYQoLUg0EYQIVAO1Q/Pz8/Pz8/Pz8/Pz8/OQ==",
  "shrimp": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/J0ODz4JBPxZBg9qBQT8OQYHkgUA/CUCA64BAPwNAge+APwBBgPKAP4D2QARBNUCA90AEQMCAQDBAgPpABIDCgEAsQYD7QASAxIBAKUCA0IBDgOWABYDFgEAngNGAQANAgOSABEDIgCRAgNGABkCA44AEQMmAQCFA00AHgOOABIDLQB9A1EAHQONAA0CAzEAdQNVAB0DigEADQM5AG0CA1UAHgOKABIDPQBpA1oBABUDjQATRQBlA14BAA0CA4oBAA0DRgEAYQNmAQYDkgASA0oAYQP/BgEADQNSAGID/wEAEgNVAGED+gARA1kAZQP1ABIDWQBpAgPqABEDWgB1AgPeAQASA1kAfQPWAQASA1oAhQIDzQARA10AjQIHvQARAgNaABUAgQIDrgEAEQIDWgEAEgMBAIUGA54BABYDWgEAEgMGAJECB44BABUDXQARAgMJAJ0CC3IBABUCA14AEQIDDgCtCgtKBQQZAgNeABYDFQC5EjEMIQIDXgAWAxoA/DECA10AFgMhAPwqA14BABECAyYA/CkCA1YBABECAyoA/C0CA00AFQIDLgD8MQIDQgEAFQIDNQD8NQIDMgEAFQIDPQD8OQIDIgUAGQIDQQD8QgMWAQQdAgNFAPxFAgkEIQIDTQD8eQIDVQD8cQIDXQD8aQYDYQD8YQIDbQD8WgN5APxaA3kA/FoDdgEA/FkDdgD8XQN2APxdA3UA/F0DcgD8ZQNuAPxtAgdaAPx5BgdGAQD8jQYPEg0IpQIVBKUELRi1AgMmBQSNAgMCAQD6AzYFAIUDDgEA8gNCAQR1AgMWCQTeA0oFAG4DLgkiCQCeA1YBAGEDbQCdA1oBAF0DagClAgNaAF4DZQCpAgNaAFkDYgC1AgNWAQA1CBEDWgEAuQIDVgEALQIDAgAWA1UAxQIDUgAdBgcOABEDUgDNAgdNABECBx0AEgNKANkCA0oADQMtABIDQgC1DhUCA0oADgMuABEDPgEAqQYDegAOAzIAEgM2AQCpAgOCAA4DNQASAy4BAKkDigAOAzYBAA0CAyYAsgOKAA4DOgARAyIBALONAAkDPgEAEgMZALuNAAkDQgARAxIBAL4DiA0DRQARAwYExQIDggAOA0YAFgUAzQIDfQAOA0YA+QN2AQAJA00A+QIDagEADQNKAQD8AQYDWgEAEgM+BQD8FQILNgkEGgMmDQT8LQ4dDC0o/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8u",
  "snacks": "Pz8/Pz8/Pz8/Pz8/PzxJPytAgMiBQD8nQIDNgEA/JIDQgEA/IkDTQD8gQNVABEM/EUIAQNdBgcWBQD8JQYHCgMmE1oBAPwVAgM+AQQNAgNZAPwOA0IBAB0DWgD8AQIDQgApA1oA+QIDRQAuA1oA9gNGADEDXQDuA0kANgMWAQgBBgMiAOkDIgUOAw0ANgMSAB0CAx0A5gMeABkCAwIAOQMNACUCAxkA4QIDFgEAbQIFAC0DGgDhAxkAtgMWAOIDFgC5AxkA0QYDGQC5Ax4FAL0CAyUAuQMqAQCtAgMtALkDMQClAgMxALkDNQCdAzkAugM5AJYDPQC6AzoAkQM+AL0CCQYHIQCPJgEU4QMeAIoDHgEARQIHBgkAlQIDFgEAgQIDGgEAQQIDIgEAkQMZAIEDGgEAQgMyAJIDFQCCAxkAQgM6ADkCEQA2AxYAggMYQQNBADIDGgAyAxkAeQMaAD0CA0IALQMiAC4DHQB1AxoAPQMeCxoALgMlACkDHgB1AxoAPgMWAQAJAgMULgMmAC0DHQBxAxoAPgMRABoDDgAuAwIBCgMRAC0DGgB2Axg+Aw4AHQIDBgEAMQQOAwoANxoAdgMZADkCAwkAIQhRAgMCAQA3GgB2AxoBAEEEjQA5AxoAdQMeACUQoQwqAxoAdQIDHQAZAgMOBQA5AhEANQIHCgUEGQMdAHkDJgUCByoBACECAyIBACECAyYBAA0DHgEAfgNmAQAVAgMyABoDNg8iAIYDagEOAz4BEgNqAIkD/0kAiQID/0IAkgNCA64HQQCSAzYBEgM+BQYHQgEOAzkAkQMyABoDNgEAEQIDNQAVAgMuAQCRAy4BAB4DLQAdAgMtAB0DLgCbLgAhAyoAJQMqACYDKgCbLgAhAyoAJQMqACYDKQCaAyoAJgMmACUDKgAhAy0AmgMqACYDJgAlAyoAIQMsnQMqAQAiAyYAJQMpACEDKgCdAy0AIgMmACUDKQAiAyoAogMpACIDJgAlAykAIgMpAKIDKQAiAyYAJQMmAQAiAykAogMpACIDJgAlAyYAJgMmAQChAyoAIgMmACUDJgAhAgMmAKUDKgAhAyYAJQMmACEDKgClAgMoIQMmACUDJgAhAykAqgMoIQMmAQAhAyYAIgMpAKoDKQAdAyYBACIDJQAiAyYBAKkDKQAdAykAIgMlACIDJgCtAyoAHQMpACIDJQAdAykArQMqAB0CAyUAIgMlAB0DKQCzKgAdAgMlACIDJQAdAykAsgMmAB0CAyUAIgMlAB4DKLYDKQAeAyUAIgMlAB4DJgC1AykAHgMlACIDIgEAHgMmALUDKQAeAyUAIgMiAB0DKQC1AyoAHgMlACIDIgAdAykAugMmAB4DJQAdAgMiAB0DJgC+AyYAHgMlAB0DJQAeAyYAvQMmAB0DJgAdAyUAHgMlAL0DKQAZAyYAHQMlAB4DJQC9AykAGQMmAB0DJQAZAykAwykAGQMmAB0DJQAZAyjGAyUAGQMmAB0DJQAZAyYAxgMlABkDJgAdAyUAGQMmAMYDJgAfJgAdAyUAGgMmAMUDJgAeAyIAHQMiAB4DJQDFAyYAHgMiAB4DIgAeAyUAxQMmAB4DIgAeAyIAGQIDIgDOAyIBABoDIgAeAyIAGQMmAM4DJQAaAyIAHgMiABkDJQDNAyUAGgMiAB4DIgAaAyUAzQMmABoDIgAeAyIAGgMiAQDNAgMiABkDJB4DIQAaAyIA1gMiABkDJQAaAyEAFQMmANYDIgEAFQMlABoDIQAVAyUA1QMlABUDJQAaAyEAFQMlANUDJQAVAyUAFQMlABYDJNkDJQAVAyUAFQMlABYDIgDfJQAVAyUAFQMiAQAWAyIA3gMiABUDJQAVAyIBABYDIQDeAyIAFQMlABUDIgEAEQMlAN0DJBUCAyEAFQMiABUDIgDmAyIbJh8mGyIA5QPqAQDqA+UA8gPaAQD5AgPOAQD8BQIHtgUA/Bm0/Pz8/Pz8/Pz8/Pz8/LA==",
  "soda": "Pz8/Pz8/Pz8/Pz8/PzhWPxtDhM+DQj8TQoHdgkE/DUCC5IFBPwdBgOyAQD8EgfCAQD8AQIDNg1CDzYBAPUCAyYJDFUGCyoBAO0DIgUEfQYHIgEA5QIDGgUAQRg1BgcaAOECAxoBADUGDxIJBDECAxkA3QIDFgA6BzYBADECAxYA3gMWAQA2A0IANQIDEgDeAxYAOgNFADUDEgDeAxYAOgNCADoDEgDeAxYBADoHNgEANQMWAQDaAxoBADkCMQQ1AgMZANUDIgUASRA9BgMiANECAyoBBI0GAy0AzgM6AQhtBgc6AMkDSgUMPRILSQDGA1oNLhNeAMED/xYAvgP/GL4D/xkAtQP/HQC1A/8eALUD/x4AtQP/HgC1A/8eALUD/x4AtQP/HgC1A/YTEgC1A+oBCAUCAxIAtQPeAQQVAgMSALUD1gEEHQIDEgC1A84BBCUCAxIAtQPGAQA2AxIAtQPCAQA6AxIAtQO6AQBCAxIAtQO2AQBGAxIAtQOxAE4DEgC1A60AUgMSALUDpgEAVgMSALUDogEAWgMSALUDngEAXgMSALUDmQBmAxIAtQOVAGoDEgC1A44BAG4DEgC1A4oBAHIDEgC1A4IEdQIDEgC1A34BAG0KAxYAtQN2AQRhBgcmALUDbgUAYQYDMgC1A2YFAGECAz4AtQNeBQBhAgNGALUDTgkEZQIDSgC1AxYBAiEEegNSALUDFgChAgNWALUDFgCdAgNaALUDFgCZAgNeALUDFgCWA2YAtQMWAJIDagC1AxUAiQIDbgC1AxUAigNyALUDFQCBAgN2ALUDFQB9AgN6ALUDFQB5A4IAtQMVAHYDhgC1AxUAbQIDigC1AxUAaQIDjgC1AxUAZQIDkgC1AxUAXQIDmgC1AxUAWQIDngC1AxUAUQIDpgC1AxUATgOuALUDFQBBAgO2ALUDFQA1BgO+ALUDFgEEGQoHygC1Axor1gC1A/8eALUD/x4AtQP/HgC1A/8eALUD/x4AtQP/HgC1A/8eALUD/x4AtQP/HQC6A/8ZALkDIge+AQIDHgDCAx0KC54FCAIDHQDBAx4BABEGB3IJBBUDHQDKAx4BACUKSQwpAx4AzQIDHgEARRhOAyEA0QMiAQClAgMiANoDJgUAjQYDJgDhAgMmBQhtCgcqAQDlAgMyCQw9Dgc5APEHRktCAQD8AgPGAQD8DQIDsgEE/CECB5IFBPw5AgtuDQT8VQ4XEiUM/IE8/Pz8/Pz8/Pz8/Pz8/PA==",
  "spaghetti": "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",
  "spices": "Pz8/Pz8/Pz8/Pz8/Pz8ART8wgMSBPy1AyIA/LIDJQD8qQMqAPypAyz8qQMtAPylAy0A/KUDLPyuAyYA/KEKAyYBBPyFAgtKCQT8YQIHbgUA/E0CA4YBAPw5AgOeAQD8KQIDpgEA/CEDtQD8GQO9APwRA8UA/A4DxgD8CQPNAPwBA9IA/AID1QD+A9UA+QPaAPkD2gD5A9oA+QPaAPkD2gD+A9UA/gPVAP0D0gD8BgPNAPwKA8UA/A0DwgD8FQIDtgD8HQIHpgEA/CkSiQj8/Pz88QSZCPwqAwoVZg8OAQD8JgOtAPwmA60A/CYDqgD8KQIDpQD8LgOiAPw2A5oBAPw6A5IBAPxCA4oA/EkCA4UA/E4DhPxRA4T8UQOCAPxXggD8V4IA/FeCAPxXggD8UQOCAPxRA4T8UgOE/FIDhQD8SQOKAPxKA4oBAPxHkgD8QgOU/D0DmgD8OgOdAPwxA6IA/DIDpQD8KQOqAPwqA60A/CEDsgD8I7oA/BkDugD8GgO9APwXwgD8EQPCAPwRA8T8EQPFAPwOA8UA/A4DxQD8DgPFAPwOA8UA/A3I/Pz8/Pz8rQLJAPwFAgPOAPwCA9UA/gPWAPkD2gD5A9oA+QPaAPkD3QD1A90A9QPdAPUD3QD1A9oBAPUD2gD+A9YA/gPSAQD8AgPNAPwJAge2AQD8HbT8/Pz8/Pz8/Pz8/Pz8s",
  "squeeze": "Pz8/Pz8/Pz8/Pz8/FIDAQD8jgMFADMOAPyCAwwtAxIA/H8RACoDGPx1AxIAKgMaAPxyAxQqAx4A/G4DFQAmAyEA/GUDGgAmAyIA/GUDGgAmAyQlFPwmAxwlAyUAGQIDFPwnIQAhAyUAEgMg/CEDIgAnJQAJAyj8IgMiACYDIQAGAyoA/CIDJQAhAyEAAgMtAPwjKQAlAxoAAQMw/CEDKgAqAxUHMQD8IgMsLgMOAAIDLgD8JzEALgMIAQMxAPwhAzEAMgMBAAIDLQD8JgMyAEMtAPwqAzUAOQMmAQD8KQM5ADkDIQD8LQIDOgEEMQMSBQD8JQIHVgEELQT8LgNyAQD8VQMSAQYLKgULFgD8UxUAJQgeAxUA/EkDGgUEMQoDGgD8SQMyGzoA/EkDigD8SQOKAPxJA4oA/EkDigD8TgOE/FYDAgNqAwIBAPxVAgAFChsWFQgGBPxWAwUAaQMGAPxOAxIJCDEOBxT8RgNCC0IA/D0DmgD8O6EA/DIDogD8M6kA/CoDqQD8KgMeAQt6APwlAx0ADQN4/CYDGQAWA3UA/CIDFQAaA3YA/B0DFgAfegD8HQMVABkDfPweAxIAHgN9APwbFQAaA4IA/BUDEgAaA4YA/BUDEQAVA4oA/BYDEBUDkQD8EgMOABYDkQD8DQMRABIDlgD8DQMRABOaAPwOAxASA5z8DgMOABOhAPwLEgANA6EA/AUDEQAOA6IA/AUDEQAPpgD8BgMQDQOmAPwGAw4ADgOo/AcSAA4DqQD8AxEADgOpAP0DEQAPrQD9AxEAD64A/gMRAA+uAP4DEQAJA7D/FQAJA7EA+xUACgOxAPUDGQABA7UA9QMeA7kA9QPeAPYD3gD2A94A9gPeAPYD4PYD4PflAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPPlAPID4QDyA94A9gPeAPUD3QD6A9j9A9UA/AIDzgD8C80A/AkCA74BAPwWA7YA/CECA6IE/DUGB34FBPxRDhMqFQz8/Pz8/Pz8/Pz8/PwM=",
  "strawberries": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PzNBPzSAwkA/MUDDgD8wQMVADEI/H4DFQApAgMGAPx5AxoAIQIDEQD8dgMaABkCAxkA/HEDHgAWAyD8dgMgEgMiAPxxAgMgCQIDJQD8LQIDBgUEIQMiAAYDKgD8MgMaAQAaAyIBAgMtAPwyAyIBABMqAy4A/DUDKgEABQNdAPw6Ay4BB1oA/D0DMgdWAPxGA4oBAPxFA4YAEQIFAPwtA34AEgMOAQD8FQYLfQAJAgMaAQD8AQIHkgEABQMiAQD1AgOGDwoBAAECAyIA7QOKAQARAgUACgMiAOECA4oANQMlANkCA04FCgceAD4DIgDVA04BABkCAxIAEQIJBBslANIDSgApAgMJAA4DFgEAEgMiANECA0EAFQAVAgMCAA4DIgEACQMlANUGByoBAA0CEBUECgMqAAkDJQA9AgUAlQ4HEQANAgMSAQAjMgAFAyYAOQMKAK4DCQAOAyEAGQM2AQIDJgANCBkDEQCuAwIADQMpABYDaQAJAgMGAQARAxIAkQgNAgEACQMyAA4DagAOAw4BAA4DFIkCAwoBAB4DOgttAAkDGQAFAxkAGQReAxYAGgO2AQAJAx4AAQMZAA0CCwIBAFEDGgAVA7oADQMiAQMaAAUCAxUATQMiAQAKA74ADQNGAQIDGgEATgMqC3YBAgNBAA4DaQBOA64ACQM9AA0CA2IAUgOuAA4DOgARA2EATQOxAA0DOgAVAgNVAFIDagECAzkADQMyAQQZAgNKAQBWA2YACQM1AA0DLgEAJQNKAQRNAgNmAA4DMgANAyoBAA0UBgNSAQBFA2kADQM1AAoDJQANAgMVAAIDWgEAPQMqAQYDLQASAzYBAgMlAA4DGgAGAwIBBAUKAzoBADUDJgAJAgMpABIDZQAOAxoBAAUEIQIDNQA1AyYADgMqABNmAA4DHgA5AzUANQMlAA0DLQAJA2IBAAkDIQAZEA0DLQA5AyUAEgMqAQABAgNhAAkDJQANAgMWAA4DChUAQQMmABIDMgNmAQAKAyYABQIDIgAJAwYAXQIDIgANAgOeAAkDLgctAAoFAGIDJgAJA6EACgNpAAUECQhOAyoBAgNqBy4ACQNuABYDBgBNA50ABQIDJgAKA3EADQMOAE+aAA0DJQAKAyIDSQAOAxEASgOWAA0CAyEACx4BAAIDRgAJAxUASQIDkgASAyEACx0ACgNGAQcaAE4DTgs2ABEDIQAFAxoADgNuAE0DSgAKAzIAEQMgCQMZAA4DGgEGA0IAUgNFAA4DMQAOAyAJAxkADgMWAAkDQgBRA0UADQMyAQAFAyQJAxoACQMZAAkDQgBWA0EAEgMyCygJAx0AAQIDGA0DQQBaAz0AEgNoCQMiAyAJAgNBAFkDPgASA2kABQNJAAYDQgBhAz0AD20AC04HEgUDJQBlAzoBAAUDbQAKA2IBAAYDIG4DPgdxAAoDYQAJAx4AcgO2AAoDXQANAxoBAHYDsgAJAzIDJQAOAxkAfgOwCQMuAAECAxoBAAkDGgCGA1kAAQdBAAoDJgAJAgMaAAUDGgCNA1IADQM9AAoDJQAOAx4HGgCVA04AEgM5AAkDJQAOAz4AnQIDRgASAzYADQIDIQAJAgM6AKUDRgASAzUAEgMhAAkDOgCtAgNAEgM0FQMiAQABAzoAtQIDPQAOAzIAGgMiBzoAvQIDPQAFAzUAGgNiAMoDPgc1AB0CA1YBANIDdgAmA1IA3QIDagEAK0oBAOUCA2UALgNCAQDyA14ANgM6AQD5AgNSADkCAy4BAPwJA0oAQQIDIgEA/BUCAz4ATQIDDgEE/CUCAzEA/KUCAyIBAPy5Ag0A/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pws=",
  "tea": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8XQoZCPydAgsuBQT8hQIDSgEA/HkCA1oBAPxtAgNmAQD8YQN1APxaAyoJCgsuAPxRAyYBBBkGByUA/EkDIgEAMQYDIQD8QQIDHQQ9ByEA/DkCAxoBAE0CAx0A/DUDGgEAVQIDGgEA/C0CAxYAZgMaAPwuAxYBAGUCAxoA/CUDGQBtAgMZAPwiAxYAdQIDFgD8HQIDFQB5AxkA/BkDFgCCAxkA/BYDFQCBAxkA/BcYiQMWAQD8DQMWAI4DFgD8DgMVAI0DFgEA/AoDFQCSAxUA/AoDFJUCAxIA1TMWASxqAxIBAMkCNyYlAGEDFgDFA4oAZgMSAQC9A5IBAF0DFQC5AgOWAF0CAxIBALECA54AXgMVAK0CAxpvGQBZAxYAqQIDFgEAaQIDGgBVAxYAqgMZAHECAxkAVgMVAKIDGQB+AxkAUgMVAJ4DGQCBAgMZAE0DFgCZAxkAiQIDFgBSAxUQgQMaAJECAxYATgMaAwoBAHUCAxYBAJUCAxYASQMyAQBpAgMWAQCdAxkAPQIHOgEAYgMWAQCmAxYBADUCA0YBAFoDGQCuAxkALQIDTgEAUgMZALYDFgEAKgNWAE0DGgC5AgMWACUCA1YATgMWAMEDGQAhA1oASQMWAQDGAxYAIgNdAEUDEgEAzgMSAB0CA14ARQMSANIDEgAdA2IARQMSANIDEgAdA2UAQQMSAJkKAQAiAxIAHQNlAEEDEgCNBgcKACIDEgAiA2IAQQMSAIEGBxYBAB4DEgAiA2IBAD0DEgB9AgMiAQAeAxIAIQNlAD0DEgB1AgMtAB4DEgAhAgNiAD0DEgBtAgM1AB4DEgAhAgNiAQA5AxIAaQIDOQAeAxIAJQNlADkDEgBlA0EAHgMSACUDZQA5AxIAYQNFAB4DEgAlAgNiADkDEgBdA0kAHgMSACoDYgEANQMSAF4DSQAeAxIAKQNlADUDEgBaA0oBAB4DEgApAgNhADUDEgBVA04BAB4DEgAuA2EANQMSAB0ELgNNACIDEgAtA14BADUDEgAaAwYBBB0DUQAiAxIALQNaAQA5AxIAGgMOAQAaAx4HKQAiAxIAMgNGCQBBAxEAFQIDFgARAgMaAQIDJgAmAxIAMQM2BQhNAxEAFQIDGgANAgMWAQcqACYDEgAxAyoFCFkDEQAVAgMeAAkDFgEAAgMpACYDEgA1AxYFBG0DEQAVAgMhAAUDEgEAAQMqAQAmAxIAOQINBHkDEQAaAyQFAw4BAAEDLQAqAxIA0QMRABoDJQABAgMJAAECAyoALgMSANEDEQAZAyYAAQIDBgAGAy0ALgMSANEDEgAZAyYBAAIDAgAFAy0AMgMSANEDEgAeAyUAAQIBAAYDKgA2AxIA0QMSAB0DJgABBAUDKQA6AxIA0QMSACIDIgASAyUAPgMSANEDEgAhAyUACgMiAQBCAxIA0QMSACYDIQAFAx4BAEoDEgDRAxIAKgMdAAYDFgUATgMSANEDEgApAgMaAQIDCgkEVgMSANEDEgAtAgMaAwoBAGYDEgDRAxIANQIDIQBqAxIA0QMSADkCAxoAbgMSANEDEgBGAxByAxIA0QMSAEoDCgByAxIA0QMSAEkDBgEAcgMSANEDEgBNBHoDEgDRAxIA0gMSANEDEgDSAxIA0QMSANIDEgDRAxIA0gMSANEDFtMWANED/wIA0QP/AgDRA/8CANED/wEA1QID8gEA/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pw4=",
  "toilet-paper": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/IlA/IEKDzoRFPxNBgdyDQz8LQIHogkI/AkCB8YJBOkGA+YJCM0CAzoVIhNyCQi1By4FDEUKB3YJBKECAyYFBG0CB3oJBI0DIgEEiQYDIgECC04FCHEDHgUAngcaAQABCgdOCQhdAx4BAKkCBxkAEQoLSg0ATgMWAQBVCFUCAxYAIQoHUgEAQQMZAEEGEwINCEECAxUAMQYHRgA9AgMVAD0CAzoFAD4DEgEAPQYHNgEAOQMWAD4DSgEAOQMWAE0GCyUAOgMVADkDUgEANQIDEgBdBgsVADoDEgA5AgNVADoDEgEAaQIDEQA1AgMSADkCA1YAOgMVAG4DEQA1AgMSADkCA1IBADoDFQBpAgMRADUCAxIBADkDUQA5AgMVAGkCAxEANQIDFgA9AgNCAQA+AxkAaQIDDgEANQIDGQA9AgcuBQQ9Ax0AaQIDDgEANQIDGgEARQoZCEUCAx0AaQIDDgEANQIDIQC5AyUAaQIDDgEANQIDJgEAqQIDKQBpAgMOAQA1AgMqBKECAy0AaQIDDgEANQIDMgUEhQIHMgEAaQIDDgEANQIDPgUIaQYHIgcOAG0CAw4BADUCAxECAzIJDDkKCyoBAAUCBQB2Aw4BADUCAxEAAQIDRgkaEz4AlgMOAQA1AgMRAAkCA7IBAJoDDgEANQIDEQARAgOiAQCiAw4BADUCAxEAGQILhgUAIQYBAHYDDgEANQIDEQAlCgdiCQQpAgMKAHIDDgEANQIDEQAxDhMyDQg1AgMKAHIDDgEANQIDEQBRNFEDDgByAw4BADUCAxEA3QMOAHIDDgEANQIDEQDdAw4AcgMOAQA1AgMRAN0DDgByAw4BADUCAxEA3QMOAHIDDgEANQIDEQDdAw4AcgMOAQA1AgMRAN0DDgByAw4BADUCAxEA3QIDCgByAw4BADUCAxEA4QYBAHYDDgEANQIDEQD8agMOAQA1AgMRAPxqAw4BADUCAxEA/GoDDgEANQIDEQDhAgUAdgMOAQA1AgMRAN0CAwoAcgMOAQA1AgMRAN0CAwoAcgMOAQA1AgMRAN0DDgByAw4BADUCAxEA3QMOAHIDDgEANQIDEQDdAw4AcgMOAQA1AgMRAN0DDgByAw4BADUCAxEA3QMOAQBuAw4BADUCAxEA3QMRAG4DDgEANQIDEQDdAxEAbgMOAQA1AgMRAN0DDgEAaQIDDgEANQIDEQDdAgMGAQBtAgMOAQA1AgMRAOECBQBxAgMOAQA1AgMRAPxlAgMOAQA1AgMRAPxlAgMOAQA1AgMRAOkAdQIDDgEANQIDEQDhAgkAbQIDDgEANQIDEQDdAgMKAG0CAw4BADoDEQDdAw4BAGkCAw4BADoDEQDeAxEAaQIDDgEAOgMRAN4DEQBpAgMOAQA6AxEA3gMRAAEGIQgtAgMOAQA6AxIBANoDEgsuBQQhAxIBADkDFQDaA14FBBEDEgEAPgMSANUDbgEECQMSAQA9AxYAzQIDegEAAQMSAQBDGgEAxgMuGzoHEgEAQQMaAQC5AgMeBQgVDgdFAEYDHgEAqQYDGgUANQoHOQBKAyIBAJkCBx4BAFECAzEASQIDJgEAiQIDJgEAXQIHIgEAUQIDKgEMWQoHKgEAcQIDFgEAWQIDMgkMMQ4HNgEAfQIHBgEAZQIDQjdGAQCNCHECB7IBBPwdAgOiAQD8NQIDigEA/E0GC1oJBPxpCh8OHQT8mRz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8I",
  "toiletries": "Pz8/Pz8/Pz8/Pz8/PzNePxZAgN2DQT8QQOWBQD8NgOeBQD8LgOmBQD8JgOxAPwiA7UA/B0DuQD8HgeuAQD8ISsuASILIQD8UgMpAC0GAxEA/FYDKQA5BgUA/FoDKQD8qgMmAQD8qgMmAQD8qgMmAQD8qgMmAQD8qgMmAQD8qgMpAPyhBgMpAPyRAgs6EQD8dgNhAPxtA2YA/G0DZgEA/GkDZgEA/GkDZgEA/GkDZgEA/GkDZgEA/GkDZgEA/GoDZgEA/GoDZgD8bQJlAPz8/Pz8KXT8WQYLagkA/EUCA44BAPw1AgOhAPwqA64BAPwZAgO5APwSA8YA/AoDzgD8AgPWAPkD3QDxAgPhAO4D5gDpA+0A5gPuAOED9QDdA/UA3gNyAQABA3IA3gNxAAkDbgDZA3IAEgNs2QNxABEDbNkDbgAaA2kA1QNqAQAfaQDVA2kAIQNlANUDZgApA2EA1QNiAQAuA10A1QNhADEDXQDVA14AOgNZANUDXQA+A1UA1QNZAEEDVQDVA1YBAEYDUQDWA1UASQNRANYDUgBSA00A1gNRAFECA0kA1gNOAFoDSQDWA00AWQNJANYDSgEAX0kA1gNKAGIDRQDWA0kAYgNFANYDSQBhA0UA1gNJAGEDRQDVA0kAYQNFANUDSQBhA0UA1QNJAGEDRQDVA0oAYgNFANUDSgBiA0UA1QNNAF9JANUDTgBZA0kA1QNQWgNJANUDUgBRA00A1QNWAEkDUQDVA1oAQQNVANYDXgEAMQIDWQDWA2YBACECA2EA1gNuBRIHaQDWA/0A1gP9ANYD/QDWA/0A1gP9ANYD/QDVA/0A1QP82QP6AN4D9QDdA/IBAOID7QDlA+ztA+IBAPECA9YBAPkCA84A/AkCB7YBAPwdtPz8/Pz8/Pz8/Pz8/Pyw=",
  "tomatoes": "Pz8/Pz8/Pz8/Pz8/Pz8/PUCEPzBAgMSAPy+AxkA/LUCAxkA/LoDGgD8ugMaAPy6AxoA/LoDGgD8ugMaAPy6AxoAIQoVCPwBBg0IPgMaABkCAy4BAPECAyYBBC0DGgANAgM9APEDNgEEIQMaAAUCAz4FAPECBzYBAB4DGQABAgMyBQj8BQIHMgEAFgMZAgMuBQD8JQIDMgASA0oFAPw1AgMuAQAKA0YBAPxJAgMpAAYDOgEA/FkCAykGAzYBAPxlAgNiAPwxBhEEHQIDVQAtCPECBxoFABkDUQApAgMKAQDhAgMqAQAdAgNFACECAyIA0QIDLgEAKgNCAQAVAgMuAQDFAgMtADECA0IAFgM6AQC6Ay4BADkCA0IAFgM9AK0CAy4ARQIDQQARAgM+AKUCAy4ATQYDDgUGBxIBABEDQgCdAzIAXQwVBgcGABYDQgCWAzIAlQYEFQNGAI0DNQDCA0UAhgM6AQY9AHUDSQB9A4oAegNGAHkDjgAtAgEAPQNJAHEDkgApAw4FAC0DTQBuA5IAJQIDGgEAKgNKAGoDlgAhAyoBACIDTgBhA5oAHQIDMgEAGgNQYgOaAB4DPgEAEQNRAFkDQg9NABYDSgANA1IAWz4BAAkDTQASA1IBAAUDVQBRAzYBABUDSQANA14BAgNWAFIDMgAdAgNGAAoDyQBJAzIAIQNNBgPOAEoDLgAlA/8qAEUDLgAqA/8tAEIDKgEAJQP/MQBCAykAJQP/NgA9AyoAJQP/OgA9AykAIQID/zoAPgMmACECA/9BADoDJQAiA/9FADUDJgAhA/9JADUDJgAdAgP/SQA1AyUAHgP/TQA1AyUAHgP/TQA1AyIAHQP/UQA1AyIAHgP/UQA1AyIAH/9VADUDIgAZA/9VADUDIgAaA/9VADUDJQAWA/9VADUDJQARAgP/VQA1AyYAEQP/VgEANQMmAQAOA/9WADkCAyYBCgP/WgA+Ay4D/2EAPgP/lQA9A/+UQQP/kgBGA/+NAEYD/40ARQP/igBOA/+FAE0D/4IAUQID/30AVQP/egBf/3kAXgP/cgBhAgP/bQBlA/9qAG4D/2UAbQP/YQB1A/9aAH4D/1UAggP/TQCFAgP/RgCSA/89AJoD/zYAnQID/y4AqgP/JQCyA/8dALoD/xUAwQID/wYBAMkCA/4A2QID7gEA5QID4QDxAgfSAQD9AgPGAQD8EQIDsgEA/CECA54FAPwxBgOKAQD8TQYHYgkA/GUKCzYNCPyJNPz8/Pz8/Pz8/Pz8/Pzw=",
  "toothbrush": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8IQYJAPzBAxUA/LkDHQD8tQMeAPy1AyEA/LEDJQD8jQINAAoDIgD8iQIDDgEABQMlAPyBAxoBAAYDIgEA/H4DHgAFAgMiAPx+AyEABQMiAQD8egMkCQMiAPxhCAkDJgAKAyEA/FUCAwoBAAYDJQAFAyIBAPxNAxYABQIDIgAKAyEA/EkCAxkABQMlAAUCAx4A/EoDHgEABgMiAQAFAx4BAPxGAyIABQIDIQAKAxoA/DUECQIDIQAFAyIBAAUCAw4BAPwxAgkACgMiAAUCAyEACQMKAQD8MgMSAAUDJQAFAyIBAAoDAgEAFQT8EQMZAAUDJAoDIgANABUCAwYBAPwKAxoBAAYDIQAFAyIBAB0CAxUA/AECAx4ABQIDHgEABgMhABUCAx4BAP0CAyEABQMiAAUDHgEAEQIDJQD8AgMiAAoDIQAGAxIBBA0CAy0A/AEDJQAFAyIABQIDCgEAEQIDMgD8BgMkCgMhAAUCBQARAgM5APwFAyUABQIDHgEAIQIDPQD8CQMiAQAFAyEAGQYDPgEA/A4DIgAJAxoBABUCA0IA/BUDJQAFAgMSAQAVA0UA/B4DIgAJAgMGAQAVAgNCAQD8IQMlAAoDAgEAFQNGAPwuAyIBAAUEFQIDQgEA/DECAyEAHQYDPgEA/D0DIgAZAgNCAQD8RgMaAQARAgNCAQD8TQIDEgEAEQIDQgEA/FUCAwYBABUCA0IA/GEEGQIDQgEA/IEHQgT8hQIDQgEA/IEGA0IBAPxxCgdGAQD8bQYLTgEA/GUGB1oBAPxhAgNiAQD8YQIDZgEA/F0CA2kA/GECA2YBAPxdAgNmAQD8YQIDXgUA/GUDVgUE/GkCA04FBPxxAgNKAQT8eQIDRgEA/IECA0YBAPx9AgNJAPyBAgNGAQD8ggNKAPyBAgNKAPyBAgNKAPyBA04A/IIDTgD8gQNOAQD8eQIDTgD8fQIDTgD8fQNRAPx+A1EA/HkCA1EA/HkCA1IA/HoDVgD8dQIDUgEA/HUCA1IBAPx1A1YBAPx1A1YBAPx1A1YBAPx2A1YA/HUCA1YA/HUCA1YA/HUCA1YA/HYDVgEA/HUDVgEA/HYDWQD8dgNZAPx1A1YBAPx1A1YA/H4DUgD8fQIDTgD8gQIDSgD8hQNKAPyJA0IBAPyNAgM9APyWAzYBAPyZAzIBAPyiAyoBAPyqAyIA/LUCAxIBAPzBEPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8V",
  "vegetables": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Py9BhkE/F0ULQIDLgEA/EkCCw4JABkCAz4BAPw5AgMuBQAKA04A/C0CA0EGA1YBAPwhAgOuAPwdA7oA/BUDwQD8DQPGAPwOA8kA/AUDzgD8BgPREO0D6gUE3gP6AQDWA/8CAQDJA/8KAQDFA/8RAKUGE/8WAJ0CA/81AI0CA/9CAQCFAgP/SQCCA/9SAH4D/1h6A/9dAHED/2EAbQP/ZQBuA/9lAGkD/2huA/9qAQBmA/9yAQBZA/96AQBVA/+CAFID/4UATgP/iQBKA/+KAQBGA/+OAEYD/5BFA/+RAEECA/+OAEYD/44ARQP/kQBGA/+NAEYD/40AQQP/kQA9A/+VAD4D/5UAOQO6AQID0QA6A7oABgfJADoDuQAJAgMuBQIDggEANQO6AA0DIgUIBQOCADkDtgARAyEAGgN9ADkDsgAWAx4AHQN8PQOtABUCAx4AIgN2AD0DcgMqAQAeAyEAIQN1AD0DcQYhACECAyEAJQNtAEEDcFEDIgAqA2oASgNsUgMiACYDagBOA2xTJQAiA2oBAE0DbgBJAyUAHgNqAQBWA24BAEIDJB4DaQBdA3UAOQMmABoDZgEAZgN1ADUDJQAWAyoHKgUAcgN2ADIDJQANAgMpAAkCGQCGA3YBACUDKQAJAgMpAL4DdgEAIgMmAA4DKQDFAgM6BzEAHyoABQIDJgEA0QIDKgEAAQIDMQAVAyoAAQIDKQDdBhkEEgMyABIDKgEDLQDtECIDMQAOAy4DKgD8LQMyAAUDXgD8NQMyAQIDWgEA/DkDMgNdAPxBA40A/EoDhgD8TQIDgQD8UQN+APxaA3kA/FkDdgD8Y3UA/GIDcQD8YgNuAPxlA24A/GUDbQD8ZQIDaQD8agNpAPxqA2YBAPxqA2YBAPxqA2YA/G4DZgD8aQIDZgEA/GUCA2YBAPxlA20A/GUDbQD8ZQNtAPxlA20A/GYDbQD8ZgNuAPxmA20A/GUCA2YA/HECTRD8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8g",
  "water": "Pz8/Pz8/Pz8/Pz8/PzZZPxxAgdWBQD8aQIDaQD8ZgNuAQD8XQIDcQD8XQIDcQD8XQIDcQD8XQIDcQD8XQIDcQD8XQN1APxdA3UA/F0DdQD8XQN1APxdA3UA/F0CA24BAPxiA24A/GUDFkMRAPxlAxIBQxEA/GECAxIAPQMSAQD8WQIDFgA9AxYBAPxRAx0APQMdAPxKAyEAPQMiAPxBAyIBAEIDIgEA/DUDIgEARQIDIgD8MQMiAQBRAgMeAQD8JQIDHgEAWQIDHgEA/B0DIQBlAgMeAPwZAgMaAQBtAgMdAPwWAx0AegMdAPwOAx0AggMaAQD8BQMdAIUCAxoA/AYDGgCNAgMZAP0DGgCVAgMWAQD1AgMWAQCaAxkA9QMZAJ0CAxYA9gMWAQCiAxkA7QMaAKUCAxUA7QMWAQCqAxYA7gMWAK0DFgDuAxUArQIDEgEA5QIDFQCyAxUA5QIDEgEAsgMVAOUDFgEAsgMVAOUDFgEAsgMVAOUDFgEAsgMVAOUDFgEANQB2AxUA5QMWAQAZCgsKDQRVAgMVAOUDGQAJCgcyBQRBAgcZAOUDHg9SBQQhBgclAOUDjgkSDy0A5QPtAOUD7QDlA+0A5QPtAOUD7QDlA+0A5QPtAOUD7QDlAzoJFguBAOUDLgUEJQYDVgECAxUA5QMmAQBBBgM+BQAFAxUA5QMaAQRVAgcqAQQNAxUA5QMWAQBpCg0IHQMVAOUDFgEAsQMVAOUDFgEAsQMVAOUDFgEAGQoVBGkDFQDlAxYAEQIHKgUEUQIDGQDlAxYBAAEGA0IFAEEGAx0A5QMaB1YFBC0CByUA5QOKBR4DNQDlA+0A5QPtAOUD7QDlA+0A5QPtAOUD7QDlA+0A5QPtAOUDMgUMAQ4HhQDlAyYFAC0GB1YLFQDlAxoBBEkGBzYFBAYDFQDlAxkAWQoLFgkIDgMVAOUDFgEAbRglAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCxAxUA5QMWAQCyAxUA5QIDFQCyAxUA5QIDFQCtAgMVAOoDFgEAqgMWAO0DGgEAoQMaAPIDGgEAIQwtBgEEHQIDHQDxAx4BBA0GBwYBACUCAwoBBA0GAx4A9QIDIhsWAQgFCgMaFyIBAPkCA14PYQD8AQIDygD8CQIDwQD8FgeyAQD8HQIHJgs6ByoBAPwtChUIAQYHHgUEAQoZBPxFDBksGRD8/Pz8/Pz8/Pz8/Pz8x",
  "watermelon": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz83QIJAPzFAgMNAPzDFgD8uQIDGgD8tgMhAPypAy0A/KECAzEA/JkDOgD8mgM+APySA0T8jgNKAPyGA1IA/H4DWgD8dgNhAPxuA2YA/GoDbgD8YQN1APxaA3oBAPxSA4IA/E0DiQD8RgORAPw9A5YBAPw1AzIHYgD8MQMyAAYDMgcmAPwpAzIBAAUDLgABAykA/CEDNQAOAykABQMmAPwdAzYAEQMmAA4DJQD8FQIDMgEAEQMlAA0DKPwRAzkAGgMeABUDJgEA/AUDOgEAGQMeABsqAPwBAz4AHQMdABoDKQD5AgM+AB0DHB0DLQD2A0IAHgMcHQMuAPIDSQAVAyEAGQMxAOoDTgEAEgMhABoDNQDdAgNaAQYDKgEAEQM6AQDVAgMqA24BAAUCA0IA1gMpBgNyB04AzgMmAQAGA80AxgMmAQAJA84BAL4DJgARA5kCAy4AugMmAQARA5YABgMtALIDKQAVAgORAAUDLgEAqQMqAB4DjgANAy4ApQMqAQAeAz4HRQASAy0AnQMuACIDOgEHRQARAzEAlQMxACIDNgAJAz4AGQMuAQCNAzUAHQM5AAkCAzoAHgMuAIkDOgAeAzUAEQM5AB4DMQCBAgM6AQAVAgMyABs5AB4DMgCCA0IBAA0CAzUAGgM1AB4DNQB9AgNGDzwdAzYAHgM1AIYDjgAdAzkAFgM1AIkCA4oAIgM5AAkCAzUAkQIDhgAdA0IPNQB1BBkDhgAdA4UAdQMFABkCA4AeA34BABUCAwBRAw0AHgN9ABUDfgAeAwUASQMWACIDegEOA30AGQMRAEEDHQAhA/8GAQAZAgMVAD4DIQAhA/oBAB0CAxoAOQMqAQAhAgPmAQAhAyUANQMuAQAhAgfaAQAiAykAOgMxACUCB8YFACECAyoBADkDNgEAJQYDtgUAJQMxAEEDNgEALQIDpgEEKgMyAEkDOgEAMQIHhgUAMQM2AFIDOgEANQYHbgUEMQIDNgBVAgM+AQA9CgdKBQQ+AzoAYQNCAQRNOEkCAz0AaQIDQgEAyQIDQQB2A0oBALECA0YBAHkCA04BBJkGA0oBAIYDVgEEgQIHUgEAjQIDXgEMVQYHXQCdA3IJMg9qAQClAgP/HgEAtgf/DgEAwQID/wYBAM0CA/IE4QIH3gEE8QIHxgEA/AkGB64FAPwdBgeWBQD8PQILbgUE/FkKDzYRDPyBNPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/NQ==",
  "wine": "Pz8/Pz8/Pz8/Pz8/PztPPyZAgM2BPyRA0YA/I4DSQD8igNJAPyKA0kA/IoDSQD8igNJAPyKA0kA/IoDSQD8igNJAPyKA0kA/IoDSQD8iQNGAPySA0EA/JIDQPyWA0D8lgNA/JYDQPyWA0D8lgNA/JYDQPyWA0D8lgNA/JYDQQD8kgNBAPyTRQD8k0UA/JNFAPyNA0UA/I0DRgD8iQIDSQD8hQNOAQD8eQIDVgEA/HECA14BAPxpAgNmAQD8YQIDcQD8WQN9APxRA4UA/EkCA4kA/EYDkQD8PgOZAPw1A54A/DYDoQD8LQOmAQD8JQIDqQD8JQOuAPwmA7EA/B0DtQD8HQO2APweA7YBAPwaA7kA/BUCA7kA/BUCA7kA/BUCA7kA/BUCA7kA/BUCA7kA/BUCAxYBgxkA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AxkA/BUCAxUAfQMZAPwVAgMVAH0DGQD8FQIDFQB9AxkA/BUCAxUAfQMZAPwVAgMVAH0DGQD8FQIDFQB9AxkA/BUCAxUAfQMZAPwVAgMVAH0DGQD8FQIDFQB9AxkA/BUCAxUAfQMZAPwVAgMVAH0CAxUA/BUCAxUAfQIDFQD8FQIDFQB9AgMVAPwVAgMVAH0CAxUA/BUDGgB5BxkA/BUDHhFSFx0A/BUDvQD8FQO9APwVA70A/BUDvQD8FQO9APwVAgO5APwVAgO5APwaA7kA/BoDtgEA/BkDtgD8IgOuAQD8IQIDpgEA/CkCA54BAPw2B44FAPw9lPz8/Pz8/Pz8/Pz8/PzA="
};

// Original Pepper grocery silhouettes. Related names share one mask.
const silhouettes = {
  "asparagus": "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",
  "arugula": "Pz8/Pz8/Pz8/Pz8/Pz8lQIDEgEA/LEDJgD8pQIDLgD8ngM5APxpAgMCBQANAgNA/GEDGgtNAPxZA3oA/Ft+APwZBDIDfgD8EQMOACuCAPwOAxYAIQOBAPwKAx0AHgOBAPwGAyQeA4D8BQMpABUDggD8BgMqABUDgQD8AQMwFgN+APwGAzEADQOA/As5AAUDQgc1APwFAz4HPgAHNQD8CQOCAAYDMgD8DgN9AAYDNPwSA3kABgM2APwSA3UABQM6APwSA3EABQM+APwSA20ABQNFAPwOA2kABQNOAPwKA2UAC1YA/AUDYQAKA1z8AQNdAAoDYgD8AgNWAAkDaQD+A1IACQNtAP0DIgEDIgAPcQD8AgMeAAMhAAoDcQDBCDEDHgACAxkACgN0vQIDDgAvHgABAxUACQN1ALoDGgAqAxoAAQMSAA91ALoDIgAmAxoABw4ADgNxALkDKgAhAxoABgMJAAoDagEAwgMtAB0DGgAGAwUACQNGFQjJAzIAHQMZAAYDAgAPPgEA8gM1ABkDGQAGBA4DOQD7OgAaAxkABgEACQM5APkDPQARAxwJAA86AP0DQQAOAxwaAzoA/QNGAQciABUDPgD9A3UAF0UA+QN1ABIDSgUU2QN0EQNyBQDPcgATggEAxgNsEgOKAMEDaQANA5EAwyYHNgASA5TCAyIAAgMwEgMGBQQdAgNaAL0DJAEDLQARBCkGB1oAwgMhAAIDJgA1BgduAMciAAEDIgApAgeCAMYDHgAGAx0AHQIDkgDLIAUDGQAZAgOZAMoDHQAHFQAWA6TNAx0ABgMOABepANIDGQAFAwoAFgOmANUDGgAFAwgWA6YAqQQlAxoACwUAEgOmAKUDDgAdAxoACgEAEQOmAKYDGQAVAxoAIQNCBQ4LPQClAyEAEQMaAB0DPQApBgMiAQCuAyUADgMaAB86AEEKBQS7LQALHQAaAzYA/B8yAQMhABYDOPwjWgAVAzoA/CIDVQARAz0A/CIDUQARA0IA/CEDTgAXSQD8I0oAFgNNAPweA0IAFgNVAPwZA0EAFgEGC0kA/Bc9ADkCBz4A/A4DNQBJAgM9APwFAzIAHQorQQD8AQMuABUCB3oA/AcqABUDiQD8AgMiABUDjgD8AgMgFQOSAPwDIQARA5UA/AMdABeY/AEDGQAWA5UA/AIDFgAWA5UA/AEDFgAWA5IBAPwGAxIAFQMiBQAVBgc2AQD8CgMUFQMeAQA1Bh0E/BEDFQARAxoBAPyDFQARAxoA/IYDEgAWAxUA/IYDEgAWAxUA/IUDEgAWAxUA/IUDEgAWAxUA/IsUFQMVAPyKAxEAEQMVAPyPEQARAxUA/JIDDQATFQD8lQMOAA4DEQD8ngMOAQACAxEA/KYDKQD8rgMhAPy1AxkA/MIHBgD8/Pz8/Pz8/Pz8/Pz8/Jw==",
  "foil": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/IUCBwoJAPyuAy0A/J0DPQD8jQIDRgD8hQNVAPx1AgNdAPxuA2j8ZQMaA1IA/F4DHQIDUQD8UQMlAgNU/E4DKAEDVgD8QQMuAAEDWPw+AzEAB1kA/DEDOAoDVgD8LgM6AAkDVgD8JQNBAA4DVPwdAgNCABEDVQD8FQNFABkDUQD8DQIDQgEAJgNJAPwKA0IBADUCAz0A/AEDPgEATQIDMPwCA0YFAD0CBzIA+QNaAQApAgNCAPYDZgEAHgNJAO0DdQAWA0zpAgN8EQNNAOYDhgAPTgDhA5AJA00A3gOVAAYDSQDZA54AB0kA1QIDogABA0IBANUDrAIDPgDVAgOxAgM2AQDWA7oDNQDVAgPyAQDWA/UA1QP2AQANBL4D9gARAwS1A/YBABIDCQCuA/UAEQMSAKUD9gEAEgMZAJ4D9QARAyIAlQP2AQASAyoAjgP1ABEDNgCGA/IBABIDQQB1AxYBBAkGA7kAEQMyBxIAbQMRACUCA6oBABIDMgAGAxUAZw4ANQIDnQARAgMuAQANAxoBAFYDCgBCA5IBABIDMQAZAgMaAQBJAwoASgOKABECAy4AKQMiAEMMUgOBABEDMQA1AgMcOQMJABkCAwYBACN6ABECAy4ARQIDFDoDCBUCAxkAGQNxABEDMQBRAw0ANQMKABcmABoDZgAWAy4AWw4AOQMJABIDKgAVA2EAEQMuAQBaAwoAPgMIEQMxABYDVgAWAy4AXgMKAEIDBgASAzQVA1EAEQMuAQBeAw0AQwoAEgM1ABEDSgEAEgMtAGEDDQBHCgATOgAXRgARAy4BAGEDDQBLCgATPQASAz0AEgMtAGoDCgBPCgASAzkAEgM2ABEDLgEAagMKAFIDBgASAzkAEgMxABIDLQBuAwxWAwgRAzkAEgMqABECAyoAcQMNAFUDCQATOQASAyUAEgMtAHEDDQBZAwoAEQM0FgMeAQANAgMqAHsOAGIDCBYDLgAXHQASAy0AegMKAGUDCQAWAygVAxYBAA0CAyoAfgMNAGsMGgMhABYDEgARAy0AfQMNAG0DCgAZAxYBABUDEQASAyoAgQMNAHYDCQAdBgEEHgMNAA0DLQCHDgB5Aw0ASQMNAA4DKgCKAwyBAw0ARgMKAAkDKgEAigMNAIYDDQA+AwwKAykAjQMNAI4DDgA2Aw0AAQMqAJEDDgCWAxIAJQNGAQCXDgCdAxYBBAkHTQCWAwylA4YBAIoDDQCtA1YHJgEAfQMNALkCAy4FCBUGAxoBAHEDDgDFBgcGCQQ5AgMaAQBrDgD8PgMaAGIDDPxKAxoAVgMNAPxNAgMZAEkDDQD8WQIDFgEAPQMOAPxlAxoBADcOAPxxAxoBACoDDPx9Ax4BABoDDQD8hQMeBQQFAw0A/JECAyYDDgD8nQIDLgD8rQIDIPy9BgMNAPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz81",
  "almonds": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8EQIRAPyxAgceAPyhAgMyAPyRAgNBAPyFAgNKAPx9AgNVAPxxA2IA/GkCA2YA/GECA3D8XgN5APxRA0IDOQD8TgNBBzkA/EUDQgAHPQD8QgM+AQAHQQD8PgM+AAtFAPw1A0EAC0kA/DIDQQALTQBhBgsKAQCiAz4AD1EAVQIDKgCaAz4AD1UASQIDOgCNA0EAD1kAQQIDRIkDQQAOA1kAOgNRAIEDQQAOA1w2A1oAfQNBAA4DXgAtA2UAdQNBAA4DYgAlA20AcQNBAA4DZgAdAgNyAG0DQQANA2kAGgN6AGkDQQANA20AEQIDSgEDLGtBABNwEgNNAAEDLQBiAz0AEgNqABIDSgEAAQMxAF4DPQASA2oADQNOAAUDNQBZAz4AEQNpAA4DTQAFAzoAVQM+ABEDaQAOA00ACz4AVgM9ABIDZQAJA04ADgM+AFIDPQASA2IADQNOAA4DQgBNAz4AEQNiAA0DTgAOA0hOAzoAF2IADQNOAA0DTEkDPQASA14ADQNOAA0DUEs9ABEDXgANA00AE1RFAzoAFgNaAA0DTgASA1IARz0AEgNaAA0DTgASA1YAQgM6ABEDXA0DTgARA1oAQzwWA1kACQNOABdeAD0DOgARA1kAD04AFgNeAD4DOBYDVgAOA0wWA2EAOQM6ABEDWA4DTQARA2UAOQM4F1kACQNNABdpADoDNgASA1YAD04AFgNoPzkAE1gOA0oAFQNsOQM2ABIDVQAJA00AF24AOQM1ABNWAA9NABYDbgA6AzQSA1UACgNKABUDcQA6AzIAE1YACQNNABYDcQA6AzEADgNVAAoDSgAVA3Q/NQAPVgAJA0wbdgA/NA0DVQAKA0kAFgN1AD4DLgAOA1QJA0oAFQN5AD4DLgAJA1YACgNJABYDdgBCAy4ACgNVAAtKABUDegBBAy4AC1YACQNJABd9AEEDLQAFA1YACgNGABUDegBLLQAGA1UAC0kAF30ASgMqAAEDWAkDRgAWA30ASQMqAAIDVgAJA0UAF34AUgMqA1oACgNEFgN9AFEDigAKA0IAF34AWgOGAAoDQQASA30AX4UACgNAEQN+AGEDgQAKAz4AEgN9AGYDfQAKAz0AE34AbgN5AAoDPQAOA3x1A3IADgM8E30AeQNmAQASAzoADgN6AIYDUgEAHQM6AA96AJECAzoBACkDOQAKA3kAmQYhCDs5AAt5APwSAzUABgN1APwVAzUAB3UA/B4DMQACA3EA/CEDMgADcQD8KgMyA20A/DIDmgD8P5UA/EEDigEA/EkDgQD8WgNyAPxlA2YA/HYDUgEA/IUCAzoBBPyZAgsOCQT8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pyk=",
  "artichoke": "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",
  "apple-juice": "Pz8/Pz8/Pz8/Pz8/Pz8XQIDBgEA/L0CAxIA/LECAyEA/KUCAykA/J0CAzEA/JECAzkA/JIDOgEA/JIDMgEA/J8uAQD8oQMmAPyuAxoBAPy3FgEA/LkDFPzCAxIA/MIDEQD8vQMVAPy9AxIA/MIDEgD8wxUA/L0DFPzCAxIA/MMVAPx9DC0DFPx5AyoMBgMSAAUI/GIDPAYDEQABAx4pAPwVA0IAAQMVAAEDTgD8DgNFAAEDEgAGA1EA/AEDTAYDEgAHQgEHBgD+A04ABxUAAQM9AAUDBgD1AgNWBxYHOgAPCgDyA70ADgMKAO0CBQqlABEDDgD8xgMOAPzCAxIA4cQRAxYA3QPFAA4DFgDfygAJAxoA38oACx4A38oABQMeAN/MBQMeAN/MBQMeAN/MBQMeAN/MBQMeAN/MBQMeAN/MBQMeAN+KEywFAx4A34IBABIDKAUDHgDfegAeAygFAx4A33UAIywFAx4A304HGCUDLAUDHgDfSgAFAxEAJgMsBQMeAN9JAAoDCQAlAzAFAx4A30oADgMCACoDMAUDHgDfTQAJAwEAJgM0BQMeAN9RAAoBACIDOAUDHgDfVC0CAzwFAx4A31YAIQIDRAUDHgDfWQAJCgdMBQMeAN9ZAAUDYAUDHgDfWgAFA2AFAx4A3zIFDgMKAAsOARIDNAUDHgDfKgEAHQMECwYAIQMsBQMeAN8lAC0ACgAtAygFAx4A3yEAfyQFAx4A3x4AgQMgBQMeAN8aAIoDHAUDHgDfGQCPHAUDHgDfGJIDGAUDHgDfFgCRAxgFAx4A3xYAkQMYBQMeAN8VAJEDFgAFAx4A3xUAkQMWAAUDHgDfFQCRAxYABQMeAN8VAJEDFgAFAx4A3xYAkQMYBQMeAN8WAJEDGAUDHgDfFgCSAxgFAx4A3xiSAxgFAx4A3xkAjxoABQMeAN8ZAIkDGgAFAx4A3xoAigMaAAUDHgDfHQCHHgAFAx4A3x0AgQMeAAUDHgDfHgCCAx4ABQMeAN8hAHkDIgAFAx4A3yIAegMiAAUDHgDfJQBxAyYABQMeAN8pAG8qAAUDHgDfKgBqAywFAx4A3y4AYgMwBQMeAN8yAFkDNAUDHgDfNgAhCCIDOAUDHgDfPQARAgMKAQARA0AFAx4A30YLIgtIBQMeAN/MBQMeAN/KAAUDHgDfygAFAx0A38oABQMaAOPKAAUDFgDnzAUDEgDrzAUDDQDvzAUDCQDzzAUDBQD3zAUCAP4DxgD8EgPCAPz8/Pz8/Pz8/Pz8/Py8=",
  "applesauce": "Pz8/Pz8/Pz8/Pz8/PyJBv4FAL0CA/8aALED/yYAqQP/LgCmA/8woQP/NQCdA/82AJ0D/zYAnQP/NgCdA/82AJ0D/zYAnQP/NgCdA/82AJ0D/zUAnQP/NKf/MgClA/8qAK0D/yEAuQL+DQT8/Pz8/PxuJZ49ANP/BgDNA/8IzgP/CQDGA/8RAL4D/xi6A/8hAKkCA/8pAKED/zYAmgP/PgCNA9oBFgNRAIED0gEAHQNVAHoDzQApA1kAcgPKADIDXQBqA8kANgNgZQOaByUANQNmAF0DmgAKAxkAOgNpAFoDmQAOAxIAOQNuAFUDnBcOAD4DcQBSA50AEQMJADoDdgBNA6UAEgMCADkDegBNA6kAEwEANQN+AE4DrQANBDIDhE4DsEEDjE+2ADUCA5BPuQAdCgOcT7oADgO4T7oADgO4T70ACgO4T4YFCgsVAAoDFgkKB4BPegEAIQIHCQAJAw4BACECA3RPcgEANQIDAQAJAwIBADUCA2xPbQBFBAkERQNoT2kAsQNkT2UAuQNgT2IAwgNcT14AygNYT10AyQNYT1oA0gNUT1kA0QNUT1jbVE9WANoDUE9VANoDUE9VANkDUE9U3QNQT1TdA1BPVN0DUE9U3QNQT1TdA1BPVN0DUE9VANoDUE9VANoDUE9VANtUT1YA1QNUT1YA1QNUT1kA0gNUT1kA01hPWgDNA1hPXQDKA1hPXQDFA1xPXgDGA1xPYQC9A2BPYgC+A2BPZQC1A2RPaLYDZE9qAK0DaE9tAKUDbE9wpgNsT3IAngNwT3YAlgN0TgN2AI4DeE4DegCGA3xOA4EAMQYBADEDggBNA4YBACECAw4BACECA4YAU44FEgMmARIHjQBSA/+AW/99AFkD/3YAYgP/cQBmA/9pAG4D/2EAdQP/VgCFAgP/QgEAkQb+MQD8/Pz8/Pz8/Pz8/Pz8b",
  "gift-wrap": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8AgcKAQD8ugMeAQD8qQMuAQD8ngM5APyRAxIBAykA/IoDFQACAykA/H0DGgAFAyoA/HoDHA4DKQD8bQIDHQANAyz8aQMOARAVAgsdAPxiAxEAPQMWAPxZAx0AOgMWAPxWAyUAMgMaAPxSAy0AJQMiAPxJAzghAyYA/EYDOgAiAyUA/D0CAz4AIQMk/D0DRQANAA0DIgD8OgNICQIDAgAJAyD8NQIDSgABAgMRAAcdAPwxAxIHNgceAQMaAA0CBwIE/AoDFAEDfgAJAgMZAPkCAxUAB3kACQMmAPEDHAoDcQAKAy4A6gMdAA9qAA4DNgDiAxoEEgNiAAkDQgDVAw4ALQoHSQAJAxoDKQDOAxUAPgM+AQAKAxoAAyzKAx0ANQM+AA4DHQACAykAvQMpAC4DPQAJAyIABQMsuQMxACYDPQAJAyQOAykAsgM2ACM+AA4DJQANAyoAqQM9ACM6AAkDFgEQFQILGgClA0AmAzEACQMZAD0DFKEDQgANBA4DKgAOAyEAOgMUngNFAAUCAwYACgMmAA4DKQAyAxiVAxYDMQYDFQABAyEACQM1ACUDIJEDGAIDVgcdAAkDPCEDIgCOAxkAB3YADgM+ACIDIQCKAxoACgNuAAkCA0EAIQMhAIEDIQAJA2kACQNJACEDHgCBAyIAEgNeAQAKA0wJAgMBAAkDHQB+Aw4BBCUGC0YADgNOAAECAw4ABQMZAHkCAxIAQgM9AAkDVgcdAAMWAHkDHgA6Az0ACQOeAHoDKDIDOgAOAyECA3IAegMuACUDPgAOAyIAAQNuAHUDOQAjPQAJAykABgNmAHUDPCEDOQAJAyoACQNhAHYDPgAnMgAOAy0AD10AdgNCAA0AEy4ADgMaDQQRA1UAcQIDRQAFAgMFAAoDJQAJAx4ANQoDOQBxAxITJAECAxIABgMhAAkDJgA+AzIAdQMNABUCAx4DIQIDGgAOAy4AMQIDMgB1AwoAKgNeAA4DNgApAzYAegMGADIDVQAJAgM9ACEDNgB6AwYAFQQaA00ACQNFAB0DNQB/CQANAw4BABNGAA4DSCcxAH0DBgANAxkADQM+AA4DSgAmAykAggMFAAkDIQAPOQAJAgNNAAkCBA4DIgCKAwUACgMiAA4DMQAJA1UAAQIDCgEABgMeAI8IDykACQMqAA0DIAIDLQIDGQABAxoAkwgPKgAJAyYADgMhAAEDVgcVAJcIDyoADyEADgMiAAtxAJsIDgMmAA8dAAkDKQAKA2kAnwkACQMmAAkDGQAJAyoADQNiAKYDBgAPJQAJAxIADQMWBQwVAgtOAKkDCA0DIA4DDgAOAxoAPQIDPgCzCgANAxkADw4ADgMhADkDPQC1AwkADQIDCgEADgMJAAkDLQAxAz0AvgMJABUAFQMJAAkDNQAqAz0AwQMNACkDCQAJAz0AIgM6AM0DDgAiAwkACgNAIQM6ANUDEgEEBQIDDQAKA0IAIQM1AN0CAy4BAAoDDgUGBx4AJzEA6QIDIQAOAwoBABUCAxUACQMCAA4DKQD1BhEAEQMJACUDEAUDEQAGAyIA/C0DCQAtAw0CAxoAAgMeAPwyAwYAEQwRA1UA/DEDCA0DEgEADQNNAPw2AwYADx0ADgNFAPw6AwUACgMgDQM+APxDCA8mAA86APxBAwYACQMoDgMxAPxFAwYACQMpAAoDLQD8SQMICQMqAAkDJgD8VwgPKgAJAyIA/FoDBQAJAyUACgMeAPxeAwYADyQOAxkA/GEDCQAJAx4ADxkA/GoDBgANAgMSAA0DEgD8cQMKABECCQASAw4A/HoDCQAyAw0A/IIDCgApAw0A/IoDDQAeAw0A/JIDEgEOAw4A/J0DMgD8qQIDHgD8uQYNAPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Mw==",
  "eggplant": "Pz8/Pz8/Pz8/Pz8/Pz8oQINAPzBAxYA/LkDHgD8tgMiAPytAyYA/K4DJgD8ryj8rQMlAPyuAyIA/LMk/LIDIQD8rQMiAPyNAgcGDyUA/IECA0oA/IIDUgD8eQNZAPx1A14A/HEDZQD8aQNuAPxndQD8WQN9APxNAgOCAPw9BgeNAPw1A0oBAgNI/DoDPgEAB00A/DkDLgUACQNOAPxBAgcKCQAZA1D8hQNRAPxtBAkDUQD8QQQRBgcCAAkDKQceAPw+Ay4ACQMoBx4A/DkDNAkDJQAFAxoA/Ds4DyIADgMZAPwyAzkACgMaABEDGQD8LgM9AAoDFgAZAxj8KgNCAAkDEgAOBAoDFgD8IgNGAAkDDgANAwYACgMVAPwaA0wPCQANAw0ACQMVAPwSA1EACgQSAxUADQIDCQD8DgNWACIDHQAVAPwNA2AZAgMmAPwiA2UAEgMw/BkCA2oACQM4/BUDdQc+APwNAgPCAPwFAgPJAP0CA9EA9QID2O0CA+IA4QIH6gDRBgP5AMUCA/8JALkCA/8UtQID/xoArQID/yEApQID/ykAoQP/LgCiA/8yAJkD/zkAlQP/OgCWA/8+AJID/0EAjgNCBQAJA+IAjQM+AQAaA90AiQM6AQAhA9yPNgEAKgPaAIoDMQAtA90AhQMuAQAtA94AhQMuADID4QCGAyoALQID4gCFAyoALQPpAIYDJgAuA+oAiyYALgPtAIUDJQAlA/IAigMhACUD9QCLIgAlA/YAiQMhACED9gCNAyAn+QCOAx4AIgP2AJIDHgAeA/YAlgMeABkD+QCWAx4AG/kAmgMgFgP2AJ0DIgAOA/YAoQMqB/yr/y0AqgP/JQCtA/8hALf/HQC5A/8VAMP/EQDFA/8GANID/gDb+QDdA+4BAOUD5gDxA9oBAPkD0QD8BQPGAPwRAgO2APwhA6kA/DIDlgEA/D0CA4IFAPxRAgNqAQT8ZQYDSgUE/IUKKQj8/Pz8/Pz8/Pz8/Pz8/Dg==",
  "zucchini": "Pz8/Pz8/Pz8/Pz8/Pz8oQIDBgEA/MIDGgD8tgMlAPypAy4A/KEDNgD8ngM9APySA0IA/IUGA0j8cQIHXPxqA2z8YgNyAPxZA3kA/FYDMgEGAzYA/FYDLgEABQM5APxSAy4ACQM6APxSAy0ACgM9APxOAy0ABQIDPgD8TQMtAAUDJgEDFgD8SQMsCQMoBgMU/EUDLQAFAyoABxkA/D0DLQALLAUDGgD8OQMtAAoDKQAGAxoA/DYDLQAKAyoACyD8MgMuAAoDLQAGAyD8LgMuAAoDLgALJPwlAzIACQMwCgMk/CEDMgAJAzEACyj8HgMyAAkDMgAKAyj8GgMyAAkDNQAFAyz8EQM2AA81AAoDKgD8DgM2AA82AAkDLgD8BQIDNgAPOA8xAPwBAzkADzkACgMw/AIDOQAJAzkACQMyAPkDPQAJAzoACQM1APYDOgANAzoADgM08QM+AA0DPA4DNgDuAz0ADQM9AAkDOQDlA0EADgM9AAkDOgDmAz4AEgM9AA89AN0DQgANA0EADgM6AN4DQQANA0IADgM82QNCABIDQgAOAz0A1gNBAA0CA0IADgM+ANEDQgEADQNGAA4DQQDOA0IAEgNFAA0DQQDJA0UADQNJAA0DQgDKA0IAEgNJAA4DRMoDQQANAgNJAA4DRQDBA0IAEQNNAA4DRgDCA0EADQIDTQAOA0YAwgM+ABEDTgASA0i9Az4BABIDTgASA0kAuQM+ABEDUQANA00AuQM9ABIDUQANA04AugM6ABEDUgASA04AugM5ABIDUgASA04AugM2ABEDVQANA1S6AzYAEgNVAA0DVgEAsgM1AA0CA1IAEgNmAQChAzIAEQNVAA0CAyoFHgcaAJUDMgASA1IBAA0DKQA1AgMWAIkDMgASA1IAEgMlAEkCAxEAggMtAA0DVQANAgMlAFUCAw4BAHYDLQANA1IAEQMpACUCAQAtAgMNAG0DLQAOA1EAEgMqACoDBgANAgEAFQMNAGoDKQAOA04BAA0DMQApAwkABQMJABoDCgBhAykADgNOABIDNQAuAwUABgMJAB4DCQBfKQAOA00ADQIDPgEAKQQJAwUAJgMJAFUDJgAOA0oBAAkCA1IAEQIFABUAMgMGAFYDIgAOA0oACQIDFgUIDQoDFQAFAw4AHQgdAwkATQMlAAkDSQAKAxIBBDUCAw4ABgMKABoDDQAaAwYATgMhAAkDRgAJAxIBAEkDDgAFCB0DDgAZAwhPIgAPRgAJAw4BAFoDCgAxAgkAHgMFAEUDIQAKA0EACgMNAGYDCQAeAwEANgMFAEUDHgAJA0EACgMKAB0AFQMFACYDBgAfCQAyAwUARgMdAAUDPgAOAwoAHwgNAwkAKwkAGgMGADIDBQBGAxoACgM5AA4DCgAdAwoACgMILgMGABkDBgAzCEoDGQAGAzkADQMKACYDBgAKAwUALQMJAB0ELQMGAEscBQM5AA4DCgApAgMCAAkCAQA3CQBRAwoASxoABgMyABIDDQAxAB0CCCIDBgBNAw4ASxoAAgMyAA0DEgAhAC4DDgAeAwYASQMRAEsaBzEADQMVABkDCgEAIxEAHgMKAQA5AgMVAEoDTQAOAxYAHxEAIQIJACMWBQQZBgccTgNJAA4DGgAeAwkAWQNuAE0DQgANAyEAIQQhAgEAMgNtAFM+AA4DJQA2BA8JACkDbgBWAzYACQMtADMJAAsMKgNtAFUDMgAFAgMyAC4DCQAKAwgmA20AXzEGAzoALwoAEgMCACEDbQBhA3kAKgMCAEEDagEAagN2AC0AQQNmAQBxA3kAbgMeAAEGAyoFAH0DeQBhAyUAFRyRA3oAVQIDJgDWA1IBAAIDFQBFAgMtANkCA0IBAAkDHgEAKQYDNQDlAgMqBQAaAyYjQQD1CgkIKQOJAPxOA4EA/Fd6AQD8WQNyAPxqA2IA/HUCA1IA/IUCAzoFAPyZBiEE/Pz8/Pz8/Pz8/Pz8/Pg==",
  "blueberries": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8TQIHDgUE/KEGAzIBBPyJAgNKAQD8eQMuAQMmAQD8aQIDLgAFAyoA/GIDMgAOAy0A/FYDMgARAzIA/EkDHQAJCBoHLgD8QQMhAEEGAx4A/DkDKE8iAPwxAy4ARgMmAPwvNgA5AzEA/CYDNgAxAgM5APwdAzkALQNCAPwfOgAxA0UA/BYDOBkAG0YA/BEDOgANAgcCAQATSQD8DgM6AQYDGgEAC0oA/A9yAQIDTPwJA80A/AYDzQD8B9IA/AED0gD8AQPU/AID1PwCA9T8AgPU/AID1PwCA9IA/AID0gD8AgPSAPwCA9EA/AEDygT8BQOyBQT8G6YBAPwuA5oAIRz1A5EAFQYHJgUA64oAFQIDRgEA3gMCD2oBAA0CA14A9QYDUgASA20A/QIDQQANA3oBAMkMJQM1AA4DXQcdALECBx4FBBUDKQAJA14ACgMeAKECAz4FABIDHQAJAzkGBxEADQMiAJUDVgEADQMVAAkDOgANBgMBABEDJgCJAy0CAy4BAA4DCgAJA0A7KgCCAy0AAQM1AA4DBAkDRQA3LgB1AzEACgM2AA4BAAUDTDUCAykAbQMxAA0DOgAaA04APQIDIQBmAyYHAQAWFygSA1UARgMaAGIDGQBKAygOA1RPHQBZAxoATgMqAAkDUQBKAx4AVQMhAEYDMgAKA0kARQIDJQBSAyQ9Az0AC0YAPQIDMgBOAyoANgNECQM+AD4DPQBFAzIALQNKAAoDOgAVCBoDPgBGAzEALQNNAAUDPhMNABdEQQMyADEDTgALZQATRQA+AzEAFQAVA1AKA2UACQNFAD8yABIDCQANA1EABQNqAAUDRgA5AzEABQIDGgEAAQNSAAtuAQIDRgA6AzILiAoDvgA7zQAFA8A1A84ABQPANQPOAAvANgPOAAvANgPOAAoDvDYD0AoDvDYD0AoDugA30gAKA7oAN9IAC70ANgPOAAu9ADYDzgAFA7w5A80ABQO6ADkDzAoDuQA/ygAKA7hCA8UABQO5AEIDxQAFA7hFA8IACgO2AEoDvQAFA7hNA7oACgO1AFIDtQAFA7YAVQOyAAoDtF4DrAkDtQBjqQAJA7EAZQOiABEDqQBtA5oAGgOhAHUDkgAhA5kAfQOKACkDkQCFAgN+ADECA4IAlgN1AD4DeQCdAgNpAEUCA2oArQIDWgBVAgNaAQC5AgNKAGUCB0IBANECBy4BAHkGByIFBOUGGQSZGPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8B",
  "broccoli": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8yQIDHgEA/KECAzYBAPySA0YA/GUGDQtVAPxVAgN9APxJA40A/EIDlQD8O54A/DelAPwuA6j8KgOtAPwhA7IA/CIDtAUM/Au6AxYFAOUOA+YA0QID/wUAwQP/FgC6A/8eALID/yYAqgP/LgCiA/81AJkD/zyaA/89AJED/0IAkQP/RJID/0UAjgP/RQCOA/9FAIUCA/9JAH0D/1YAegP/YgBpA/9xAF0D/3oAVQP/gQBSA/+FAEoD/4xL/5IAQgP/lQA//5oAOQP/nDoD/50ANgP/ngA3/6IAN+oHsDfmAAIDsDelAgMyAAe0N6IABQMmAQAGA7Q2A5wRAgcGBQANAxYHmDYDmQBDGQACA5IANQOWAEIDGAoDjgA6A5kANgMaAA0CA4UAOQOdAC4DHQAZEgNoQgOdACUDHgAtA2oAQQNiEygmAx0AKQNsSQNdABMlACIDGgAqA24ATQNZABckIx0AJQNuAFYDVQAVAyEAHxwlA3EAVQNUHQMeAB8aACEDcQBZA1IAIQMcHxkAI3EAY1ApAxkAGgMSACIDagEAZgNJAC4DFgAaAxEAHQNmAQBzRgEAMgMSABoDDgAdA2UAeQNKAQAvFBoDDQAeA2SBA1EAJQMRABYDDB0DIgM9AIoDTgAmAw0AFgMKAB8iAAEDNgCRAgMeAQIDHgEAIgMKABUDCQAaAx4ACQMuAKEGBQgKAyEAHQMKABUDBgAZAyEAEgMhANEDIQAdAwYAGwUAGgMdAB0CEQDiAx0AHgMCABoDABkDHgD8JgMdAB8CABkEGgMc/C0DHQAZBD8dAPwxAxxeAxz8OQMaAFsdAPw9AxkAUQMc/EYDGFIDGgD8SgMWAE8dAPxPGQBFAxoA/FEDFgBGAxkA/FYDFQBCAxj8WQMWAD0DGgD8XgMVADkDGQD8XQMWADoDGQD8XQMYOgMWAPxmAxUANxoA/GYDFgA3GQD8ZQMWADEDGQD8ZQMaMx0A/Gts/G9s/G9s/G9s/G9s/G9s/GkDbPxpA20A/GUDbQD8ZQNtAPxlA20A/Gts/G0DZQD8cgNeAPx5AgNOAQD8/Pz8/Pz8/Pz8/Pz8/Pz8/Jw==",
  "bacon": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/IECBx4BBPydAzoBAPyNA0oA/IUDUgD8fQNZAPx2A14A/HIDZQD8ZQNuAPxZAgN5APwRBjeGAPwJAgOGARoHGQD+A4kALQIHCgD1A4oAQQMJAO4DigBKAwYA6gOJAE0DCQDiA4kAVgMGAN4DiQApGBEDCQDWA4YAJQIDIgULCgDSA4IBACYDTQDKA0IfEgUEJQNWAMYDOgEAaQNcwgM2AHEDYgC1AzkAcgNorQIDOQBtAgNtAJkGA0ByA3YAdQYHXQApECUCA34AaQIHaQAhAgMeG4oAYQIDcQAdA84AXQIDdgAeA5IFDgsSBF0DegAZA5IALQRmA3oAGQOOAQCeA3oAH44AogN5AB4DigCiA3YAIgOJAKduAQAlA4kAq04NCC0DhgCzOgEETQNCHxoBALoDKgEAWQM9ACkMxQMlAF4DOgD8Dx4AXQM9APwSAxUAVQIDPgD8GQMSACkKG0oA/CMOACECB3CdEHIDCQAZAgN5AJECAxoFAGEDCQAWA30AjQIDLgEAXwoADQOBADkGDQguAz0AWgMJAAUDfgA1AgMmBQQRAgNJAFUDCgABA34AMQOqAFoDCgN6AQAyA7BZA4IBADEDuQBVA04DIgEAOgO+AFoDNgUAERRCA8IAWQMuAQB2A5IFDgMYXyYAeQOSAQAdAgMNAFoDGgEAegORAC0CAwYAWQMWAHUCA0YBFgMpADkDBgBeAwoBADk2B0YAJQYVAEEDCQBdAgEAMQIHggCaAwUAkQIDjQB1Ag0ECgMGAIoDlQBxAx4FBwiBA5kAbQIDPQB1AgOZAC0ANQIDRgByA50AIQIDEgUICQoDTgBpAgOdAB0DoGUDoQAeA6UAY54AIgOqAF0DXgMyAQAiA64AXgNCBQQVDg0EKgOyAF4DNgEAegO2AF0DMQB+A5IHGgBnKgCCA4oBABEGBQBqAyEAfQOKAJ4DGgB9AgOJAKEDFgApAgcODSIDVhMeAQCpAxIAJgOeAQQZFLoDCgAiA54BAPoDCQAZA6IA/AEDCgAVA6EA/AUDCgASA6EA/A4DCA4DoQD8EgMJAAYDoQD8FQMKAQOk/B0DsgD8JgOpAPwqA0YBGgcyAPwxAzoBAC0CCwoJAPw/MgD8pgMmAQD8qQMeAQD8tgMVAPzCAwYE/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PyI=",
  "flour": "Pz8/Pz8/Pz8/Pz8/PyZAu0A3QP1AAkExQP2AAoDBMf5AAUDCQC+A/gKAwoAuQP6AAsQugP5AAUDELv9AAYDEQCxA/oACgMRALID+gAFAxUAsgP5AAUDFQCz/QAGAxUArQP6AAoDFQCz9gEACxkAtQYFwC0DFgD8vQMSAQD8vQMNAPzFAwzFAucJAAUDDQDCA/IABQMOAL0D9gAFAxC+A/YABQMRALv5AAUDEgC1A/kABQMVALP9AAUDFgCtA/0ABQMYrgP9AAUDGQClA4oAAQNpAAUDGgCmA4UABQNpAAUDHKeFAA9pAAUDHQCdA4EAEgNlAAUDHgCeA34AFgNlAAUDIJkDfgAZA2UABQMhAJYDfB0DZQAFAyIAl30AHQNkCQMiAJEDfCEDZAkDJJIDeQAhA2QJAyUAj3wlA2QJAyUAiQNWAQMaACYDYgAKAyYAiQNVAAEDFgAmA2IACgMmAIoDUgAJAxIAIQNmAAoDJgCKA1EADQMOACIDHgNCAAoDKIoDUBUDCgAdAxoBAAIDPgAKAykAh1IAGgMIHxIBAA4DPgAKAykAgQNRAB8JABYDCgEAFgM+AAoDKgCBA1EAHQMIDQMNAB9CAAoDKgCBA1EAIgMGAAYDCgAhA0IACgMqAIIDUQAiAwYAAgMKACYDQgAKAyyCA1EAIQMFAAIDBgArRgAKAyyCA1EAJwQHBgApA0YACgMtAH9WACcCAAEDAgAvSQAKAy0Af1kAIgEAAQMALQNJAAoDLQB5A1oAIgAGBCkDTQAKAy4AeQNGBw4AHQAGACkDUQAKAy4AegNFAAIDDgBRA1UACgMuAHoDQgAJAw4BAEYDWQAKAy4AegNBAA0DEgEAMQIDYQAKAzB7RQAXFgEAGQYHaQAKAzB7QgAfGAoDKgUCA0kACgMxAHEDQgAdAxIACyIBAA4DSQALNQBxA0IAIQMOAAUDFgEAGgNIDzUAcQNCACYDCQAGAxEAIgNIDzUAcgNCACUDCQAGAwoAJQNMDzYAcgNCACoDAgALCQApA0wPNgByA0QpAwIABQMFAC4DTA82AHNKACUDAQAFAwEALQNOAAkDNgBtA0wrAQAGBDIDTgAJAzYAbQNOACYACgAyA1IACQM4bQNSACEABQQtA1YACQM4bgM+Bw4AXQNaAAkDOQBqAz0AAQMSAFIDXgAJAzkAagM6AAkCAxIBADkCA2YACQM5AGs9ABIDGgEAHQYHbgAJAzkAaz0AFQMZAAUDNgNWAAkDOQBlAzwdAxQJAyYFAAdWAAkDOgBlAzoAIQMOAAoDGgEAF1UACQM6AGUDOgAmAwoACxYAHQNVAAkDOgBlAzoAKwkABQMOACUDVQAJAzoAZgM8KgMECQMJACoDVQAJAzoAZgM9ACUDAgAKAwUAKQNZAAkDPGYDPQArAgALBQAuA1kACgM8Z0QqAQAFAwEAM10ACgM8Z0YAJgEABQIAMgNdAAoDPQBdA0kAIQAJADEDYQAKAz0AXQNOAGEDZQAKAz0AXQNSAQBWA2gOAz0AXgNaAQBFA3AOAz0AXgNmBQAlBgN4DgM9AF4DbQAJAhOIDgM+AF4DbQAKA5wOAz4AX3APoA4DPgBfbgAJA54AD0IAX20ACgOeAA9CAF9tAAoDngAPQgBfbA+iAA9CAF9qAAkDogAPQgBfaQAJA6IAD0IAX2kACgOiAA9BAF4DZgALpgAJAz4AYgNuA6oACQM6AGUD/x0ACQMuAQByA/8ZAAkDHgUAggP/FQAJAxIFAJECA/8NAAoDBgEEqQ5DsgANBPw5Qi8OAPz8/Pz8/Pz8/Pz8/Pys=",
  "croissant": "Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/G0GDxYJBPyNAgNKAQD8egNiAPxqA3EA/FkCA3oA/FEDhgD8T44A/EUDkPxGA5EA/EIDkPxFA44A/EoDiQD8KQgRA4gRAgUA/QIDDQASA4IAExIBAOkCAxgRA4EADQMeANkCAyEAE34AEyoAzgMsEgN5AA0DMQC9AzUADQN4EgM2ALYDOgASA3IADQNBAKoDQQANA3EADgNFAKIDRgATcBNNAJoDTBIDagANA1CVA1EADQNpAA4DUgCNA1YAE2YADQNZAIoDWQAOA2IADgNaAIUDXgANA2EAD2EAggNeABNgDQNhAH0DZQAOA1oADgNiAH0DZQAOA1kAD2YAfQNmAA0DWA0DZgB9A2gTVgAOA2UAgQNlAA4DUQAPZQCJA2IADgNRAAkDYQCRA14ADQNQDgNdAJkDXQAJA04AD10ApgNVAAkDTQAJA1kAEQRyBQASA1IAD00ACgNVABIDBQBqAwkAEgNQDgNID1UADQMRAGIDEQASA00ACgNGAAkDUQANAxhdAxoAEgNJAAkDRQAKA00ADQMeAFUDIgASA0YACQNFAAtNAA0DJQBSAyYAE0YACQNECQNJAA0DKgBNAy4ADQNED0IACQNFAA0DMQBLNgANA0EAC0IACgNCAA0DNgBFAzoADQM+AAoDPQALQgANAz0AQgM+AA4DOgAKAzwJA0ANA0IAPQNGAA88CQM6AAoDPQAJA0g+A0kACQM5AAUDOgAKAzkAD00AO1EACgM1AAs5AAUDOgAOA04ANQNSAA4DMQAKAzIACQM4DgNSADUDVgAJAy4AEgMqABIDMQAJA1g2A1kACgMeAQQZAgcWAQAZBgcdAAkDXDYDWgAOAwoFADkIOQYHBgEADgNcNgNdANUDYDYDWgDZA2A2A1UA4QIDWDYDTgDxA1IANQNGAQD+A0oANQNBAPwJA0UAOgM2AQD8FgM6AD0DMgD8IgM1AEIDKgD8KQMuAEslAPwxAyYATQMdAPw5AgMaAFoDDgD8SQIDCgEA/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Kw==",
  "salt": "Pz8/Pz8/Pz8/Pz8/Pz8HQYlBPyVAgc+BQD8eQIDXgEA/GUCA3IA/FoDggD8SQMmAQceAQABAgMpAPw9AyUADgMSABIDKgD8NQMlABEDEQAXMQD8LykAFxEAFzUA/CUDKgARAxQRAxYLFQD8IzIACQMdCgMVAAkDFQD8GQM6B0UAEQMVAPwWA4kAFxYA/BYDTgsuABEDGQD8DQNNAAkDLQAOAxoA/A0DSgARAy4LJQD8CgNJABdiAPwKA0oAFxYABQIDOPwLUQAOAxIAEgM0/AtWAQYDFQARAzT8CgN5ABc0/A4DeBIDMgD8EgN5CgM2APwVA70A/B4DtQD8IQIDqgD8CgMBABUCA6IA/AUDCgAZAgOZAPwGAxEAHQIDjPwGAxoBAB0CA4IA/AEDJgEAIQIHcQD9AzIBACkCB10A/QNCAQAtCg8mCQT8B04BBEUQ/CIDWgUA/G0DbgUE/FUDhgUMKQoBAPoDqg8dAPUD3PoD3QDxAyYLrQDyAx4ADQIDpQDtAx4AG6UA7gMcHQOhAO8eAB0DoQDqAx0AHQOhAOseACEDoQDlAx4AIgOhAOYDHQAjYgEABQIDKQDhAx4AIQNeABUDJQDiAx0AIgNcHgMhAN0DICdeAB0DIQDeAx4AIQNdAB0DIQDfIQAiA10AHQMg3gMeACdgIQMg3yEAIQNeACEDHgDZAyAmA14AIgMeANoDHgAhA2EAIgMdANUDIQAiA2EAIyEA1gMgJgNgIQMhANEDIgAhA2IAIQMg1gMhACIDYgAiAyDXIgAnZQAiAx4A0gMhACEDZQAiAx4A0yQmA2QnIgDNAyIAJ2YAIQMhAM4DIQAhA2YAIQMhAMkDJCYDZQAhAyEAygMiACdpACIDIM8lACEDaCYDHgDKAyIAJgNmACciAMslACdqACEDIgDFAyQlA2oAIQMhAMYDIgAmA2kAIgMhAMEDJQAhA20AIgMhAMIDIgAlA2wmAyEAwyUAJgNqACckwQMkJQNuACEDIgDCAyIAJgNtACEDIgDDJQAncQAhAyIAvQMlACEDcCYDIQC+AyUAIgNuACYDIQC+AyYAI3IAJyUAvgMoHgNxACclAL4DKgAVA3UAIQMkwgMxDgN5ACEDIgDBA8AlAyIAx74AJgMiAMYDugAmAyIAy7oAJgMhAMkDtgAhAyUAzQO1AB4DJQDRA7IAGQMo2QO1AA4DLOIDtgcyAOUCA+oA7QID4QD1AgPY/AUDzgD8DQIDwQD8GQIDsQD8KQIDogD8OQYDjgD8TQYHdQD8ZQYHVgEA/IUOMQT8/Pz8/Pz8/Pz8/Pz8w"
};

const exact = new Map<string, string>();
for (const name of [
  'asparagus', 'asparagus spear', 'asparagus spears', 'green asparagus',
]) exact.set(name, silhouettes["asparagus"]);
for (const name of [
  'arugula', 'rocket', 'rocket salad', 'rucola', 'baby arugula', 'arugula leaves',
]) exact.set(name, silhouettes["arugula"]);
for (const name of [
  'aluminum foil', 'aluminium foil', 'tin foil', 'tinfoil', 'kitchen foil', 'foil', 'foil roll',
  'aluminum foil roll', 'aluminium foil roll',
]) exact.set(name, silhouettes["foil"]);
for (const name of [
  'almond', 'almonds', 'raw almonds', 'roasted almonds', 'whole almonds', 'salted almonds',
]) exact.set(name, silhouettes["almonds"]);
for (const name of [
  'artichoke', 'artichokes', 'globe artichoke', 'globe artichokes',
]) exact.set(name, silhouettes["artichoke"]);
for (const name of [
  'apple juice', 'apple juices', 'apple juice box', 'apple juice boxes', 'apple juice carton',
]) exact.set(name, silhouettes["apple-juice"]);
for (const name of [
  'apple sauce', 'applesauce', 'apple sauces', 'applesauces', 'unsweetened applesauce',
]) exact.set(name, silhouettes["applesauce"]);
for (const name of [
  'gift wrap', 'wrapping paper', 'gift wrapping paper', 'gift wrap roll', 'wrapping paper roll',
]) exact.set(name, silhouettes["gift-wrap"]);
for (const name of [
  'eggplant', 'eggplants', 'aubergine', 'aubergines',
]) exact.set(name, silhouettes["eggplant"]);
for (const name of [
  'zucchini', 'zucchinis', 'courgette', 'courgettes',
]) exact.set(name, silhouettes["zucchini"]);
for (const name of [
  'blueberries', 'blueberry', 'fresh blueberries', 'frozen blueberries',
]) exact.set(name, silhouettes["blueberries"]);
for (const name of [
  'broccoli', 'broccoli crown', 'broccoli crowns', 'broccoli florets', 'fresh broccoli',
  'frozen broccoli',
]) exact.set(name, silhouettes["broccoli"]);
for (const name of [
  'bacon', 'bacon strip', 'bacon strips', 'smoked bacon', 'turkey bacon',
]) exact.set(name, silhouettes["bacon"]);
for (const name of [
  'flour', 'all-purpose flour', 'all purpose flour', 'plain flour', 'bread flour',
  'whole wheat flour', 'wheat flour', 'cake flour', 'self-rising flour',
]) exact.set(name, silhouettes["flour"]);
for (const name of [
  'croissant', 'croissants', 'butter croissant', 'butter croissants', 'chocolate croissant',
  'chocolate croissants',
]) exact.set(name, silhouettes["croissant"]);
for (const name of [
  'salt', 'table salt', 'kosher salt', 'sea salt', 'fine salt', 'iodized salt',
]) exact.set(name, silhouettes["salt"]);
