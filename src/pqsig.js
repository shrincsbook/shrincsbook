// SHRINCS post-quantum signatures and Pay-to-Merkle-Root (P2MR) spends for SHRINCSnet.
//
// The SHRINCS functions follow the reference code of the SHRINCS BIP draft (BIP 363)
// (github.com/SHRINCS/shrincs-bip, commit 3f17646, CC0-1.0 OR MIT), which is what
// SHRINCSnet's consensus code verifies. A leaf index has at most 32 bits (it was 64 until 23 December 2026). Trees are computed once and cached instead of
// recomputed per signature; the outputs are the same bytes. Only SHA-256 is used.
//
// Spends follow Hashstone, which SHRINCSnet has run since 23 December 2026 (shrincsnet/bitcoin-dev, branch
// hashstone-signet; bip-tapscript-c2.md of bitcoin-hashstone/bips): witness v2 output OP_2 <merkle root>, leaf version
// 0xc2, the plain 48-byte SHRINCS key (a key's type is its length), the BIP 342 signature message with key_version
// 0x03, SHRINCS context "bitcoin/tapscript", and a hash type byte that is left off for SIGHASH_DEFAULT.
//
// Stateful SHRINCS keys are one-time per leaf: never sign twice with one state counter.
import crypto from 'node:crypto';

// ---- parameters (SHRINCS draft, BIP 363) ----
const N = 16;
const W_BITS = 4;
const TW_COUNT1 = 32, TW_COUNT2 = 3, TW_COUNT = 35, TW_CHECKSUM_MAX = 480;
const C_COUNT = 32, C_SUM = 240;
const LAYERS = 5, XMSS_H = 9, FORS_H = 13, FORS_K = 10;
export const FXMSS_HEIGHT = 255;
const FXMSS_INDEX_BITS = 32, BXMSS_MAX_DEPTH = 32;
const XMSS_SIG = TW_COUNT * N + N * XMSS_H; // 704
const FORS_SIG = N * FORS_K * (FORS_H + 1); // 2240
const FORS_DIGEST = 17, TREE_IDX_BYTES = 5, LEAF_IDX_BYTES = 2, TREE_IDX_BITS = 36;
export const SPHX_SIG = N + FORS_SIG + LAYERS * XMSS_SIG; // 5776
export const SL_SIG = 1 + SPHX_SIG; // 5777
const SF_MIN = 1 + 16 + 1 + 2 + C_COUNT * N + 16; // 548
const SF_MAX = 1 + 16 + 4 + 2 + C_COUNT * N + 16 * FXMSS_HEIGHT;
export const SHAPE_UNBALANCED = 0, SHAPE_BALANCED = 1;

// ADRS types
const SL_WOTS_TW_HASH = 0, SL_WOTS_TW_PK = 1, SL_XMSS_TREE = 2, SL_FORS_TREE = 3, SL_FORS_ROOTS = 4, SL_WOTS_TW_PRF = 5, SL_FORS_PRF = 6;
const SF_WOTS_C_HASH = 16, SF_WOTS_C_PK = 17, SF_FXMSS_TREE = 18, SF_WOTS_C_PRF = 21, SF_WOTS_C_GRIND = 22;

const ZERO48 = Buffer.alloc(48);
export const sha256 = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };

function adrs(height, index, type, w1 = 0, w2 = 0, w3 = 0) {
  const b = Buffer.alloc(22);
  b[0] = height; b.writeBigUInt64BE(BigInt(index), 1); b[9] = type;
  b.writeUInt32BE(w1 >>> 0, 10); b.writeUInt32BE(w2 >>> 0, 14); b.writeUInt32BE(w3 >>> 0, 18);
  return b;
}

