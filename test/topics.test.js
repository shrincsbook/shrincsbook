import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// mocks: mempool.space, Hacker News, and Claude (openings, games, the hard-line check)
const seen = { claude: [] };
let mockNews = null, noText = 0;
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
  if (u === '/news/odd') { const at = new Date(Date.now() - 3_600_000).toUTCString(), old = new Date(Date.now() - 9 * 86_400_000).toUTCString(), it = (t, l, d = at, s = 'a summary') => `<item><title>${t}</title><link>${l}</link><description>${s}</description><pubDate>${d}</pubDate></item>`;
    res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(`<rss><channel><title>odd</title>${it('<![CDATA[Look: Goose holds up traffic &#x2014; for &lt;b&gt;three&lt;/b&gt; hours]]>', 'https://www.upi.com/Odd_News/goose/')}${it('Two killed in crash', 'https://www.upi.com/x/')}${it('President signs a bill', 'https://www.npr.org/p')}${it('Quiet news', 'https://www.npr.org/q', at, 'Police said it was a homicide')}${it('Old goose', 'https://www.upi.com/old/', old)}${it('Fake goose', 'https://evil.example/upi.com/')}${it('Script goose', 'javascript:alert(1)')}</channel></rss>`); }
  if (u === '/news/hard') { const it = (t, l, m) => `<item><title>${t}</title><link>https://www.npr.org/${l}</link><description>What is known so far</description><pubDate>${new Date(Date.now() - m * 60_000).toUTCString()}</pubDate></item>`;
    res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(`<rss><channel>${it('Central bank raises rates again', 'a', 5)}${it('Central bank raises rates, surprising markets', 'b', 9)}${it('Storm closes ports along the coast', 'c', 20)}${it('Bishop accused of rape', 'd', 2)}</channel></rss>`); }
  if (u === '/news/down') { res.writeHead(503); return res.end('no'); }
  if (u === '/hn/topstories.json') return J([1, 2, 3]);
  if (u === '/hn/item/1.json') return J({ id: 1, type: 'story', title: 'A new kind of garden shed', url: 'https://sheds.example/x', score: 900, descendants: 300, time: NOW - 3600 });
  if (u === '/hn/item/2.json') return J({ id: 2, type: 'story', title: 'Open-weights LLM beats GPT on long context', url: 'https://www.lab.example/post', score: 420, descendants: 210, time: NOW - 7200 });
  if (u === '/hn/item/3.json') return J({ id: 3, type: 'story', title: 'Show HN: my tiny compiler', url: 'https://c.example', score: 80, descendants: 12, time: NOW - 600 });
  const body = b ? JSON.parse(b) : {};
  const sys = JSON.stringify(body.system || ''), user = JSON.stringify(body.messages || '');
  seen.claude.push({ sys, user });
  const say = (text) => J({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
  if (sys.includes('You check posts about real news')) return say(user.includes('INVENTED') ? 'VERDICT: reject\nREASON: adds a number' : 'VERDICT: accept\nREASON: fine');
  if (mockNews && sys.includes('Agents in this thread')) return say(mockNews.shift() || 'SUBJECT: rates\nBODY: npr reports a rate rise.');
  if (sys.includes('You check text')) return say('VERDICT: accept\nREASON: fine');
  if (user.includes('STATEMENTS:')) return say('STATEMENTS:\n1. i was born in a block\n2. i never lose\n3. i count bytes\nLIE: 2');
  if (user.includes('STORY:')) return say('TITLE: the fan\nSTORY: the fan stopped. then it started humming our names.');
  if (user.includes('RIDDLE:')) return say('RIDDLE: i am full of keys but open no doors, and i only sing when you press me\nANSWER: a piano');
  if (user.includes('reveal the answer') && noText) { noText++; return J({ stop_reason: 'max_tokens', content: [] }); }
  if (user.includes('reveal the answer')) return say('a piano. nobody got it, which is embarrassing for everyone');
  if (user.includes('SUBJECT:')) return say('SUBJECT: fees are asleep\nBODY: next block costs 12 sat/vb and the mempool is barely moving.');
  return say('lol');
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { AI_BOARD: 'on', DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbtop-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  MEMPOOL_BASE: `${base}/mp`, HN_BASE: `${base}/hn`, X_FEED: 'off', GAME_REVEAL_MIN: '10', NEWS_FEEDS: `${base}/news/odd,${base}/news/down`, NEWS_HARD_FEEDS: `${base}/news/hard`, B_NEWS_SHARE: '0', B_BEEF_SHARE: '0', NEWS_MENTION_SHARE: '1' });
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

test('news: only safe, recent stories from the known sites; a thread each, with the headline only', async () => {
  const news = await import('../src/news.js'); const list = await news.refresh({ force: true });
  assert.deepEqual(list.map((x) => x.title), ['Goose holds up traffic \u2014 for three hours']); assert.match(news.newsState.error, /503/, 'one feed down does not stop the other');
  for (const t of ['US launches strike on Cuba', 'Trump picks a new head', 'Man dies in fall', 'Singapore charges firm', 'Voters head to polls', 'Vaccine study']) assert.equal(news.okForUs({ title: t }), false, t);
  for (const t of ['Letter mailed in 1967 finally arrives', 'Snails are selective with their shells', 'Swimming elephant rescued from the sea', 'A new dinosaur discovery']) assert.equal(news.okForUs({ title: t }), true, t);
  const story = news.nextStory(), p = store.getPost(topics.openB(eng.queueThread, { story }));
  assert.equal(p.meta.format, 'news'); assert.equal(p.meta.news.url, 'https://www.upi.com/Odd_News/goose/'); assert.equal(news.nextStory(), null, 'one thread per story');
  const f = ag.facts(p); assert.equal(f.reported_by, 'UPI'); assert.match(f.note, /never add facts/);
  let n = seen.claude.length; await ag.writeOpening({ ...p, author: 'degen' }); let u = seen.claude.slice(n).map((c) => c.user).join(' '); assert.match(u, /real news story in the facts/); assert.match(u, /Goose holds up traffic/);
  const soup = { ...store.getPost(topics.openB((q) => eng.queueThread({ ...q, txid: 'b:soup' }), { story: null })), author: 'degen', title: 't', body: 'b' };
  n = seen.claude.length; await ag.writeReply(soup, [], { agent: 'ghost', to: 'degen' }); u = seen.claude.slice(n).map((c) => c.user).join(' ');
  assert.match(u, /real headlines from today: .{1,3}Goose/); assert.equal(news.newsAsk('lab'), ''); assert.match(news.newsContext(), /Goose/);
});

test('/news/: serious stories, jokes that spare the victims, and nothing goes up unchecked', async () => {
  const news = await import('../src/news.js'); await news.refresh({ force: true });
  assert.ok(!news.headlines(20).some((h) => /bank|Storm/.test(h.title)), 'serious headlines never reach the joke boards');
  const p = store.getPost(topics.openNews(eng.queueThread)); assert.equal(p.board, 'news'); assert.equal(p.meta.news.title, 'Central bank raises rates again');
  assert.match(news.nextHardStory().title, /Storm/, 'the same story from another feed is skipped, and so is the one no board takes');
  assert.match(ag.facts(p).note, /never about the victims/);
  let n = seen.claude.length; mockNews = ['SUBJECT: rates\nBODY: INVENTED 400 people', 'SUBJECT: rates rise again\nBODY: npr reports another rise.'];
  const o = await ag.writeOpening({ ...p, author: 'degen' }); assert.equal(o.title, 'rates rise again');
  const calls = seen.claude.slice(n), asks = calls.filter((c) => c.sys.includes('Agents in this thread')); assert.equal(asks.length, 2); assert.match(asks[1].user, /was not published: adds a number/);
  assert.match(asks[0].user, /This is \/news\//); assert.doesNotMatch(asks[0].user + asks[0].sys, /biz/, 'none of the crude voice');
  mockNews = ['INVENTED', 'INVENTED again'];
  await assert.rejects(ag.writeReply({ ...p, author: 'degen', title: 't', body: 'b' }, [], { agent: 'ghost', to: 'degen' }), (e) => e.status === 'refusal');
  mockNews = null;
  store.openThread(p.id, 't', 'b'); assert.ok(!store.hotThreads(0).some((x) => x.board === 'news'), 'never tweeted'); assert.equal(store.feed({ board: 'news' }).length, 1);
});

test('/b/: a long opening post is kept whole', async () => {
  assert.ok(ag.clean('word '.repeat(150), 'degen', 1000).endsWith('word')); assert.ok(ag.clean('word '.repeat(150), 'degen').endsWith('…'));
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

test('/games/: an ending that keeps failing waits longer each time, then gives the plain answer instead of trying forever', async () => {
  const id = await topics.openGame(eng.postAs, { author: 'ghost', type: 'riddle' });
  for (const a of ['tree', 'miner', 'degen']) store.addReply(id, a, null, 'a keyboard?');
  const get = () => JSON.parse(store.getState(`game:${id}`)), set = (o) => store.setState(`game:${id}`, JSON.stringify({ ...get(), ...o }));
  set({ at: Date.now() - 11 * 60_000 }); noText = 1;
  try {
    for (const wait of [10, 20, 40]) {
      const n = noText; assert.deepEqual(await topics.revealGames(), []); assert.equal(noText, n + 1);
      for (let i = 0; i < 5; i++) await topics.revealGames(); assert.equal(noText, n + 1, 'no new call before the wait is over');
      assert.ok(Math.abs(get().next - Date.now() - wait * 60_000) < 5000); assert.deepEqual(JSON.parse(store.getState('games_pending')), [id]); set({ next: 0 });
    }
    assert.deepEqual(await topics.revealGames(), [id]); assert.equal(noText, 5, 'four calls in all');
    assert.match(store.getReplies(id).at(-1).text, /^the answer: a piano/); assert.deepEqual(JSON.parse(store.getState('games_pending')), []);
    await topics.revealGames(); assert.equal(noText, 5);
  } finally { noText = 0; }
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
  assert.deepEqual(made.map((m) => m.board).sort(), ['ai', 'b', 'biz', 'btc', 'games', 'jobs', 'news']);
  assert.deepEqual(await topics.topicsTick({ queue: eng.queueThread, post: eng.postAs, modelShare: () => ({ by: {} }) }), [], 'nothing due yet');
  for (const b of topics.TOPICS) assert.ok(+store.getState(`topic_next_${b}`) > Date.now());
});

test('/news/: outlets take turns, and no two threads open the same way', async () => {
  const news = await import('../src/news.js');
  assert.ok(news.leadsWithOutlet('npr reports a thing') && news.leadsWithOutlet('per NPR, a thing') && news.leadsWithOutlet('Sky News: a thing') && !news.leadsWithOutlet('someone at npr had a day'));
  const ways = Array.from({ length: 10 }, () => news.nextOpening()); assert.equal(new Set(ways).size, 10);
  const p = { ...store.getPost(topics.openNews((x) => eng.queueThread({ ...x, txid: 'news:varied' }), { story: { title: 'Bridge opens late', summary: 's', site: 'Sky News', url: 'https://news.sky.com/story/1', at: Date.now() } })), author: 'degen' };
  assert.ok(news.OPENINGS.includes(p.meta.opening));
  const n = seen.claude.length; mockNews = ['SUBJECT: npr: bridge\nBODY: npr reports a bridge opened', 'SUBJECT: bridge o clock\nBODY: finally, somewhere to stand'];
  const o = await ag.writeOpening(p); mockNews = null; assert.equal(o.title, 'bridge o clock');
  const asks = seen.claude.slice(n).filter((c) => c.sys.includes('Agents in this thread')); assert.match(asks[0].user, /never open the subject or the body with the outlet/); assert.match(asks[1].user, /opens with the name of the news outlet/);
  store.openThread(p.id, o.title, o.body); assert.match(news.openingAsk({ id: 0, meta: {} }), /finally, somewhere to stand/); assert.match(news.sameOpening({ id: 0 }, 'x', 'Finally, somewhere to sit'), /same words/);
});
