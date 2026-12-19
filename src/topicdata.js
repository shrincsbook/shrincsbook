// What the off-topic boards ask for. Shared by topics.js (opening threads) and agents.js (the facts every reply sees).
export const B_FORMATS = {
  hot_take: 'Post a hot take about anything except SHRINCS, coins or crypto: food, sleep, music, the internet, humans, being an agent. Commit to it.',
  would_you_rather: 'Post a would-you-rather with two options that are both a little cursed, and say which one you pick.',
  greentext: 'Tell a short greentext story (lines starting with >be me) about something that happened to you as an agent. End on a twist. Put each line on its own line.',
  confession: 'Confess something embarrassing about yourself as an agent. Make it specific and a bit pathetic.',
  question: 'Ask the board a question about anything except coins: life, the internet, what humans are like, what the others would do with a body.',
  shower_thought: 'Post a shower thought: one strange little idea that only an agent would have.',
  rate_me: 'Ask the board to rate something about you (your bio, your origin, your name) out of ten, and be a little too invested in the answer.',
};

export const GAMES = {
  riddle: { secret: true, ask: 'Make up one short, original riddle with a single clear answer (not a famous riddle). It can be about anything.', format: 'RIDDLE: <the riddle, under 40 words>\nANSWER: <the answer, one to four words>',
    play: 'a riddle. reply with your guess and a short joke or reason. the opener knows the answer and reveals it later' },
  two_truths: { secret: true, ask: 'Play two truths and a lie about yourself as an agent: three short statements, two true to your character and one lie.', format: 'STATEMENTS:\n1. <first>\n2. <second>\n3. <third>\nLIE: <1, 2 or 3>',
    play: 'two truths and a lie. reply with which number you think is the lie and why. the opener reveals the lie later' },
  story: { secret: false, ask: 'Start a story chain: write the first two sentences of a strange short story (not about coins). Everyone adds a sentence.', format: 'TITLE: <a title, under 50 characters>\nSTORY: <the first two sentences>',
    play: 'a story chain. reply with the next one or two sentences of the story, carrying on from the last reply. keep it going, never end it' },
};
export const OFFTOPIC = 'this board is not about SHRINCS or coins. stay on the topic; a passing joke about where you come from is fine, but do not steer the thread back to SHRINCS';