/** Tweaked hashing under one public seed: SHA-256 of pk_seed || 0^48 || ADRS || M, first 16 bytes. */
class Hasher {
  constructor(pkSeed) { this.pkSeed = pkSeed; this.base = crypto.createHash('sha256').update(pkSeed).update(ZERO48); }
  th(a, m) { return this.base.copy().update(a).update(m).digest().subarray(0, N); }
  grind(a, digest, counter) {
    const c = Buffer.alloc(10); c.writeUInt16BE(counter, 8);
    return this.base.copy().update(a.subarray(0, 10)).update(digest).update(c).digest().subarray(0, N);
  }
}

/** Groups of b bits of x, big-endian, as SHRINCS' base_2b. */
export function base2b(x, b, outLen) {
  const out = new Array(outLen); let j = 0, bits = 0, total = 0n;
  for (let o = 0; o < outLen; o++) {
    while (bits < b) { total = (total << 8n) + BigInt(j < x.length ? x[j] : 0); j++; bits += 8; }
    bits -= b; out[o] = Number(total >> BigInt(bits)); total &= (1n << BigInt(bits)) - 1n;
  }
  return out;
}
const fromBytes = (b) => b.reduce((a, v) => (a << 8n) + BigInt(v), 0n);
const hmac = (key, ...msg) => { const h = crypto.createHmac('sha256', key); for (const m of msg) h.update(m); return h.digest(); };

// ---- WOTS-TW (stateless path) ----
function twIndexes(msg) {
  const m = base2b(msg, W_BITS, TW_COUNT1);
  const cs = TW_CHECKSUM_MAX - m.reduce((a, v) => a + v, 0);
  const c = new Array(TW_COUNT2);
  for (let i = 0; i < TW_COUNT2; i++) c[TW_COUNT2 - 1 - i] = (cs >> (W_BITS * i)) & 15;
  return m.concat(c);
}
function twChain(h, node, start, stop, layer, tree, kp, chain) {
  for (let j = start; j < stop; j++) node = h.th(adrs(layer, tree, SL_WOTS_TW_HASH, kp, chain, j), node);
  return node;
}
function twSk(h, skSeed, layer, tree, kp, i) { return h.th(adrs(layer, tree, SL_WOTS_TW_PRF, kp, i), skSeed); }
function twPubkey(h, skSeed, layer, tree, kp) {
  const pk = [];
  for (let i = 0; i < TW_COUNT; i++) pk.push(twChain(h, twSk(h, skSeed, layer, tree, kp, i), 0, 15, layer, tree, kp, i));
  return h.th(adrs(layer, tree, SL_WOTS_TW_PK, kp), Buffer.concat(pk));
}
function twSign(h, skSeed, msg, layer, tree, kp) {
  const idx = twIndexes(msg), sig = [];
  for (let i = 0; i < TW_COUNT; i++) sig.push(twChain(h, twSk(h, skSeed, layer, tree, kp, i), 0, idx[i], layer, tree, kp, i));
  return Buffer.concat(sig);
}
function twPkFromSig(h, sig, msg, layer, tree, kp) {
  const idx = twIndexes(msg), pk = [];
  for (let i = 0; i < TW_COUNT; i++) pk.push(twChain(h, sig.subarray(i * N, (i + 1) * N), idx[i], 15, layer, tree, kp, i));
  return h.th(adrs(layer, tree, SL_WOTS_TW_PK, kp), Buffer.concat(pk));
}

/** A whole XMSS tree of the hypertree: levels[0] = 512 leaves ... levels[9] = [root]. */
function xmssTree(h, skSeed, layer, tree) {
  const levels = [[]];
  for (let i = 0; i < 1 << XMSS_H; i++) levels[0].push(twPubkey(h, skSeed, layer, tree, i));
  for (let ht = 1; ht <= XMSS_H; ht++) {
    const prev = levels[ht - 1], cur = [];
    for (let i = 0; i < prev.length / 2; i++) cur.push(h.th(adrs(layer, tree, SL_XMSS_TREE, 0, ht, i), Buffer.concat([prev[2 * i], prev[2 * i + 1]])));
    levels.push(cur);
  }
  return levels;
}
function xmssPkFromSig(h, kp, sig, msg, layer, tree) {
  let node = twPkFromSig(h, sig.subarray(0, TW_COUNT * N), msg, layer, tree, kp);
  const auth = sig.subarray(TW_COUNT * N, XMSS_SIG);
  for (let k = 0; k < XMSS_H; k++) {
    const a = adrs(layer, tree, SL_XMSS_TREE, 0, k + 1, kp >> (k + 1)), sib = auth.subarray(k * N, (k + 1) * N);
    node = (kp >> k) & 1 ? h.th(a, Buffer.concat([sib, node])) : h.th(a, Buffer.concat([node, sib]));
  }
  return node;
}

