// Instant swap: a holder sends their old $SB to the migration wallet from /migrate (migrate.js records it from the chain),
// and this sends them the new token, 1:1, from the swap wallet (SWAP_WALLET_SECRET), within the wallet's allowance:
// its balance of the old token in the snapshot (snapshots/migrate-snapshot.csv) or an amount the admin set.
// Safety: a payout row is written before anything is signed, and the signed transaction's signature is stored before it
// is broadcast. A transaction is only ever replaced once its blockhash has expired, by a finalized block, without it landing:
// not when a node says it refused it, since that is no proof it went nowhere. Every state change is conditional on the state it
// was read in. So a restart, a timeout, a node that is wrong or a second worker can never pay a deposit twice, and before signing
// a wallet's payouts are added up again and must fit its allowance. Old $SB past the allowance is recorded as "over" and not paid.
// Approval: with SWAP_APPROVAL on (the default) a swap waits in state 'approval' until the admin approves it on /approve.html, and
// nothing is signed for a payout without a recorded approval. Approving names the amount too, so it covers only what was shown.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { cfg } from './config.js';
import * as store from './db.js';
import { b58decode, b58encode, isAddress } from './solana.js';
import * as tx from './pumptx.js';
import { notify } from './joins.js';

async function call(method, params) {
  const r = await fetch(cfg.solanaRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!r.ok) throw Object.assign(new Error(`solana rpc ${r.status}`), { transport: true });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(`solana rpc: ${j.error.message || 'error'}`), { rpc: j.error });
  return j.result;
}

// ---- the swap wallet's key: base58 of the 64-byte secret (as wallets export it) or a JSON array; never logged ----
let keyCache;
export function swapKey() {
  if (keyCache !== undefined) return keyCache;
  keyCache = null;
  const s = String(cfg.swapSecret || '').trim();
  if (!s) return null;
  try {
    const bytes = s.startsWith('[') ? Buffer.from(JSON.parse(s)) : b58decode(s);
    if (!bytes || (bytes.length !== 64 && bytes.length !== 32)) throw new Error('length');
    const privateKey = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
    const pub = Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
    if (bytes.length === 64 && !pub.equals(Buffer.from(bytes.subarray(32)))) throw new Error('mismatch');
    const address = b58encode(pub);
    if (cfg.swapWallet && address !== cfg.swapWallet) { console.error(`swap: SWAP_WALLET_SECRET belongs to ${address}, not to the swap wallet ${cfg.swapWallet}. Swaps stay off.`); return null; }
    keyCache = { privateKey, address };
  } catch { console.error('swap: SWAP_WALLET_SECRET is not a valid Solana secret key (the value is not shown)'); }
  return keyCache;
}
export const swapWallet = () => swapKey()?.address || null;
export const paused = () => store.getState('swap_paused') === '1';
export const configured = () => cfg.swapEnabled && isAddress(cfg.swapMint) && cfg.swapMint !== cfg.migrateMint && !!swapKey();
export const live = () => configured() && !paused();
export function setPaused(on) { store.setState('swap_paused', on ? '1' : '0'); console.log(`swap: ${on ? 'paused' : 'resumed'} by the admin`); }

// ---- the new token ----
let mintCache = null;
export async function newMint() {
  if (mintCache && mintCache.mint === cfg.swapMint) return mintCache;
  const a = await call('getAccountInfo', [cfg.swapMint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  if (!a?.value) throw new Error('new token mint not found');
  // a token that takes a fee on transfers would pay holders less than they are owed; a transfer hook or accounts frozen by default would block payouts
  for (const x of a.value.data?.parsed?.info?.extensions || []) {
    const s = x.state || {}, bps = Math.max(Number(s.newerTransferFee?.transferFeeBasisPoints || 0), Number(s.olderTransferFee?.transferFeeBasisPoints || 0));
    if (x.extension === 'transferFeeConfig' && bps > 0) throw new Error(`the new token takes a ${bps / 100}% fee on transfers, so swaps would pay less than 1:1`);
    if (x.extension === 'transferHook' && s.programId) throw new Error('the new token has a transfer hook, which swaps do not support');
    if (x.extension === 'defaultAccountState' && s.accountState === 'frozen') throw new Error('the new token freezes new accounts');
  }
  mintCache = { mint: cfg.swapMint, tokenProgram: a.value.owner, decimals: a.value.data?.parsed?.info?.decimals ?? 6 };
  return mintCache;
}
// old raw → new raw at 1:1 in whole tokens, whatever the two tokens' decimals
export function convert(oldRaw, oldDec, newDec) {
  const v = BigInt(oldRaw);
  return newDec >= oldDec ? v * 10n ** BigInt(newDec - oldDec) : v / 10n ** BigInt(oldDec - newDec);
}
function toRaw(s, dec) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(s ?? '').trim().replace(/,/g, ''));
  if (!m || (m[2] || '').length > dec) return null;
  return BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
}

