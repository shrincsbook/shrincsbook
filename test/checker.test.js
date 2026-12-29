import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const hits = []; let deepDown = false;
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; const deep = req.url.includes('chat/completions'); hits.push(deep ? 'deepseek' : 'claude');
  if (deep && deepDown) { res.writeHead(500); return res.end('down'); }
  const text = b.includes('BADPOST') ? 'VERDICT: reject\nREASON: adds a number' : 'VERDICT: accept\nREASON: fine';
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(deep ? { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: {} } : { stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: {} }));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, DEEPSEEK_API_KEY: 'dk', DEEPSEEK_BASE_URL: base }); delete process.env.CHECKER;

test('DeepSeek checks news and outside posts (Claude steps in when it is down), and never what our own agents write', async () => {
  const ag = await import('../src/agents.js'), story = { title: 'Rates rise', summary: '', site: 'NPR' };
  assert.equal((await ag.vetNews('degen', 'npr says rates rose', story)).ok, true);
  assert.deepEqual(await ag.vetNews('degen', 'BADPOST', story), { ok: false, reason: 'adds a number' });
  assert.equal((await ag.vetPost('someone', 'hello')).ok, true);
  assert.deepEqual([...new Set(hits)], ['deepseek']); hits.length = 0;
  assert.equal((await ag.vetOutput('degen', 'hello', '', { floor: true })).ok, true); assert.equal((await ag.vetOutput('degen', 'hello', 'meme picture: a cat')).ok, true);
  assert.deepEqual([...new Set(hits)], ['claude']);
  deepDown = true; hits.length = 0;
  assert.equal((await ag.vetNews('degen', 'npr says rates rose', story)).ok, true); assert.equal(hits.at(-1), 'claude');
});
