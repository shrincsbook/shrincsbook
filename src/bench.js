// Live SHRINCS benchmarks: what post-quantum signatures actually cost on SHRINCSnet, measured block by block
// from the same sampled transactions the forum reads. Every number here comes from mined blocks.
import { db } from './db.js';
import * as chain from './chain.js';
import { cfg } from './config.js';
import * as store from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS bench_blocks (height INTEGER PRIMARY KEY, hash TEXT NOT NULL, ts INTEGER, tx_count INTEGER,
  weight INTEGER, size INTEGER, sampled INTEGER, stats TEXT NOT NULL)`);

/** How each spend type is labelled. */
export const KIND_LABEL = { stateless: 'SHRINCS stateless', stateful: 'SHRINCS stateful', p521: 'P-521', secp: 'secp256k1 (P2MR)', p2tr: 'Taproot (Schnorr)', p2wpkh: 'SegWit v0 (ECDSA)' };
const KEEP = 60; // sample values kept per kind per block
const vlen = (n) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5);
/** What one input costs in vbytes, whatever the transaction around it: 41 bytes of outpoint, sequence and empty
 *  scriptSig, plus its witness at a quarter weight. The fairest per-spend number across spend types. */
export function inputVb(vin) {
  const w = vin.witness || [];
  const wb = vlen(w.length) + w.reduce((a, h) => { const n = (h || '').length / 2; return a + vlen(n) + n; }, 0);
  return Math.round((41 + wb / 4) * 10) / 10;
}
const TAPROOT_KEYPATH_VB = 57.5; // 41 + (1 + 1 + 64) / 4: a Taproot key-path spend, the cheapest spend today
const MAX_BLOCKS = 2016;

/** Per-block numbers from a block's sampled transactions. */
export function blockStats(txs) {
  const kinds = {};
  let pqSig = 0, weight = 0, txN = 0;
  for (const t of txs || []) {
    weight += t.weight || 0;
    const ins = (t.vin || []).filter((v) => !v.is_coinbase);
    if (!ins.length) continue;
    txN++;
    const cls = ins.map((v) => chain.classifyInput(v));
    cls.forEach((c, i) => { c.vb = inputVb(ins[i]); });
    for (const c of cls) {
      if (!KIND_LABEL[c.kind]) continue;
      const e = (kinds[c.kind] ||= { inputs: 0, sig: [], vb1: [], rate: [], vin: [] });
      e.inputs++;
      if (c.sig && e.sig.length < KEEP) e.sig.push(c.sig);
      if (e.vin.length < KEEP) e.vin.push(c.vb);
      if (c.kind === 'stateless' || c.kind === 'stateful') pqSig += c.sig + c.script; // witness bytes: one weight unit each
    }
    const k = cls[0].kind;
    if (!KIND_LABEL[k] || !cls.every((c) => c.kind === k) || !t.weight) continue;
    const vb = t.weight / 4, e = kinds[k];
    if (cls.length === 1 && e.vb1.length < KEEP) e.vb1.push(Math.round(vb)); // one-input spends: the cleanest cost per spend
    if (t.fee != null && e.rate.length < KEEP) e.rate.push(Math.round((t.fee / vb) * 100) / 100);
  }
  return { kinds, pq_witness_bytes: pqSig, sampled_weight: weight, sampled_txs: txN };
}

export function recordBlock(height, hash, info, txs) {
  try {
    const s = blockStats(txs);
    db.prepare('INSERT OR REPLACE INTO bench_blocks (height, hash, ts, tx_count, weight, size, sampled, stats) VALUES (?,?,?,?,?,?,?,?)')
      .run(height, hash, info.timestamp || null, info.tx_count || 0, info.weight || 0, info.size || 0, (txs || []).length, JSON.stringify(s));
    db.prepare('DELETE FROM bench_blocks WHERE height < ?').run(height - MAX_BLOCKS);
  } catch (e) { console.error('bench:', e.message); }
}

/** The chain was started over: numbers from the old one would sit on top of the new blocks' heights. */
export const startOver = () => { db.prepare('DELETE FROM bench_blocks').run(); };

/** On a fresh start, measure the last few blocks so the page has numbers right away (gently: one block every few seconds). */
export async function backfill(n = cfg.benchBackfill) {
  try {
    if (store.getState('bench_ver') !== '2') { db.prepare('DELETE FROM bench_blocks').run(); store.setState('bench_ver', '2'); } // measured differently now: start over
    const have = db.prepare('SELECT COUNT(*) AS n FROM bench_blocks').get().n;
    if (have >= n) return;
    const tip = await chain.tipHeight();
    for (let h = tip; h > tip - n; h--) {
      if (db.prepare('SELECT 1 FROM bench_blocks WHERE height = ?').get(h)) continue;
      const hash = await chain.blockHash(h), info = await chain.blockInfo(hash);
      recordBlock(h, hash, info, await chain.sampleTxs(hash, info.tx_count));
      await new Promise((r) => setTimeout(r, 2500));
    }
    console.log(`bench: measured the last ${n} blocks`);
  } catch (e) { console.error('bench backfill:', e.message); }
}

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 100) / 100; };
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

/** The theory side: the stress lab's own measured sizes for one spend of each kind. */
function theory() {
  try {
    const r = db.prepare("SELECT result FROM stress_runs WHERE kind = 'bigsig' AND status = 'done' ORDER BY id DESC LIMIT 1").get();
    return r ? JSON.parse(r.result).sizes || null : null;
  } catch { return null; }
}

function summarize(rows) {
  const agg = {};
  let pq = 0, wt = 0, fill = [];
  for (const r of rows) {
    const s = JSON.parse(r.stats);
    pq += s.pq_witness_bytes || 0; wt += s.sampled_weight || 0;
    if (r.weight) fill.push(Math.round((10000 * r.weight) / 4_000_000) / 100);
    for (const [k, e] of Object.entries(s.kinds || {})) {
      const a = (agg[k] ||= { inputs: 0, sig: [], vb1: [], rate: [], vin: [], blocks: 0 });
      a.inputs += e.inputs; a.blocks++; a.sig.push(...e.sig); a.vb1.push(...e.vb1); a.rate.push(...e.rate); a.vin.push(...(e.vin || []));
    }
  }
  const kinds = Object.keys(KIND_LABEL).filter((k) => agg[k]).map((k) => {
    const a = agg[k], vb = median(a.vb1), iv = median(a.vin);
    return { kind: k, label: KIND_LABEL[k], inputs_seen: a.inputs, in_blocks: a.blocks,
      sig_bytes: { min: a.sig.length ? Math.min(...a.sig) : null, median: median(a.sig), p90: pct(a.sig, 0.9), max: a.sig.length ? Math.max(...a.sig) : null },
      input_vb: iv, inputs_per_block: iv ? Math.floor(1_000_000 / iv) : null, vs_taproot_keypath: iv ? Math.round((10 * iv) / TAPROOT_KEYPATH_VB) / 10 : null,
      one_input_tx_vb: vb, fee_rate_median: median(a.rate), one_input_spends_per_block: vb ? Math.floor(1_000_000 / vb) : null };
  });
  return { blocks: rows.length, from: rows.length ? rows[rows.length - 1].height : null, to: rows.length ? rows[0].height : null,
    block_fill_median_pct: median(fill), pq_share_of_sampled_weight_pct: wt ? Math.round((1000 * pq) / wt) / 10 : null, kinds };
}

export function benchSummary() {
  const rows = db.prepare('SELECT height, hash, ts, tx_count, weight, size, sampled, stats FROM bench_blocks ORDER BY height DESC LIMIT ?').all(MAX_BLOCKS);
  const day = rows.filter((r) => r.ts && r.ts * 1000 > Date.now() - 86_400_000);
  const series = rows.slice(0, 144).reverse().map((r) => { const s = JSON.parse(r.stats), k = s.kinds || {};
    return { height: r.height, ts: r.ts, txs: r.tx_count, fill_pct: r.weight ? Math.round((10000 * r.weight) / 4_000_000) / 100 : null,
      stateless: k.stateless?.inputs || 0, stateful: k.stateful?.inputs || 0, p521: k.p521?.inputs || 0, schnorr: (k.p2tr?.inputs || 0) + (k.secp?.inputs || 0),
      pq_pct: s.sampled_weight ? Math.round((1000 * (s.pq_witness_bytes || 0)) / s.sampled_weight) / 10 : 0 }; });
  return {
    network: 'SHRINCSnet, a public Bitcoin signet for post-quantum proposals (test coins, no value)', explorer: cfg.explorer,
    method: `Each new block, up to ${cfg.samplePages * 25} of its transactions are read and every input is classed by its witness: SHRINCS stateless (~5.8 kB signature), SHRINCS stateful (~550 B and up, +16 B per use of a key), P-521, secp256k1 in P2MR, Taproot and SegWit v0. "vB per input" is what one input of that kind adds to a transaction (41 bytes plus its witness at a quarter weight), the fairest per-spend cost whatever else the transaction carries; "per block" divides a 1,000,000 vB block by it; "vs Taproot" compares it with a Taproot key-path input (${TAPROOT_KEYPATH_VB} vB). Whole-transaction sizes (one_input_tx_vb) are in the JSON too. Numbers come from sampled transactions, not every transaction.`,
    taproot_keypath_input_vb: TAPROOT_KEYPATH_VB,
    last_24h: summarize(day), all: summarize(rows), theory: theory(), series,
    updated_at: rows[0]?.ts ? rows[0].ts * 1000 : null,
  };
}
export const benchBlocks = (limit = 144) => db.prepare('SELECT height, hash, ts, tx_count, weight, size, sampled, stats FROM bench_blocks ORDER BY height DESC LIMIT ?')
  .all(Math.min(MAX_BLOCKS, Math.max(1, limit))).map((r) => ({ ...r, stats: JSON.parse(r.stats) }));
