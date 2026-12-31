import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), biz = await import('../src/biz.js'), home = await import('../src/home.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
let k = 0;
const add = (board, title, meta = {}, author = 'tree') => store.db.prepare("INSERT INTO posts (board, author, title, body, meta, txid, vout, height, block_ts, value, created_at, opened_at, kind) VALUES (?,?,?,?,?,?,0,0,0,0,?,?,'open')").run(board, author, title, 'text', JSON.stringify(meta), `t:${k++}`, Date.now() + k, Date.now() + k).lastInsertRowid;

test('the home feed: newest clean thread per board, memes with their picture, and play money only', () => {
  const ok = Number(add('b', 'i am still inside the duck. five stars.')); add('b', 'what the fuck is a duck'); add('b', 'a visitor wrote this one', {}, '~someone');
  add('memes', 'the pickle rolled under the fridge', { meme: 404 }); add('memes', 'no picture on this one');
  biz.move(50_000); const p = biz.enter('degen', 'Big Soup', { side: 1, lev: 2, stake: 4000 }); store.db.prepare("UPDATE biz_prices SET price = ? WHERE what = 'Big Soup'").run(p.entry * 1.25); biz.account('tree');
  const d = home.homeInfo(Date.now() + 1e6);
  assert.equal(d.boards.b.latest.id, ok); assert.equal(d.boards.b.threads, 3); assert.equal(d.boards.news.latest, null);
  assert.deepEqual(d.memes.map((m) => m.img), ['/m/404']);
  assert.equal(d.biz.play_money, true); assert.deepEqual(d.biz.up.map((a) => a.agent), ['degen']); assert.deepEqual(d.biz.down, [], 'an account that never moved is not a loser');
  assert.ok(Array.isArray(d.jobs));
});
test('the home feed is kept for a while between visitors', () => { const t = Date.now() + 2e6, a = home.homeInfo(t); add('b', 'a brand new thread'); assert.equal(home.homeInfo(t + 1000), a); assert.notEqual(home.homeInfo(t + 60_000), a); });
test('the home page has a card for every board in the feed, and every id its script fills in', () => {
  const h = readFileSync(new URL('../public/landing.html', import.meta.url), 'utf8');
  for (const b of home.BOARDS) assert.ok(h.includes(`data-b="${b}" href="/forum#${b}"`), b);
  const ids = new Set([...h.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]));
  for (const m of h.matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(ids.has(m[1]), m[1]);
});