// ---- allowances ----
/** Load allowances from CSV text: "wallet,amount" lines (amount in old $SB, decimals allowed); # lines and the header are skipped. */
export function loadAllowances(text, { mode = 'add', source = 'admin', oldDecimals = 6, note = null } = {}) {
  const rows = [], bad = [];
  for (const [i, ln] of String(text || '').split(/\r?\n/).entries()) {
    const l = ln.trim();
    if (!l || l.startsWith('#') || /^wallet\s*,/i.test(l)) continue;
    const [w, a] = l.split(',').map((x) => x.trim());
    const raw = toRaw(a, oldDecimals);
    if (!isAddress(w) || raw === null) { bad.push(i + 1); continue; }
    rows.push([w, raw]);
  }
  if (bad.length) return { status: 'rejected', reason: `lines that are not "wallet,amount": ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? '…' : ''}`, loaded: 0 };
  const keep = mode === 'snapshot' ? new Set(store.migrateAllowances().filter((r) => r.source !== 'snapshot').map((r) => r.wallet)) : new Set();
  let again = 0;   // deposits that were owed nothing until now: worked out again under the amount the admin just set
  store.db.exec('BEGIN');
  try {
    if (mode === 'replace') store.clearMigrateAllowances();
    if (mode === 'snapshot') store.clearSnapshotAllowances();
    for (const [w, raw] of rows) if (!keep.has(w)) { store.putMigrateAllowance(w, raw.toString(), source, note); if (source === 'admin') again += Number(store.forgetUnpaidPayouts(w)); }
    store.db.exec('COMMIT');
  } catch (e) { store.db.exec('ROLLBACK'); throw e; }
  if (again) kick();
  return { status: 'loaded', loaded: rows.length, wallets: store.migrateAllowanceCount(), ...(again && { deposits_again: again }) };
}
/**
 * On start: the snapshot file shipped with the site is loaded, and loaded again when the file has changed (each row keeps the file's hash).
 * Amounts the admin set are kept. A list the admin replaced whole is left alone, and so is any list once a swap has been recorded:
 * a later snapshot no longer holds what a wallet has already swapped, so it would be counted twice.
 */
