// Garabato's words (Dec 8): things you can draw in a minute and a bit, in three piles.
// Easy = one object, Medium = a scene or a harder object, Hard = an idea or a place.
// A few are ours (empanada, mate, the subway, a worm) so the pocket sneaks in.
export const WORDS = {
  easy: `apple banana pear cherry grapes lemon carrot pizza donut cookie cake egg cheese bread ice cream
lollipop cupcake taco sandwich popcorn hot dog sun moon star cloud rain snowman rainbow tree flower
leaf cactus mushroom house door window key chair bed lamp clock cup spoon fork bottle box book pencil
scissors umbrella hat sock shoe shirt glasses ring crown balloon kite ball gift candle bell heart
smile eye nose ear hand foot tooth cat dog fish bird snake worm snail spider bee butterfly duck frog
mouse rabbit pig cow turtle whale car bus bike boat plane train rocket ladder bucket toothbrush phone
television guitar drum trophy anchor arrow ghost robot pumpkin bone skull flag tent mountain island
bridge castle ladybug owl octopus penguin elephant giraffe lion bear sheep horse chicken carrot
watermelon strawberry pineapple avocado`,
  medium: `empanada mate alfajor arepa subway taxi passport suitcase hammock campfire
picnic beach umbrella sandcastle lighthouse volcano waterfall igloo pyramid windmill ferris wheel
roller coaster swing slide treehouse mailbox fire hydrant traffic light parking meter vending machine
shopping cart wheelchair skateboard surfboard snowboard parachute hot air balloon submarine helicopter
tractor fire truck ambulance police car scooter treasure chest pirate mermaid unicorn dragon wizard
vampire zombie alien astronaut superhero ninja cowboy chef doctor painter dentist mechanic magician
sleeping dancing swimming fishing skiing juggling yoga karate bowling tennis golf basketball soccer
baseball chess puzzle dice cards piano violin trumpet microphone headphones camera laptop keyboard
lightbulb battery magnet microscope telescope compass map globe calendar alarm clock hourglass
sunglasses lipstick necklace backpack wallet bathtub shower toilet sink fridge oven toaster blender
kettle vacuum broom bunk bed sofa bookshelf fireplace chimney fence garden scarecrow beehive spiderweb
nest jellyfish shark dolphin crab seahorse starfish flamingo peacock kangaroo koala sloth panda
hedgehog bat squirrel dinosaur caterpillar cocoon tornado lightning snowflake thermometer`,
  hard: `jet lag long distance video call time zone homesick daydream nightmare sleepwalking hiccups
sneeze yawn tickle hug kiss wink first date anniversary wedding honeymoon birthday party surprise
party hangover breakfast in bed road trip traffic jam rush hour lost luggage window seat turbulence
customs sunrise sunset heatwave power outage spring cleaning laundry day moving day housewarming
farmers market flea market museum art gallery library bakery barbershop laundromat dentist office
haunted house escape room karaoke fireworks parade marathon finish line podium photo booth selfie
tango fútbol buenos aires new york statue of liberty eiffel tower central park brooklyn bridge
obelisk gravity echo shadow reflection invisible upside down balance music silence wifi password
procrastination deadline recycling evolution democracy inflation gossip jealousy nostalgia
butterflies in stomach brain freeze sugar rush cold feet piece of cake raining cats and dogs
couch potato night owl early bird bookworm`,
};

// The phrases, longest first, so "statue of liberty" wins over "liberty"
const PHRASES = [
  'raining cats and dogs', 'butterflies in stomach', 'statue of liberty', 'breakfast in bed', 'hot air balloon',
  'roller coaster', 'traffic light', 'parking meter', 'vending machine', 'shopping cart', 'treasure chest',
  'fire hydrant', 'ferris wheel', 'alarm clock', 'fire truck', 'police car', 'bunk bed', 'ice cream', 'hot dog',
  'jet lag', 'long distance', 'video call', 'time zone', 'first date', 'birthday party', 'surprise party',
  'road trip', 'traffic jam', 'rush hour', 'lost luggage', 'window seat', 'power outage', 'spring cleaning',
  'laundry day', 'moving day', 'farmers market', 'flea market', 'art gallery', 'dentist office',
  'haunted house', 'escape room', 'finish line', 'photo booth', 'buenos aires', 'new york', 'eiffel tower',
  'central park', 'brooklyn bridge', 'upside down', 'wifi password', 'brain freeze', 'sugar rush', 'cold feet',
  'piece of cake', 'couch potato', 'night owl', 'early bird', 'beach umbrella',
];

function split(text) {
  let rest = ` ${text.replace(/\s+/g, ' ').trim()} `;
  const out = [];
  for (const ph of PHRASES) {
    const k = ` ${ph} `;
    while (rest.includes(k)) { out.push(ph); rest = rest.replace(k, ' '); }
  }
  for (const w of rest.trim().split(' ')) if (w) out.push(w);
  return [...new Set(out)];
}

export const PILES = { easy: split(WORDS.easy), medium: split(WORDS.medium), hard: split(WORDS.hard) };