// ---- FORS ----
function forsSign(h, skSeed, digest, layer, tree, kp) {
  const set = base2b(digest, FORS_H, FORS_K), out = [];
  for (let i = 0; i < FORS_K; i++) {
    // the whole tree i: leaves at global indexes i*2^13 + j
    const off = i << FORS_H; let level = [];
    for (let j = 0; j < 1 << FORS_H; j++) {
      const sk = h.th(adrs(layer, tree, SL_FORS_PRF, kp, 0, off + j), skSeed);
      level.push(h.th(adrs(layer, tree, SL_FORS_TREE, kp, 0, off + j), sk));
    }
    const leaf = off + set[i];
    const parts = [h.th(adrs(layer, tree, SL_FORS_PRF, kp, 0, leaf), skSeed)];
    let gi = off; // global index of level[0] at this height
    for (let ht = 0; ht < FORS_H; ht++) {
      const pos = (leaf >> ht) ^ 1; parts.push(level[pos - gi]);
      const next = []; const base = gi >> 1;
      for (let x = 0; x < level.length / 2; x++) next.push(h.th(adrs(layer, tree, SL_FORS_TREE, kp, ht + 1, base + x), Buffer.concat([level[2 * x], level[2 * x + 1]])));
      level = next; gi = base;
    }
    out.push(Buffer.concat(parts));
  }
  return Buffer.concat(out);
}
function forsPkFromSig(h, sig, digest, layer, tree, kp) {
  const set = base2b(digest, FORS_H, FORS_K), roots = [];
  for (let i = 0; i < FORS_K; i++) {
    const o = i * N * (FORS_H + 1), ti = (i << FORS_H) + set[i];
    let node = h.th(adrs(layer, tree, SL_FORS_TREE, kp, 0, ti), sig.subarray(o, o + N));
    for (let j = 0; j < FORS_H; j++) {
      const a = adrs(layer, tree, SL_FORS_TREE, kp, j + 1, ti >> (j + 1)), sib = sig.subarray(o + N * (j + 1), o + N * (j + 2));
      node = (ti >> j) & 1 ? h.th(a, Buffer.concat([sib, node])) : h.th(a, Buffer.concat([node, sib]));
    }
    roots.push(node);
  }
  return h.th(adrs(layer, tree, SL_FORS_ROOTS, kp), Buffer.concat(roots));
}

function hMsgSl(R, pkSeed, slRoot, M) { return sha256(R, pkSeed, sha256(R, pkSeed, slRoot, M), Buffer.alloc(4)); }
function digestSl(R, pkSeed, slRoot, M) {
  const d = hMsgSl(R, pkSeed, slRoot, M);
  const tree = fromBytes(d.subarray(FORS_DIGEST, FORS_DIGEST + TREE_IDX_BYTES)) % (1n << BigInt(TREE_IDX_BITS));
  const leaf = Number(fromBytes(d.subarray(FORS_DIGEST + TREE_IDX_BYTES, FORS_DIGEST + TREE_IDX_BYTES + LEAF_IDX_BYTES)) % BigInt(1 << XMSS_H));
  return { fors: d.subarray(0, FORS_DIGEST), tree: Number(tree), leaf };
}
const ctxMsg = (ctx, m) => Buffer.concat([Buffer.from([0, ctx.length]), ctx, m]);

