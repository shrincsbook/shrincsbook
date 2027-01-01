// The hands of the $SB market maker when the owner switches on real SOL (src/desk.js decides, this signs and sends).
// One wallet of its own pays for it all (DESK_SECRET). His trading wallets are worked out from that secret and a number, so no private key is ever
// stored. Only four things are ever signed: the transfer that hands them their SOL, a buy, a sell, and the trip home that empties a wallet back into
// the desk wallet. Nothing can be sent anywhere else. Every address and every trade is public on /desk.
// Sending follows agentwallets.js: written down before it is broadcast, and only made again once it has expired without landing. A trade that misses
// is never made again: the price has moved on.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import { db } from './db.js';
import * as tx from './pumptx.js';
import { call, blockhash, signAll, sigOf, keyFrom, secretKey, fundKey } from './agentwallets.js';
import { jupiterSwap } from './pump.js';
import { newMint as mintInfo } from './swap.js';

db.exec(`CREATE TABLE IF NOT EXISTS desk_jobs (id INTEGER PRIMARY KEY, batch INTEGER NOT NULL, kind TEXT NOT NULL, wallet INTEGER, amount TEXT, least TEXT, state TEXT NOT NULL, tx TEXT, last_valid INTEGER, slot INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL)`);
const TRADE = ['buy', 'sell'], STALE = 30_000;
let main;
export function mainKey() {
  if (main !== undefined) return main;
  main = null; const k = secretKey(cfg.deskSecret, 'desk: DESK_SECRET'); if (!k) return null;
  if ([cfg.swapWallet, cfg.migrationWallet, fundKey()?.address].includes(k.address)) { console.error('desk: DESK_SECRET is a wallet with another job. Use a new wallet. Staying on pretend money.'); return null; }
  return (main = k);
}
const keys = new Map();
export function walletKey(i) { if (!keys.has(i)) keys.set(i, keyFrom(crypto.createHmac('sha256', mainKey().seed).update(`shrincsbook desk wallet v1:${i}`).digest())); return keys.get(i); }
export const mainBalance = async () => { const v = (await call('getBalance', [mainKey().address, { commitment: 'confirmed' }]))?.value; if (!Number.isFinite(v)) throw new Error('no balance in the answer'); return v; };

/** What every wallet holds, straight from the chain and no older than `slot`: SOL to spend, SOL tied up in token accounts, raw $SB. */
export async function balances(addresses, slot) {
  const m = await mintInfo(), ask = addresses.flatMap((a) => [a, tx.ata(a, m.mint, m.tokenProgram), tx.ata(a, tx.WBTC, tx.TOKEN)]);
  const v = (await call('getMultipleAccounts', [ask, { encoding: 'jsonParsed', commitment: 'confirmed', ...(slot ? { minContextSlot: slot } : {}) }]))?.value;
  if (!Array.isArray(v) || v.length !== ask.length) throw new Error('incomplete answer about the wallets');
  const held = (a) => a?.data?.parsed?.info?.tokenAmount?.amount || '0';
  return addresses.map((a, i) => ({ lamports: v[i * 3]?.lamports || 0, rent: (v[i * 3 + 1]?.lamports || 0) + (v[i * 3 + 2]?.lamports || 0), raw: BigInt(held(v[i * 3 + 1])), sb: Boolean(v[i * 3 + 1]), wbtc: Boolean(v[i * 3 + 2]) && held(v[i * 3 + 2]) === '0' }));
}

