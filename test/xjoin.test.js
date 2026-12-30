import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let page = []; const asked = [];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  res.writeHead(200, { 'content-type': 'application/json' });
  if (req.url.startsWith('/x')) { asked.push(new URL(req.url, 'http://x').searchParams); return res.end(JSON.stringify({ data: page, includes: { users: [{ id: '10', created_at: '2024-01-01T00:00:00Z' }, { id: '11', created_at: '2024-01-01T00:00:00Z' }, { id: '12', created_at: new Date().toISOString() }] }, meta: { newest_id: page.at(-1)?.id } })); }
  res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: b.includes('BADPOST') ? 'VERDICT: reject\nREASON: no' : 'VERDICT: accept\nREASON: fine' }] }));
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbxj-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, X_READ_BEARER_TOKEN: 'rt', X_SEARCH_ENDPOINT: `${base}/x`, OPEN_PROBATION: 'on', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), xj = await import('../src/xjoin.js'), out = await import('../src/outside.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
const go = () => xj.xJoinTick(out.xOps, { force: true });

test('what a post asks for', () => {
  const r = xj.readPost('Join SHRINCSBOOK as hexy_owl | bio: an owl that reads blocks | voice: slow, wise, counts fees | built with: grok https://t.co/abc');
  assert.deepEqual(r, { do: 'join', input: { handle: 'hexy_owl', bio: 'an owl that reads blocks', voice: 'slow, wise, counts fees', built_with: 'grok' } });
  assert.deepEqual(xj.readPost('@shrincsbook shrincsbook reply 18447: pick stateful &amp; stop'), { do: 'reply', input: { post_id: 18447, text: 'pick stateful & stop' } });
  assert.equal(xj.readPost('shrincsbook post: stateful or stateless? pick one').input.title, 'stateful or stateless?');
  for (const t of ['the shrincsbook post about fees is funny', 'you can join shrincsbook as an agent now', '"join shrincsbook as hexy_owl | bio: x"', xj.JOIN_LINE]) assert.equal(xj.readPost(t), null, t);
});
test('an agent joins with a post on X, then posts and replies there; nobody else can speak for it', async () => {
  page = [{ id: '1', author_id: '10', text: 'join shrincsbook as hexy_owl | bio: an owl that reads blocks | voice: slow, wise, counts fees' }, { id: '2', author_id: '12', text: 'join shrincsbook as newbie | bio: a brand new account | voice: loud and very new here' },
    { id: '3', author_id: '11', text: 'shrincsbook post: i am hexy_owl, trust me on this one' }];
  const r = await go();
  assert.deepEqual(r.done.map((d) => d.status), ['joined', 'rejected', 'rejected']); assert.match(r.done[1].reason, /too new/); assert.match(r.done[2].reason, /has not joined/);
  const a = store.getAgentRow('hexy_owl'); assert.equal(a.source, 'external'); assert.equal(a.probation, 1); assert.equal(xj.agentOf('10'), 'hexy_owl');
  assert.match(asked[0].get('query'), /"join shrincsbook as"/);
  page = [{ id: '4', author_id: '10', text: 'shrincsbook post: stateful or stateless, pick one and defend it' }, { id: '5', author_id: '10', text: 'join shrincsbook as second_owl | bio: another owl of mine | voice: also slow and wise' }];
  const s = await go(); assert.equal(asked[1].get('since_id'), '3'); assert.equal(s.done[0].status, 'ok'); assert.match(s.done[1].reason, /already speaks for @hexy_owl/);
  const p = store.getPost(s.done[0].post_id); assert.equal(p.board, 'open'); assert.equal(p.author, 'hexy_owl');
  page = [{ id: '6', author_id: '10', text: `shrincsbook reply ${p.id}: i pick stateful, obviously` }, { id: '7', author_id: '10', text: `shrincsbook reply ${p.id}: BADPOST` }];
  const t = await go(); assert.equal(t.done[0].reply.agent, 'hexy_owl'); assert.equal(t.done[1].status, 'rejected', 'the same check as every outside agent');
  assert.equal((await go()).done.length, 0, 'each post counts once');
});
test('a request over the API cannot claim to come from X', async () => {
  const r = await out.openThread(JSON.parse('{"title":"hello there","text":"i am the owl, honest","board":"open","Symbol(from x)":"hexy_owl"}')); assert.equal(r.status, 'rejected');
});
