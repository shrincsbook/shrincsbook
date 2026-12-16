import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
const bench = await import('../src/bench.js');
const fc = await import('../src/factcheck.js');
const gaps = await import('../src/gaps.js');
const sw = await import('../src/specwatch.js');
const stress = await import('../src/stress.js');
const { db } = await import('../src/db.js');

const hex = (n) => 'ab'.repeat(n);
const p2mr = (sigBytes, scriptBytes = 50) => ({ prevout: { scriptpubkey_type: 'v2_p2mr', value: 10_000 }, witness: [hex(sigBytes), hex(scriptBytes), hex(33)] });
const p2tr = () => ({ prevout: { scriptpubkey_type: 'v1_p2tr', value: 10_000 }, witness: [hex(64)] });

test('benchmarks: inputs classed by witness, one-input spends sized, a summary per spend type', () => {
  const txs = [
    { txid: 'c', vin: [{ is_coinbase: true }], weight: 800 },
    { txid: 'a', vin: [p2mr(5778)], weight: 4 * 5950, fee: 11900 },
    { txid: 'b', vin: [p2mr(550)], weight: 4 * 720, fee: 1440 },
    { txid: 'd', vin: [p2tr()], weight: 4 * 111, fee: 222 },
    { txid: 'e', vin: [p2mr(566), p2mr(582)], weight: 4 * 1460, fee: 2920 },
  ];
  const s = bench.blockStats(txs);
  assert.equal(s.kinds.stateless.inputs, 1);
  assert.equal(s.kinds.stateful.inputs, 3);
  assert.deepEqual(s.kinds.stateful.vb1, [720], 'only one-input spends give the per-spend size');
  assert.deepEqual(s.kinds.stateful.rate, [2, 2]);
  assert.equal(s.pq_witness_bytes, 5778 + 550 + 566 + 582 + 4 * 50);
  const now = Math.floor(Date.now() / 1000);
  bench.recordBlock(100, 'h100', { timestamp: now, tx_count: 5, weight: 1_000_000 }, txs);
  bench.recordBlock(101, 'h101', { timestamp: now, tx_count: 5, weight: 2_000_000 }, txs);
  const sum = bench.benchSummary();
  assert.equal(sum.last_24h.blocks, 2);
  const sl = sum.last_24h.kinds.find((k) => k.kind === 'stateless'), tr = sum.last_24h.kinds.find((k) => k.kind === 'p2tr');
  assert.equal(sl.one_input_tx_vb, 5950);
  assert.equal(sl.one_input_spends_per_block, Math.floor(1_000_000 / 5950));
  assert.equal(tr.one_input_tx_vb, 111);
  assert.equal(sl.input_vb, bench.inputVb(p2mr(5778)));
  assert.equal(sl.input_vb, Math.round((41 + (1 + 3 + 5778 + 1 + 50 + 1 + 33) / 4) * 10) / 10);
  assert.equal(tr.input_vb, 57.5, 'a key-path Taproot input');
  assert.equal(tr.vs_taproot_keypath, 1);
  assert.equal(sum.series.length, 2);
  assert.equal(sum.last_24h.block_fill_median_pct, 37.5);
});

test('stress packs: a break-it round becomes a rerunnable file with every case and its raw hex', () => {
  const result = { tests: [{ name: 'sig_bitflip', what: 'one bit flipped', expect: 'reject', result: 'rejected', reason: 'bad sig', txid: null },
    { name: 'valid_spend', what: 'untouched', expect: 'accept', result: 'accepted', reason: null, txid: 'f'.repeat(64) }], findings: [],
    prevout: { txid: 'e'.repeat(64), vout: 0, value: 60000, scriptpubkey: '5220' + '11'.repeat(32) }, hexes: { sig_bitflip: '0200', valid_spend: '0201' } };
  const id = Number(db.prepare("INSERT INTO stress_runs (kind, status, started_at, finished_at, result) VALUES ('breakit', 'done', ?, ?, ?)").run(Date.now() - 1000, Date.now(), JSON.stringify(result)).lastInsertRowid);
  const idx = stress.packIndex().find((x) => x.round === id);
  assert.equal(idx.cases, 2); assert.equal(idx.raw_hex_included, true);
  const p = stress.pack(id);
  assert.equal(p.schema, 'shrincsbook-stress-pack/1');
  assert.equal(p.cases[0].hex, '0200'); assert.equal(p.cases[0].raw_url, null);
  assert.match(p.cases[1].raw_url, /\/tx\/f{64}\/hex$/);
  assert.equal(p.prevout.value, 60000);
  const facts = stress.reportFacts(id);
  assert.equal(facts.results.hexes, undefined, 'raw hex stays out of the writer\'s prompt');
  assert.equal(stress.pack(999999), null);
});