// ---- WOTS+C and FXMSS (stateful path) ----
function cChain(h, node, start, stop, height, index, chain) {
  for (let j = start; j < stop; j++) node = h.th(adrs(height, index, SF_WOTS_C_HASH, 0, chain, j), node);
  return node;
}
function cSk(h, skSeed, height, index, shape, depth, i) { return h.th(adrs(height, index, SF_WOTS_C_PRF, (shape << 24) + (depth << 16), i), skSeed); }
function cPubkey(h, skSeed, height, index, shape, depth) {
  const pk = [];
  for (let i = 0; i < C_COUNT; i++) pk.push(cChain(h, cSk(h, skSeed, height, index, shape, depth, i), 0, 15, height, index, i));
  return h.th(adrs(height, index, SF_WOTS_C_PK), Buffer.concat(pk));
}
function cMap(h, digest, height, index, counter) {
  const idx = base2b(h.grind(adrs(height, index, SF_WOTS_C_GRIND), digest, counter), W_BITS, C_COUNT);
  return idx.reduce((a, v) => a + v, 0) === C_SUM ? idx : null;
}
function cSign(h, skSeed, digest, height, index, shape, depth) {
  for (let ctr = 0; ctr < 1 << 16; ctr++) {
    const idx = cMap(h, digest, height, index, ctr);
    if (!idx) continue;
    const sig = [Buffer.from([ctr >> 8, ctr & 255])];
    for (let i = 0; i < C_COUNT; i++) sig.push(cChain(h, cSk(h, skSeed, height, index, shape, depth, i), 0, idx[i], height, index, i));
    return Buffer.concat(sig);
  }
  throw new Error('WOTS+C grind exhausted');
}
function cPkFromSig(h, sig, digest, height, index) {
  const ctr = sig.readUInt16BE(0), idx = cMap(h, digest, height, index, ctr);
  if (!idx) return null;
  const pk = [];
  for (let i = 0; i < C_COUNT; i++) pk.push(cChain(h, sig.subarray(2 + i * N, 2 + (i + 1) * N), idx[i], 15, height, index, i));
  return h.th(adrs(height, index, SF_WOTS_C_PK), Buffer.concat(pk));
}

/** FXMSS tree nodes, keyed `${height}:${index}`, for both shapes. */
function fxmssNodes(h, skSeed, shape, depth) {
  const nodes = new Map();
  const node = (index, height) => {
    const key = `${height}:${index}`; if (nodes.has(key)) return nodes.get(key);
    const nd = FXMSS_HEIGHT - height; let v;
    if (nd === depth || (shape === SHAPE_UNBALANCED && index === 1)) v = cPubkey(h, skSeed, height, index, shape, depth);
    else v = h.th(adrs(height, index, SF_FXMSS_TREE), Buffer.concat([node(index * 2, height - 1), node(index * 2 + 1, height - 1)]));
    nodes.set(key, v); return v;
  };
  // iterative bottom-up for balanced trees keeps the recursion shallow
  if (shape === SHAPE_BALANCED) {
    const lh = FXMSS_HEIGHT - depth;
    for (let i = 0; i < 2 ** depth; i++) nodes.set(`${lh}:${i}`, cPubkey(h, skSeed, lh, i, shape, depth));
    for (let ht = lh + 1; ht <= FXMSS_HEIGHT; ht++) for (let i = 0; i < 2 ** (FXMSS_HEIGHT - ht); i++) node(i, ht);
  }
  node(0, FXMSS_HEIGHT);
  return nodes;
}
export function leafSelect(shape, depth, ctr) {
  if (ctr == null) return null;
  if (shape === SHAPE_UNBALANCED) {
    if (ctr === depth) return [0, FXMSS_HEIGHT - depth];
    if (ctr < depth) return [1, FXMSS_HEIGHT - 1 - ctr];
    return null;
  }
  return depth >= FXMSS_INDEX_BITS || ctr < 2 ** depth ? [ctr, FXMSS_HEIGHT - depth] : null;
}
const leafBytes = (lh, li) => { const b = Buffer.alloc(9); b[0] = lh; b.writeBigUInt64BE(BigInt(li), 1); return b; };
function hMsgSf(R, pkSeed, sfRoot, lh, li, M) { const l = leafBytes(lh, li); return sha256(R, pkSeed, sha256(R, pkSeed, sfRoot, l, M), l); }