// ---- the jobs ----
const open = () => db.prepare("SELECT * FROM desk_jobs WHERE state IN ('queued','sent') ORDER BY id").all();
export const busy = () => open().length > 0;
export const batch = (id) => db.prepare('SELECT * FROM desk_jobs WHERE batch = ? ORDER BY id').all(id);
/** Write down a set of jobs that belong together; returns their number. */
export function add(kind, list) {
  const id = db.prepare('SELECT COALESCE(MAX(batch), 0) + 1 AS n FROM desk_jobs').get().n, put = db.prepare("INSERT INTO desk_jobs (batch, kind, wallet, amount, least, state, created_at) VALUES (?,?,?,?,?,'queued',?)");
  for (const j of list) put.run(id, kind, j.wallet ?? null, String(j.amount ?? 0), String(j.least ?? 0), Date.now());
  return id;
}
function set(j, to, from = j.state) { const f = Object.keys(to); return Number(db.prepare(`UPDATE desk_jobs SET ${f.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND state = ?`).run(...f.map((k) => to[k]), j.id, from).changes) === 1; }
async function send(j, raw, lastValid) {
  const sig = sigOf(raw); if (!Number.isFinite(lastValid)) throw new Error('no expiry'); if (!set(j, { state: 'sent', tx: sig, last_valid: lastValid, attempts: j.attempts + 1, error: null })) return;
  try { await call('sendTransaction', [raw.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]); } catch (e) { set(j, { error: String(e.message).slice(0, 200) }, 'sent'); }
}
async function settle() {
  const rows = open().filter((j) => j.state === 'sent'); if (!rows.length) return;
  const height = await call('getBlockHeight', [{ commitment: 'finalized' }]), st = (await call('getSignatureStatuses', [rows.map((r) => r.tx), { searchTransactionHistory: true }]))?.value;
  if (!Array.isArray(st) || st.length !== rows.length || !Number.isFinite(height)) throw new Error('incomplete answer about sent transactions');
  for (const [i, j] of rows.entries()) {
    const s = st[i];
    if (s && !s.err && ['confirmed', 'finalized'].includes(s.confirmationStatus)) set(j, { state: 'landed', slot: s.slot || null, error: null });
    else if ((s?.err && s.confirmationStatus === 'finalized') || (!s && height > j.last_valid + 20)) set(j, { state: TRADE.includes(j.kind) || j.attempts >= 5 ? 'failed' : 'queued', slot: s?.slot || null, error: s?.err ? `landed with an error: ${JSON.stringify(s.err).slice(0, 160)}` : 'expired without landing' });
  }
}
async function make(j) {
  const M = mainKey(), by = (k) => ({ [M.address]: M.privateKey, ...(k ? { [k.address]: k.privateKey } : {}) });
  if (j.kind === 'fund') {
    const b = await blockhash(), n = j.wallet, each = Math.floor(Number(j.amount) / n);
    return send(j, signAll(tx.compile([...tx.computeIxs(10_000, cfg.swapPriority), ...Array.from({ length: n }, (_, i) => tx.transferIx(M.address, walletKey(i).address, each))], M.address, b.blockhash), by()), b.lastValidBlockHeight);
  }
  const k = walletKey(j.wallet);
  if (TRADE.includes(j.kind)) {
    const sell = j.kind === 'sell', s = await jupiterSwap(k.address, j.amount, sell ? tx.WSOL : cfg.swapMint, sell ? 'SOL' : '$SB', { inMint: sell ? cfg.swapMint : tx.WSOL, slippageBps: 150, maxPriority: 50_000, maxImpact: 0.06 });
    if (s.quoteIn < BigInt(j.least)) throw new Error('the real price is worse than his order');
    if (Date.now() - j.created_at > STALE) throw new Error('too late for that price');
    return send(j, signAll(tx.splitTx(s.tx), { [k.address]: k.privateKey }), s.lastValid);
  }
  // home: all its $SB, then both token accounts closed, then every lamport
  const m = await mintInfo(), [h] = await balances([k.address], null), a = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const close = (acc, program) => ({ program, keys: [a(acc, true), a(M.address, true), a(k.address, false, true)], data: Buffer.from([9]) }), ixs = [];
  if (h.raw > 0n) {
    const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(h.raw, 1); data[9] = m.decimals;   // TransferChecked
    ixs.push(tx.ataIdempotentIx(M.address, M.address, m.mint, m.tokenProgram), { program: m.tokenProgram, keys: [a(tx.ata(k.address, m.mint, m.tokenProgram), true), a(m.mint), a(tx.ata(M.address, m.mint, m.tokenProgram), true), a(k.address, false, true)], data });
  }
  if (h.sb) ixs.push(close(tx.ata(k.address, m.mint, m.tokenProgram), m.tokenProgram));
  if (h.wbtc) ixs.push(close(tx.ata(k.address, tx.WBTC, tx.TOKEN), tx.TOKEN));
  if (h.lamports) ixs.push(tx.transferIx(k.address, M.address, h.lamports));
  if (!ixs.length) return void set(j, { state: 'landed' });
  const b = await blockhash(); return send(j, signAll(tx.compile([...tx.computeIxs(120_000, cfg.swapPriority), ...ixs], M.address, b.blockhash), by(k)), b.lastValidBlockHeight);
}
/** Look at what was sent, then send what is waiting. */
export async function work() {
  await settle();
  await Promise.all(open().filter((j) => j.state === 'queued').map(async (j) => {
    if (TRADE.includes(j.kind) && Date.now() - j.created_at > STALE) return void set(j, { state: 'failed', error: 'too late for that price' });
    try { await make(j); } catch (e) { const over = TRADE.includes(j.kind) || j.attempts + 1 >= 5; set(j, { state: over ? 'failed' : 'queued', attempts: j.attempts + 1, error: String(e.message).slice(0, 200) }); if (!e.rpc) console.error(`desk: ${j.kind}: ${e.message}`); }
  }));
}
