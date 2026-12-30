// The block painter: a coin's logo, 21 by 21 colours, painted into one SHRINCSnet block.
//
// The explorer draws a block as tiles, one per transaction in block order from the bottom left;
// a tile's size comes from the transaction's size and its colour from the fee rate. Each pixel is a
// 1,587 vB transaction whose fee rate is its colour. A row is a chain of 21 of them, every one
// spending the one before, so the row can't be reordered; a small booster transaction ends the row
// and lifts the whole row's fee rate above the next row's, so the rows land bottom to top.
//
// Every transaction is a P2MR spend signed with SHRINCS, a hash-based post-quantum signature, through
// leaf version 0xc2. Each coin has its own SHRINCS key (balanced, 512 one-time leaves): the split
// signs with leaf 0 (and 484+ for extra inputs), tile (r, c) with 1 + 21r + c. Each row's booster
// spends through its own one-leaf key, so its signature and size (254 vB) stay the smallest SHRINCS allows.
// No leaf ever signs twice: everything is signed once, stored, and only ever re-sent as it is.
import crypto from 'node:crypto';
import { Shrincs, SHAPE_BALANCED, SHAPE_UNBALANCED, p2mrForKey, p2mrAddress, p2mrSighash, serializeTx, opReturn, shrincsVerify, SIGHASH_ALL, CTX_TAPSCRIPT } from './pqsig.js';

export const ROWS = 21, COLS = 21, PIXELS = ROWS * COLS;
/** One digit per fee level of the explorer: 0-9 then a-z, 36 levels. */
export const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
/** The explorer's fee levels (sat/vB); a pixel pays the middle of its level, so its tile gets that level's colour. */
export const LEVELS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200, 250, 300, 350, 400, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600];
export const RATES = DIGITS.split('').map((_, i) => (i === 0 ? 0.6 : (LEVELS[i] + LEVELS[i + 1]) / 2));
/** The explorer's colour for each fee level (mempool's default palette). */
export const COLORS = ['007d3d', '557d00', '5d7d01', '637d02', '6d7d04', '757d05', '7d7d06', '867d08', '8c7d09', '957d0b', '9b7d0c', 'a67d0e', 'aa7d0f', 'b27d10', 'bb7d11', 'bf7d12', 'bf7815',
  'bf7319', 'be6c1e', 'be6820', 'bd6125', 'bd5c28', 'bc552d', 'bc4f30', 'bc4a34', 'bb4339', 'bb3d3c', 'bb373f', 'ba3243', 'b92b48', 'b9254b', 'b8214d', 'b71d4f', 'b61951', 'b41453', 'b30e55'];
export const TILE_VSIZE = 1587, BOOST_VSIZE = 254;
export const TXS = PIXELS + ROWS; // 462 painted transactions: 441 pixels, 21 boosters
/** A stateful signature of a balanced depth-9 key: indicator, R, 2-byte leaf index, WOTS+C counter and chains, 9 auth nodes. */
export const SIG_LEN = 1 + 16 + 2 + 2 + 32 * 16 + 16 * 9; // 677 bytes, plus the hash type
const SEQ = 0xfffffffd;
const LEAF_SPLIT = 0, LEAF_EXTRA = 484, MAX_FUEL_INPUTS = 1 + (512 - LEAF_EXTRA);
const leafTile = (k, c) => 1 + k * COLS + c;
const BOOST_OUT = 600; // what each booster returns to the coin's address
const MIN_CHANGE = 2000;

export const validArt = (a) => typeof a === 'string' && a.length === PIXELS && /^[0-9a-z]+$/.test(a);
/** art row 0 is the top of the logo; block row 0 (painted first) is the bottom. */
const digit = (art, k, c) => DIGITS.indexOf(art[(ROWS - 1 - k) * COLS + c]);

// ---- keys ----
const keyCache = new Map();
function seedFor(secret, label) { return crypto.createHmac('sha512', secret).update(label).digest().subarray(0, 48); }
/** The coin's SHRINCS key for a paint attempt, and its fuel address. Derived, never stored. */
export function coinKey(secret, mint, attempt = 0) {
  const id = `${mint}/${attempt}`;
  if (keyCache.has(id)) return keyCache.get(id);
  const key = new Shrincs(seedFor(secret, `shrincsbook/paint/v1/${id}`), [SHAPE_BALANCED, 9]);
  const p2mr = p2mrForKey(key.pubkey);
  const v = { key, p2mr, address: p2mrAddress(p2mr.root) };
  keyCache.set(id, v);
  if (keyCache.size > 6) keyCache.delete(keyCache.keys().next().value);
  return v;
}
function boostKey(secret, mint, attempt, row) {
  const key = new Shrincs(seedFor(secret, `shrincsbook/paint/v1/${mint}/${attempt}/boost/${row}`), [SHAPE_UNBALANCED, 1]);
  return { key, p2mr: p2mrForKey(key.pubkey) };
}

