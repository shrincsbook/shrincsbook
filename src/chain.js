import { cfg } from './config.js';

// ---- Explorer API (mempool.space-compatible) ----
async function get(path, as = 'json') {
  const r = await fetch(cfg.api + path, { headers: { 'user-agent': 'shrincsbook/0.1' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw Object.assign(new Error(`explorer ${r.status} on ${path}`), { status: r.status });
  return as === 'text' ? (await r.text()).trim() : r.json();
}
export const tipHeight = async () => Number(await get('/blocks/tip/height', 'text'));
export const blockHash = (h) => get(`/block-height/${h}`, 'text');
export const blockInfo = (hash) => get(`/block/${hash}`);
export const getTx = (txid) => get(`/tx/${txid}`);
/** The explorer's latest blocks with fee and size stats (mempool.space /v1/blocks). */
export const recentBlocks = () => get('/v1/blocks');

/** Fetch a spread-out sample of a block's transactions: page 0 (holds the coinbase) plus evenly spaced pages. */
export async function sampleTxs(hash, txCount, maxPages = cfg.samplePages) {
  const pages = Math.max(1, Math.ceil(txCount / 25));
  const want = new Set([0]);
  for (let i = 1; i < Math.min(maxPages, pages); i++) want.add(Math.floor((i * pages) / Math.min(maxPages, pages)));
  const out = [];
  for (const p of [...want].sort((a, b) => a - b)) {
    out.push(...(await get(`/block/${hash}/txs/${p * 25}`)));
  }
  return out;
}

// ---- Reading the locks ----
const hexLen = (h) => (h ? h.length / 2 : 0);

/**
 * Guess how an input was unlocked from its witness. On SHRINCSnet a P2MR script-path spend carries
 * [signature..., leaf script, control block]. Sizes seen on the network:
 *   SHRINCS stateless  ~5,780 B signature, ~49 B leaf
 *   SHRINCS stateful   ~549 B and up (+16 B per use), ~49-51 B leaf
 *   P-521              132 B signature, 68 B leaf
 *   secp256k1 Schnorr  64-65 B signature, ~34 B leaf
 */
export function classifyInput(vin) {
  if (vin.is_coinbase) return { kind: 'coinbase', sig: 0, script: 0 };
  const t = vin.prevout?.scriptpubkey_type || '';
  const w = vin.witness || [];
  if (t === 'v0_p2wpkh') return { kind: 'p2wpkh', sig: hexLen(w[0]), script: 0 };
  const tr = t === 'v1_p2tr';
  if (tr && !(w.length >= 3 && /^c[23]/.test(w[w.length - 1]))) return { kind: 'p2tr', sig: hexLen(w[0]), script: w.length > 2 ? hexLen(w[w.length - 2]) : 0 }; // since Hashstone a Taproot leaf can hold a SHRINCS or P-521 key too (leaf version 0xc2)
  if (!tr && t !== 'v2_p2mr' && !t.includes('p2mr')) return { kind: 'other', sig: hexLen(w[0]), script: 0 };
  const sig = hexLen(w[0]);
  const script = w.length >= 3 ? hexLen(w[w.length - 2]) : 0;
  let kind = 'unknown';
  if (sig >= 4800) kind = 'stateless';
  else if (sig >= 300 && script > 0 && script <= 60) kind = 'stateful';
  else if (sig >= 128 && sig <= 140 && script >= 60 && script <= 80) kind = 'p521';
  else if ((sig === 64 || sig === 65) && script <= 40) kind = 'secp';
  return { kind, sig, script };
}

export const outType = (t) =>
  ({ v2_p2mr: 'p2mr', v1_p2tr: 'p2tr', v0_p2wpkh: 'p2wpkh', v0_p2wsh: 'p2wsh', op_return: 'op_return' }[t] || t || 'unknown');

const KIND_SCORE = { unknown: 3, secp: 2.5, p521: 2, stateful: 1.5, stateless: 0.4, p2wpkh: 1, p2tr: 1, coinbase: 1, other: 2 };

/** Turn sampled txs into candidate coins (outputs) with a score. */
export function coinsFrom(txs, height, blockTs) {
  const coins = [];
  for (const tx of txs) {
    const vin = tx.vin?.[0];
    if (!vin) continue;
    const lock = classifyInput(vin);
    const inValue = (tx.vin || []).reduce((s, v) => s + (v.prevout?.value || 0), 0);
    const inAddrs = new Set((tx.vin || []).map((v) => v.prevout?.scriptpubkey_address).filter(Boolean));
    tx.vout.forEach((o, vout) => {
      const type = outType(o.scriptpubkey_type);
      if (type === 'op_return' || !o.value) return;
      const selfSend = inAddrs.has(o.scriptpubkey_address);
      const feeRatio = inValue ? (tx.fee || 0) / inValue : 0;
      let score = Math.log10(o.value + 1) / 2 + (KIND_SCORE[lock.kind] ?? 1);
      if (feeRatio > 0.2) score += 3;
      if (type !== 'p2mr' && o.value >= 1e8) score += 2; // big coin with its key out in the open
      if (type === 'p2tr' || type === 'p2wpkh') score += 1;
      if (tx.vin.length > 3) score += 1;
      if (tx.vout.length > 5) score += 0.5;
      coins.push({
        height, block_ts: blockTs, txid: tx.txid, vout, value: o.value, address: o.scriptpubkey_address || '', out_type: type,
        kind: lock.kind, sig_bytes: lock.sig, script_bytes: lock.script, fee: tx.fee || 0, in_value: inValue, self_send: selfSend,
        n_in: tx.vin.length, n_out: tx.vout.length, score,
      });
    });
  }
  return coins;
}

/** Pick the top N coins, at most one per address and per transaction, and at most two of the same lock kind. */
export function pickTop(coins, n) {
  const sorted = [...coins].sort((a, b) => b.score - a.score);
  const addrs = new Set(), txs = new Set(), kinds = {};
  const picked = [];
  for (const c of sorted) {
    if (picked.length >= n) break;
    if (txs.has(c.txid) || (c.address && addrs.has(c.address)) || (kinds[c.kind] || 0) >= 2) continue;
    picked.push(c); txs.add(c.txid); if (c.address) addrs.add(c.address); kinds[c.kind] = (kinds[c.kind] || 0) + 1;
  }
  // second pass relaxes the per-kind limit only: never two threads about the same address or transaction
  for (const c of sorted) { if (picked.length >= n) break; if (!picked.includes(c) && !txs.has(c.txid) && !(c.address && addrs.has(c.address))) { picked.push(c); txs.add(c.txid); if (c.address) addrs.add(c.address); } }
  return picked;
}

// ---- Words for the post ----
const LOCK_WORDS = {
  coinbase: 'a fresh coinbase reward',
  stateless: (s) => `a ~${s.toLocaleString('en-US')}-byte SHRINCS stateless signature`,
  stateful: (s) => `a ${s}-byte SHRINCS stateful signature`,
  p521: (s) => `a ${s}-byte P-521 leaf signature`,
  secp: (s) => `a ${s}-byte secp256k1 leaf signature`,
  unknown: (s, sc) => `a ${s.toLocaleString('en-US')}-byte witness through a ${sc}-byte leaf script nobody has identified`,
  p2wpkh: (s) => `a ${s}-byte ECDSA signature from a pre-quantum address`,
  p2tr: () => 'a taproot key spend',
  other: () => 'an unusual input',
};
const sats = (n) => `${n.toLocaleString('en-US')} sats`;

export function describe(c) {
  const w = LOCK_WORDS[c.kind];
  const how = typeof w === 'function' ? w(c.sig_bytes, c.script_bytes) : w;
  const born = c.kind === 'coinbase'
    ? `coinbase reward for block ${c.height}`
    : `created by ${how}${c.fee ? `, fee ${sats(c.fee)}` : ''}${c.self_send ? ', sent back to the same address' : ''}`;
  const bits = [];
  if (c.out_type !== 'p2mr' && c.out_type !== 'unknown') bits.push(c.out_type === 'p2tr' ? 'It sits in a taproot output, so its public key is readable by anyone.' : 'It sits in a pre-quantum address with no Merkle tree around it.');
  if (c.in_value && c.fee / c.in_value > 0.2) bits.push(`Its sender paid ${Math.round((100 * c.fee) / c.in_value)}% of the input value as fee.`);
  if (c.kind === 'stateless') bits.push('Stateless SHRINCS is the safe fallback, and also the heaviest signature on the network.');
  if (c.kind === 'stateful') bits.push('Stateful SHRINCS keys are one-time keys, and each use makes the next signature 16 bytes longer.');
  if (c.kind === 'unknown') bits.push('Its witness matches none of the known SHRINCSnet leaf sizes.');
  if (c.kind === 'p521' || c.kind === 'secp') bits.push('The leaf that signed it is elliptic-curve, so that key is now public.');
  if (c.n_in > 3) bits.push(`It was assembled from ${c.n_in} inputs.`);
  if (c.n_out > 5) bits.push(`It is one of ${c.n_out} outputs of the same transaction.`);
  if (!bits.length) bits.push(`${sats(c.value)} on the post-quantum signet, born in block ${c.height}.`);
  return { born, lore: bits.slice(0, 2).join(' ') };
}
