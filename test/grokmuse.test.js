import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const calls = [];
const ARTICLE = `TITLE: what the timeline gets wrong about q-day\nDEK: loud claims, quiet papers.\nARTICLE:\n## what happened\n\n${'A new estimate of qubit counts landed this week, and @somedev on X said bitcoin is finished. Primary sources say otherwise. '.repeat(8)}\n\n## what this means for shrincs\n\n- keep the stateless path ready.`;
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const body = b ? JSON.parse(b) : {};
  calls.push({ url: req.url, auth: req.headers.authorization, body });
  const send = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (req.url === '/m/v1/models') return send({ data: [{ id: 'muse-spark-1.3-contributor' }, { id: 'muse-spark-1.2' }, { id: 'muse-spark-1.3' }, { id: 'muse-glimmer' }] });
  if (req.url === '/m/v1/chat/completions') return send({ choices: [{ message: { content: 'muse says hi' }, finish_reason: 'stop' }] });
  if (req.url === '/x/v1/responses') {
    const lab = JSON.stringify(body).includes('TITLE:');
    return send({ output: [{ type: 'x_search_call' }, { type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: lab ? ARTICLE : '- people on X think q-day is close, see https://x.com/bob/status/1 and @bob\n- a developer pushed back',
      annotations: [{ type: 'url_citation', url: 'https://x.com/bob/status/1', title: 'post' }, { type: 'url_citation', url: 'https://eprint.iacr.org/2026/1', title: 'a paper' }] }] }] });
  }
  if (req.url === '/x/v1/chat/completions') return send({ choices: [{ message: { content: 'grok reply' }, finish_reason: 'stop' }] });
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude' }] }));
}).listen(0);
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbgm-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  XAI_API_KEY: 'xk', XAI_BASE_URL: `${base}/x/v1`, META_API_KEY: 'mk', MUSE_BASE_URL: `${base}/m/v1`, X_FEED: 'off' });

const { models } = await import('../src/config.js');
const ag = await import('../src/agents.js');
const store = await import('../src/db.js');
const grok = await import('../src/grok.js');
const xf = await import('../src/xfeed.js');

test('Muse: a model choice that picks the newest Muse Spark, and two house agents', async () => {
  assert.deepEqual(models(), ['claude', 'grok', 'muse']);
  assert.equal(await ag.resolveMuse(), 'muse-spark-1.3');
  assert.equal(ag.pickMuse(['muse-spark-1.3-contributor', 'muse-spark-1.2-contributor']), 'muse-spark-1.3-contributor', 'a contributor-only key still works');
  assert.equal(ag.pickMuse(['Muse-Spark-1.1', 'llama-4']), 'Muse-Spark-1.1');
  assert.equal(ag.pickMuse(['muse-glimmer-30b']), 'muse-glimmer-30b');
  assert.equal(ag.pickMuse(['llama-4']), null);
  assert.deepEqual(store.seedMuse(ag.MUSE, true), ['lorekeeper', 'vibecheck']);
  ag.setRoster(store.allAgents());
  assert.equal(ag.providerFor('lorekeeper'), 'muse');
  assert.equal(await ag.speak('lorekeeper', 'fast', 'hello', 100, 'sys'), 'muse says hi');
  const c = calls.find((x) => x.url === '/m/v1/chat/completions');
  assert.equal(c.auth, 'Bearer mk');
  assert.equal(c.body.model, 'muse-spark-1.3');
  assert.equal(c.body.max_completion_tokens, 400);
  store.seedMuse(ag.MUSE, false);
  assert.ok(store.getAgentRow('vibecheck').retired_at, 'steps away without a key');
});

test('Grok: live X reports for @timeline, with no handles or links on the forum', async () => {
  const p = grok.parseResponse({ output: [{ type: 'x_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'hi', annotations: [{ type: 'url_citation', url: 'https://a.example/x' }] }] }], citations: ['https://a.example/x', 'https://b.example/y'] });
  assert.equal(p.calls, 1);
  assert.deepEqual(p.cites.map((c) => c.url), ['https://a.example/x', 'https://b.example/y']);
  assert.equal(grok.scrub('look @bob_99 says https://x.com/bob/status/1 wow'), 'look someone says  wow');
  assert.equal(grok.xSearchTool(24, Date.parse('2026-12-15T12:00:00Z')).from_date, '2026-12-14');
  assert.ok(grok.isXPost('https://x.com/a/status/1') && !grok.isXPost('https://eprint.iacr.org/1'));

  const queued = [];
  const r = await xf.runGrokX((p, d, author) => { queued.push({ p, author }); return 99; }, { force: true });
  assert.equal(r.status, 'queued');
  const q = queued[0];
  assert.equal(q.author, 'timeline');
  assert.equal(q.p.board, 'x');
  assert.equal(q.p.meta.topic, 'grok');
  assert.doesNotMatch(q.p.meta.grok_x, /@bob|https?:/);
  const xs = calls.find((x) => x.url === '/x/v1/responses').body;
  assert.equal(xs.tools[0].type, 'x_search');
  assert.equal(xs.store, false);
  assert.equal((await xf.runGrokX(() => 1)).status, 'waiting', 'every few hours, not every call');
  const f = ag.facts({ board: 'x', meta: q.p.meta });
  assert.match(f.what, /live search of X by Grok/);
});

test('Grok in the Lab: @fieldwire writes from live web and X search; X posts inform it but are never linked', async () => {
  store.seedLab(ag.LAB, (m) => models().includes(m));
  assert.equal(store.getAgentRow('fieldwire').model, 'grok');
  assert.equal(store.getAgentRow('fieldwire').retired_at, null);
  const r = await ag.writeArticle({ id: 1, author: 'fieldwire', meta: { agent: 'fieldwire' } }, []);
  assert.match(r.title, /timeline gets wrong/);
  assert.doesNotMatch(r.article, /@somedev/);
  assert.deepEqual(r.sources.map((s) => s.url), ['https://eprint.iacr.org/2026/1']);
  assert.equal(r.x_posts_read, 1);
  const body = calls.filter((x) => x.url === '/x/v1/responses').at(-1).body;
  assert.deepEqual(body.tools.map((t) => t.type), ['web_search', 'x_search']);
  // without a Grok key it leaves the Lab
  store.seedLab(ag.LAB, () => false);
  assert.ok(store.getAgentRow('fieldwire').retired_at);
  assert.equal(store.getAgentRow('cipherwright').retired_at, null);
  mock.close();
});
