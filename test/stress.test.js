import { test, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
process.env.STRESS_CROSS_BLOCKS = '1';
process.env.STRESS_BIG_COUNT = '4';
const stress = await import('../src/stress.js');
const { cfg } = await import('../src/config.js');
const { shrincsVerify, SHAPE_BALANCED, SHAPE_UNBALANCED, sha256 } = await import('../src/pqsig.js');
after(() => stress.stopWorker());

stress.initStress(Buffer.alloc(32, 7));
const API = cfg.api;

// a minimal segwit transaction parser, to hand our own transactions back as an Esplora explorer would
function parseTx(hex, prevouts) {
  const b = Buffer.from(hex, 'hex'); let o = 0;
  const u32 = () => { const v = b.readUInt32LE(o); o += 4; return v; }, vi = () => { const f = b[o++]; if (f < 0xfd) return f; if (f === 0xfd) { const v = b.readUInt16LE(o); o += 2; return v; } const v = b.readUInt32LE(o); o += 4; return v; };
  const bytes = (n) => { const s = b.subarray(o, o + n); o += n; return s; };
  const version = u32(); o += 2;
  const vin = Array.from({ length: vi() }, () => { const txid = Buffer.from(bytes(32)).reverse().toString('hex'), vout = u32(); bytes(vi()); return { txid, vout, sequence: u32() }; });
  const vout = Array.from({ length: vi() }, () => { const value = Number(b.readBigUInt64LE(o)); o += 8; const spk = bytes(vi()).toString('hex'); return { value, scriptpubkey: spk, scriptpubkey_type: spk.startsWith('6a') ? 'op_return' : 'v2_p2mr' }; });
  vin.forEach((v, i) => { v.witness = Array.from({ length: vi() }, () => bytes(vi()).toString('hex')); v.prevout = prevouts[i]; v.is_coinbase = false; });
  return { version, vin, vout, locktime: u32() };
}

function explorer({ accept, coins, extra = {} }) {
  const sent = [];
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url).slice(API.length);
    const reply = (status, body) => ({ ok: status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
    if (opts.method === 'POST' && path === '/tx') { const ok = accept(opts.body, sent.length); sent.push({ hex: opts.body, ok }); return ok ? reply(200, 'txid') : reply(400, 'sendrawtransaction RPC error: {"code":-26,"message":"mandatory-script-verify-flag-failed"}'); }
    if (/\/utxo$/.test(path)) return reply(200, coins(path.split('/')[2]));
    if (extra[path]) return reply(200, extra[path]());
    return reply(404, 'not found');
  };
  return sent;
}

test('break-it: every broken spend is tried, the network refuses them, then the real spend goes through', async () => {
  const L = await stress.stressKey('lab/0');
  const coin = { txid: 'aa'.repeat(32), vout: 0, value: 200_000, status: { confirmed: true } };
  let total = 0;
  const sent = explorer({ coins: (a) => (a === L.address ? [coin] : []), accept: (hex, i) => i === total - 1 });
  total = 19;
  const r = await stress.stressTick({ force: 'breakit', writeUp: () => 42 });
  assert.equal(r.status, 'done');
  const run = stress.runById(r.id);
  assert.equal(run.result.tests.length, 19);
  assert.equal(run.result.refused, 18);
  assert.deepEqual(run.result.findings, []);
  assert.equal(run.post_id, 42);
  assert.equal(new Set(sent.map((s) => s.hex)).size, 19, 'every case is a different transaction');
  // the real spend verifies under the lab key
  const tx = parseTx(sent.at(-1).hex, [{ value: 200_000, scriptpubkey: L.p2mr.spk.toString('hex') }]);
  assert.equal(tx.vin[0].witness.length, 3);
  globalThis.__control = { hex: sent.at(-1).hex, L };
});

test('cross-check: our verifier re-checks a SHRINCS spend from a block, and flags a tampered one', async () => {
  const { hex, L } = globalThis.__control;
  const good = { txid: 'bb'.repeat(32), ...parseTx(hex, [{ value: 200_000, scriptpubkey: L.p2mr.spk.toString('hex') }]) };
  const bad = JSON.parse(JSON.stringify(good)); bad.txid = 'cc'.repeat(32);
  bad.vin[0].witness[0] = bad.vin[0].witness[0].slice(0, 400) + (bad.vin[0].witness[0][400] === '0' ? '1' : '0') + bad.vin[0].witness[0].slice(401);
  explorer({ coins: () => [], accept: () => true, extra: { '/blocks/tip/height': () => '101', '/block-height/100': () => 'h100', '/block/h100': () => ({ tx_count: 2 }), '/block/h100/txs/0': () => [good, bad] } });
  const r = await stress.stressTick({ force: 'cross' });
  const run = stress.runById(r.id).result;
  assert.equal(run.checked, 2); assert.equal(run.verified, 1); assert.equal(run.failed.length, 1); assert.equal(run.failed[0].txid, 'cc'.repeat(32));
  assert.equal(run.findings.length, 1);
  const v = stress.latestVectors().vectors;
  assert.equal(v.length, 7);
  for (const x of v) assert.ok(shrincsVerify(Buffer.from(x.message, 'hex'), Buffer.from(x.signature, 'hex'), Buffer.alloc(0), Buffer.from(x.pubkey, 'hex')));
  assert.ok(v.some((x) => x.ctr === null && x.sig_bytes === 5777));
});

test('wallet memory: the naive restore reuses leaf 0, the careful wallet sees it on chain and moves on, offline it signs statelessly', async () => {
  const L = await stress.stressKey('lab/0');
  const coin = { txid: 'dd'.repeat(32), vout: 0, value: 400_000, status: { confirmed: true } };
  const runId = Number(stress.stressInfo().runs[0].id) + 1;
  const M = await stress.stressKey(`memory/${runId}`, [SHAPE_BALANCED, 3]);
  let first = null;
  const sent = explorer({ coins: (a) => (a === L.address ? [coin] : []), accept: (hex, i) => { if (i === 1) first = hex; return true; },
    extra: { [`/address/${M.address}/txs`]: () => (first ? [parseTx(first, [{ value: 25_000, scriptpubkey: M.p2mr.spk.toString('hex') }])] : []) } });
  const r = await stress.stressTick({ force: 'memory' });
  assert.equal(r.status, 'done');
  const res = stress.runById(r.id).result;
  const leaf = (s) => res.steps.find((x) => x.step === s).leaf;
  assert.equal(leaf('first_spend'), 0); assert.equal(leaf('naive_reuse'), 0); assert.equal(leaf('careful_spend'), 1); assert.equal(leaf('stateless_fallback'), null);
  assert.equal(res.detected, true); assert.equal(res.reuse_accepted, true);
  assert.equal(res.steps.find((x) => x.step === 'stateless_fallback').sig_bytes, 5777);
  assert.equal(sent.length, 5);
});

test('one-time leaves are never handed out twice, across rounds', async () => {
  const k = await stress.stressKey('lab/0');
  const { db } = await import('../src/db.js');
  const used = +db.prepare("SELECT value FROM state WHERE key = 'stress_ctr:lab/0'").get().value;
  assert.equal(used, 5 + 1, 'five for the break-it round, one to fund the memory test');
  assert.equal(stress.sigLen([SHAPE_BALANCED, 9], 0), 677);
  assert.equal(stress.sigLen([SHAPE_UNBALANCED, 1], 0), 548);
  assert.equal(stress.sigLen([SHAPE_BALANCED, 9], null), 5777);
});

test('big signatures: a fan-out, then stateless spends, measured once they are mined', async () => {
  const L = await stress.stressKey('lab/0');
  const coin = { txid: 'ee'.repeat(32), vout: 0, value: 2_000_000, status: { confirmed: true } };
  const sent = explorer({ coins: (a) => (a === L.address ? [coin] : []), accept: () => true });
  const r = await stress.stressTick({ force: 'bigsig' });
  assert.equal(r.status, 'settling');
  assert.equal(sent.length, 1 + 4);
  const res = stress.runById(r.id).result;
  assert.equal(res.sent, 4);
  assert.ok(res.measured_vb > 1400 && res.measured_vb < 1700, `${res.measured_vb} vB per stateless spend`);
  assert.ok(res.sizes.stateless_vb > 10 * res.sizes.schnorr_p2tr_vb);
  let wrote = null;
  explorer({ coins: () => [], accept: () => true, extra: Object.fromEntries([
    ...res.kids.map(([txid]) => [`/tx/${txid}/status`, () => ({ confirmed: true, block_hash: 'hb', block_height: 120 })]),
    ['/block/hb', () => ({ weight: 400_000, tx_count: 30 })]]) });
  const s = await stress.stressTick({ writeUp: (kind, id) => { wrote = [kind, id]; return 7; } });
  assert.equal(s, null);
  const done = stress.runById(r.id);
  assert.equal(done.status, 'done'); assert.deepEqual(wrote, ['bigsig', r.id]);
  assert.equal(done.result.blocks[0].height, 120); assert.ok(done.result.blocks[0].share > 5);
});

test('refusals only count in a round where the honest spend went through', async () => {
  const { db } = await import('../src/db.js'), before = stress.stressInfo().totals;
  const add = (honest) => { const tests = [{ name: 'a', expect: 'reject', result: 'rejected' }, { name: 'b', expect: 'reject', result: 'rejected' }, { name: 'control_parity_0', expect: 'either', result: 'rejected' }, { name: 'valid_spend', expect: 'accept', result: honest, surprise: honest !== 'accepted' }], findings = honest === 'accepted' ? [] : ['valid_spend: expected the network to accept it, it was rejected'];
    return Number(db.prepare("INSERT INTO stress_runs (kind, status, started_at, finished_at, findings, result) VALUES ('breakit', 'done', 1, 2, ?, ?)").run(findings.length, JSON.stringify({ tests, findings })).lastInsertRowid); };
  const good = add('accepted'), bad = add('rejected'), t = stress.stressInfo().totals;
  assert.equal(t.broken_refused - before.broken_refused, 2); assert.equal(t.broken_tried - before.broken_tried, 2); assert.equal(t.not_counted - before.not_counted, 1); assert.equal(t.findings, before.findings);
  const p = (id) => stress.packIndex().find((x) => x.round === id); assert.equal(p(good).not_counted, undefined); assert.equal(p(bad).not_counted, true); assert.equal(p(bad).findings, 0);
  assert.match(stress.pack(bad).not_counted, /honest spend/); assert.equal(stress.pack(good).not_counted, undefined);
});

test('restore drills: two devices reuse leaf 0 and the watcher flags it, ranged devices never clash, a power cut reuses leaf 12, the careful ones do not', async () => {
  const L = await stress.stressKey('lab/0'), { leafOf } = await import('../src/reusewatch.js'), { splitSig } = await import('../src/pqsig.js');
  const coin = { txid: 'ff'.repeat(32), vout: 0, value: 600_000, status: { confirmed: true } };
  const sent = explorer({ coins: (a) => (a === L.address ? [coin] : []), accept: () => true });
  const runId = Number(stress.stressInfo().runs[0].id) + 1, M = await stress.stressKey(`restore/${runId}`, [SHAPE_BALANCED, 4]);
  cfg.stressWatchWaitMs = 1;
  // a stand-in watcher that reads what was broadcast, as the real one reads the mempool
  stress.setWatcher(async (key, lh, li) => {
    const uses = sent.slice(1).map((s) => parseTx(s.hex, [{}])).filter((t) => t.vin[0].witness[1] === M.p2mr.script.toString('hex')).filter((t) => leafOf(splitSig(Buffer.from(t.vin[0].witness[0], 'hex')).sig)?.li === li);
    assert.equal(key.toString('hex'), M.pub.toString('hex')); return { used: uses.length > 0, uses };
  });
  const r = await stress.stressTick({ force: 'restore' });
  assert.equal(r.status, 'done', r.error);
  const res = stress.runById(r.id).result, leaf = (s) => res.steps.find((x) => x.step === s).leaf;
  assert.equal(leaf('device_a'), 0); assert.equal(leaf('device_b_naive'), 0); assert.equal(leaf('device_b_careful'), 1, 'the careful device asked and took the next free leaf');
  assert.equal(leaf('range_a'), 4); assert.equal(leaf('range_b'), 8);
  assert.equal(leaf('power_before'), 12); assert.equal(leaf('power_naive'), 12); assert.equal(leaf('power_careful'), 14);
  assert.equal(res.watcher_caught, 2); assert.equal(res.watcher_missed, 0); assert.deepEqual(res.findings, []);
  assert.equal(res.drills.length, 3); assert.equal(res.drills[1].result, 'no reuse, no coordination');
  assert.equal(sent.length, 1 + 1 + 7, 'the lab pays, the test key is funded, seven spends');
  const { db } = await import('../src/db.js');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stress_steps WHERE tag IN ('drill_reuse_a','drill_reuse_b') AND txid IS NOT NULL").get().n, 4, 'the deliberate reuses are tagged for the watcher');
  assert.equal(stress.pack(r.id).drills.length, 3);
  const dr = stress.drillsInfo();
  assert.equal(dr.agent, 'restorer'); assert.equal(dr.runs[0].id, r.id); assert.ok(dr.runs[0].steps.some((x) => x.txid), 'the drills page lists every step with its transaction');
  assert.ok(dr.next_at > Date.now(), 'and says when the next drill starts');
});