export function seedSnapshot(oldDecimals = 6) {
  const file = cfg.swapSnapshotFile || new URL('../snapshots/migrate-snapshot.csv', import.meta.url);
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const tag = `file ${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  const have = store.migrateAllowances(), shipped = have.filter((r) => r.source === 'snapshot');
  if (have.length && (!shipped.length || shipped.every((r) => r.note === tag))) return null;
  if (have.length && store.migratePayoutCount() > 0) { console.log('swap: the snapshot file has changed, but swaps are already recorded; keeping the list in use'); return null; }
  const r = loadAllowances(text, { mode: 'snapshot', source: 'snapshot', oldDecimals, note: tag });
  console.log(r.status === 'loaded' ? `swap: snapshot loaded, ${r.loaded} wallets (${tag})` : `swap: snapshot file not loaded, ${r.reason}`);
  return r;
}
/**
 * Holders the snapshot left out: smart accounts (a program holds the tokens for one person's wallet) looked like pools. Each gets what it
 * held at the snapshot, once, and the deposits it had already made and was owed nothing for are worked out again. They then wait for approval.
 */
export const MISSED = [['VZjYbkQU57L8uJ5A6LttvUZ8mqRrYvhEpyJGm2QU1hA', 7_848_961_450_618n], ['uoXnefcthbD6yUy9ypap6KSeWbtuhjVKsWWuFhWyLBf', 739_591_488_379n],
  ['H9UU8ZqR4E1CmLLcFDREoq4XhK6MwiTbhxsp9j3ZFm6n', 4_637_278_567_795n]];
export function addMissed() {
  // one mark per wallet, so a later name can join the list; the old single mark covers the first two
  const key = (w) => `swap_missed:${w}`, first = store.getState('swap_missed_added') === '1' ? 2 : 0;
  const todo = MISSED.filter(([w], i) => i >= first && store.getState(key(w)) !== '1');
  if (!todo.length || !store.migrateAllowanceCount()) return 0;
  let n = 0;
  store.db.exec('BEGIN');
  try {
    for (const [w, amount] of todo) {
      store.setState(key(w), '1');
      if (store.migrateAllowance(w)) continue;   // the admin already set one
      store.putMigrateAllowance(w, amount.toString(), 'added', 'left out of the snapshot: smart account'); n++;
      const again = store.forgetUnpaidPayouts(w);
      console.log(`swap: ${w} added with ${amount} raw old; ${again} deposit(s) to work out again`);
    }
    store.db.exec('COMMIT');
  } catch (e) { store.db.exec('ROLLBACK'); throw e; }
  return n;
}
const sum = (xs) => xs.reduce((t, x) => t + BigInt(x), 0n);
/** Old $SB a wallet may still swap: its allowance less what it has swapped and what it deposited for the airdrop (net of refunds). */
export function remaining(wallet) {
  const allow = BigInt(store.migrateAllowance(wallet)?.amount || '0');
  const swapped = sum(store.migratePayoutsOf(wallet).filter((p) => p.state !== 'none').map((p) => p.old_amount));
  const dropDeps = sum(store.migrateDepositsOf(wallet).filter((d) => d.mode !== 'swap').map((d) => d.amount));
  const refunded = sum(store.migrateRefunds().filter((r) => r.wallet === wallet).map((r) => r.amount));
  const drop = dropDeps > refunded ? dropDeps - refunded : 0n;
  const left = allow - swapped - drop;
  return { allowance: allow, used: swapped + drop, left: left > 0n ? left : 0n };
}

/** A swap deposit was just recorded: work out what it pays, at once (no await in between, so two deposits can't both spend one allowance). */
export function enqueue(deposit, oldDecimals, newDecimals) {
  if (store.migratePayout(deposit.signature)) return store.migratePayout(deposit.signature);
  const { left } = remaining(deposit.wallet);
  const amt = BigInt(deposit.amount);
  const eligible = amt < left ? amt : left, over = amt - eligible;
  const pay = convert(eligible, oldDecimals, newDecimals);
  const cap = cfg.swapMaxPerPayout ? toRaw(cfg.swapMaxPerPayout, newDecimals) : null;
  const state = pay <= 0n ? 'none' : cfg.swapApproval ? 'approval' : cap !== null && pay > cap ? 'held' : 'pending';
  store.insertMigratePayout({ deposit: deposit.signature, wallet: deposit.wallet, old_amount: eligible.toString(), over: over.toString(), amount: pay.toString(), state });
  console.log(`swap: ${deposit.wallet} deposit ${deposit.signature.slice(0, 12)}… → pay ${pay} raw new${over > 0n ? `, ${over} raw old over its allowance (not paid)` : ''}${state === 'held' ? ', held: over SWAP_MAX_PER_PAYOUT' : ''}`);
  if (state === 'approval') ping(); else kick();
  return store.migratePayout(deposit.signature);
}

// ---- the admin's approval ----
let pingT = null;
/** One Telegram message for the swaps that came in over the last few seconds, not one each. */
function ping() {
  if (pingT) return;
  pingT = setTimeout(() => {
    pingT = null;
    const w = store.migratePayoutsIn(['approval']);
    if (w.length) notify(`${w.length} swap${w.length === 1 ? '' : 's'} waiting for your approval: https://shrincsbook.net/approve.html`).catch(() => {});
  }, cfg.swapPingMs);
  pingT.unref?.();
}
/** Approve payouts: [{deposit, amount}], the raw amount being the one the admin saw. Each is checked again before it is released. */
export function approve(list) {
  const newDec = mintCache?.decimals;
  if (newDec === undefined) return { status: 'rejected', reason: 'the new token has not been read from Solana yet. try again in a moment.', results: [] };
  const results = (Array.isArray(list) ? list : []).slice(0, 500).map((x) => {
    const deposit = String(x?.deposit || ''), p = store.migratePayout(deposit);
    if (!p) return { deposit, ok: false, reason: 'no such swap' };
    if (!['approval', 'rejected'].includes(p.state)) return { deposit, ok: false, reason: `already ${p.state}` };
    if (String(x.amount) !== p.amount) return { deposit, ok: false, reason: 'the amount changed since you looked. reload' };
    if (!fits(p, newDec)) return { deposit, ok: false, reason: 'more than this wallet is owed' };
    return { deposit, ok: store.moveMigratePayout(deposit, p.state, 'pending', Date.now()) };
  });
  const n = results.filter((r) => r.ok).length;
  if (n) { console.log(`swap: the admin approved ${n} payout(s)`); kick(); }
  return { status: 'done', approved: n, results };
}
/** Turn a waiting swap down: nothing is sent. It can still be approved later; the old $SB is refunded by hand. */
export function reject(deposit) {
  const ok = store.moveMigratePayout(String(deposit || ''), 'approval', 'rejected', null);
  if (ok) console.log(`swap: the admin turned down ${String(deposit).slice(0, 12)}…`);
  return ok ? { status: 'rejected_swap' } : { status: 'rejected', reason: 'only a waiting swap can be turned down.' };
}
/** The checklist: every wallet in the snapshot and how far it has got, plus wallets that sent $SB without being in it. */
export function holders(oldDecimals, ui) {
  const by = new Map(), get = (w) => by.get(w) || by.set(w, { allow: 0n, listed: false, sent: 0n, sending: 0n, waiting: 0n, down: 0n, stuck: 0n, over: 0n, drop: 0n, back: 0n, queued: 0n, tx: null, at: 0 }).get(w);
  for (const a of store.migrateAllowances()) { const e = get(a.wallet); e.allow = BigInt(a.amount); e.listed = true; }
  for (const d of store.migrateDeposits()) if (d.mode !== 'swap') get(d.wallet).drop += BigInt(d.amount);
  for (const d of store.unqueuedSwaps()) get(d.wallet).queued += BigInt(d.amount);
  for (const r of store.migrateRefunds()) get(r.wallet).back += BigInt(r.amount);
  const key = { sent: 'sent', pending: 'sending', sending: 'sending', approval: 'waiting', rejected: 'down', held: 'stuck', failed: 'stuck' };
  for (const p of store.migratePayouts()) {
    const e = get(p.wallet); e.over += BigInt(p.over);
    if (p.state === 'sent' && p.arrived !== null && p.arrived !== p.amount) e.stuck += 1n;
    if (key[p.state]) e[key[p.state]] += BigInt(p.old_amount);
    if (p.state === 'sent' && (p.sent_at || 0) >= e.at) { e.at = p.sent_at || 0; e.tx = p.tx; }
  }
  const rows = [...by].map(([wallet, e]) => {
    const drop = e.drop > e.back ? e.drop - e.back : 0n;
    const status = !e.listed ? 'outside' : e.stuck > 0n ? 'problem' : e.waiting > 0n ? 'waiting' : e.sending > 0n ? 'sending' : e.sent > 0n && e.sent >= e.allow ? 'done' : e.down > 0n ? 'turned_down'
      : e.sent > 0n ? 'part' : e.queued > 0n ? 'queued' : drop > 0n ? 'airdrop' : 'not_yet';
    return { wallet, status, n: e.allow, sent: e.sent, owed: ui(e.allow, oldDecimals), got: ui(e.sent, oldDecimals), left: ui(e.allow > e.sent ? e.allow - e.sent : 0n, oldDecimals), airdrop: ui(drop, oldDecimals), over: ui(e.over, oldDecimals), tx: e.tx, at: e.at || null };
  }).filter((r) => r.status !== 'outside' || r.over !== '0' || r.airdrop !== '0').sort((a, b) => (b.n > a.n ? 1 : b.n < a.n ? -1 : 0));
  const listed = rows.filter((r) => r.status !== 'outside'), owed = sum(listed.map((r) => r.n)), got = sum(listed.map((r) => r.sent));
  return { total: listed.length, done: listed.filter((r) => r.status === 'done').length, owed: ui(owed, oldDecimals), got: ui(got, oldDecimals), percent: owed > 0n ? Number(got * 10000n / owed) / 100 : 0,
    rows: rows.map(({ n, sent, ...r }) => r) };
}
/** What the approval page shows: what is waiting, with what each wallet held and has had, then the latest others. */
export async function approvals(oldDecimals, ui) {
  const m = configured() ? await newMint().catch(() => null) : null, dec = m?.decimals ?? 6;
  const row = (p) => {
    const dep = store.migrateDeposit(p.deposit), before = store.migratePayoutsOf(p.wallet).filter((x) => x.deposit !== p.deposit && ['pending', 'sending', 'sent', 'held', 'failed'].includes(x.state));
    return { deposit: p.deposit, wallet: p.wallet, state: p.state, sent_in: ui(dep?.amount || '0', oldDecimals), snapshot: ui(store.migrateAllowance(p.wallet)?.amount || '0', oldDecimals),
      paid_before: ui(sum(before.map((x) => x.old_amount)), oldDecimals), pays: ui(p.amount, dec), amount: p.amount, over: ui(p.over, oldDecimals), fits: fits(p, dec), tx: p.tx, arrived: p.arrived === null ? null : p.arrived === p.amount, error: p.error, at: p.created_at, approved_at: p.approved_at };
  };
  const all = store.migratePayouts().filter((p) => p.state !== 'none'), waiting = all.filter((p) => p.state === 'approval');
  return { live: live() && !!m, configured: configured(), paused: paused(), approval: cfg.swapApproval, decimals: dec, swap_wallet: swapWallet(), snapshot: cfg.swapSnapshotLabel,
    available: m ? ui(await walletBalance().catch(() => '0') || '0', dec) : null, waiting_total: ui(sum(waiting.map((p) => p.amount)), dec),
    dry: dry && { ...dry, need: ui(dry.need, dec), have: ui(dry.have, dec), short: BigInt(dry.have) < BigInt(dry.need) }, holders: holders(oldDecimals, ui), waiting: waiting.map(row), others: all.filter((p) => p.state !== 'approval').sort((a, b) => b.updated_at - a.updated_at).slice(0, 50).map(row) };
}