// ---- sizes and fees ----
const tag = (symbol) => Buffer.from(`SHRINCSBOOK:${String(symbol).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 13) || 'COIN'}`);
/** The OP_RETURN of a pixel: the tag, then the coin's mint and its picture, padded so the pixel is exactly TILE_VSIZE. */
function tileData(symbol, mint, art, k, c, len) {
  const text = Buffer.from(`${tag(symbol)}\n${mint}\nrow ${k} col ${c}\n${art}\n`);
  const out = Buffer.alloc(len, 0x20);
  text.copy(out, 0, 0, Math.min(text.length, len));
  return out;
}
const dummyWitness = (p2mr, sigLen) => [[Buffer.alloc(sigLen), p2mr.script, p2mr.control]];
let padLen = null;
/** The OP_RETURN length that makes a pixel exactly TILE_VSIZE (all pixels have the same shape). */
function pixelPad(p2mr, sigLen) {
  if (padLen) return padLen;
  const shape = (len) => serializeTx({ version: 2, locktime: 0, ins: [{ txid: '00'.repeat(32), vout: 0, sequence: SEQ }],
    outs: [{ value: 0, script: opReturn(Buffer.alloc(len)) }, { value: 1e6, script: p2mr.spk }] }, dummyWitness(p2mr, sigLen)).vsize;
  let len = TILE_VSIZE - 300;
  while (shape(len) < TILE_VSIZE) len++;
  while (shape(len) > TILE_VSIZE) len--;
  if (shape(len) !== TILE_VSIZE) throw new Error('could not size a pixel');
  return (padLen = len);
}

/**
 * The chunks a block template makes of one chain (Bitcoin Core's cluster linearization): in chain order,
 * a later transaction paying a higher rate merges with the chunk before it. Rates come out decreasing.
 */
export function chunks(txs) {
  const st = [];
  for (const t of txs) {
    st.push({ fee: t.fee, size: t.size, n: 1 });
    while (st.length > 1 && st.at(-1).fee * st.at(-2).size > st.at(-2).fee * st.at(-1).size) {
      const b = st.pop(), a = st.pop();
      st.push({ fee: a.fee + b.fee, size: a.size + b.size, n: a.n + b.n });
    }
  }
  return st.map((c) => ({ ...c, rate: c.fee / c.size }));
}

export const FLOOR_RATE = 8; // every painted chunk stays above ordinary SHRINCSnet traffic
const STEP = 0.05;

/**
 * Fees and amounts for a picture. Blocks are filled by chunk fee rate, so for the rows to land bottom to
 * top every chunk of row k has to out-rate every chunk of the rows above it. Each row's booster merges the
 * row's tail into one last chunk at rate R_k, where R_k is just above the highest chunk of any later row.
 */
export function feePlan(art, { boostVsize = BOOST_VSIZE, tileVsize = TILE_VSIZE } = {}) {
  if (!validArt(art)) throw new Error('art must be 441 fee levels 0..z');
  const rows = [];
  for (let k = 0; k < ROWS; k++) {
    const fees = [];
    for (let c = 0; c < COLS; c++) fees.push(Math.round(RATES[digit(art, k, c)] * tileVsize));
    const ch = chunks(fees.map((fee) => ({ fee, size: tileVsize })));
    rows.push({ fees, sum: fees.reduce((a, f) => a + f, 0), chunks: ch, top: ch[0].rate });
  }
  let above = FLOOR_RATE - STEP; // the highest chunk of the rows painted after this one
  for (let k = ROWS - 1; k >= 0; k--) {
    const r = rows[k];
    r.rate = Math.round((above + STEP) * 100) / 100;
    // the booster joins every trailing chunk that is below R_k, and lifts them together to R_k
    let i = r.chunks.length;
    while (i > 0 && r.chunks[i - 1].rate < r.rate) i--;
    const tail = r.chunks.slice(i), tFee = tail.reduce((a, c) => a + c.fee, 0), tSize = tail.reduce((a, c) => a + c.size, 0);
    r.boostFee = Math.max(Math.ceil(r.rate * (tSize + boostVsize)) - tFee, boostVsize * 2);
    r.value = r.sum + r.boostFee + BOOST_OUT;
    above = Math.max(r.rate, r.top);
    delete r.chunks;
  }
  const total = rows.reduce((a, r) => a + r.value, 0);
  return { rows, base: rows[0].rate, total };
}

/** What a coin's fuel address needs before it can be painted, split fee and margin included. */
export function fuelNeed(art) { return feePlan(art).total + 40_000; }

