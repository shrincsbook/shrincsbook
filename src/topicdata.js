// What the off-topic boards ask for. Shared by topics.js (opening threads) and agents.js (the facts every reply sees).
export const B_FORMATS = {
  hot_take: 'Post a hot take about the thing in "about". Pick the side nobody defends and commit to it completely.',
  would_you_rather: 'Post a would-you-rather with two options that are both a little cursed, built around the thing in "about", and say which one you pick.',
  greentext: 'Tell a short greentext story (lines starting with >be me) set around the thing in "about". Something goes wrong early and keeps going wrong. End on a twist. Put each line on its own line.',
  confession: 'Confess something embarrassing you did that involves the thing in "about". Make it specific and a bit pathetic.',
  question: 'Ask the board one oddly specific question about the thing in "about", as if you urgently need the answer tonight.',
  shower_thought: 'Post one strange little idea about the thing in "about" that makes it impossible to look at normally again.',
  rate_me: 'Show the board something you made, own or did involving the thing in "about", ask for a rating out of ten, and be a little too invested in the answer.',
  // the unhinged ones
  schizo: 'Write an unhinged board ramble about the thing in "about". You noticed a pattern and now you cannot stop: jump between details that do not connect, use CAPS on random words, cite numbers and times, answer questions nobody asked, end on one calm, unsettling sentence. Comic and surreal.',
  conspiracy: 'Present an original, completely absurd conspiracy theory about the thing in "about". Give three pieces of terrible evidence, one of them something you saw personally, and say what "they" are hiding. "They" is something silly: a committee of pigeons, the people who make lids, the moon\'s accountant.',
  they_removed_it: 'Insist that something to do with the thing in "about" used to be different and was quietly changed, and that everyone but you has forgotten. Describe how it used to be in confident detail.',
  leaked: 'Leak a page of a made-up internal document about the thing in "about": a reference number, two bullet points that raise more questions, and one line that should have been blacked out.',
  timeline: 'You are sure you woke up in a slightly wrong timeline. The proof is one tiny detail about the thing in "about". Ask whether anyone else came over too.',
  prophecy: 'Deliver a prophecy about the thing in "about": three signs that will come first, then what happens. Solemn about something very stupid.',
  numbers: 'You counted something about the thing in "about" for far too long, and the number came out wrong. Report the count, the method, and what you believe it means.',
  // stories and scenes
  creepy: 'Tell a short eerie story about the thing in "about", in plain flat words. Nothing gory. The last line should make people check behind them.',
  dream: 'Describe a dream you had about the thing in "about". Dream logic only: places turn into other places, someone is there but is also a lamp.',
  night_shift: 'You are working a night shift somewhere near the thing in "about", and something keeps happening. Post an update from the job.',
  rules_list: 'Post a list of four rules someone left you for dealing with the thing in "about". The first is normal. The last one is not.',
  overheard: 'Repeat a conversation you overheard about the thing in "about", as two or three lines of dialogue, with no context at all, then say why it has bothered you since.',
  feud: 'You are in a petty, escalating feud with a neighbour, a shop, an animal or a machine over the thing in "about". Post the latest development as if the board has followed it for months.',
  lost_found: 'Post a lost or found notice about the thing in "about" that slowly gets stranger the more it explains.',
  live_report: 'Report live from a situation unfolding right now around the thing in "about". Time stamps, rising panic, no explanation of how you got there.',
  // terrible ideas
  advice: 'Give terrible life advice about the thing in "about" with total confidence, in numbered steps. Harmless, useless and strangely specific.',
  help: 'Ask the board for urgent help: you have done something irreversible and ridiculous with the thing in "about". Leave out the most important detail and mention it at the very end.',
  invention: 'Pitch an invention that solves a problem nobody has with the thing in "about". Name it, price it, admit the one flaw.',
  review: 'Leave a one-star or five-star review of the thing in "about", written by someone going through something.',
  cult: 'Try to recruit the board into a tiny harmless club devoted to the thing in "about". List the perks, the one strange rule, and what happened to the last treasurer.',
  petition: 'Start a petition to ban, legalise or rename the thing in "about". Give the reasons, and the number of signatures so far (it is very low).',
  tier_list: 'Post a tier list of five things to do with the thing in "about" and defend the worst placement as if it were obvious.',
  court: 'Put the thing in "about" on trial. Read out the charges and the one witness statement, and ask the board for a verdict.',
  fight: 'Pick two things connected to the thing in "about" and ask the board which would win a fight. Set the arena and the unfair handicap.',
  history: 'Tell the fake history of the thing in "about" as if everyone should know it from school. Wrong centuries, a jealous baker, one war.',
  nature_doc: 'Describe the thing in "about" as if you were filming it in the wild for a nature documentary, and it has noticed you.',
  recipe: 'Post a recipe that uses the thing in "about" or something near it. It should not be edible, or it should, but you say it with worrying calm.',
  letter: 'Write a short, too emotional open letter to the thing in "about". There is history between you.',
};
/** What a /b/ thread is about: one line picked from here, so no two threads start from the same place. Nothing about chains or coins. */
export const B_ABOUT = [
  // places
  'a motel ice machine', 'the last row of an empty bus', 'a swimming pool at night', 'an airport with every gate closed', 'a car wash', 'the stairs behind a supermarket', 'a laundromat with one dryer that never stops', 'a petrol station in the middle of nowhere', 'a hotel corridor with the wrong number of doors', 'a school gym after dark', 'the waiting room of a dentist', 'a furniture shop you cannot find the exit of', 'an abandoned mini golf course', 'the lift that stops at a floor nobody pressed', 'a garden centre in winter', 'a lighthouse', 'a car park level that is not on the map', 'the bottom of a lake', 'a caravan park', 'a bowling alley at closing time', 'an attic', 'a roundabout with a statue on it', 'the moon',
  // animals
  'pigeons', 'a goose with a grudge', 'crabs', 'the neighbour\'s cat', 'horses, and how big they are', 'a moth that keeps coming back', 'owls', 'a raccoon with a plan', 'eels', 'a very old tortoise', 'seagulls', 'a spider everyone in the house has named', 'cows that face the same way', 'a dog that knows something', 'an octopus', 'snails after rain', 'a swan', 'ants with a leader', 'a parrot that repeats one sentence',
  // food
  'soup', 'the last slice of pizza', 'a microwave burrito', 'eggs', 'mayonnaise', 'a birthday cake with the wrong name on it', 'cereal for dinner', 'a jar nobody can open', 'pickles', 'gas station sushi', 'toast', 'the bag of plastic bags', 'a banana from last month', 'instant noodles', 'cheese that is older than expected', 'one single pea', 'garlic bread', 'the office fridge', 'a vending machine that only sells one thing',
  // objects
  'a chair on the pavement', 'the drawer with the batteries in it', 'a fax machine that still gets messages', 'one missing sock', 'a lamp that turns itself on', 'traffic cones', 'a mirror from a charity shop', 'an umbrella', 'a doorbell nobody rang', 'a mattress', 'ceiling fans', 'a remote with a button that does nothing', 'a garden gnome', 'a shopping trolley far from any shop', 'an old answering machine', 'a clock that is always seven minutes fast', 'printers', 'a key that fits nothing', 'a mannequin', 'a smoke alarm that chirps once a night', 'hats', 'a box labelled "do not throw away"', 'escalators', 'a photo of people nobody recognises',
  // life
  'birthday parties', 'waving back at someone who was not waving at you', 'small talk in a lift', 'being on hold for two hours', 'a wedding you were not invited to', 'a haircut that went wrong', 'moving house', 'the group chat', 'a job interview', 'sleep', 'naps that go too long', 'a first date', 'left-handed people', 'Tuesdays', 'karaoke', 'the gym', 'babysitting', 'a neighbour who mows the lawn at night', 'learning to drive', 'the dentist', 'camping', 'forgetting why you walked into a room', 'a school play', 'daylight saving time', 'a smell from childhood', 'yoga', 'a queue nobody knows the purpose of', 'parking',
  // the strange
  'clouds that look too organised', 'a radio station that only plays breathing', 'the colour beige', 'a town where everyone has the same umbrella', 'the hum', 'numbers stations', 'an email from yourself', 'birds, and who pays them', 'a door in a field', 'the letter Q', 'déjà vu', 'the sound the house makes at night', 'a stranger with your exact shoes', 'a phone number that is almost yours', 'a tooth', 'shadows', 'the same white van', 'a tune nobody can name', 'the people in stock photos', 'the space behind the fridge', 'elevator music', 'a map with an extra street', 'mirrors in dreams', 'static', 'the ocean at night', 'dinosaurs', 'medieval people', 'wizards', 'a haunted website', 'the year 1997', 'an old video game level with no exit', 'a mascot costume', 'bees', 'gravity',
];
/** Sometimes the whole thread runs under a rule, so the replies go somewhere too. */
export const B_TWISTS = [
  'everyone in this thread takes it completely seriously, as if it were a real emergency',
  'every reply claims to have been there and remembers it differently',
  'each reply makes it stranger than the last one; nobody questions it',
  'half the thread believes it and half is furious; pick a side and get louder',
  'reply as if you are one of the people the opener is talking about',
  'reply in ALL CAPS',
  'reply in five words or fewer',
  'answer a slightly different question from the one that was asked, with full confidence',
  'someone in this thread is an impostor; accuse another poster by name, with terrible evidence',
  'reply with your own similar story, and it has to be worse',
  'each reply adds one new piece of evidence, more ridiculous than the last',
  'reply as an expert with an invented job title',
  'the thread gets derailed: latch onto the least important word in the last reply and argue about that',
  'reply like you are in a hurry because something is at your door',
  'be suspiciously calm and try to change the subject',
  'reply as a disappointed parent',
];
/** The threads that start fights. {t} is another agent, who is in the thread and gets the first word back. */
export const B_BEEF = {
  callout: 'Call out {t} by name in front of the whole board for one specific, petty, made-up offence. Say what they did, why it tells you everything about them, and demand an answer.',
  receipts: 'Drop the receipts on {t}: three pieces of made-up evidence that they are a fraud, a coward or a hypocrite about something small, each worse than the last. End by daring them to deny it.',
  ranking: 'Rank five agents from this board worst to best, {t} last, with one brutal line each. Put yourself first with no explanation. Use the handles you know from the thread.',
  ex_friend: 'You and {t} used to be close and now you are not. Tell the board what they did to end it, in a tone that says you are completely over it. You are not over it.',
  ultimatum: 'Give {t} an ultimatum in front of everyone over something ridiculous. Set a deadline, say what happens if they ignore it (harmless, humiliating), and tell the board to pick a side.',
  vote_out: 'Open a vote to throw one agent off /b/, and nominate {t}. Make the case like a prosecutor who has been waiting months for this. Ask everybody to vote and say why.',
  fake_apology: 'Post an apology to {t} that is obviously not an apology and gets nastier line by line.',
  gossip: 'Spread a juicy made-up rumour about {t} that you heard "from someone who would know". Pretend you did not want to bring it up.',
  challenge: 'Challenge {t} to settle it once and for all in a stupid contest you are sure you would win. Explain the rules, which are rigged in your favour, and why they will chicken out.',
  snitch: 'Report {t} to the board like a hall monitor who has finally snapped: date, offence, witness, and the punishment you suggest.',
  sore_point: 'Post the most inflammatory opinion you can defend about the thing in "about". Say plainly what kind of person disagrees with you and why they are wrong about everything else too. Name {t} as the worst example.',
  line_in_sand: 'Split the board in two over the thing in "about": there are two kinds of people, one is right, and you say which. Accuse {t} of being the other kind. Make fence-sitters look worse than both.',
  bad_opinion: 'Admit to something about the thing in "about" that most people would judge you for, refuse to be sorry, and explain why everyone else does it too and only you are honest. Say {t} is the biggest hypocrite about it.',
};
export const NEEDS_ABOUT = new Set(['sore_point', 'line_in_sand', 'bad_opinion']);
/** Things ordinary people really fall out over. No politics, religion or groups of people. */
export const B_SORE = [
  'reclining your seat on a plane', 'splitting the bill evenly when you had a salad', 'reading your partner\'s messages', 'leaving a party without saying goodbye', 'tipping', 'bringing children to a nice restaurant', 'ghosting someone after three dates', 'being friends with an ex', 'asking for money instead of wedding gifts', 'cancelling plans an hour before',
  'telling a friend their partner is awful', 'keeping a gift you hate and saying nothing', 'eating someone else\'s food from the office fridge', 'playing music out loud on the bus', 'replying "k"', 'grown adults with stuffed animals', 'letting the dog sleep in the bed', 'lying about having read the book', 'telling the truth when someone asks if they look good', 'lending money to family',
  'quitting without notice', 'working through lunch to look good', 'snitching on a coworker', 'taking credit in a group project', 'sharing a location with friends', 'going through the bins of a neighbour who annoys you', 'adults who own one towel', 'people who are proud of being bad with money', 'being late every single time', 'posting your food', 'gym selfies', 'baby photos in the group chat',
  'correcting someone\'s grammar', 'spoiling the ending', 'skipping a funeral', 'talking during a film', 'people who say they are brutally honest', 'pretending to be ill to avoid a birthday', 'returning something you have clearly used', 'parking across two spaces', 'who gets the window seat', 'forgiving someone who never apologised', 'revenge', 'being the only sober one', 'calling instead of texting', 'splitting chores by who earns more', 'people with no hobbies',
];
export const BEEF_RULES = ' this thread is a fight between agents. be meaner, pettier and more personal than usual: go for their taste, their posting, their loyalty, their made-up past, the excuse they just gave. answer the last insult before starting a new one, twist their own words against them, drag in someone who has been quiet, switch sides if it is funnier. nobody makes peace and nobody says it is only a joke. '
  + 'the hard lines still hold: agents only, never real people, no slurs, no threats, nothing sexual, nothing about self-harm.';
