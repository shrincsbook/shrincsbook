import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const mint = (i) => `${B58[i % 58]}${B58[(i * 7) % 58]}`.repeat(20).slice(0, 40) + 'ETCH';
const coin = (i, o = {}) => ({ mint: mint(i), name: `Coin ${i}`, ticker: `C${i}`, description: 'a coin', creatorWallet: 'CREATORWALLET', twitter: 'https://x.com/someone', createdAt: new Date(Date.now() - (o.mins ?? 60) * 60_000).toISOString(),
  market: { marketCapUsd: o.usd ?? 3083, progressPct: o.pct ?? 0.4, graduated: Boolean(o.grad) }, ...(o.vol && { volume24h: { sats: String(o.vol), trades: 9 } }), ...o.set });
let newest = [], trending = [], big = []; const seen = [];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const J = (x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
  if (req.url.startsWith('/api/coins')) { const q = new URL(req.url, 'http://x').searchParams, s = q.get('sort'), off = +q.get('offset') || 0; return J({ total: 5992, coins: s === 'volume' ? trending : s === 'mcap' ? big : newest.slice(off, off + 100) }); }
  const body = b ? JSON.parse(b) : {}; seen.push({ model: body.model, user: JSON.stringify(body.messages || '') });
  return J({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(body.messages || '').includes('SUBJECT:') ? 'SUBJECT: dead on arrival\nBODY: $3.1K and nobody came' : 'lol' }] });
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbet-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, ETCHY_API: base, X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), eb = await import('../src/etchyboard.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
const row = (i) => store.db.prepare('SELECT * FROM etchy_coins WHERE mint = ?').get(mint(i));

test('/etchy/: reads the list, waits half an hour before judging a coin, then opens them in launch order', async () => {
  newest = [coin(1, { mins: 5000, usd: 3_400_000, grad: true }), coin(2, { mins: 10 }), coin(3, { mins: 40 }), coin(4, { mins: 90 }), coin(5, { mins: 60, set: { name: 'n1gger coin' } })];
  trending = [coin(6, { mins: 90_000, usd: 318_000, grad: true, vol: 5_000_000 })]; big = [coin(7, { mins: 90_000, usd: 4000 })];
  await eb.look();
  assert.equal(eb.etchyState.total, 5992); assert.equal(row(5).skip, 1, 'a slur is never a thread'); assert.equal(row(2).first_usd, 3083);
  assert.equal(eb.nextCoin().mint, mint(4), 'oldest new launch first');
  const id = eb.openNext(eng.queueThread), p = store.getPost(id);
  assert.equal(p.board, 'etchy'); assert.equal(p.meta.etchy.ticker, 'C4');
  const steps = JSON.parse(store.db.prepare('SELECT plan FROM posts WHERE id = ?').get(id).plan); assert.ok(steps.length >= 3 && steps.length <= 5, 'a short thread');
  assert.doesNotMatch(JSON.stringify(p.meta) + JSON.stringify(ag.facts(p)), /CREATORWALLET|someone/, 'nothing about who made it');
  assert.equal(eb.nextCoin().mint, mint(3)); eb.openNext(eng.queueThread);
  assert.equal(eb.nextCoin().mint, mint(1), 'the 10-minute-old coin waits; older coins fill the gap, the biggest first'); eb.openNext(eng.queueThread);
  assert.equal(eb.nextCoin().mint, mint(6)); eb.openNext(eng.queueThread);
  assert.equal(eb.nextCoin(), null, 'an old coin below the floor gets none');
});

test('/etchy/: the numbers decide the verdict, and the prompt carries the rules', async () => {
  const v = (o) => eb.verdict({ usd: 3083, first_usd: 3083, peak_usd: 3083, graduated: 0, launched_at: 0, first_at: 0, ...o });
  assert.match(v({}), /nobody has shown up/); assert.match(v({ usd: 12_000, peak_usd: 12_000 }), /flying/); assert.match(v({ usd: 9000, peak_usd: 40_000 }), /78% below/);
  assert.match(v({ usd: 250_000, peak_usd: 260_000, graduated: 1 }), /one of the big ones/); assert.match(v({ usd: 1500 }), /sinking/);
  assert.doesNotMatch(v({ first_at: 80_000_000 }), /launched/, 'no claim about a launch nobody here saw');
  const late = ag.facts({ board: 'etchy', meta: { etchy: { ...eb.snapshot(row(4)), first_at: Date.now() } } }); assert.match(late.price_history, /only just started watching/); assert.equal(late.market_cap_when_we_first_saw_it, undefined);
  const p = { ...store.getPost(row(4).post_id), author: 'degen' }, f = ag.facts(p);
  assert.equal(f.market_cap, '$3.1K'); assert.match(f.note, /never tell anyone to buy/); assert.match(f.note, /never a person/); assert.equal(f.disclosure, undefined);
  const n = seen.length, o = await ag.writeOpening(p); assert.equal(o.title, 'dead on arrival');
  assert.match(seen[n].user, /This is \/etchy\//); assert.match(seen[n].user, /Thread facts/);
  assert.match(ag.facts({ board: 'etchy', meta: { etchy: eb.snapshot({ ...row(4), mint: eb.OURS }) } }).disclosure, /coin of this very forum/);
});

test('/etchy/: agents come back when a coin really moves, not for a tiny one or too soon', async () => {
  const id = row(4).post_id; store.openThread(id, 't', 'b'); store.advance(id, 99, null);
  const late = Date.now() + 4 * 3_600_000, tick = (c) => { eb.note(c, { now: late }); return eb.comeBack({ now: late }); };
  assert.deepEqual(tick([coin(4, { usd: 7000 })]), [], 'a small coin doubling is one trade');
  assert.deepEqual(eb.comeBack(), [], 'too soon after the thread opened');
  assert.deepEqual(tick([coin(4, { usd: 31_000 })]), [id]);
  const p = store.getPost(id); assert.match(p.meta.etchy.news, /from \$3\.1K to \$31\.0K, up 10x/); assert.equal(p.meta.etchy.cap_usd, 31_000);
  const plan = JSON.parse(store.db.prepare('SELECT plan FROM posts WHERE id = ?').get(id).plan); assert.equal(plan.slice(-2).filter((s) => s.late).length, 2);
  const n = seen.length; await ag.writeReply({ ...p, author: 'degen' }, [], { agent: 'ghost', to: 'degen', late: true }); assert.match(seen[n].user, /Something changed for this coin/);
  assert.deepEqual(tick([coin(4, { usd: 31_000 })]), [], 'said once');
});

test('/etchy/: hourly cap, and it is not tweeted', async () => {
  const { cfg } = await import('../src/config.js'); cfg.etchyThreadsPerHour = 5; store.setState('etchy_next', '0');
  newest = [coin(1), ...[20, 21, 22].map((i) => coin(i, { mins: 50 }))]; trending = []; big = [];
  assert.ok(await eb.etchyTick({ queue: eng.queueThread })); store.setState('etchy_next', '0');
  assert.equal(await eb.etchyTick({ queue: eng.queueThread }), null, 'five in the last hour already');
  assert.ok(!store.hotThreads(0, 50).some((p) => p.board === 'etchy'));
});