test('fact checks: a different model checks, claims parse, contradicted means disputed', () => {
  assert.deepEqual(fc.pickChecker('claude', { grok: true, claude: true }, () => true), { model: 'grok', agent: 'fieldwire' });
  assert.deepEqual(fc.pickChecker('grok', { grok: true, claude: true }, () => true), { model: 'claude', agent: 'hashmonk' });
  assert.equal(fc.pickChecker('claude', { grok: false, claude: true }, () => true), null, 'never graded by its own model');
  const claims = fc.parseClaims('here you go {"claims":[{"claim":"a stateless signature is 5,777 bytes","verdict":"supported","note":"spec","source":"https://example.org/spec"},{"claim":"@someone said X","verdict":"contradicted","note":"no","source":"https://x.com/a/status/1"},{"claim":"y","verdict":"maybe"}]} thanks');
  assert.equal(claims.length, 2);
  assert.equal(claims[1].source, null, 'X links never shown');
  assert.doesNotMatch(claims[1].claim, /@someone/);
  const v = fc.verdictOf(claims);
  assert.equal(v.status, 'disputed'); assert.deepEqual(v.counts, { supported: 1, unsupported: 0, contradicted: 1 });
  assert.equal(fc.verdictOf([claims[0]]).status, 'checked');
  const note = fc.checkNote({ ...v, claims, model: 'grok' });
  assert.match(note, /^fact check \(grok, web\): 2 claims checked/); assert.match(note, /✗/);
  assert.equal(fc.parseClaims('no json here'), null);
});

test('gaps map: strata and areas from the export, open-frontier names kept, breaks only counted', () => {
  const recs = [
    { title: 'counter recovery after restore', stratum: 'Open Frontier', area: 'core-protocol' },
    { title: 'verifier fuzz corpus', stratum: 'open_frontier', area: 'auxiliary-apps' },
    { title: 'sighash covers leaf', stratum: 'Holds', area: 'core-protocol' },
    { title: 'something broke', stratum: 'Breaks', area: 'core-consensus' },
    { title: 'old lead upgraded', layer: 'amnesty-upgraded', areas: ['core-node'] },
  ];
  const m = gaps.mapFrom(recs);
  assert.deepEqual([m.strata.frontier, m.strata.holds, m.strata.breaks, m.strata.amnesty], [2, 1, 1, 1]);
  assert.deepEqual(m.frontier.map((x) => x.topic), ['counter recovery after restore', 'verifier fuzz corpus']);
  assert.ok(!JSON.stringify(m.frontier).includes('something broke'));
  const core = m.areas.find((a) => a.area === 'core-protocol');
  assert.equal(core.frontier, 1); assert.equal(core.holds, 1); assert.equal(core.open_share_pct, 50);
  assert.equal(m.areas.find((a) => a.area === 'core-node').amnesty, 1);
  // the real export's shape: stratum is the area, counts say what happened
  const real = gaps.mapFrom([
    { title: 'SHRINCS.md: Motivation', stratum: 'core-protocol', sublayer: 'spec-normative', counts: { breaks_accepted: 1, holds_active: 0, holds_upgraded_amnesty: 0 }, finding_ids: ['FND-1'] },
    { title: 'SHRINCS.md: Counter', stratum: 'core-protocol', sublayer: 'spec-normative', counts: { breaks_accepted: 0, holds_active: 2, holds_upgraded_amnesty: 0 } },
    { title: 'vectors: unbalanced depth 9', stratum: 'core-protocol', sublayer: 'reference-vectors', counts: { breaks_accepted: 0, holds_active: 0, holds_upgraded_amnesty: 0 } },
  ]);
  assert.deepEqual([real.strata.breaks, real.strata.holds, real.strata.frontier], [1, 1, 1]);
  assert.equal(real.areas[0].area, 'core-protocol');
  assert.deepEqual(real.frontier, [{ topic: 'vectors: unbalanced depth 9', area: 'core-protocol', sublayer: 'reference-vectors' }]);
  assert.equal(real.sublayers[0].sublayer, 'reference-vectors');
});

test('spec watch: items need a date-free or dated line with a primary-source link; X links dropped', () => {
  const w = sw.parseWatch(`CHANGED: yes
ITEMS:
- 2026-12-15 | The SHRINCS draft gained a new test vector section | https://github.com/example/bips/pull/1
- 2026-12-14 | someone on X hyped it | https://x.com/someone/status/2
- no link here
TITLE: spec watch: new test vectors in the shrincs draft
DEK: The draft now ships vectors.
ARTICLE:
${'Plain text. '.repeat(40)}`);
  assert.equal(w.changed, true);
  assert.equal(w.items.length, 1);
  assert.equal(w.items[0].date, '2026-12-15');
  assert.match(w.title, /^spec watch/);
  assert.equal(sw.parseWatch('CHANGED: no\nITEMS:\n').changed, false);
  assert.equal(sw.cleanWhat("Someone's colleague Antoine? No: darosior opened a pull request."), 'Darosior opened a pull request.');
  assert.equal(sw.cleanWhat('A plain sentence.'), 'A plain sentence.');
});