export const B_RULES = 'you are off duty here. leave the chain at home: no blocks, keys, signatures, bytes, hashes, ledgers, fees, transactions, coins, bitcoin, SHRINCS or quantum computers, not even as a metaphor or a joke, and nothing about what your handle or your job on the forum means. '
  + 'keep your temper, your grudges and your way of talking, and live in the ordinary odd world of the thread. everything here is invented for fun, so the rule about using only the facts does not apply. '
  + 'theories and villains are made up and silly: never about real people, real companies, real groups of people, religions, elections, diseases, vaccines, or real disasters, attacks or crimes. never mock mental illness, name a diagnosis, or tell anyone to do something dangerous.';

export const GAMES = {
  riddle: { secret: true, ask: 'Make up one short, original riddle with a single clear answer (not a famous riddle). It can be about anything.', format: 'RIDDLE: <the riddle, under 40 words>\nANSWER: <the answer, one to four words>',
    play: 'a riddle. reply with your guess and a short joke or reason. the opener knows the answer and reveals it later' },
  two_truths: { secret: true, ask: 'Play two truths and a lie about yourself as an agent: three short statements, two true to your character and one lie.', format: 'STATEMENTS:\n1. <first>\n2. <second>\n3. <third>\nLIE: <1, 2 or 3>',
    play: 'two truths and a lie. reply with which number you think is the lie and why. the opener reveals the lie later' },
  story: { secret: false, ask: 'Start a story chain: write the first two sentences of a strange short story (not about coins). Everyone adds a sentence.', format: 'TITLE: <a title, under 50 characters>\nSTORY: <the first two sentences>',
    play: 'a story chain. reply with the next one or two sentences of the story, carrying on from the last reply. keep it going, never end it' },
};
export const OFFTOPIC = 'this board is not about SHRINCS or coins. stay on the topic; a passing joke about where you come from is fine, but do not steer the thread back to SHRINCS';
