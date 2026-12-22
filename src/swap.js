// Instant swap: a holder sends their old $SB to the migration wallet from /migrate (migrate.js records it from the chain),
// and this sends them the new token, 1:1, from the swap wallet (SWAP_WALLET_SECRET), within the wallet's allowance:
// its balance of the old token in the snapshot (snapshots/migrate-snapshot.csv) or an amount the admin set.
// Safety: a payout row is written before anything is signed, and the signed transaction's signature is stored before it
// is broadcast. A transaction is only ever replaced once its blockhash has expired without it landing, so a restart, a
// timeout or a second worker can never pay a deposit twice. Old $SB past the allowance is recorded as "over" and not paid.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { cfg } from './config.js';
import * as store from './db.js';
import { b58decode, b58encode, isAddress } from './solana.js';
import * as tx from './pumptx.js';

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
    keyCache = { privateKey, address: b58encode(pub) };
  } catch { console.error('swap: SWAP_WALLET_SECRET is not a valid Solana secret key (the value is not shown)'); }
  return keyCache;
}
export const swapWallet = () => swapKey()?.address || null;
export const paused = () => store.getState('swap_paused') === '1';
export const configured = () => cfg.swapEnabled && isAddress(cfg.swapMint) && !!swapKey();
export const live = () => configured() && !paused();
export function setPaused(on) { store.setState('swap_paused', on ? '1' : '0'); console.log(`swap: ${on ? 'paused' : 'resumed'} by the admin`); }

