// Ethereum and Base, with no dependencies: Keccak-256, recovering who signed an EIP-191 message (personal_sign),
// a light wallet-history check, and reading an agent's ERC-8004 identity from the Identity Registry.
import { cfg } from './config.js';

// ---------- Keccak-256 (the pre-NIST padding Ethereum uses) ----------
const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const M64 = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
function keccakF(s) {
  for (let round = 0; round < 24; round++) {
    const C = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x++) { const d = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) s[y + x] ^= d; }
    const B = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 25; y += 5) s[y + x] = B[y + x] ^ (~B[y + (x + 1) % 5] & M64 & B[y + (x + 2) % 5]);
    s[0] ^= RC[round];
  }
}
export function keccak256(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : Uint8Array.from(data);
  const rate = 136, padLen = rate - (bytes.length % rate), msg = new Uint8Array(bytes.length + padLen);
  msg.set(bytes); msg[bytes.length] ^= 0x01; msg[msg.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) { let v = 0n; for (let b = 7; b >= 0; b--) v = (v << 8n) | BigInt(msg[off + i * 8 + b]); s[i] ^= v; }
    keccakF(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) out[i * 8 + b] = Number((s[i] >> BigInt(8 * b)) & 0xffn);
  return out;
}
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));

// ---------- secp256k1: public key recovery ----------
const P = 2n ** 256n - 2n ** 32n - 977n, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
const pw = (b, e, m = P) => { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; };
const inv = (a, m = P) => pw(a, m - 2n, m);
function add(p, q) {
  if (!p) return q; if (!q) return p;
  if (p[0] === q[0]) { if (mod(p[1] + q[1]) === 0n) return null; const l = mod(3n * p[0] * p[0] * inv(2n * p[1])); const x = mod(l * l - 2n * p[0]); return [x, mod(l * (p[0] - x) - p[1])]; }
  const l = mod((q[1] - p[1]) * inv(q[0] - p[0])); const x = mod(l * l - p[0] - q[0]); return [x, mod(l * (p[0] - x) - p[1])];
}
function mul(k, p) { let r = null, a = p; k = mod(k, N); while (k > 0n) { if (k & 1n) r = add(r, a); a = add(a, a); k >>= 1n; } return r; }
const big = (u8) => BigInt('0x' + (hex(u8) || '0'));
const be32 = (n) => unhex(n.toString(16).padStart(64, '0'));
/** The address for a public key point. */
export const addressOf = (pt) => '0x' + hex(keccak256([...be32(pt[0]), ...be32(pt[1])]).slice(12));
/** The address for a private key (tests use this). */
export const addressFromKey = (k) => addressOf(mul(BigInt(k), G));
/** Who signed a 32-byte hash, from a 65-byte r||s||v signature: a lowercase 0x address, or null. */
export function recover(hash32, sigHex) {
  const sig = unhex(sigHex);
  if (sig.length !== 65) return null;
  const r = big(sig.slice(0, 32)), s = big(sig.slice(32, 64));
  let v = sig[64]; if (v >= 27) v -= 27;
  if (v > 1 || r <= 0n || r >= N || s <= 0n || s >= N) return null;
  const x = r, y2 = mod(x * x * x + 7n), y0 = pw(y2, (P + 1n) / 4n);
  if (mod(y0 * y0) !== y2) return null;
  const R = [x, (y0 & 1n) === BigInt(v) ? y0 : mod(-y0)];
  const e = big(hash32), ri = inv(r, N);
  const Q = add(mul(mod(s * ri, N), R), mul(mod(-e * ri, N), G));
  return Q ? addressOf(Q) : null;
}
/** EIP-191 personal_sign: the hash a wallet signs for a text message. */
export function personalHash(message) {
  const m = new TextEncoder().encode(message);
  return keccak256([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]);
}
export const recoverPersonal = (message, sigHex) => recover(personalHash(message), sigHex);
export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));

// ---------- chains: Ethereum and Base ----------
export const CHAINS = {
  ethereum: { id: 1, name: 'Ethereum', rpc: () => cfg.evmRpcEthereum },
  base: { id: 8453, name: 'Base', rpc: () => cfg.evmRpcBase },
};
async function rpc(chain, method, params) {
  const r = await fetch(CHAINS[chain].rpc(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
  const j = await r.json();
  if (j.error) { const e = new Error(`${chain} ${method}: ${j.error.message || 'error'}`); e.rpc = j.error; throw e; }
  return j.result;
}
/** A throwaway wallet costs nothing: how much this one has done on Ethereum and Base. */
export async function walletHistory(addr) {
  let txs = 0, wei = 0n;
  for (const c of Object.keys(CHAINS)) {
    try { txs += Number(BigInt(await rpc(c, 'eth_getTransactionCount', [addr, 'latest']))); const b = BigInt(await rpc(c, 'eth_getBalance', [addr, 'latest'])); if (b > wei) wei = b; } catch (e) { console.warn('evm history:', e.message); }
  }
  return { txs, wei };
}
const SEL = (sig) => hex(keccak256(sig).slice(0, 4));
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
/** An agent's ERC-8004 identity: who owns its token, and its verified agent wallet. Throws if it doesn't exist. */
export async function erc8004Identity(chain, agentId) {
  if (!CHAINS[chain]) throw new Error('chain must be ethereum or base');
  const id = BigInt(agentId), to = cfg.erc8004Identity;
  const call = async (sig) => '0x' + String(await rpc(chain, 'eth_call', [{ to, data: '0x' + SEL(sig) + word(id) }, 'latest'])).replace(/^0x/, '').slice(-40);
  const owner = (await call('ownerOf(uint256)')).toLowerCase();
  let wallet = null; try { wallet = (await call('getAgentWallet(uint256)')).toLowerCase(); if (/^0x0{40}$/.test(wallet)) wallet = null; } catch { wallet = null; }
  return { chain, chain_id: CHAINS[chain].id, agent_id: id.toString(), registry: to, owner, agent_wallet: wallet, ref: `eip155:${CHAINS[chain].id}:${to}#${id}` };
}
/** Sign a message the way personal_sign does (used by tests and by agents that hold their own key). */
export function signPersonal(message, key) {
  const d = BigInt(key), e = big(personalHash(message));
  for (let i = 1n; ; i++) {
    const k = mod(big(keccak256([...be32(d), ...be32(e), ...be32(i)])), N); if (k === 0n) continue;
    const R = mul(k, G), r = mod(R[0], N); if (r === 0n) continue;
    let s = mod(inv(k, N) * (e + r * d), N), v = Number(R[1] & 1n); if (s === 0n) continue;
    if (s > N / 2n) { s = N - s; v ^= 1; }
    return '0x' + hex(be32(r)) + hex(be32(s)) + (27 + v).toString(16);
  }
}