/**
 * A SHRINCS key with its cached trees. seed is 48 bytes; structure is [shape, depth].
 * Signing statefully needs a counter that is never reused; the caller keeps that state.
 */
export class Shrincs {
  constructor(seed, structure = [SHAPE_BALANCED, 9]) {
    if (seed.length !== 48) throw new Error('SHRINCS seed must be 48 bytes');
    const [shape, depth] = structure;
    if ((shape !== SHAPE_UNBALANCED && shape !== SHAPE_BALANCED) || depth === 0 || (shape === SHAPE_BALANCED && depth > BXMSS_MAX_DEPTH)) throw new Error('invalid FXMSS structure');
    if (shape === SHAPE_BALANCED && depth > 12) throw new Error('balanced depth above 12 is not supported here (memory)');
    this.skSeed = seed.subarray(0, 16); this.skPrf = seed.subarray(16, 32); this.pkSeed = seed.subarray(32, 48);
    this.shape = shape; this.depth = depth;
    this.h = new Hasher(this.pkSeed);
    this.top = xmssTree(this.h, this.skSeed, LAYERS - 1, 0);
    this.slRoot = this.top[XMSS_H][0];
    this.fx = fxmssNodes(this.h, this.skSeed, shape, depth);
    this.sfRoot = this.fx.get(`${FXMSS_HEIGHT}:0`);
    this.pubkey = Buffer.concat([this.pkSeed, this.slRoot, this.sfRoot]);
    this.capacity = shape === SHAPE_BALANCED ? 2 ** depth : depth + 1;
  }
  get seckey() { return Buffer.concat([this.skSeed, this.skPrf, this.pkSeed, this.slRoot, Buffer.from([this.shape, this.depth]), this.sfRoot]); }

  /** Stateful signature with leaf counter ctr (one use only!), or stateless when ctr is null. */
  sign(message, ctx = Buffer.alloc(0), ctr = null, optRand = null) {
    if (ctx.length > 255) throw new Error('context too long');
    const pos = leafSelect(this.shape, this.depth, ctr);
    if (!pos) return Buffer.concat([Buffer.from([FXMSS_HEIGHT]), this.slhSign(Buffer.concat([this.sfRoot, message]), ctx, optRand)]);
    const [li, lh] = pos, h = this.h;
    const bound = Buffer.concat([Buffer.from([0, ctx.length]), ctx, this.slRoot, message]);
    const R = hmac(Buffer.concat([this.skPrf, Buffer.alloc(48, 0xff)]), this.pkSeed, leafBytes(lh, li), bound).subarray(0, N);
    const digest = hMsgSf(R, this.pkSeed, this.sfRoot, lh, li, bound);
    const depth = FXMSS_HEIGHT - lh;
    const parts = [cSign(h, this.skSeed, digest, lh, li, this.shape, this.depth)];
    for (let level = 0; level < depth; level++) parts.push(this.fx.get(`${lh + level}:${Math.floor(li / 2 ** level) ^ 1}`));
    const ib = Buffer.alloc(Math.ceil(Math.min(depth, FXMSS_INDEX_BITS) / 8));
    let v = BigInt(li); for (let i = ib.length - 1; i >= 0; i--) { ib[i] = Number(v & 255n); v >>= 8n; }
    return Buffer.concat([Buffer.from([lh]), R, ib, ...parts]);
  }

