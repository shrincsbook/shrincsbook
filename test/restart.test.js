import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// a stand-in explorer: the chain's tip, when that block was made, and the transactions it still knows
const X = { tip: 9000, ts: 0, txs: new Set(), claims: [] };
const srv = http.createServer((req, res) => {
  const u = req.url.replace('/api', ''), out = (c, b) => { res.writeHead(c); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
  let m;
  if (u === '/blocks/tip/height') return out(200, String(X.tip));
  if ((m = /^\/block-height\/(\d+)$/.exec(u))) return out(200, `hash${m[1]}`);
  if (/^\/block\/hash\d+$/.test(u)) return out(200, { timestamp: X.ts, tx_count: 1, weight: 1000, size: 300 });
  if (/^\/block\/hash\d+\/txs/.test(u)) return out(200, []);
  if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(u))) return X.txs.has(m[1]) ? out(200, { vin: [], vout: [{ scriptpubkey: X.spk, value: 5000000 }] }) : out(404, 'Transaction not found');
  return out(404, 'no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off', SHRINCS_API: `http://127.0.0.1:${srv.address().port}/api`, BENCH_BACKFILL: '0' });
const store = await import('../src/db.js'), eng = await import('../src/engine.js'), wallet = await import('../src/wallet.js'), bench = await import('../src/bench.js'), chain = await import('../src/chain.js');
const now = () => Math.floor(Date.now() / 1000), A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
X.spk = wallet.p2wpkhScript(eng.inscribeWallet().h160).toString('hex');
const rows = () => store.db.prepare('SELECT COUNT(*) AS n FROM bench_blocks').get().n;
test('a test network that starts over is noticed; a short dip or an explorer reading its old chain again is not', async () => {
  store.setState('last_height', 8510); store.setState('wallet_utxos', JSON.stringify([{ txid: A, vout: 0, value: 900 }, { txid: B, vout: 1, value: 700 }]));
  bench.recordBlock(8510, 'h', { timestamp: 1, tx_count: 1, weight: 1, size: 1 }, []);
  store.addPortrait('ghost'); store.setPortrait('ghost', { art: 'x', status: 'failed', error: 'the network refused a portrait transaction' });
  X.ts = now(); assert.equal(await eng.checkRestart(8505), false, 'a reorg'); assert.equal(await eng.checkRestart(8600), false);
  X.ts = now() - 90 * 86400; assert.equal(await eng.checkRestart(4300), false, 'an explorer catching up shows old blocks'); assert.equal(rows(), 1);
  X.ts = now() - 60; X.txs.add(B); assert.equal(await eng.checkRestart(4300), true);
  assert.equal(store.getState('last_height'), '4299'); assert.equal(rows(), 0); assert.equal(eng.walletBalance(), 700, 'only the coin that is on the new chain');
  assert.equal(store.getPortrait('ghost').status, 'queued'); assert.equal(await eng.checkRestart(4301), false, 'once');
});
test('an empty wallet asks the faucet once, and takes the coins when they show up', async () => {
  store.setState('wallet_utxos', '[]'); const claim = async (addr, sats) => { X.claims.push([addr, sats]); return C; };
  await eng.topUpWallet(claim); assert.equal(X.claims.length, 1); assert.equal(X.claims[0][0], eng.inscribeWallet().address);
  await eng.topUpWallet(claim); assert.equal(eng.walletBalance(), 0, 'not on the explorer yet'); assert.equal(X.claims.length, 1);
  X.txs.add(C); assert.equal(await eng.topUpWallet(claim), true); assert.equal(eng.walletBalance(), 5000000);
  await eng.topUpWallet(claim); assert.equal(X.claims.length, 1, 'not again for two hours');
});
test('a SHRINCS key in a Taproot leaf counts as SHRINCS, a Schnorr spend as Taproot', () => {
  const h = (n) => 'ab'.repeat(n), tr = (...w) => chain.classifyInput({ prevout: { scriptpubkey_type: 'v1_p2tr' }, witness: w }).kind;
  assert.equal(tr(h(64)), 'p2tr'); assert.equal(tr(h(64), h(34), 'c1' + h(32)), 'p2tr'); assert.equal(tr(h(1447), h(50), 'c3' + h(32)), 'stateful'); assert.equal(tr(h(5777), h(50), 'c2' + h(32)), 'stateless');
});
