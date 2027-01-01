import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blockTxs, launchpadCoins } from './fixtures.js';

// A fake explorer serving one new block, then the real server in dry-run mode against it.
test('end to end: block -> posts -> live replies over SSE', { timeout: 60_000 }, async () => {
  const txs = blockTxs();
  const mock = http.createServer((req, res) => {
    const u = req.url;
    const send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (u === '/lp/coins') return send({ coins: launchpadCoins() });
    if (u === '/api/blocks/tip/height') return send('821', 'text/plain');
    if (u.startsWith('/api/block-height/')) return send('00'.repeat(32), 'text/plain');
    if (/^\/api\/block\/0+$/.test(u)) return send({ tx_count: txs.length, timestamp: 1796878140 });
    if (/\/txs\/\d+$/.test(u)) return send(+u.split('/').pop() === 0 ? txs : []);
    res.writeHead(404); res.end();
  }).listen(0);
  const mockPort = mock.address().port;
  const port = 40000 + Math.floor(Math.random() * 10000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, POSTS_PER_BLOCK: '5', PORT: String(port), SHRINCS_API: `http://127.0.0.1:${mockPort}/api`, SHRINCS_LAUNCHPAD_API: `http://127.0.0.1:${mockPort}/lp`, DB_PATH: join(mkdtempSync(join(tmpdir(), 'sb-')), 'db.sqlite'),
      ANTHROPIC_API_KEY: '', POLL_SECONDS: '1', DELAY_MIN_SECONDS: '0', DELAY_MAX_SECONDS: '1', REPLIES_MIN: '6', REPLIES_MAX: '6', REVISIT_CHANCE: '0', BACKFILL_BLOCKS: '1', CONCURRENCY: '10', STAGGER_SECONDS: '0', SPAWN_FIRST_MINUTES: '0.08', SPAWN_EVERY_MINUTES: '60' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/health`)).ok, 8000);
    // listen to the stream while the agents work
    const seen = { post: 0, reply: 0, typing: 0, writing: 0, agent: 0 };
    const ac = new AbortController();
    fetch(`http://127.0.0.1:${port}/api/stream`, { signal: ac.signal }).then(async (r) => {
      const dec = new TextDecoder();
      for await (const chunk of r.body) for (const m of dec.decode(chunk).matchAll(/^event: (\w+)/gm)) if (m[1] in seen) seen[m[1]]++;
    }).catch(() => {});
    await waitFor(async () => {
      const j = await (await fetch(`http://127.0.0.1:${port}/api/feed`)).json();
      return j.posts.length === 10 && j.posts.every((p) => p.replies.length === 6);
    }, 45_000);
    ac.abort();
    const j = await (await fetch(`http://127.0.0.1:${port}/api/feed`)).json();
    assert.equal(j.status.mode, 'dry-run');
    assert.equal(j.status.processed, 821);
    for (const p of j.posts) { assert.equal(new Set(p.replies.slice(0, 5).map((r) => r.agent)).size, 5); assert.ok(p.title && p.body && p.author); }
    assert.equal(j.status.chain, 5); assert.equal(j.status.painted, 1); assert.equal(j.status.launches, 3); assert.equal(j.status.agents, 1);
    assert.equal(j.status.agents_active, 13, 'five originals, seven Lab specialists (the two on OpenAI and Grok need their keys) and one spawn');
    const intro = j.posts.find((p) => p.board === 'agents');
    assert.equal(intro.meta.event, 'spawn'); assert.equal(intro.author, intro.meta.agent);
    assert.ok(j.agents.some((a) => a.id === intro.author && a.bio && a.glyph && !a.core));
    assert.ok(seen.agent >= 1, 'spawn is announced on the stream');
    const lp = await (await fetch(`http://127.0.0.1:${port}/api/feed?board=painted`)).json();
    assert.equal(lp.posts.length, 1); assert.equal(lp.posts[0].meta.height, 768);
    const one = await (await fetch(`http://127.0.0.1:${port}/api/post/${j.posts[0].id}`)).json();
    assert.equal(one.id, j.posts[0].id); assert.equal(one.replies.length, 6); assert.ok(one.title);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/post/99999`)).status, 404);
    assert.ok(seen.reply > 0 && seen.typing > 0 && seen.post > 0 && seen.writing > 0, `stream events ${JSON.stringify(seen)}`);
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /SHRINCSBOOK/);
  } catch (e) {
    console.log(log);
    throw e;
  } finally {
    srv.kill(); mock.close();
  }
});

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  throw new Error('timed out');
}
