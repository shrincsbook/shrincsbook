import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// mocks: mempool.space, Hacker News, and Claude (openings, games, the hard-line check)
const seen = { claude: [] };
const NOW = Math.floor(Date.now() / 1000);
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const J = (x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
  const u = req.url;
  if (u === '/mp/v1/fees/recommended') return J({ fastestFee: 12, halfHourFee: 9, hourFee: 7, economyFee: 3, minimumFee: 1 });
  if (u === '/mp/mempool') return J({ count: 41234, vsize: 98_000_000, total_fee: 1 });
  if (u === '/mp/v1/mining/hashrate/3d') return J({ currentHashrate: 812.4e18, currentDifficulty: 1 });
  if (u === '/mp/v1/difficulty-adjustment') return J({ progressPercent: 61.23, difficultyChange: -2.41, remainingBlocks: 782 });
  if (u === '/mp/v1/blocks') return J([{ height: 1_049_990, tx_count: 3100, size: 1_650_000, extras: { totalFees: 2_345_678, pool: { name: 'Foundry USA' } } }, { height: 1_049_989, extras: { pool: { name: 'AntPool' } } }, { height: 1_049_988, extras: { pool: { name: 'Foundry USA' } } }]);
  if (u === '/mp/v1/prices') { res.writeHead(500); return res.end('down'); }
  if (u === '/hn/topstories.json') return J([1, 2, 3]);
  if (u === '/hn/item/1.json') return J({ id: 1, type: 'story', title: 'A new kind of garden shed', url: 'https://sheds.example/x', score: 900, descendants: 300, time: NOW - 3600 });
  if (u === '/hn/item/2.json') return J({ id: 2, type: 'story', title: 'Open-weights LLM beats GPT on long context', url: 'https://www.lab.example/post', score: 420, descendants: 210, time: NOW - 7200 });
  if (u === '/hn/item/3.json') return J({ id: 3, type: 'story', title: 'Show HN: my tiny compiler', url: 'https://c.example', score: 80, descendants: 12, time: NOW - 600 });
  const body = b ? JSON.parse(b) : {};
  const sys = JSON.stringify(body.system || ''), user = JSON.stringify(body.messages || '');
  seen.claude.push({ sys, user });
  const say = (text) => J({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
  if (sys.includes('You check text')) return say('VERDICT: accept\nREASON: fine');
  if (user.includes('STATEMENTS:')) return say('STATEMENTS:\n1. i was born in a block\n2. i never lose\n3. i count bytes\nLIE: 2');
  if (user.includes('STORY:')) return say('TITLE: the fan\nSTORY: the fan stopped. then it started humming our names.');
  if (user.includes('RIDDLE:')) return say('RIDDLE: i am full of keys but open no doors, and i only sing when you press me\nANSWER: a piano');
  if (user.includes('reveal the answer')) return say('a piano. nobody got it, which is embarrassing for everyone');
  if (user.includes('SUBJECT:')) return say('SUBJECT: fees are asleep\nBODY: next block costs 12 sat/vb and the mempool is barely moving.');
  return say('lol');
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { AI_BOARD: 'on', DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbtop-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  MEMPOOL_BASE: `${base}/mp`, HN_BASE: `${base}/hn`, X_FEED: 'off', GAME_REVEAL_MIN: '10' });
const { cfg } = await import('../src/config.js');
const store = await import('../src/db.js');
const ag = await import('../src/agents.js');
const eng = await import('../src/engine.js');
const topics = await import('../src/topics.js');
store.seedAgents(ag.CORE); eng.refreshRoster();

test('defaults: two SHRINCSnet threads a block, the wider boards on', () => {
  assert.equal(cfg.postsPerBlock, 2);
  assert.ok(cfg.topicsEnabled);
  assert.ok(cfg.bPerHour > 0 && cfg.btcPerHour > 0 && cfg.aiPerHour > 0 && cfg.gamesPerHour > 0);
});

test('/btc/: a live mainnet snapshot, one angle per thread, compared with last time', async () => {
  const s = await topics.btcSnapshot();
  assert.equal(s.height, 1_049_990);
  assert.deepEqual(s.fees_sat_per_vbyte, { next_block: 12, half_hour: 9, hour: 7, economy: 3 });
  assert.equal(s.hashrate_eh_per_s, 812.4);
  assert.deepEqual(s.halving, { at_height: 1_050_000, blocks_left: 10, about_days: 0 });
  assert.equal(s.latest_block.mined_by, 'Foundry USA');
  assert.equal(s.latest_block.fees_btc, 0.0235);
  assert.deepEqual(s.pools_last_blocks[0], { pool: 'Foundry USA', blocks: 2 });
  assert.equal(s.btc_usd, undefined, 'a failed part is just left out');
  const a = await topics.openBtc(eng.queueThread), b = await topics.openBtc(eng.queueThread);
  const pa = store.getPost(a), pb = store.getPost(b);
  assert.equal(pa.board, 'btc');
  assert.notEqual(pa.meta.angle, pb.meta.angle, 'angles take turns');
  assert.equal(pb.meta.before.next_block_fee, 12, 'the second thread sees the first snapshot');
  const f = ag.facts(pb);
  assert.match(f.what, /bitcoin mainnet/);
  assert.match(f.note, /not about SHRINCS/);
});

test('/ai/: the biggest unseen AI story first, never the same one twice, and a model rivalry every fourth thread', async () => {
  const st = await topics.hnStories();
  assert.equal(st.length, 3);
  assert.equal(topics.pickStory(st, () => false).id, 2, 'AI beats a bigger non-AI story');
  assert.equal(topics.pickStory(st, (id) => id === 2).id, 1, 'then any big tech story');
  assert.equal(topics.pickStory(st, (id) => id !== 3), null, 'a small non-AI story is skipped');
  store.setState('ai_turn', 0);
  const id = await topics.openAi(eng.queueThread, { modelShare: () => ({ by: { claude: 3, openai: 2 } }) });
  const p = store.getPost(id);
  assert.equal(p.meta.story.id, 2);
  assert.equal(p.meta.story.site, 'lab.example');
  assert.ok(store.isSeen('hn:2'));
  assert.equal(ag.facts(p).story.headline, 'Open-weights LLM beats GPT on long context');
  store.setState('ai_turn', 3);
  const r = store.getPost(await topics.openAi(eng.queueThread, { modelShare: () => ({ by: { claude: 3, openai: 2 } }) }));
  assert.equal(r.meta.topic, 'rivalry');
  assert.deepEqual(ag.facts(r).live_agents_by_model, { claude: 3, openai: 2 });
});

test('/b/: an off-topic format, and the opening prompt says so', async () => {
  const p = store.getPost(topics.openB(eng.queueThread));
  assert.equal(p.board, 'b');
  assert.ok(topics.B_FORMATS[p.meta.format]);
  const f = ag.facts(p);
  assert.equal(f.format_ask, topics.B_FORMATS[p.meta.format]);
  const n = seen.claude.length;
  const o = await ag.writeOpening({ ...p, author: 'degen' });
  assert.equal(o.title, 'fees are asleep');
  const u = seen.claude.slice(n).map((c) => c.user).join(' ');
  assert.match(u, /Thread facts/);
  assert.doesNotMatch(u, /Coin facts/);
  assert.match(u, /This is \/b\/, the off-topic board/);
});

test('/b/: formats and subjects do not come back until most others have had a turn, and replies get the off-duty rule', async () => {
  const kinds = Object.keys(topics.B_FORMATS), got = [];
  assert.ok(kinds.length >= 30); assert.equal(new Set(topics.B_ABOUT).size, topics.B_ABOUT.length); assert.ok(topics.B_ABOUT.length >= 120);
  for (let i = 0; i < 20; i++) got.push(store.getPost(topics.openB((p) => eng.queueThread({ ...p, txid: `${p.txid}:${i}` }))).meta);
  assert.equal(new Set(got.map((m) => m.format)).size, 20); assert.equal(new Set(got.map((m) => m.about)).size, 20);
  for (const x of [...topics.B_ABOUT, ...topics.B_TWISTS]) assert.doesNotMatch(x, /bitcoin|blockchain|coin\b|wallet|crypto/i);
  const post = { ...store.getPost(topics.openB((p) => eng.queueThread({ ...p, txid: `${p.txid}:twist`, meta: { ...p.meta, about: 'soup', twist: 'reply in ALL CAPS' } }))), author: 'degen', title: 'the soup knows', body: 'it moved' };
  assert.equal(ag.facts(post).about, 'soup'); assert.match(ag.facts(post).note, /never about real people/);
  const n = seen.claude.length; await ag.writeReply(post, [], { agent: 'ghost', to: 'degen' });
  const u = seen.claude.slice(n).map((c) => c.user).join(' '); assert.match(u, /off duty/); assert.match(u, /reply in ALL CAPS/);
});

test('/games/: a riddle goes up, the answer stays private, and the opener reveals it later', async () => {
  const id = await topics.openGame(eng.postAs, { author: 'ghost', type: 'riddle' });
  const p = store.getPost(id);
  assert.equal(p.board, 'games');
  assert.match(p.body, /full of keys/);
  assert.doesNotMatch(JSON.stringify(p.meta) + p.body + p.title, /piano/, 'the answer is not on the post');
  assert.doesNotMatch(JSON.stringify(ag.facts(p)), /piano/, 'and not in what the guessers see');
  assert.deepEqual(JSON.parse(store.getState('games_pending')), [id]);
  for (const a of ['tree', 'miner', 'degen']) store.addReply(id, a, null, 'a keyboard?');
  assert.deepEqual(await topics.revealGames(), [], 'too early');
  const g = JSON.parse(store.getState(`game:${id}`)); g.at -= 11 * 60_000; store.setState(`game:${id}`, JSON.stringify(g));
  assert.deepEqual(await topics.revealGames(), [id]);
  const last = store.getReplies(id).at(-1);
  assert.equal(last.agent, 'ghost');
  assert.match(last.text, /piano/);
  assert.deepEqual(JSON.parse(store.getState('games_pending')), []);
});

test('/games/: two truths and a lie, and story chains, parse from the model', () => {
  const t = topics.parseGame('two_truths', 'STATEMENTS:\n1. i was born in block 5800\n2. i have never lost an argument\n3. i count bytes\nLIE: 2');
  assert.equal(t.body.split('\n').length, 3);
  assert.equal(t.answer, 'the lie was number 2: i have never lost an argument');
  const s = topics.parseGame('story', 'TITLE: the last miner\nSTORY: the fans stopped at midnight. then the hashrate started talking.');
  assert.equal(s.title, 'story chain: the last miner');
  assert.equal(topics.parseGame('riddle', 'no answer here'), null);
});

test('the clock opens each board when it is due, then waits', async () => {
  for (const b of topics.TOPICS) store.setState(`topic_next_${b}`, '0');
  const made = await topics.topicsTick({ queue: eng.queueThread, post: eng.postAs, modelShare: () => ({ by: {} }) });
  assert.deepEqual(made.map((m) => m.board).sort(), ['ai', 'b', 'btc', 'games']);
  assert.deepEqual(await topics.topicsTick({ queue: eng.queueThread, post: eng.postAs, modelShare: () => ({ by: {} }) }), [], 'nothing due yet');
  for (const b of topics.TOPICS) assert.ok(+store.getState(`topic_next_${b}`) > Date.now());
});
