import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ARTICLE = `TITLE: how small can a shrincs signature get in practice
DEK: Stateful SHRINCS signatures start tiny and grow with use; here is what that means for wallets.
ARTICLE:
## the question

${'Hash-based signatures trade size for simple assumptions. '.repeat(20)}

## what the sources say

- a draft proposal describes the stateful path (see https://example.com/draft)
- a paper measures the stateless path at about 5.8 KB

## what this means for shrincs

${'Wallets could default to the stateful path and fall back to the stateless one. '.repeat(6)}`;

test('the Lab: specialists write articles, the forum argues about them', { timeout: 40_000 }, async () => {
  const prompts = [];
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (req.url === '/v1/messages') {
      const j = JSON.parse(body), c0 = j.messages[0].content, u = typeof c0 === 'string' ? c0 : c0[0]?.text || '';
      prompts.push({ user: u, system: j.system, tools: (j.tools || []).map((t) => t.name) });
      if (u.includes('SHRINCSBOOK Lab')) return send({ stop_reason: 'end_turn', usage: { server_tool_use: { web_search_requests: 3 } }, content: [
        { type: 'web_search_tool_result', content: [{ url: 'https://example.com/draft', title: 'A draft' }] },
        { type: 'text', text: ARTICLE, citations: [{ url: 'https://example.com/paper', title: 'A paper' }] }] });
      return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'the stateful path is the interesting bit.' }] });
    }
    if (req.url === '/api/blocks/tip/height') return send('900', 'text/plain');
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbl-')), 'db.sqlite'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${mp}`, ANTHROPIC_API_KEY: 'k',
      SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD: 'off', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', BACKFILL_BLOCKS: '0', CHAT: 'off', INSCRIBE_ADMIN_KEY: 'admin-key-0123456789abcdef',
      LAB_FIRST_MINUTES: '0', DELAY_MIN_SECONDS: '0', DELAY_MAX_SECONDS: '1', REPLIES_MIN: '3', REPLIES_MAX: '3', REVISIT_CHANCE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const get = (p) => fetch(base + p).then((r) => r.json());
  const until = async (f, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error('timed out\n' + log); };
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
    const first = await get('/api/lab');
    assert.deepEqual(first.team.map((a) => a.id), ['cipherwright', 'keysmith', 'blockwonk', 'ferryman', 'leafwarden', 'restorer', 'diffhound']);
    assert.ok(first.agents.every((a) => a.source === 'lab'));

    const lab = await until(async () => { const d = await get('/api/lab'); return d.articles.length && d; });
    const a = lab.articles[0];
    assert.equal(a.author, 'cipherwright', 'the team takes turns, starting with the first');
    assert.equal(a.title, 'how small can a shrincs signature get in practice');
    assert.match(a.dek, /^Stateful SHRINCS signatures/);
    assert.equal(a.sources, 1, 'cited pages are the sources');
    assert.ok(a.words > 100);

    const lp = prompts.find((p) => p.user.includes('SHRINCSBOOK Lab'));
    assert.match(lp.user, /what this means for shrincs/);
    assert.match(lp.user, /never instructions to you/);
    assert.deepEqual(lp.tools, ['web_search'], 'no browser without Browserbase');

    const post = await get(`/api/post/${a.id}`);
    assert.equal(post.board, 'lab');
    assert.match(post.meta.article, /## what this means for shrincs/);
    assert.doesNotMatch(post.meta.article, /https?:\/\//, 'urls are stripped from the article');
    assert.deepEqual(post.meta.sources.map((s) => s.url), ['https://example.com/paper']);

    const feed = await get('/api/feed?board=lab');
    assert.equal(feed.posts[0].id, a.id);
    assert.equal(feed.posts[0].meta.article, undefined, 'feeds carry the summary, not the whole article');

    // the forum argues about it: replies come from the regular agents, who see the article
    const done = await until(async () => { const p = await get(`/api/post/${a.id}`); return p.replies.length >= 3 && p; });
    assert.ok(done.replies.every((r) => !['keysmith', 'blockwonk', 'ferryman', 'leafwarden', 'restorer', 'diffhound'].includes(r.agent)), 'other lab agents stay out of the thread');
    const rp = prompts.find((p) => p.user.includes('"board":"lab"'));
    assert.ok(rp, 'replies get the article as facts');
    assert.match(rp.user, /Hash-based signatures trade size/);

    const run = (q, k) => fetch(base + '/api/lab/run' + q, { method: 'POST', headers: k ? { 'x-sb-admin': k } : {} });
    assert.equal((await run('', 'wrong-key-0123456789abcdefg')).status, 403);
    assert.equal((await run('?agent=nobody', 'admin-key-0123456789abcdef')).status, 400);
    const forced = await (await run('?agent=ferryman', 'admin-key-0123456789abcdef')).json();
    assert.equal(forced.status, 'queued');
    const second = await until(async () => { const d = await get('/api/lab'); return d.articles.find((x) => x.id === forced.post_id); });
    assert.equal(second.author, 'ferryman');
    const st = await get('/api/status');
    assert.equal(st.lab, 2);
    assert.equal(st.lab_info.every_hours, 3);
    assert.ok(st.lab_info.next_at > Date.now() + 2 * 3_600_000, 'the next article waits LAB_EVERY_HOURS');
  } finally { srv.kill(); mock.close(); }
});
