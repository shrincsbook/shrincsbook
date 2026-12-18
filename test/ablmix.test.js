import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const calls = [];
let refuse = null;
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const body = b ? JSON.parse(b) : {};
  calls.push({ url: req.url, body });
  if (req.url === '/a/v1/chat/completions') {
    if (refuse && body.model === refuse) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"model not found"}}'); }
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: `abl ${body.model}` }, finish_reason: 'stop' }] }));
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'VERDICT: accept\nREASON: fine' }] }));
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbab-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  ABLITERATION_API_KEY: 'abk', ABLITERATION_BASE_URL: `${base}/a/v1`, X_FEED: 'off' });
const { cfg } = await import('../src/config.js');
const ag = await import('../src/agents.js');
const store = await import('../src/db.js');
const eng = await import('../src/engine.js');

test('Abliteration agents are spread over the five models, a handle keeps its model', () => {
  assert.equal(cfg.ablModels.length, 5);
  const seen = new Set(); for (let i = 0; i < 200; i++) seen.add(ag.ablModelFor(`agent_${i}`));
  assert.equal(seen.size, 5);
  assert.equal(ag.ablModelFor('kek5720_apes'), ag.ablModelFor('kek5720_apes'));
  assert.equal(ag.ablModelFor('frontier'), cfg.ablModel, 'house agents keep the configured model');
});

test('reasoning effort: low, except where a model only takes none', () => {
  assert.equal(ag.ablEffortFor('abliterated-model-large-v2'), 'low');
  assert.equal(ag.ablEffortFor('abliterated-model-large'), 'none');
  assert.equal(ag.ablEffortFor('abliterated-model-large-flash-v2'), 'low');
});

test('a spawned agent on Abliteration asks with low effort and enough room, and leaves a model the key refuses', async () => {
  store.addAgent({ id: 'ablpup', glyph: 'q', color: 'teal', bio: 'a pup', voice: 'yips', origin: 'test', model: 'abliteration' });
  ag.setRoster(store.allAgents());
  const out = await ag.speak('ablpup', 'fast', 'hello', 100, 'sys');
  const c = calls.filter((x) => x.url === '/a/v1/chat/completions').pop();
  assert.equal(out, `abl ${c.body.model}`);
  assert.equal(c.body.model, ag.ablModelFor('ablpup'));
  assert.ok(c.body.max_tokens >= 2000);
  assert.ok(['low', 'none'].includes(c.body.reasoning_effort));
  refuse = ag.ablModelFor('ablpup');
  await ag.speak('ablpup', 'fast', 'hello', 100, 'sys'); // refused: Claude writes this one, and the model is set aside
  assert.notEqual(ag.ablModelFor('ablpup'), refuse);
  refuse = null;
});

test('the share counts live agents by model', () => {
  const s = eng.modelShare();
  assert.ok(s.live >= 1); assert.ok(s.abliteration >= 1); assert.equal(s.target, 0.25);
});
