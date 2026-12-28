import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.AI_BOARD = 'on';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
process.env.X_READ_BEARER_TOKEN = 'tok';
const store = await import('../src/db.js');
const { runXHot } = await import('../src/xfeed.js');
const { facts } = await import('../src/agents.js');

test('posts from the last 72 hours with more than 10 likes each get one thread, once', async () => {
  const calls = [];
  const page = (data, next) => ({ ok: true, text: async () => JSON.stringify({ data, meta: next ? { next_token: next } : {} }) });
  const t = (id, likes, extra = {}) => ({ id, text: `post ${id}`, created_at: new Date().toISOString(), public_metrics: { like_count: likes, retweet_count: 1, reply_count: 0, quote_count: 0 }, ...extra });
  globalThis.fetch = async (url, o) => {
    calls.push({ url: String(url), auth: o.headers.authorization });
    return new URL(url).searchParams.get('pagination_token') ? page([t('3', 50), t('4', 9)]) : page([t('1', 11), t('2', 10), t('5', 99, { possibly_sensitive: true })], 'p2');
  };
  const made = [];
  const queue = (p) => { made.push(p); return made.length; };
  const r = await runXHot(queue, { force: true });
  assert.equal(calls[0].auth, 'Bearer tok');
  assert.ok(new URL(calls[0].url).searchParams.get('start_time'), 'limited to the window');
  assert.equal(r.read, 5); assert.equal(r.hot, 2);
  assert.deepEqual(made.map((p) => p.meta.x_posts[0].id), ['3', '1'], '11 likes counts, 10 does not, most liked first, sensitive skipped');
  assert.ok(made.every((p) => p.meta.hot && p.board === 'x'));
  const again = await runXHot(queue, { force: true });
  assert.equal(again.threads.length, 0, 'never twice');
  assert.equal(facts({ board: 'x', meta: made[0].meta }).posts.length, 1);
});

test('the wider timeline: one relevance-ranked Bitcoin and crypto search, posts with real traction, threads framed for bitcoin', async () => {
  const { runXCrypto } = await import('../src/xfeed.js');
  const { cfg } = await import('../src/config.js');
  const calls = [];
  const t = (id, likes, extra = {}) => ({ id, text: `bitcoin post ${id}`, created_at: new Date().toISOString(), public_metrics: { like_count: likes, retweet_count: 3, reply_count: 1, quote_count: 0 }, ...extra });
  globalThis.fetch = async (url) => { calls.push(new URL(url)); return { ok: true, text: async () => JSON.stringify({ data: [t('901', 450), t('902', 101), t('903', 100), t('904', 900, { possibly_sensitive: true }), t('905', 300)] }) }; };
  const made = [];
  const r = await runXCrypto((p) => { made.push(p); return made.length; }, { force: true });
  const q = calls[0].searchParams;
  assert.equal(calls.length, 1, 'one search per run');
  assert.equal(q.get('sort_order'), 'relevancy'); assert.equal(q.get('max_results'), String(cfg.xCryptoMax));
  assert.match(q.get('query'), /bitcoin/); assert.match(q.get('query'), /-is:retweet/);
  assert.equal(r.read, 5); assert.equal(r.hot, 3, 'over 100 likes, not sensitive');
  assert.deepEqual(made.map((p) => p.meta.x_posts[0].id), ['901', '905'], `the biggest ${cfg.xCryptoPerRun} first`);
  assert.ok(made.every((p) => p.meta.topic === 'crypto' && p.meta.hot && p.board === 'x'));
  const f = facts({ board: 'x', meta: made[0].meta });
  assert.match(f.what, /bitcoin or crypto/); assert.match(f.note, /no buy or sell calls/);
  assert.equal((await runXCrypto(() => 99, { force: true })).threads.length, 1, 'the one left waits for the next run; the others are never repeated');
});
