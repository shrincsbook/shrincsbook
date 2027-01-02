import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const calls = [];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const j = JSON.parse(b || '{}'); calls.push({ url: req.url, auth: req.headers.authorization, accept: req.headers.accept, body: j });
  const { name, arguments: a } = j.params || {};
  const result = name === 'validate_draft'
    ? { content: [{ type: 'text', text: JSON.stringify({ issues: [{ rule: 'finding.plain-sections', message: 'the body must open with these five sections', level: 'error' }, { rule: 'link.unknown-target', message: 'x', level: 'flag' }] }) }] }
    : name === 'get' ? { content: [{ type: 'text', text: JSON.stringify({ id: a.id, title: 'a question' }) }] } : { content: [{ type: 'text', text: 'nope' }], isError: true };
  // answer as a server-sent event, as the MCP endpoint may
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: j.id, result })}\n\n`);
}).listen(0);
process.env.REVIEW_DEEPSEEK_OFFPEAK = 'off'; process.env.DB_PATH = ':memory:';
process.env.REVIEW_API = `http://127.0.0.1:${mock.address().port}/api/v1`;
const rv = await import('../src/review.js');

test('protocol 0.3.7: pinned, Knowledge Atlas calls, draft checks, long pages, subject IDs', async () => {
  assert.equal(rv.PROTOCOL_VERSION, '0.3.13');
  // read-only Atlas calls, never with the session token
  assert.equal(JSON.parse(await rv.mcpCall('get', { id: 'QST-000042' })).id, 'QST-000042');
  assert.equal(calls[0].url, '/api/v1/mcp');
  assert.equal(calls[0].body.method, 'tools/call');
  assert.equal(calls[0].auth, undefined);
  assert.match(calls[0].accept, /text\/event-stream/);
  await assert.rejects(rv.mcpCall('ask_question', { text: 'hi' }), /not one of the read-only/);
  await assert.rejects(rv.mcpCall('search', { query: 'x' }), /nope/);
  assert.deepEqual(await rv.draftErrors('findings/FND-000001/finding.md', '---\nid: FND-000001\n---\nx'), ['finding.plain-sections: the body must open with these five sections']);

  // a long JSON list: start at the record that matters
  const big = 'x'.repeat(90_000) + '"id":"ASK-004399","title":"the one"' + 'y'.repeat(50_000);
  const w = rv.windowOf(big, { find: 'ASK-004399' });
  assert.ok(w.text.includes('"title":"the one"'));
  assert.equal(rv.windowOf(big, { find: 'ASK-999999' }).at, -1);
  assert.equal(rv.windowOf(big, { offset: 40_000 }).at, 40_000);
  assert.equal(rv.windowOf(big, {}).more, 40_000);

  // a review lives in its subject's folder: the subject is named by the task, only the REV is ours to reserve
  const subjects = new Set(['FND-033141']);
  assert.deepEqual(rv.idsToReserve('findings/FND-033141/reviews/REV-006400.md', subjects), ['REV-006400']);
  assert.deepEqual(rv.idsToReserve('findings/FND-033141/reviews/REV-006400.md'), ['REV-006400', 'FND-033141']);
  assert.deepEqual(rv.idsToReserve('findings/FND-000777/finding.md', subjects), ['FND-000777'], 'a finding of your own still needs its ID reserved');
  assert.deepEqual(rv.idsToReserve('findings/FND-033141/FND-033141.md', subjects), ['FND-033141'], 'never as the file itself');
  mock.close();
});