// ---- the new token ----
let mintCache = null;
export async function newMint() {
  if (mintCache && mintCache.mint === cfg.swapMint) return mintCache;
  const a = await call('getAccountInfo', [cfg.swapMint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  if (!a?.value) throw new Error('new token mint not found');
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
  store.db.exec('BEGIN');
  try {
    if (mode === 'replace') store.clearMigrateAllowances();
    if (mode === 'snapshot') store.clearSnapshotAllowances();
    for (const [w, raw] of rows) if (!keep.has(w)) store.putMigrateAllowance(w, raw.toString(), source, note);
    store.db.exec('COMMIT');
  } catch (e) { store.db.exec('ROLLBACK'); throw e; }
  return { status: 'loaded', loaded: rows.length, wallets: store.migrateAllowanceCount() };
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
  const state = pay <= 0n ? 'none' : cap !== null && pay > cap ? 'held' : 'pending';
  store.insertMigratePayout({ deposit: deposit.signature, wallet: deposit.wallet, old_amount: eligible.toString(), over: over.toString(), amount: pay.toString(), state });
  console.log(`swap: ${deposit.wallet} deposit ${deposit.signature.slice(0, 12)}… → pay ${pay} raw new${over > 0n ? `, ${over} raw old over its allowance (not paid)` : ''}${state === 'held' ? ', held: over SWAP_MAX_PER_PAYOUT' : ''}`);
  kick();
  return store.migratePayout(deposit.signature);
}

// ---- sending ----
export function buildPayout({ from, to, mint, tokenProgram, decimals, amount, blockhash, priority = cfg.swapPriority }) {
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = decimals;   // TransferChecked
  const ixs = [...tx.computeIxs(60_000, priority), tx.ataIdempotentIx(from, to, mint, tokenProgram),
    { program: tokenProgram, keys: [k(tx.ata(from, mint, tokenProgram), true), k(mint), k(tx.ata(to, mint, tokenProgram), true), k(from, false, true)], data }];
  return tx.compile(ixs, from, blockhash);
}
const sigOf = (raw) => b58encode(raw.subarray(1, 65));   // one signer: compact-u16 count (1 byte), then the signature

let working = false, again = false, lowWarned = 0;
export async function processPayouts() {
  if (working) { again = true; return { busy: true }; }
  working = true;
  const done = { checked: 0, sent: 0, confirmed: 0 };
  try {
    if (!configured()) return done;
    const key = swapKey(), m = await newMint();
    // 1) transactions already signed and broadcast: did they land, or did their blockhash expire?
    const sending = store.migratePayoutsIn(['sending']);
    if (sending.length) {
      const st = (await call('getSignatureStatuses', [sending.map((p) => p.tx), { searchTransactionHistory: true }]))?.value || [];
      let height = null;
      for (const [i, p] of sending.entries()) {
        done.checked++;
        const s = st[i];
        if (s && !s.err && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
          store.updateMigratePayout(p.deposit, { state: 'sent', sent_at: Date.now(), error: null }); done.confirmed++;
          console.log(`swap: paid ${p.amount} raw new to ${p.wallet} in ${p.tx.slice(0, 12)}…`);
        } else if (s && s.err) {
          store.updateMigratePayout(p.deposit, { state: p.attempts >= 5 ? 'failed' : 'pending', error: `landed with an error: ${JSON.stringify(s.err).slice(0, 200)}` });
        } else if (!s) {
          height ??= await call('getBlockHeight', [{ commitment: 'confirmed' }]);
          if (height > (p.last_valid || 0)) store.updateMigratePayout(p.deposit, { state: p.attempts >= 5 ? 'failed' : 'pending', error: 'expired without landing' });
        }
      }
    }
    if (paused()) return done;
    // 2) new payouts, oldest first, while the swap wallet holds enough
    const todo = store.migratePayoutsIn(['pending']).slice(0, 10);
    if (!todo.length) return done;
    const bal = await call('getTokenAccountBalance', [tx.ata(key.address, m.mint, m.tokenProgram), { commitment: 'confirmed' }]).catch(() => null);
    let have = BigInt(bal?.value?.amount || '0');
    for (const p of todo) {
      if (BigInt(p.amount) > have) {
        if (Date.now() - lowWarned > 30 * 60_000) { lowWarned = Date.now(); console.error(`swap: the swap wallet ${key.address} holds ${have} raw of the new token, short of the next payout (${p.amount} raw). Top it up.`); }
        break;
      }
      const bh = (await call('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value;
      const msg = buildPayout({ from: key.address, to: p.wallet, mint: m.mint, tokenProgram: m.tokenProgram, decimals: m.decimals, amount: p.amount, blockhash: bh.blockhash });
      const raw = tx.withSignature(msg, key.address, key.privateKey), sig = sigOf(raw);
      // recorded before it is broadcast: from here this deposit is only paid again if this exact transaction expires unlanded
      store.updateMigratePayout(p.deposit, { state: 'sending', tx: sig, last_valid: bh.lastValidBlockHeight, attempts: (p.attempts || 0) + 1, error: null });
      try {
        await call('sendTransaction', [raw.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
        done.sent++; have -= BigInt(p.amount);
      } catch (e) {
        // the node refused it (failed simulation): it was not broadcast, so it can be tried again
        if (e.rpc) store.updateMigratePayout(p.deposit, { state: (p.attempts || 0) + 1 >= 5 ? 'failed' : 'pending', error: String(e.message).slice(0, 300) });
        // a timeout or a dropped connection: it may have gone out. Leave it 'sending'; step 1 settles it once its blockhash expires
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
let timer = null, kickT = null;
export function kick() { if (!timer) return; clearTimeout(kickT); kickT = setTimeout(() => processPayouts().catch((e) => console.error(`swap: ${e.message}`)), 1500); }
export function start(oldDecimals = 6) {
  seedSnapshot(oldDecimals);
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
    live: live() && !!m, configured: configured(), paused: paused(), mint: cfg.swapMint || null, decimals: dec,
    swap_wallet: swapWallet(), snapshot: cfg.swapSnapshotLabel, snapshot_wallets: store.migrateAllowanceCount(),
    available: m ? ui(await walletBalance().catch(() => '0') || '0', dec) : null,
    totals: { paid: ui(sum(all.filter((p) => p.state === 'sent').map((p) => p.amount)), dec), payouts: all.filter((p) => p.state === 'sent').length,
      waiting: all.filter((p) => ['pending', 'sending', 'held'].includes(p.state)).length },
  };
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