// ---- sending ----
export function buildPayout({ from, to, mint, tokenProgram, decimals, amount, blockhash, priority = cfg.swapPriority }) {
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = decimals;   // TransferChecked
  const ixs = [...tx.computeIxs(150_000, priority), tx.ataIdempotentIx(from, to, mint, tokenProgram),
    { program: tokenProgram, keys: [k(tx.ata(from, mint, tokenProgram), true), k(mint), k(tx.ata(to, mint, tokenProgram), true), k(from, false, true)], data }];
  return tx.compile(ixs, from, blockhash);
}
const sigOf = (raw) => b58encode(raw.subarray(1, 65));   // one signer: compact-u16 count (1 byte), then the signature

async function readBack(m) {
  for (const p of store.unreadPayouts()) {
    let t; try { t = await call('getTransaction', [p.tx, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]); } catch { return; }   // tried again next round
    if (!t?.meta || !(t.meta.postTokenBalances || []).some((b) => b.mint === m.mint && b.owner === p.wallet)) continue;   // not there, or no balances in the answer: read again later
    const of = (l) => (l || []).filter((b) => b.mint === m.mint && b.owner === p.wallet).reduce((s, b) => s + BigInt(b.uiTokenAmount?.amount || '0'), 0n);
    const got = of(t.meta.postTokenBalances) - of(t.meta.preTokenBalances);
    store.updateMigratePayout(p.deposit, { arrived: got.toString() });
    if (got !== BigInt(p.amount)) {
      setPaused(true); console.error(`swap: ${p.wallet} received ${got} raw, not ${p.amount} (${p.tx}). Swaps are paused.`);
      notify(`Swaps are paused: ${p.wallet} received a different amount than you approved. Look at https://shrincsbook.net/approve.html`).catch(() => {});
      return;
    }
  }
}
/**
 * A dry run of what every holder is still owed: Solana is asked whether each payout, built exactly as it would be sent, would go
 * through. Nothing is sent and nothing moves. Also: does the swap wallet hold enough tokens, and SOL for fees and new accounts?
 */