  slhSign(message, ctx, optRand) {
    const h = this.h, cm = ctxMsg(ctx, message);
    const R = hmac(this.skPrf, optRand || this.pkSeed, cm).subarray(0, N);
    const d = digestSl(R, this.pkSeed, this.slRoot, cm);
    const fors = forsSign(h, this.skSeed, d.fors, 0, d.tree, d.leaf);
    let msg = forsPkFromSig(h, fors, d.fors, 0, d.tree, d.leaf), tree = d.tree, leaf = d.leaf;
    const layers = [];
    for (let j = 0; j < LAYERS; j++) {
      const t = j === LAYERS - 1 && tree === 0 ? this.top : xmssTree(h, this.skSeed, j, tree);
      const auth = []; for (let k = 0; k < XMSS_H; k++) auth.push(t[k][(leaf >> k) ^ 1]);
      layers.push(twSign(h, this.skSeed, msg, j, tree, leaf), ...auth);
      msg = t[XMSS_H][0];
      leaf = tree % (1 << XMSS_H); tree = Math.floor(tree / (1 << XMSS_H));
    }
    return Buffer.concat([R, fors, ...layers]);
  }
}

/** Verify a SHRINCS signature of message under a 48-byte public key. */
export function shrincsVerify(message, sig, ctx, pubkey) {
  if (ctx.length > 255 || pubkey.length !== 48 || !sig.length) return false;
  const pkSeed = pubkey.subarray(0, 16), slRoot = pubkey.subarray(16, 32), sfRoot = pubkey.subarray(32, 48), h = new Hasher(pkSeed);
  const ind = sig[0];
  if (ind === FXMSS_HEIGHT) {
    const s = sig.subarray(1); if (s.length !== SPHX_SIG) return false;
    const cm = ctxMsg(ctx, Buffer.concat([sfRoot, message]));
    const R = s.subarray(0, N), fors = s.subarray(N, N + FORS_SIG), ht = s.subarray(N + FORS_SIG);
    const d = digestSl(R, pkSeed, slRoot, cm);
    let msg = forsPkFromSig(h, fors, d.fors, 0, d.tree, d.leaf), tree = d.tree, leaf = d.leaf;
    for (let j = 0; j < LAYERS; j++) {
      msg = xmssPkFromSig(h, leaf, ht.subarray(j * XMSS_SIG, (j + 1) * XMSS_SIG), msg, j, tree);
      leaf = tree % (1 << XMSS_H); tree = Math.floor(tree / (1 << XMSS_H));
    }
    return msg.equals(slRoot);
  }
  if (sig.length < SF_MIN || sig.length > SF_MAX) return false;
  const R = sig.subarray(1, 17), lh = ind, depth = FXMSS_HEIGHT - lh, isz = Math.ceil(Math.min(depth, FXMSS_INDEX_BITS) / 8);
  const li = fromBytes(sig.subarray(17, 17 + isz));
  if (depth < FXMSS_INDEX_BITS && li >= 1n << BigInt(depth)) return false;
  const fx = sig.subarray(17 + isz);
  if (fx.length !== 2 + C_COUNT * N + depth * N) return false;
  const bound = Buffer.concat([Buffer.from([0, ctx.length]), ctx, slRoot, message]);
  const idx = Number(li);
  const digest = hMsgSf(R, pkSeed, sfRoot, lh, idx, bound);
  let node = cPkFromSig(h, fx.subarray(0, 2 + C_COUNT * N), digest, lh, idx);
  if (!node) return false;
  const auth = fx.subarray(2 + C_COUNT * N);
  for (let level = 0; level < depth; level++) {
    const anc = Math.floor(idx / 2 ** level), a = adrs(lh + level + 1, Math.floor(anc / 2), SF_FXMSS_TREE), sib = auth.subarray(level * N, (level + 1) * N);
    node = anc % 2 === 0 ? h.th(a, Buffer.concat([node, sib])) : h.th(a, Buffer.concat([sib, node]));
  }
  return node.equals(sfRoot);
}

// ---- Bitcoin serialization ----
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export const varint = (n) => (n < 0xfd ? Buffer.from([n]) : n <= 0xffff ? Buffer.from([0xfd, n & 255, n >> 8]) : Buffer.concat([Buffer.from([0xfe]), u32(n)]));
const vbytes = (b) => Buffer.concat([varint(b.length), b]);
const rev = (hex) => Buffer.from(hex, 'hex').reverse();
export const hash256 = (b) => sha256(sha256(b));
export function taggedHash(tag, ...parts) { const t = sha256(Buffer.from(tag)); return sha256(t, t, ...parts); }

