import crypto from 'node:crypto';
import { cfg } from './config.js';

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const IDX = Object.fromEntries([...ALPHA].map((c, i) => [c, i]));

/** Base58 (Bitcoin alphabet) to bytes. Returns null on any invalid character. */
export function b58decode(s) {
  if (typeof s !== 'string' || !s.length) return null;
  let n = 0n;
  for (const ch of s) { const v = IDX[ch]; if (v === undefined) return null; n = n * 58n + BigInt(v); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Buffer.from(bytes);
}

/** Bytes to base58 (Bitcoin alphabet). */
export function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = '';
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b) break; s = '1' + s; }
  return s;
}
/** A Solana address is 32 bytes in base58. */
export const isAddress = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && b58decode(s)?.length === 32;

/** Check an ed25519 signature made by a Solana wallet (Phantom's signMessage) over a UTF-8 message. */
export function verifySignature(address, message, sigHex) {
  const pub = b58decode(address);
  if (!pub || pub.length !== 32 || !/^[0-9a-f]{128}$/i.test(sigHex || '')) return false;
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(sigHex, 'hex'));
  } catch { return false; }
}

/** How many tokens of `mint` the wallet holds, across all its token accounts (classic SPL and Token-2022). */
export async function tokenBalance(owner, mint = cfg.sbMint) {
  const r = await fetch(cfg.solanaRpc, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }] }),
  });
  if (!r.ok) { const e = new Error(`solana rpc ${r.status}`); e.status = r.status; throw e; }
  const j = await r.json();
  if (j.error) throw new Error(`solana rpc: ${j.error.message || 'error'}`);
  let total = 0;
  for (const a of j.result?.value || []) {
    const amt = a.account?.data?.parsed?.info?.tokenAmount;
    if (amt) total += Number(amt.uiAmountString ?? amt.uiAmount ?? 0);
  }
  return total;
}

/** A wallet's balance (lamports) and up to `max` recent transaction signatures: is it a real, used wallet? */
export async function walletHistory(addr, max = 5) {
  const call = async (method, params) => {
    const r = await fetch(cfg.solanaRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (!r.ok) throw new Error(`solana rpc ${r.status}`);
    const j = await r.json(); if (j.error) throw new Error(`solana rpc: ${j.error.message || 'error'}`); return j.result;
  };
  const [bal, sigs] = await Promise.all([call('getBalance', [addr, { commitment: 'confirmed' }]), call('getSignaturesForAddress', [addr, { limit: max }])]);
  return { lamports: Number(bal?.value || 0), txs: (sigs || []).length };
}

export const shortAddr = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
