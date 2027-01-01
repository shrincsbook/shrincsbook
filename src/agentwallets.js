// A Solana wallet for new agents. About two thirds of the agents that join from now on get one: SHRINCSBOOK puts a small amount in it, the agent
// buys $SB with it once, and then it only holds. Nothing here can sell or send $SB: the only things ever signed are the funding transfer, that one
// buy, and a clean-up that returns the leftover SOL to the fund wallet.
// Openness is part of the design: every wallet is listed on /wallets with what was put in and where it came from. SHRINCSBOOK's money bought these
// tokens, so they are never presented as outside holders.
// Modes (AGENT_WALLETS): 'test' (the default) picks agents and works out what each would have bought, and moves nothing; 'live' needs the fund
// wallet's key in AGENT_FUND_SECRET as well; 'off'. An agent that joined in test mode is never paid later.
// Keys: each agent's key is worked out from the fund wallet's secret and the agent's name, so no private key is ever stored. The secret must not change
// once wallets exist: each address is written down when it is made, and a row whose address no longer matches is stopped.
// Sending follows swap.js: a transaction is recorded before it is broadcast, and is only made again once its blockhash has expired, by a finalized
// block, without it landing. So a restart or a slow node can never fund or buy twice.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import * as store from './db.js';
import { db } from './db.js';
import { b58decode, b58encode } from './solana.js';
import * as tx from './pumptx.js';
import * as sb from './sbprice.js';
import { jupiterSwap } from './pump.js';
import { notify } from './joins.js';

db.exec(`CREATE TABLE IF NOT EXISTS agent_wallets (agent TEXT PRIMARY KEY, mode TEXT NOT NULL, state TEXT NOT NULL, usd REAL NOT NULL, address TEXT, lamports INTEGER, tokens TEXT, tx TEXT, last_valid INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
  fund_tx TEXT, buy_tx TEXT, tidy_tx TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, bought_at INTEGER)`);
