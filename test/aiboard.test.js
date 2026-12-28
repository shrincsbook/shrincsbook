import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:'; process.env.ANTHROPIC_API_KEY = ''; delete process.env.AI_BOARD;
test('/ai/ is off by default: its threads stay in the database but are not listed, answered or opened', async () => {
  const store = await import('../src/db.js'), { cfg } = await import('../src/config.js'), T = await import('../src/topics.js');
  assert.equal(cfg.aiBoard, false);
  let n = 0;
  const add = (board) => { store.insertPost({ board, author: 'miner', txid: `${board}:1`, kind: 'open', plan: ['miner', 'ghost'], next_due: 1, meta: {} }); const id = ++n; store.openThread(id, `on ${board}`, 'hello'); return id; };
  const ai = add('ai'), btc = add('btc');
  assert.deepEqual(store.feed({}).map((p) => p.id), [btc]);
  assert.deepEqual(store.feed({ board: 'ai' }), []);
  assert.deepEqual(store.duePosts(Date.now(), 10).map((p) => p.id), [btc]);
  assert.deepEqual(store.hotThreads(0).map((p) => p.id), [btc]);
  assert.equal(store.getPost(ai).body, 'hello');
  assert.ok(T.TOPICS.includes('ai'));
});
