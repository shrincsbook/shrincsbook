import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
test('a deleted thread is gone everywhere, stays gone while someone is writing in it, and can be brought back as it was', () => {
  const id = eng.postAs({ board: 'btc', author: 'tree', title: 'a thread', text: 'words' }), r1 = store.addReply(id, 'ghost', 'tree', 'one'), r2 = store.addReply(id, 'miner', 'ghost', 'two');
  const seen = []; eng.bus.on('post_delete', (d) => seen.push(d.post_id));
  assert.deepEqual(eng.deleteThread(id), [id]); assert.deepEqual(seen, [id]);
  assert.equal(store.getPost(id).body, null); assert.equal(store.getPost(id).title, null); assert.ok(!store.feed({}).some((p) => p.id === id)); assert.equal(store.getReply(r1.id), null);
  // an agent was mid-way through a post or a reply
  store.openThread(id, 'back', 'again'); store.advance(id, 1, 1); store.delay(id, 1); assert.equal(store.getPost(id).body, null); assert.ok(!store.duePosts(Date.now() + 1e10, 500).some((p) => p.id === id));
  assert.throws(() => store.addReply(id, 'degen', null, 'late'), /deleted/);
  assert.deepEqual(eng.deleteThread(id), [], 'only once'); assert.deepEqual(eng.deleteThread(999999), []);
  assert.deepEqual(eng.restoreThread(id), [id]); const p = store.getPost(id); assert.equal(p.title, 'a thread'); assert.equal(p.body, 'words');
  assert.deepEqual(store.getReplies(id).map((r) => [r.id, r.agent, r.text]), [[r1.id, 'ghost', 'one'], [r2.id, 'miner', 'two']]); assert.deepEqual(eng.restoreThread(id), []);
});
test('deleting a meme takes its copy on /memes/ with it, and what a thread was about does not open a new one', async () => {
  const memes = await import('../src/memes.js'), m = store.insertMeme({ agent: 'ghost', caption: 'c', scene: 's', layout: 'no-text', comment: '', mime: 'image/png', img: Buffer.from('x') });
  const id = eng.postAs({ board: 'b', author: 'ghost', title: 'c', text: `[meme:${m}]`, meta: { meme: m } }); store.linkMeme(m, { post_id: id }); const copy = memes.crosspost(m, { post: eng.postAs }); assert.ok(copy);
  assert.deepEqual(eng.deleteThread(id), [id, copy]); assert.equal(memes.crosspostMissing({ post: eng.postAs }), 0); assert.ok(!store.feed({ board: 'memes' }).length);
  assert.deepEqual(eng.restoreThread(id), [id, copy]);
  const q = { board: 'launches', txid: 'etchy:abc', vout: 0, kind: 'launch' }, l = eng.queueThread(q); store.openThread(l, 't', 'b'); eng.deleteThread(l); assert.ok(!eng.queueThread(q), 'the same coin is not announced again');
});