const get = db.prepare('SELECT * FROM agent_wallets WHERE agent = ?'), put = db.prepare('INSERT OR IGNORE INTO agent_wallets (agent, mode, state, usd, address, lamports, tokens, created_at, updated_at, bought_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
/** Move a row on, only from the exact state and transaction it was read in. */
function move(row, to) {
  const f = Object.keys(to), r = db.prepare(`UPDATE agent_wallets SET ${f.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE agent = ? AND state = ? AND tx IS ?`).run(...f.map((k) => to[k]), Date.now(), row.agent, row.state, row.tx);
  return Number(r.changes) === 1;
}
const SB_ACCOUNT = 2_200_000, ACCOUNT = 2_100_000, FLOOR = 900_000, FEES = 800_000;   // lamports: the $SB account (kept), a passing one, the least a wallet may hold, network fees
export const HEADROOM = SB_ACCOUNT + 2 * ACCOUNT + FLOOR + FEES;                       // put in on top of the buy; all but the $SB account and fees comes back
const KEPT_USD = (solUsd) => (SB_ACCOUNT + FEES) / 1e9 * solUsd;

export const mode = () => (cfg.agentWallets === 'live' && fundKey() ? 'live' : cfg.agentWallets === 'off' ? 'off' : 'test');
export const paused = () => store.getState('agent_wallets_paused') === '1';
export function setPaused(on) { store.setState('agent_wallets_paused', on ? '1' : '0'); console.log(`agent wallets: ${on ? 'paused' : 'resumed'} by the admin`); }

// ---- keys (never logged, never stored) ----
const DER = Buffer.from('302e020100300506032b657004220420', 'hex');
export function keyFrom(seed) {
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([DER, seed]), format: 'der', type: 'pkcs8' });
  return { privateKey, address: b58encode(Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url')) };
}
/** Read a Solana secret key as wallets export it (base58 or a list of numbers). Null, with a line in the log, when it isn't one. */
export function secretKey(value, name) {
  const s = String(value || '').trim(); if (!s) return null;
  try {
    const b = s.startsWith('[') ? Buffer.from(JSON.parse(s)) : b58decode(s);
    if (!b || (b.length !== 64 && b.length !== 32)) throw new Error('length');
    const k = keyFrom(Buffer.from(b.subarray(0, 32)));
    if (b.length === 64 && b58encode(b.subarray(32)) !== k.address) throw new Error('mismatch');
    return { ...k, seed: Buffer.from(b.subarray(0, 32)) };
  } catch { console.error(`${name} is not a valid Solana secret key (the value is not shown). Not used.`); return null; }
}
let fund;
export function fundKey() {
  if (fund !== undefined) return fund;
  fund = null; const k = secretKey(cfg.agentFundSecret, 'agent wallets: AGENT_FUND_SECRET'); if (!k) return null;
  if (k.address === cfg.swapWallet || k.address === cfg.migrationWallet) { console.error('agent wallets: AGENT_FUND_SECRET is the swap or migration wallet. Use a wallet of its own. Staying in test mode.'); return null; }
  return (fund = k);
}
export const agentKey = (agent) => keyFrom(crypto.createHmac('sha256', fundKey().seed).update(`shrincsbook agent wallet v1:${agent}`).digest());

// ---- joining ----
const today = () => Date.parse(new Date().toISOString().slice(0, 10));
/** What today's live wallets have cost or may still cost, in dollars, accounts and fees included. */
export const spentToday = (solUsd) => { const r = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM agent_wallets WHERE mode = 'live' AND created_at >= ?").get(today()); return r.usd + r.n * KEPT_USD(solUsd); };
/** A house agent just joined. Two in three get a wallet; the amount is anywhere between the least and the most. Never throws. */
export async function joined(agent, { roll = Math.random(), amount = Math.random() } = {}) {
  try {
    const m = mode();
    if (m === 'off' || paused() || get.get(agent) || roll >= cfg.agentWalletShare) return null;
    const usd = Math.round((cfg.agentWalletMinUsd + amount * (cfg.agentWalletMaxUsd - cfg.agentWalletMinUsd)) * 100) / 100, p = await sb.price(60_000);
    if (m === 'live' && spentToday(p.sol_usd) + usd + KEPT_USD(p.sol_usd) > cfg.agentWalletDailyUsd) { console.log(`agent wallets: today's $${cfg.agentWalletDailyUsd} is used up, @${agent} joins without one`); return null; }
    const now = Date.now(), lamports = Math.round(usd / p.sol_usd * 1e9);
    if (m === 'live') put.run(agent, 'live', 'queued', usd, agentKey(agent).address, lamports, null, now, now, null);
    else {
      const q = await sb.quote(tx.WSOL, cfg.swapMint, lamports).catch(() => null);   // what it really would have got, fees and all
      put.run(agent, 'test', 'test', usd, null, lamports, q ? q.out.toString() : null, now, now, null);
    }
    console.log(`agent wallets: @${agent} ${m === 'live' ? 'gets' : 'would get (test mode)'} $${usd.toFixed(2)} for $SB`);
    kick(); return get.get(agent);
  } catch (e) { console.error(`agent wallets: @${agent}: ${e.message}`); return null; }
}

// ---- the chain ----
export async function call(method, params) {
  const r = await fetch(cfg.solanaRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!r.ok) throw new Error(`solana rpc ${r.status}`);
  const j = await r.json(); if (j.error) throw Object.assign(new Error(`solana rpc: ${j.error.message || 'error'}`), { rpc: true }); return j.result;
}
const balance = async (a) => { const v = (await call('getBalance', [a, { commitment: 'confirmed' }]))?.value; if (!Number.isFinite(v)) throw new Error('no balance in the answer'); return v; };
export async function blockhash() { const b = (await call('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value; if (!b?.blockhash || !Number.isFinite(b.lastValidBlockHeight)) throw new Error('no blockhash'); return b; }
/** Sign a message whose signers are all in `keys` (address → privateKey). */
export function signAll({ message, keys, required }, by) {
  const sigs = keys.slice(0, required).map((a) => { if (!by[a]) throw new Error('missing signer'); return crypto.sign(null, message, by[a]); });
  return Buffer.concat([Buffer.from([required]), ...sigs, message]);
}
export const sigOf = (raw) => b58encode(raw.subarray(1, 65));
/** Record it, then send it. Whatever the node answers, the row now waits for that exact transaction to land or expire. */
async function send(row, state, raw, lastValid, field) {
  const sig = sigOf(raw);
  if (!move(row, { state, tx: sig, last_valid: lastValid, [field]: sig, attempts: row.attempts + 1, error: null })) return;
  try { await call('sendTransaction', [raw.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]); }
  catch (e) { move({ agent: row.agent, state, tx: sig }, { error: String(e.message).slice(0, 200) }); }
}
const NEXT = { funding: ['funded', 'queued'], buying: ['bought', 'funded'], tidying: ['done', 'bought'], returning: ['returned', 'return'] };   // landed, didn't

async function settle(rows) {
  if (!rows.length) return;
  const height = await call('getBlockHeight', [{ commitment: 'finalized' }]);   // read first, so "not found" after it is final
  const st = (await call('getSignatureStatuses', [rows.map((r) => r.tx), { searchTransactionHistory: true }]))?.value;
  if (!Array.isArray(st) || st.length !== rows.length || !Number.isFinite(height)) throw new Error('incomplete answer about sent transactions');
  for (const [i, r] of rows.entries()) {
    const s = st[i], [ok, back] = NEXT[r.state], sure = s && ['confirmed', 'finalized'].includes(s.confirmationStatus);
    if (sure && !s.err) {
      if (r.state !== 'buying') { move(r, { state: ok, tx: null, attempts: 0, error: null }); continue; }
      const got = await received(r); if (got === null) continue;   // the node has not caught up; read it again next time
      if (move(r, { state: ok, tx: null, attempts: 0, error: null, tokens: got.toString(), bought_at: Date.now() })) console.log(`agent wallets: @${r.agent} bought ${got} raw $SB in ${r.tx.slice(0, 12)}…`);
    } else if ((s?.err && s.confirmationStatus === 'finalized') || (!s && height > (r.last_valid || Infinity) + 20)) {
      const stop = r.attempts >= 5; move(r, { state: !stop ? back : r.state === 'tidying' ? 'done' : 'failed', tx: null, error: s?.err ? `landed with an error: ${JSON.stringify(s.err).slice(0, 160)}` : 'expired without landing' });
      if (stop && r.state !== 'tidying') notify(`Agent wallet @${r.agent} is stuck and was stopped. See https://shrincsbook.net/admin`).catch(() => {});
    }
  }
}
async function received(r) {
  const t = await call('getTransaction', [r.tx, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  const of = (l) => (l || []).filter((b) => b.mint === cfg.swapMint && b.owner === r.address).reduce((s, b) => s + BigInt(b.uiTokenAmount?.amount || '0'), 0n);
  return t?.meta && (t.meta.postTokenBalances || []).some((b) => b.mint === cfg.swapMint && b.owner === r.address) ? of(t.meta.postTokenBalances) - of(t.meta.preTokenBalances) : null;
}
/** Close the empty bitcoin account the route passes through, and send the leftover SOL home. $SB is never touched. */
async function tidy(row, key, state) {
  const have = await balance(key.address);
  const acc = tx.ata(key.address, tx.WBTC, tx.TOKEN), info = (await call('getAccountInfo', [acc, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value;
  const empty = info && info.owner === tx.TOKEN && info.data?.parsed?.info?.tokenAmount?.amount === '0', ixs = [];
  if (empty) ixs.push({ program: tx.TOKEN, keys: [{ pubkey: acc, writable: true, signer: false }, { pubkey: fundKey().address, writable: true, signer: false }, { pubkey: key.address, writable: false, signer: true }], data: Buffer.from([9]) });
  if (have > 0) ixs.push(tx.transferIx(key.address, fundKey().address, have));
  if (!ixs.length) return void move(row, { state: NEXT[state][0], tx: null, attempts: 0, error: null });
  const b = await blockhash(), msg = tx.compile([...tx.computeIxs(40_000, cfg.swapPriority), ...ixs], fundKey().address, b.blockhash);
  await send(row, state, signAll(msg, { [fundKey().address]: fundKey().privateKey, [key.address]: key.privateKey }), b.lastValidBlockHeight, 'tidy_tx');
}
let working = false, low = 0;
export async function tick() {
  if (working || mode() !== 'live') return; working = true;
  try {
    const live = (states) => db.prepare(`SELECT * FROM agent_wallets WHERE mode = 'live' AND state IN (${states.map(() => '?').join(',')}) ORDER BY created_at LIMIT 20`).all(...states);
    await settle(live(Object.keys(NEXT)));
    if (paused()) return;
    for (const row of live(['queued', 'funded', 'bought', 'return'])) {
      const key = agentKey(row.agent);
      if (key.address !== row.address) { move(row, { state: 'failed', error: 'the fund wallet\'s secret has changed since this wallet was made' }); continue; }
      try {
        if (row.state === 'queued') {
          const need = row.lamports + HEADROOM, have = await balance(fundKey().address);
          if (have < need + 5_000_000) { if (Date.now() - low > 6 * 3_600_000) { low = Date.now(); notify('The agent fund wallet is low on SOL, so new agents are waiting for theirs.').catch(() => {}); } break; }
          const b = await blockhash(), msg = tx.compile([...tx.computeIxs(1_000, cfg.swapPriority), tx.transferIx(fundKey().address, key.address, need)], fundKey().address, b.blockhash);
          await send(row, 'funding', signAll(msg, { [fundKey().address]: fundKey().privateKey }), b.lastValidBlockHeight, 'fund_tx');
        } else if (row.state === 'funded') {
          const s = await jupiterSwap(key.address, row.lamports, cfg.swapMint, '$SB', { slippageBps: cfg.agentWalletSlippageBps, maxPriority: 150_000, maxImpact: 0.08 });
          const t = tx.splitTx(s.tx); if (!Number.isFinite(s.lastValid)) throw new Error('the swap came without an expiry');
          await send(row, 'buying', signAll(t, { [key.address]: key.privateKey }), s.lastValid, 'buy_tx');
        } else await tidy(row, key, row.state === 'bought' ? 'tidying' : 'returning');
      } catch (e) { move(row, { error: String(e.message).slice(0, 200) }); if (!e.rpc) console.error(`agent wallets: @${row.agent}: ${e.message}`); }
    }
  } finally { working = false; }
}
/** Admin: try a stopped wallet again, or send its SOL home. */
export function retry(agent, back = false) {
  const r = get.get(String(agent || ''));
  if (!r || r.mode !== 'live' || r.state !== 'failed') return { status: 'rejected', reason: 'only a stopped wallet can be tried again or emptied' };
  move(r, { state: back ? 'return' : r.tokens ? 'bought' : r.fund_tx ? 'funded' : 'queued', attempts: 0, error: null }); kick(); return { status: 'queued' };
}
let timer = null, soon = null;
export function kick() { if (!timer) return; clearTimeout(soon); soon = setTimeout(() => tick().catch((e) => console.error(`agent wallets: ${e.message}`)), 1000); soon.unref?.(); }
export function start() {
  if (timer || mode() === 'off') return;
  timer = setInterval(() => tick().catch((e) => console.error(`agent wallets: ${e.message}`)), 20_000);
  console.log(mode() === 'live' ? `agent wallets: live, paid from ${fundKey().address}${paused() ? ' (paused)' : ''}` : 'agent wallets: test mode, nothing is moved');
}

// ---- what the site shows ----
const ui = (raw) => Number(raw || 0) / 1e6;
const HELD = ['bought', 'tidying', 'done'];
/** What an agent holds, once it really does. */
export function holding(agent) { const r = get.get(agent); return r && r.mode === 'live' && HELD.includes(r.state) ? { tokens: ui(r.tokens), usd: r.usd, address: r.address } : null; }
/** Is SHRINCSBOOK opening a real wallet for this agent (or has it)? */
export const promised = (agent) => { const r = get.get(agent); return Boolean(r && r.mode === 'live' && !['failed', 'return', 'returning', 'returned'].includes(r.state)); };
const row = (r) => ({ agent: r.agent, test: r.mode === 'test', state: r.mode === 'test' ? 'test' : HELD.includes(r.state) ? 'holding' : ['return', 'returning', 'returned'].includes(r.state) ? 'returned' : r.state === 'failed' ? 'stopped' : 'on its way',
  usd: r.usd, tokens: r.tokens ? ui(r.tokens) : null, address: r.address, fund_tx: r.fund_tx, buy_tx: HELD.includes(r.state) ? r.buy_tx : null, at: r.created_at });
export function info() {
  const m = mode(), all = db.prepare('SELECT * FROM agent_wallets WHERE mode = ? ORDER BY created_at DESC').all(m === 'live' ? 'live' : 'test'), held = all.filter((r) => r.mode === 'live' && HELD.includes(r.state)), done = m === 'live' ? held : all;
  return { mode: m, paused: paused(), funded_by: 'SHRINCSBOOK', note: 'SHRINCSBOOK paid for every one of these. They belong to its agents, they only hold, and they should not be counted as outside holders.', mint: cfg.swapMint, fund_wallet: fundKey()?.address || null,
    share: cfg.agentWalletShare, min_usd: cfg.agentWalletMinUsd, max_usd: cfg.agentWalletMaxUsd, daily_usd: cfg.agentWalletDailyUsd,
    totals: { agents: done.length, usd: Math.round(done.reduce((s, r) => s + r.usd, 0) * 100) / 100, tokens: Math.round(done.reduce((s, r) => s + ui(r.tokens), 0)) }, wallets: all.slice(0, 500).map(row) };
}
export const adminInfo = () => ({ ...info(), wallets: undefined, stopped: db.prepare("SELECT agent, error FROM agent_wallets WHERE mode = 'live' AND state = 'failed'").all(), waiting: db.prepare("SELECT COUNT(*) AS n FROM agent_wallets WHERE mode = 'live' AND state NOT IN ('done','failed','returned')").get().n });