let dry = null;
export const dryRun = () => dry;
export async function startDryRun() {
  if (dry?.running) return dry;
  if (!configured()) return { error: 'set SWAP_MINT and SWAP_WALLET_SECRET first' };
  const m = await newMint(), from = swapWallet();
  const rows = store.migrateAllowances().map((a) => { const paid = sum(store.migratePayoutsOf(a.wallet).filter((p) => p.state === 'sent').map((p) => p.old_amount)), left = BigInt(a.amount) - paid; return { wallet: a.wallet, amount: convert(left > 0n ? left : 0n, oldDec, m.decimals) }; }).filter((r) => r.amount > 0n);
  const d = dry = { running: true, at: Date.now(), total: rows.length, done: 0, ok: 0, bad: [], need: sum(rows.map((r) => r.amount)).toString(), have: '0', sol: 0, sol_need: 0, new_accounts: 0 };
  (async () => {
    d.have = (await call('getTokenAccountBalance', [tx.ata(from, m.mint, m.tokenProgram), { commitment: 'confirmed' }]).catch(() => null))?.value?.amount || '0';
    d.sol = Number((await call('getBalance', [from, { commitment: 'confirmed' }]))?.value || 0);
    let rent = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const v = (await call('getMultipleAccounts', [rows.slice(i, i + 100).map((r) => tx.ata(r.wallet, m.mint, m.tokenProgram)), { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }]))?.value || [];
      d.new_accounts += v.filter((x) => !x).length;
    }
    rent = Number(await call('getMinimumBalanceForRentExemption', [182]).catch(() => 2_157_600)) || 2_157_600;
    d.sol_need = d.new_accounts * rent + rows.length * (5000 + Math.ceil(150_000 * cfg.swapPriority / 1e6)) + 1_000_000;
    for (const r of rows) {
      const raw = tx.unsigned(buildPayout({ from, to: r.wallet, mint: m.mint, tokenProgram: m.tokenProgram, decimals: m.decimals, amount: r.amount.toString(), blockhash: tx.SYSTEM }));
      let v = null, why = 'Solana did not answer';
      for (let k = 0; k < 4 && !v; k++) { try { v = (await call('simulateTransaction', [raw.toString('base64'), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]))?.value; } catch (e) { why = e.message; await new Promise((ok) => setTimeout(ok, 1500 * (k + 1))); } }
      if (v && !v.err) d.ok++; else d.bad.push({ wallet: r.wallet, reason: String(v ? JSON.stringify(v.err) : why).slice(0, 160) });
      d.done++;
      await new Promise((ok) => setTimeout(ok, cfg.swapDryGapMs));
    }
  })().catch((e) => { d.error = e.message; }).finally(() => { d.running = false; d.finished = Date.now(); });
  return d;
}