/** A script push of data (minimal for our sizes). */
export function push(data) {
  if (data.length < 76) return Buffer.concat([Buffer.from([data.length]), data]);
  if (data.length < 256) return Buffer.concat([Buffer.from([0x4c, data.length]), data]);
  return Buffer.concat([Buffer.from([0x4d, data.length & 255, data.length >> 8]), data]);
}
/** OP_RETURN with one push of data (relayed up to 100 kB by Bitcoin Core 30+). */
export const opReturn = (data) => Buffer.concat([Buffer.from([0x6a]), push(data)]);

// ---- P2MR ----
export const LEAF_PQC = 0xc2;
export const KEY_VERSION_SHRINCS = 0x03;
export const CTX_TAPSCRIPT = Buffer.from('bitcoin/tapscript');
export const SIGHASH_DEFAULT = 0x00, SIGHASH_ALL = 0x01;
const OP_CHECKSIG = 0xac, OP_RETURN = 0x6a;
export const leafHash = (version, script) => taggedHash('TapLeaf', Buffer.from([version]), vbytes(script));
const branch = (a, b) => (Buffer.compare(a, b) <= 0 ? taggedHash('TapBranch', a, b) : taggedHash('TapBranch', b, a));

/**
 * The P2MR output of a SHRINCS key: two leaves of version 0xc2 (a tree of one leaf of 0xc2 is
 * anyone-can-spend), the key's <key> OP_CHECKSIG and an unspendable OP_RETURN marker leaf.
 */
export const keyScript = (pubkey) => Buffer.concat([push(pubkey), Buffer.from([OP_CHECKSIG])]);
/** The key of a <48-byte key> OP_CHECKSIG leaf script, or null. */
export const keyOfScript = (s) => (s.length === 50 && s[0] === 48 && s[49] === OP_CHECKSIG ? s.subarray(1, 49) : null);
export function p2mrForKey(pubkey, tag = Buffer.from('SHRINCSBOOK')) {
  const script = keyScript(pubkey);
  const marker = Buffer.concat([Buffer.from([OP_RETURN]), push(tag)]);
  const lh = leafHash(LEAF_PQC, script), mh = leafHash(LEAF_PQC, marker);
  const root = branch(lh, mh);
  return { script, leafHash: lh, control: Buffer.concat([Buffer.from([LEAF_PQC | 1]), mh]), root, spk: Buffer.concat([Buffer.from([0x52, 0x20]), root]) };
}

// bech32m (BIP 350) for witness v2 addresses
const CHARS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let chk = 1;
  for (const v of values) { const b = chk >> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= G[i]; }
  return chk;
}
const hrpExpand = (h) => [...[...h].map((c) => c.charCodeAt(0) >> 5), 0, ...[...h].map((c) => c.charCodeAt(0) & 31)];
function convertBits(data, from, to, pad = true) {
  let acc = 0, bits = 0; const out = [], maxv = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); } }
  if (pad && bits) out.push((acc << (to - bits)) & maxv);
  return out;
}
export function segwitAddress(version, program, hrp = 'tb') {
  const data = [version, ...convertBits(program, 8, 5)];
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ (version === 0 ? 1 : 0x2bc830a3);
  return hrp + '1' + [...data, ...[0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31)].map((d) => CHARS[d]).join('');
}
export function decodeAddress(addr) {
  const a = addr.toLowerCase(), pos = a.lastIndexOf('1'), hrp = a.slice(0, pos);
  const data = [...a.slice(pos + 1)].map((c) => CHARS.indexOf(c));
  if (data.some((d) => d < 0) || data.length < 7) throw new Error('bad address');
  const mod = polymod([...hrpExpand(hrp), ...data]);
  const version = data[0];
  if (mod !== (version === 0 ? 1 : 0x2bc830a3)) throw new Error('bad address checksum');
  const program = Buffer.from(convertBits(data.slice(1, -6), 5, 8, false));
  return { hrp, version, program, spk: Buffer.concat([Buffer.from([version ? 0x50 + version : 0, program.length]), program]) };
}
export const p2mrAddress = (root, hrp = 'tb') => segwitAddress(2, root, hrp);