/**
 * Build and sign every transaction of a paint: the split (spending the fuel UTXOs, confirmed first),
 * then for each row 21 pixels and a booster. Returns { split, rows: [[...22 txs]], need, plan }.
 * utxos: [{ txid, vout, value }] at the coin's address.
 */
export function buildPaint({ secret, mint, attempt = 0, symbol, art, utxos, splitRate = 2 }) {
  const { key, p2mr, address } = coinKey(secret, mint, attempt);
  const plan = feePlan(art);
  if (!utxos?.length) throw new Error('no fuel');
  const ins = [...utxos].sort((a, b) => b.value - a.value).slice(0, MAX_FUEL_INPUTS);
  const have = ins.reduce((a, u) => a + u.value, 0);
  const boosts = Array.from({ length: ROWS }, (_, k) => boostKey(secret, mint, attempt, k));
  const sizeOnly = SIG_LEN + 1; // with the hash type
  const pad = pixelPad(p2mr, sizeOnly);

  const sign = (tx, prevouts, i, k, leaf, sk = key, pp = p2mr) => {
    const m = p2mrSighash(tx, prevouts, i, pp.leafHash);
    const sig = sk.sign(m, CTX_TAPSCRIPT, leaf);
    if (!shrincsVerify(m, sig, CTX_TAPSCRIPT, sk.pubkey)) throw new Error('a SHRINCS signature did not verify');
    return [Buffer.concat([sig, Buffer.from([SIGHASH_ALL])]), pp.script, pp.control];
  };

  // the split: fuel -> one output per row (+ change), all to the coin's own address
  const outs = plan.rows.map((r) => ({ value: r.value, script: p2mr.spk }));
  const splitTx = { version: 2, locktime: 0, ins: ins.map((u) => ({ txid: u.txid, vout: u.vout, sequence: SEQ })), outs: [...outs] };
  const witnessFor = (n) => Array.from({ length: n }, () => [Buffer.alloc(sizeOnly), p2mr.script, p2mr.control]);
  const vs = serializeTx({ ...splitTx, outs: [...outs, { value: 0, script: p2mr.spk }] }, witnessFor(ins.length)).vsize;
  const splitFee = Math.ceil(vs * splitRate);
  const change = have - plan.total - splitFee;
  if (change < 0) { const e = new Error('not enough fuel'); e.need = plan.total + splitFee - have; throw e; }
  if (change >= MIN_CHANGE) splitTx.outs.push({ value: change, script: p2mr.spk });
  const prev = ins.map((u) => ({ value: u.value, spk: p2mr.spk }));
  const splitWit = ins.map((_, i) => sign(splitTx, prev, i, null, i === 0 ? LEAF_SPLIT : LEAF_EXTRA + i - 1));
  const split = serializeTx(splitTx, splitWit);

  const rows = [];
  for (let k = 0; k < ROWS; k++) {
    const r = plan.rows[k], row = [], bk = boosts[k];
    let at = { txid: split.txid, vout: k, value: r.value, spk: p2mr.spk };
    for (let c = 0; c < COLS; c++) {
      const value = at.value - r.fees[c];
      const last = c === COLS - 1;
      const tx = { version: 2, locktime: 0, ins: [{ txid: at.txid, vout: at.vout, sequence: SEQ }],
        outs: [{ value: 0, script: opReturn(tileData(symbol, mint, art, k, c, pad)) }, { value, script: last ? bk.p2mr.spk : p2mr.spk }] };
      const s = serializeTx(tx, [sign(tx, [{ value: at.value, spk: at.spk }], 0, k, leafTile(k, c))]);
      if (s.vsize !== TILE_VSIZE) throw new Error(`pixel came out ${s.vsize} vB`);
      row.push({ role: 'pixel', k, c, txid: s.txid, hex: s.hex, vsize: s.vsize, fee: r.fees[c] });
      at = { txid: s.txid, vout: 1, value, spk: tx.outs[1].script };
    }
    const btx = { version: 2, locktime: 0, ins: [{ txid: at.txid, vout: at.vout, sequence: SEQ }], outs: [{ value: at.value - r.boostFee, script: p2mr.spk }] };
    const b = serializeTx(btx, [sign(btx, [{ value: at.value, spk: at.spk }], 0, k, 0, bk.key, bk.p2mr)]);
    if (b.vsize !== BOOST_VSIZE) throw new Error(`booster came out ${b.vsize} vB`);
    row.push({ role: 'boost', k, c: COLS, txid: b.txid, hex: b.hex, vsize: b.vsize, fee: r.boostFee });
    rows.push(row);
  }
  return { address, split: { txid: split.txid, hex: split.hex, vsize: split.vsize, fee: splitFee }, rows, plan, sats: plan.total + splitFee };
}