let working = false, again = false, lowWarned = 0, oldDec = 6;
const EXPIRED = (p) => ({ state: p.attempts >= 5 ? 'failed' : 'pending', error: 'expired without landing' });
/** The last check before signing: this wallet's payouts together, this one included, fit its allowance, and this one is 1:1. */
function fits(p, newDec) {
  const total = sum(store.migratePayoutsOf(p.wallet).filter((x) => x.state !== 'none').map((x) => x.old_amount));
  return total <= BigInt(store.migrateAllowance(p.wallet)?.amount || '0') && BigInt(p.amount) === convert(p.old_amount, oldDec, newDec) && BigInt(p.old_amount) <= BigInt(store.migrateDeposit(p.deposit)?.amount || '0');
}
export async function processPayouts() {
  if (working) { again = true; return { busy: true }; }
  working = true;
  const done = { checked: 0, sent: 0, confirmed: 0 };
  try {
    if (!configured()) return done;
    const key = swapKey(), m = await newMint();
    // 0) a deposit recorded as a swap whose payout was never queued (a restart in between)
    for (const d of store.unqueuedSwaps()) enqueue(d, oldDec, m.decimals);
    // 1) transactions already signed and broadcast: did they land, or did their blockhash expire?
    const sending = store.migratePayoutsIn(['sending']).slice(0, 200);
    if (sending.length) {
      // the height is read first, and from finalized blocks: once it is past a transaction's last valid block the transaction can no
      // longer land, so "not found" read after it is final. The other way round, one landing in between would be paid again.
      const height = await call('getBlockHeight', [{ commitment: 'finalized' }]);
      const st = (await call('getSignatureStatuses', [sending.map((p) => p.tx), { searchTransactionHistory: true }]))?.value;
      if (!Array.isArray(st) || st.length !== sending.length || !Number.isFinite(height)) throw new Error('incomplete answer about sent payouts; checking again shortly');
      for (const [i, p] of sending.entries()) {
        done.checked++;
        const s = st[i], sure = s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized');
        if (sure && !s.err) {
          if (!store.settleMigratePayout(p, { state: 'sent', sent_at: Date.now(), error: null })) continue;
          done.confirmed++; console.log(`swap: paid ${p.amount} raw new to ${p.wallet} in ${p.tx.slice(0, 12)}…`);
        } else if (s && s.err && s.confirmationStatus === 'finalized') {
          store.settleMigratePayout(p, { state: p.attempts >= 5 ? 'failed' : 'pending', error: `landed with an error: ${JSON.stringify(s.err).slice(0, 200)}` });
        } else if (!s && height > (p.last_valid || Infinity) + 20) store.settleMigratePayout(p, EXPIRED(p));   // 20 more blocks, for a node that answers late
      }
    }
    // each sent payout is read back: what the holder's balance of the new token really went up by
    await readBack(m);
    if (paused()) return done;
    // nothing goes out unapproved, whatever put it in the queue
    if (cfg.swapApproval) for (const p of store.migratePayoutsIn(['pending'])) if (!p.approved_at && store.moveMigratePayout(p.deposit, 'pending', 'approval', null)) ping();
    // 2) new payouts, oldest first, while the swap wallet holds enough
    const todo = store.migratePayoutsIn(['pending']).slice(0, 10);
    if (!todo.length) return done;
    const bal = await call('getTokenAccountBalance', [tx.ata(key.address, m.mint, m.tokenProgram), { commitment: 'confirmed' }]).catch(() => null);
    let have = BigInt(bal?.value?.amount || '0');
    for (const p of todo) {
      if (cfg.swapApproval && !p.approved_at) continue;
      if (BigInt(p.amount) > have) {
        if (Date.now() - lowWarned > 30 * 60_000) { lowWarned = Date.now(); console.error(`swap: the swap wallet ${key.address} holds ${have} raw of the new token, short of the next payout (${p.amount} raw). Top it up.`); }
        break;
      }
      if (!fits(p, m.decimals)) {
        store.updateMigratePayout(p.deposit, { state: 'held', error: 'does not match the wallet\'s allowance or deposit' });
        console.error(`swap: payout ${p.deposit.slice(0, 12)}… does not match its wallet's allowance or deposit; held`); continue;
      }
      const bh = (await call('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value;
      if (!bh?.blockhash || !Number.isFinite(bh.lastValidBlockHeight)) throw new Error('no blockhash');
      const msg = buildPayout({ from: key.address, to: p.wallet, mint: m.mint, tokenProgram: m.tokenProgram, decimals: m.decimals, amount: p.amount, blockhash: bh.blockhash });
      const raw = tx.withSignature(msg, key.address, key.privateKey), sig = sigOf(raw);
      // recorded before it is broadcast: from here this deposit is only paid again if this exact transaction expires unlanded
      if (!store.claimMigratePayout(p, { tx: sig, last_valid: bh.lastValidBlockHeight })) continue;   // another worker took it
      have -= BigInt(p.amount);
      try {
        await call('sendTransaction', [raw.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
        done.sent++;
      } catch (e) {
        // a refusal, a timeout or a dropped connection: any of them may still have gone out. Leave it 'sending'; step 1 settles it
        store.settleMigratePayout({ ...p, tx: sig }, { error: String(e.message).slice(0, 300) });
        console.error(`swap: payout ${p.deposit.slice(0, 12)}…: ${e.message}`);
        if (!e.rpc) break;
      }
    }
    return done;
  } finally {
    working = false;
    if (again) { again = false; setTimeout(() => processPayouts().catch((e) => console.error(`swap: ${e.message}`)), 500); }
  }
}
// two holders sent their $SB in before swaps existed, so it was marked for the airdrop. The operator moved them to the swap line
// (Dec 28, 2026): they are queued when swaps go live and wait for approval like every other swap.
const EARLY = [['8b7wycvBn27PhpGdFikq6akM2TQVEZhkNt9nZQgyDwVR', '1486415564502'], ['8iUWoHxP3ENrdFnGU38phGDee3QR6y9h3er3tq8pqyNH', '213480282160']];
/** Move those deposits to the swap line, once. One that has been refunded or already has a payout is left alone. */
export function moveEarly(list = EARLY) {
  let n = 0;
  for (const [wallet, amount] of list) {
    if (store.migrateRefunds().some((r) => r.wallet === wallet)) continue;
    const d = store.migrateDepositsOf(wallet).find((x) => x.amount === amount && x.mode !== 'swap' && !store.migratePayout(x.signature));
    if (d) { store.setMigrateDepositMode(d.signature, 'swap'); n++; console.log(`swap: the early deposit of ${amount} raw from ${wallet} is now in the swap line`); }
  }
  return n;
}
/** Admin: a wallet that chose the airdrop gets the instant swap instead. Its deposits leave the airdrop list and wait for approval. */
export function toSwap(wallet) {
  if (!live()) return { status: 'rejected', reason: 'swaps are not open' };
  if (store.migrateRefunds().some((r) => r.wallet === wallet)) return { status: 'rejected', reason: 'that wallet has been refunded, so check it by hand' };
  const deps = store.migrateDepositsOf(wallet).filter((d) => d.mode !== 'swap' && !store.migratePayout(d.signature));
  if (!deps.length) return { status: 'rejected', reason: 'that wallet has no airdrop deposits left' };
  for (const d of deps) { store.setMigrateDepositMode(d.signature, 'swap'); console.log(`swap: the admin moved ${wallet} deposit ${d.signature.slice(0, 12)}… from the airdrop to the swap line`); }
  kick();
  return { status: 'moved', deposits: deps.length };
}
let timer = null, kickT = null;
export function kick() { if (!timer) return; clearTimeout(kickT); kickT = setTimeout(() => processPayouts().catch((e) => console.error(`swap: ${e.message}`)), 1500); }
export function start(oldDecimals = 6) {
  oldDec = oldDecimals;
  seedSnapshot(oldDecimals);
  addMissed();
  if (store.getState('swap_early_moved') !== '1') { moveEarly(); if (EARLY.every(([w]) => store.migrateDepositsOf(w).length)) store.setState('swap_early_moved', '1'); }
  if (timer) return;
  if (!configured()) { if (cfg.swapMint || cfg.swapSecret) console.log('swap: not live (needs SWAP_MINT and a valid SWAP_WALLET_SECRET)'); return; }
  timer = setInterval(() => processPayouts().catch((e) => console.error(`swap: ${e.message}`)), cfg.swapTickMs);
  console.log(`swap: live, paying the new token ${cfg.swapMint} from ${swapWallet()}${paused() ? ' (paused)' : ''}`);
  kick();
}

/** Admin: send a held or failed payout again, or release a held one. */
export function retry(deposit) {
  const p = store.migratePayout(String(deposit || ''));
  if (!p) return { status: 'not_found', reason: 'no payout for that deposit.' };
  if (p.state === 'held' && mintCache && !fits(p, mintCache.decimals)) return { status: 'rejected', reason: 'that payout is more than the wallet is owed. set its allowance first.' };
  if (cfg.swapApproval && !p.approved_at && ['held', 'failed'].includes(p.state)) { store.moveMigratePayout(p.deposit, p.state, 'approval', null); ping(); return { status: 'needs_approval', payout: store.migratePayout(p.deposit) }; }
  if (!['held', 'failed'].includes(p.state)) return { status: 'rejected', reason: `that payout is ${p.state}; only held or failed ones can be sent again.` };
  store.updateMigratePayout(p.deposit, { state: 'pending', attempts: 0, error: null });
  kick();
  return { status: 'queued', payout: store.migratePayout(p.deposit) };
}

// ---- what the page and the admin see ----
let balCache = { at: 0, v: null };
async function walletBalance() {
  if (!configured()) return null;
  if (Date.now() - balCache.at < 60_000) return balCache.v;
  const m = await newMint();
  const b = await call('getTokenAccountBalance', [tx.ata(swapWallet(), m.mint, m.tokenProgram), { commitment: 'confirmed' }]).catch(() => null);
  balCache = { at: Date.now(), v: b?.value?.amount ?? '0' };
  return balCache.v;
}
export async function info(wallet, oldDecimals, ui) {
  const m = configured() ? await newMint().catch(() => null) : null;
  const dec = m?.decimals ?? 6;
  const all = store.migratePayouts();
  const out = {
    live: false, launched: isAddress(cfg.swapMint), configured: configured(), paused: paused(), approval: cfg.swapApproval, mint: cfg.swapMint || null, decimals: dec,
    swap_wallet: swapWallet(), snapshot: cfg.swapSnapshotLabel, snapshot_wallets: store.migrateAllowanceCount(),
    available: m ? ui(await walletBalance().catch(() => '0') || '0', dec) : null,
    totals: { paid: ui(sum(all.filter((p) => p.state === 'sent').map((p) => p.amount)), dec), payouts: all.filter((p) => p.state === 'sent').length,
      waiting: all.filter((p) => ['approval', 'pending', 'sending', 'held'].includes(p.state)).length },
  };
  // open to the public only while the swap wallet has tokens to pay with
  out.live = live() && !!m && Number(out.available) > 0;
  if (wallet && isAddress(wallet)) {
    const r = remaining(wallet);
    out.mine = {
      in_snapshot: !!store.migrateAllowance(wallet), allowance: ui(r.allowance, oldDecimals), used: ui(r.used, oldDecimals), left: ui(r.left, oldDecimals), left_raw: r.left.toString(),
      payouts: store.migratePayoutsOf(wallet).map((p) => ({ deposit: p.deposit, amount: ui(p.amount, dec), over: ui(p.over, oldDecimals), state: p.state, tx: p.state === 'sent' || p.state === 'sending' ? p.tx : null, at: Math.floor((p.sent_at || p.created_at) / 1000) })),
    };
  }
  return out;
}
const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
export function csv(ui, oldDecimals) {
  const dec = mintCache?.decimals ?? 6;
  return [['deposit', 'wallet', 'old_swapped', 'old_over_allowance', 'new_paid', 'new_raw', 'state', 'payout_tx', 'attempts', 'error', 'created', 'sent'].join(','),
    ...store.migratePayouts().map((p) => [p.deposit, p.wallet, ui(p.old_amount, oldDecimals), ui(p.over, oldDecimals), ui(p.amount, dec), p.amount, p.state, p.tx || '', p.attempts, p.error || '',
      new Date(p.created_at).toISOString(), p.sent_at ? new Date(p.sent_at).toISOString() : ''].map(cell).join(','))].join('\n') + '\n';
}
