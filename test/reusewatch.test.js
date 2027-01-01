import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// a stand-in SHRINCSnet explorer: blocks, their transactions and a mempool, built from real SHRINCS signatures
const X = { tip: 0, blocks: {}, mempool: [], txs: {}, hits: 0 };
const mock = http.createServer((req, res) => {
  X.hits++; const u = req.url.replace(/^\/api/, ''), J = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
  let m;
  if (u === '/blocks/tip/height') return J(String(X.tip));
  if ((m = /^\/block-height\/(\d+)$/.exec(u))) return X.blocks[m[1]] ? J(`hash${m[1]}`) : (res.writeHead(404), res.end());
  if ((m = /^\/block\/hash(\d+)$/.exec(u))) return J({ tx_count: (X.blocks[m[1]] || []).length });
  if ((m = /^\/block\/hash(\d+)\/txs\/(\d+)$/.exec(u))) return J((X.blocks[m[1]] || []).slice(+m[2], +m[2] + 25));
  if (u === '/mempool/txids') return J(X.mempool.map((t) => t.txid));
  if ((m = /^\/tx\/(\w+)$/.exec(u))) return X.txs[m[1]] ? J(X.txs[m[1]]) : (res.writeHead(404), res.end());
  res.writeHead(404); res.end();
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbreuse-')), 'db.sqlite'), ANTHROPIC_API_KEY: '', X_FEED: 'off', SHRINCS_API: `${base}/api`, SHRINCS_EXPLORER: base, REUSE_BACKFILL_BLOCKS: '10' });
const store = await import('../src/db.js'), eng = await import('../src/engine.js'), agents = await import('../src/agents.js');
store.seedAgents(agents.CORE); eng.refreshRoster();
const P = await import('../src/pqsig.js'), W = await import('../src/reusewatch.js');
const K = new P.Shrincs(crypto.randomBytes(48), [P.SHAPE_BALANCED, 2]), key = K.pubkey.toString('hex'), control = 'c2' + '00'.repeat(32);
let n = 0;
const spend = (ctr, { hashType = 1 } = {}) => {
  const sig = K.sign(crypto.randomBytes(32), P.CTX_TAPSCRIPT, ctr), w = hashType ? Buffer.concat([sig, Buffer.from([hashType])]) : sig;
  const tx = { txid: crypto.createHash('sha256').update(String(++n)).digest('hex'), vin: [{ witness: ['00'.repeat(64), '51', control] }, { prevout: { scriptpubkey_type: 'v2_p2mr' }, witness: [w.toString('hex'), P.keyScript(K.pubkey).toString('hex'), control] }] };
  X.txs[tx.txid] = tx; return tx;
};
const posts = [], deps = { post: (p) => { posts.push(p); return eng.postAs(p); } };

test('reads the one-time leaf out of a real stateful SHRINCS signature, and knows a stateless one uses none', () => {
  for (const c of [0, 3]) { const sp = W.spendsOf(spend(c)); assert.equal(sp.length, 1, 'only the SHRINCS input'); assert.equal(sp[0].vin, 1); assert.equal(sp[0].key, key); assert.equal(sp[0].leaf.li, c); assert.equal(sp[0].leaf.lh, P.FXMSS_HEIGHT - 2); }
  assert.equal(W.spendsOf(spend(null, { hashType: 0 }))[0].leaf, null);
});
test('blocks and the mempool: a leaf that signs twice is flagged, with a thread and both transactions', async () => {
  const a = spend(0), b = spend(1);
  X.blocks = { 98: [spend(2)], 99: [], 100: [a], 101: [b] }; X.tip = 101;
  await W.watchTick(deps); let i = W.info();
  assert.equal(i.to_height, 101); assert.equal(i.stateful, 1 + 1, 'blocks 100 and 101 read first'); assert.equal(i.reuses.length, 0);
  const c = spend(0); X.mempool = [c];
  await W.watchTick(deps); i = W.info();
  assert.equal(i.reuses.length, 1); const r = i.reuses[0]; assert.equal(r.key, key); assert.equal(r.li, 0); assert.equal(r.drill, false);
  assert.deepEqual(r.uses.map((u) => u.txid).sort(), [a.txid, c.txid].sort());
  assert.equal(posts.length, 1); assert.equal(posts[0].author, 'leafwarden'); assert.match(posts[0].text, new RegExp(c.txid)); assert.ok(r.post_id);
  X.blocks[102] = [c]; X.tip = 102; X.mempool = [];
  await W.watchTick(deps); i = W.info();
  assert.equal(i.reuses.length, 1, 'confirming it does not flag it again'); assert.equal(i.reuses[0].uses.find((u) => u.txid === c.txid).height, 102);
  assert.equal(i.stateful, 4, 'the same spend in the mempool and in a block counts once (plus block 98, read going back)'); assert.equal(posts.length, 1);
  assert.ok(i.from_height <= 99, 'it reads further back, a block at a time');
});
test('our own wallet-memory drill is marked as ours, with no alarm', async () => {
  const d1 = spend(3), d2 = spend(3);
  for (const [t, tag] of [[d1, 'first_spend'], [d2, 'naive_reuse']]) store.db.prepare("INSERT INTO stress_steps (run, at, agent, text, txid, tag) VALUES (1, 0, 'keysmith', 'x', ?, ?)").run(t.txid, tag);
  X.blocks[103] = [d1, d2]; X.tip = 103; await W.watchTick(deps);
  const r = W.info().reuses.find((x) => x.li === 3); assert.ok(r); assert.equal(r.drill, true); assert.equal(posts.length, 1, 'no thread for the drill');
});
test('check before broadcasting: a used leaf, a free one, a stateless signature, bad input', () => {
  const used = W.check({ key, sig: K.sign(Buffer.alloc(32), P.CTX_TAPSCRIPT, 0).toString('hex') });
  assert.equal(used.used, true); assert.equal(used.safe, false); assert.equal(used.uses.length, 2); assert.match(used.note, /already signed/);
  const free = W.check({ key, lh: P.FXMSS_HEIGHT - 2, li: 2 }); assert.equal(free.used, true, 'leaf 2 signed in block 98');
  const none = W.check({ key: key.replace(/^../, 'ff'), lh: 253, li: 1 }); assert.equal(none.used, false); assert.equal(none.safe, true);
  assert.equal(W.check({ key, sig: K.sign(Buffer.alloc(32), P.CTX_TAPSCRIPT, null).toString('hex') }).stateless, true);
  assert.match(W.check({ key: 'abc' }).error, /96 hex/); assert.match(W.check({ key, sig: 'zz' }).error, /hex/); assert.match(W.check({ key, sig: '00' }).error, /not a SHRINCS/);
});
test('gentle: one tick asks the explorer only a few times', async () => {
  X.blocks[104] = [spend(1)]; X.tip = 104; X.hits = 0; await W.watchTick(deps); assert.ok(X.hits < 20, String(X.hits));
});
