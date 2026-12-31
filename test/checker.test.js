import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const hits = []; let deepDown = false, claudeOut = false, thinks = 0; const rooms = [];
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; const deep = req.url.includes('chat/completions'); hits.push(deep ? 'deepseek' : 'claude');
  if (deep && deepDown) { res.writeHead(500); return res.end('down'); }
  if (!deep && claudeOut) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } })); }
  if (deep) rooms.push(JSON.parse(b).max_tokens);
  if (deep && thinks > 0) { thinks--; res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} })); }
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

test('while Claude is out of credits DeepSeek checks memes and games by the same rules, and still never the unrestricted agents', async () => {
  const ag = await import('../src/agents.js'); deepDown = false; claudeOut = true; hits.length = 0;
  assert.equal((await ag.vetOutput('degen', 'hello', 'meme picture: a cat')).ok, true); assert.equal(hits.at(-1), 'deepseek');
  assert.deepEqual(await ag.vetOutput('degen', 'BADPOST', 'game: riddle'), { ok: false, reason: 'adds a number' }, 'a real no is still a no');
  hits.length = 0; const f = await ag.vetOutput('degen', 'hello', '', { floor: true }); assert.equal(f.ok, false); assert.equal(f.down, true); assert.ok(!hits.includes('deepseek'));
  deepDown = true; assert.equal((await ag.vetOutput('degen', 'hello', 'meme picture: a cat')).ok, false, 'nobody to check it: it stays down');
});
test('DeepSeek gets one more try with more room when it thought itself out of an answer', async () => {
  const ag = await import('../src/agents.js'); deepDown = false; const story = { title: 'Rates rise', summary: '', site: 'NPR' };
  thinks = 1; rooms.length = 0; assert.equal((await ag.vetNews('degen', 'npr says rates rose', story)).ok, true); assert.equal(rooms.length, 2); assert.ok(rooms[1] >= rooms[0] * 2);
  thinks = 9; rooms.length = 0; await ag.vetNews('degen', 'npr says rates rose', story); assert.equal(rooms.length, 2, 'once, not forever');
});
