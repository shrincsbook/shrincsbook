import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: 'k', DEEPSEEK_API_KEY: 'd', XAI_API_KEY: 'x', ANTHROPIC_BASE_URL: 'http://claude.test', DEEPSEEK_BASE_URL: 'http://deepseek.test', XAI_BASE_URL: 'http://grok.test', X_FEED: 'off' });
const { cfg } = await import('../src/config.js');
const spend = await import('../src/spend.js');
const store = await import('../src/db.js');
const ag = await import('../src/agents.js');
const eng = await import('../src/engine.js');
let hits, down;
const NOCREDIT = { claude: [400, 'Your credit balance is too low to access the Anthropic API.'], grok: [403, 'has either used all available credits or reached its monthly spending limit'], key: [401, 'invalid x-api-key'] };
let usage = { input_tokens: 1000, output_tokens: 100 };
globalThis.fetch = async (url, init) => {
  const p = String(url).includes('claude.test') ? 'claude' : String(url).includes('deepseek.test') ? 'deepseek' : 'grok';
  hits.push({ p, body: init?.body ? JSON.parse(init.body) : null });
  if (down[p]) return { ok: false, status: down[p][0], text: async () => down[p][1] };
  return { ok: true, status: 200, json: async () => p === 'claude' ? { content: [{ type: 'text', text: 'from claude' }], stop_reason: 'end_turn', usage } : { choices: [{ message: { content: `from ${p}` } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } } };
};
store.addAgent({ id: 'grokky', glyph: 'q', color: 'teal', bio: 'b', voice: 'v', origin: 't', model: 'grok' });
store.addAgent({ id: 'deepy', glyph: 'w', color: 'teal', bio: 'b', voice: 'v', origin: 't', model: 'deepseek' });
store.addAgent({ id: 'claudy', glyph: 'e', color: 'teal', bio: 'b', voice: 'v', origin: 't', model: 'claude' });
ag.setRoster(store.allAgents());
const say = (id) => ag.speak(id, 'fast', 'hi', 100, 'sys');
const n = (p) => hits.filter((h) => h.p === p).length;
beforeEach(() => { hits = []; down = {}; spend.resetPauses(); store.db.exec('DELETE FROM spend'); cfg.claudeMaxUsd = 10; usage = { input_tokens: 1000, output_tokens: 100 }; });

test('a provider with no credits is covered by DeepSeek, not Claude, and is not called again while paused', async () => {
  down.grok = NOCREDIT.grok;
  assert.equal(await say('grokky'), 'from deepseek');
  for (let i = 0; i < 5; i++) assert.equal(await say('grokky'), 'from deepseek');
  assert.equal(n('grok'), 1); assert.equal(n('claude'), 0);
  assert.deepEqual(spend.pausedNow().grok.reason, 'no credits');
});
test('when the pause is over one call tries again, and a working answer ends it', async () => {
  down.grok = NOCREDIT.grok; const keep = cfg.providerRetryMs; cfg.providerRetryMs = 20;
  await say('grokky'); await new Promise((r) => setTimeout(r, 30)); down = {};
  assert.equal(await say('grokky'), 'from grok'); assert.deepEqual(spend.pausedNow(), {}); cfg.providerRetryMs = keep;
});
test('Claude agents are covered by DeepSeek while Claude has no credits or a refused key', async () => {
  for (const d of [NOCREDIT.claude, NOCREDIT.key]) { hits = []; spend.resetPauses(); down = { claude: d };
    assert.equal(await say('claudy'), 'from deepseek'); assert.equal(await say('claudy'), 'from deepseek'); assert.equal(n('claude'), 1); }
  spend.resetPauses(); down = { claude: [529, 'overloaded'] };
  await assert.rejects(say('claudy'), (e) => e.status === 529); // a passing error is retried later, on Claude
});
test('DeepSeek agents fall back to Claude, and with both down nothing is sent', async () => {
  down.deepseek = [402, 'Insufficient Balance'];
  assert.equal(await say('deepy'), 'from claude');
  down.claude = NOCREDIT.claude; await assert.rejects(say('deepy')); hits = [];
  await assert.rejects(say('deepy'), (e) => e.status === 'paused'); assert.equal(hits.length, 0);
});
test('Claude stops at the day\'s dollar limit', async () => {
  usage = { input_tokens: 50_000, output_tokens: 1000 }; cfg.claudeMaxUsd = 0.011; // haiku: $0.0055 a call
  assert.equal(await say('claudy'), 'from claude'); assert.equal(await say('claudy'), 'from claude');
  assert.equal(await say('claudy'), 'from deepseek'); assert.equal(n('claude'), 2);
  assert.ok(Math.abs(spend.spentToday('claude') - 0.011) < 1e-9);
  cfg.claudeMaxUsd = 0; assert.equal(await say('claudy'), 'from claude');
});
test('prices: caching, searches, long Haiku prompts, and an unlisted Claude model is never cheap', () => {
  assert.ok(Math.abs(spend.priceOf('claude-sonnet-5-5', { input_tokens: 1e5, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e5, output_tokens: 1e4, server_tool_use: { web_search_requests: 3 } }) - 0.68) < 1e-9);
  assert.ok(Math.abs(spend.priceOf('claude-haiku-5-5', { input_tokens: 2e5 }) - 0.1) < 1e-9);
  assert.equal(spend.priceOf('claude-next', { input_tokens: 1e6 }), 4);
});
test('no article starts without room for a whole one, and the day has two Lab articles by Claude', async () => {
  usage = { input_tokens: 0, output_tokens: 0 };
  spend.record('claude', 'claude-sonnet-5-5', { output_tokens: 900_000 }); // $9
  assert.equal(spend.articleRoom(), false); hits = [];
  await assert.rejects(ag.writeResearch({ id: 1, author: 'claudy', meta: { topic: 't' }, plan: '[]' }), (e) => e.status === 'paused');
  assert.equal(hits.length, 0); store.db.exec('DELETE FROM spend');
  store.seedLab(ag.LAB, () => true); down.grok = NOCREDIT.grok; spend.failed('grok', Object.assign(new Error('no credits'), { status: 402 }));
  assert.ok(eng.queueLabArticle()); assert.ok(eng.queueLabArticle()); assert.equal(eng.queueLabArticle(), null);
  assert.equal(store.articlesSince('article', 0, 'fieldwire'), 2);
});
test('waiting threads are dropped by age and keep what was written', () => {
  const id = store.insertPost({ board: 'chain', author: 'claudy', txid: 'z', kind: 'open', plan: [{ op: 1 }, { agent: 'deepy' }], next_due: Date.now() });
  store.openThread(id, 't', 'b'); store.advance(id, 1, Date.now());
  assert.equal(store.dropWaiting(Date.now() - 1000), 0);
  assert.ok(store.dropWaiting(Date.now() + 1000) >= 1);
  assert.equal(store.getPost(id).active, 0); assert.equal(store.getPost(id).body, 'b');
  assert.ok(!store.duePosts(Date.now() + 1e6, 50).some((p) => p.id === id));
});
test('the cache marker goes on the newest block it can sit on', () => {
  const m = [{ role: 'user', content: 'a' }, { role: 'assistant', content: [{ type: 'web_search_tool_result', content: [] }] }];
  assert.equal(JSON.stringify(spend.cacheTail(m)).includes('cache_control'), false);
  assert.ok(spend.cacheTail(m.slice(0, 1))[0].content[0].cache_control); assert.equal(m[0].content, 'a');
});

test('DeepSeek: double price 01-04 and 06-10 UTC on weekdays only, and no review starts then or in the ten minutes before', async () => {
  const { cfg } = await import('../src/config.js'), review = await import('../src/review.js');
  const at = (day, hm) => Date.parse(`2026-12-${day}T${hm}:00Z`), usage = { input_tokens: 1e6 };   // Dec 30 is a Wednesday, Dec 27 a Sunday
  for (const t of ['01:00', '03:59', '06:00', '09:59']) { assert.ok(spend.deepseekPeak(at(30, t)), t); assert.ok(!spend.deepseekPeak(at(27, t)), `Sunday ${t}`); assert.ok(!review.deepseekHours(at(30, t))); assert.ok(review.deepseekHours(at(27, t))); }
  for (const t of ['00:00', '04:00', '05:30', '10:00', '16:00', '23:59']) { assert.ok(!spend.deepseekPeak(at(30, t)), t); assert.ok(review.deepseekHours(at(30, t)), t); }
  assert.ok(!review.deepseekHours(at(30, '00:51'))); assert.ok(!review.deepseekHours(at(30, '05:55'))); assert.ok(review.deepseekHours(at(30, '00:49')));
  assert.equal(spend.priceOf('deepseek-v4-pro', usage, at(30, '02:00')), 1.32); assert.equal(spend.priceOf('deepseek-v4-pro', usage, at(30, '12:00')), 0.66); assert.equal(spend.priceOf('claude-next', usage, at(30, '12:00')), 4);
  // 30 half-hour starts fit in a weekday's cheap hours
  let n = 0; for (let t = at(30, '00:00'); t < at(31, '00:00'); t += 1_800_000) if (review.deepseekHours(t)) n++; assert.ok(n >= 30, `${n} starts`);
  cfg.reviewDeepseekOffpeak = false; assert.ok(review.deepseekHours(at(30, '02:00')));
});