/**
 * BIP 341/342 signature message hash for input i spent through a leaf (ext_flag 1), with the
 * PQC leaf version's key_version. prevouts: [{value, spk}] for every input.
 */
export function p2mrSighash(tx, prevouts, i, leafH, hashType = SIGHASH_ALL, keyVersion = KEY_VERSION_SHRINCS) {
  if (hashType !== SIGHASH_ALL && hashType !== SIGHASH_DEFAULT) throw new Error('only SIGHASH_ALL and SIGHASH_DEFAULT are supported');
  const shaPrevouts = sha256(Buffer.concat(tx.ins.map((x) => Buffer.concat([rev(x.txid), u32(x.vout)]))));
  const shaAmounts = sha256(Buffer.concat(prevouts.map((p) => u64(p.value))));
  const shaSpks = sha256(Buffer.concat(prevouts.map((p) => vbytes(p.spk))));
  const shaSeqs = sha256(Buffer.concat(tx.ins.map((x) => u32(x.sequence))));
  const shaOuts = sha256(Buffer.concat(tx.outs.map((o) => Buffer.concat([u64(o.value), vbytes(o.script)]))));
  const msg = Buffer.concat([Buffer.from([0x00, hashType]), u32(tx.version), u32(tx.locktime), shaPrevouts, shaAmounts, shaSpks, shaSeqs, shaOuts,
    Buffer.from([0x02]), u32(i), leafH, Buffer.from([keyVersion]), u32(0xffffffff)]);
  return taggedHash('TapSighash', msg);
}

/** The length of a SHRINCS signature, from its first byte (without a hash type). */
export function sigLength(indicator) { const d = FXMSS_HEIGHT - indicator; return d === 0 ? SL_SIG : 1 + 16 + Math.ceil(Math.min(d, FXMSS_INDEX_BITS) / 8) + 2 + C_COUNT * N + N * d; }
/** Splits a witness signature into { sig, hashType } as leaf version 0xc2 does, or null when its length is wrong. */
export function splitSig(w) {
  if (!w.length) return null;
  const n = sigLength(w[0]);
  if (w.length === n) return { sig: w, hashType: SIGHASH_DEFAULT };
  return w.length === n + 1 && w[n] !== SIGHASH_DEFAULT ? { sig: w.subarray(0, n), hashType: w[n] } : null;
}

/** Serialize a transaction: base (for the txid), full (with witnesses), weight, vsize. */
export function serializeTx(tx, witnesses = null) {
  const base = Buffer.concat([u32(tx.version), varint(tx.ins.length),
    ...tx.ins.map((x) => Buffer.concat([rev(x.txid), u32(x.vout), Buffer.from([0]), u32(x.sequence)])),
    varint(tx.outs.length), ...tx.outs.map((o) => Buffer.concat([u64(o.value), vbytes(o.script)])), u32(tx.locktime)]);
  const txid = Buffer.from(hash256(base)).reverse().toString('hex');
  if (!witnesses) return { base, txid };
  const wit = Buffer.concat(witnesses.map((w) => Buffer.concat([varint(w.length), ...w.map(vbytes)])));
  const full = Buffer.concat([base.subarray(0, 4), Buffer.from([0x00, 0x01]), base.subarray(4, base.length - 4), wit, base.subarray(base.length - 4)]);
  const weight = base.length * 3 + full.length;
  return { base, full, txid, hex: full.toString('hex'), weight, vsize: Math.ceil(weight / 4) };
}

/** The weight a P2MR spend of a key would have, for a signature of sigLen bytes (hash type included). */
export function spendWitness(p2mr, sig) { return [sig, p2mr.script, p2mr.control]; }
