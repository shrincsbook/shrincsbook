// $SB migration deposits. Holders send their current $SB to the migration wallet (MIGRATION_WALLET) from /migrate.
// Nothing a browser says is trusted: every deposit is read back from the chain, and the amount is what the
// migration wallet actually received in that transaction. A scanner also watches the migration wallet's token
// account, so tokens sent there directly (not through the page) are recorded too.
// Refunds: $SB the migration wallet sends back to a wallet that deposited is recorded against that wallet (the scanner
// finds these by itself; the admin can also record one by signature or by hand). The airdrop is deposited minus refunded.
// Swap: while the instant swap is live (swap.js), a deposit is a swap unless the page asked for the airdrop, and the new
// token is sent at once. Deposits from before the swap, and airdrop ones, are paid by the airdrop after deposits close.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import * as store from './db.js';
import { b58decode, b58encode, isAddress } from './solana.js';
import * as swap from './swap.js';

const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

async function rpc(method, params) {
  const r = await fetch(cfg.solanaRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!r.ok) throw new Error(`solana rpc ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`solana rpc: ${j.error.message || 'error'}`);
  return j.result;
}

// ---- addresses: the migration wallet's associated token account is derived, not trusted from anyone ----
const P = 2n ** 255n - 19n;
const pow = (b, e) => { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
const inv = (x) => pow((x % P + P) % P, P - 2n);
const D = ((-121665n * inv(121666n)) % P + P) % P;
function onCurve(bytes) {
  const b = Uint8Array.from(bytes); b[31] &= 0x7f;
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  if (y >= P) return false;
  const y2 = y * y % P, u = (y2 - 1n + P) % P, v = (D * y2 + 1n) % P, x2 = u * inv(v) % P;
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}
export function findPda(seeds, programId) {
  const prog = b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Buffer.from([bump])); h.update(prog); h.update('ProgramDerivedAddress');
    const out = h.digest();
    if (!onCurve(out)) return b58encode(out);
  }
  throw new Error('no program address');
}
export const ataOf = (owner, mint, tokenProgram) => findPda([b58decode(owner), b58decode(tokenProgram), b58decode(mint)], ATA_PROGRAM);

// ---- the token being migrated ----
let mintCache = null;
export async function mintInfo() {
  if (mintCache) return mintCache;
  const a = await rpc('getAccountInfo', [cfg.migrateMint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const v = a?.value;
  if (!v) throw new Error('mint not found');
  mintCache = { mint: cfg.migrateMint, tokenProgram: v.owner, decimals: v.data?.parsed?.info?.decimals ?? 6 };
  return mintCache;
}
export const configured = () => isAddress(cfg.migrationWallet);
export function isOpen() {
  if (!cfg.migrateEnabled || !configured()) return false;
  const end = Date.parse(cfg.migrateEndsAt || '');
  return !(end && Date.now() > end);
}
export function ui(raw, dec) {
  const s = BigInt(raw).toString().padStart(dec + 1, '0');
  const whole = s.slice(0, -dec) || '0', frac = s.slice(-dec).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** A wallet's balance of the token, and the token account to send from (the biggest one). */
export async function balance(wallet) {
  const m = await mintInfo();
  const r = await rpc('getTokenAccountsByOwner', [wallet, { mint: m.mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const accts = (r?.value || []).map((a) => ({ address: a.pubkey, raw: BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount || '0') }))
    .sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  const total = accts.reduce((s, a) => s + a.raw, 0n);
  return { total, source: accts[0] || null, accounts: accts.length, ...m };
}

/** Everything the page needs to build the transfer: the token, where it goes, and a fresh blockhash. */
export async function prepare(wallet) {
  if (!isOpen()) return { status: 'closed', reason: 'deposits are not open.' };
  if (!isAddress(wallet)) return { status: 'rejected', reason: 'that is not a Solana wallet address.' };
  if (wallet === cfg.migrationWallet) return { status: 'rejected', reason: 'that is the migration wallet itself.' };
  const b = await balance(wallet);
  if (!b.source || b.source.raw === 0n) return { status: 'rejected', reason: 'this wallet holds no $SB.' };
  const bh = (await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value;
  return {
    status: 'ready', wallet, mint: b.mint, decimals: b.decimals, token_program: b.tokenProgram,
    source: b.source.address, source_raw: b.source.raw.toString(), total_raw: b.total.toString(), accounts: b.accounts,
    migration_wallet: cfg.migrationWallet, deposit_account: ataOf(cfg.migrationWallet, b.mint, b.tokenProgram),
    blockhash: bh?.blockhash, last_valid_block_height: bh?.lastValidBlockHeight,
  };
}

/** Read one transaction back from the chain and work out how $SB moved for the migration wallet in it.
 *  In: the amount is what the migration wallet's balance went up by; the depositor is the wallet whose balance went
 *  down the most (their balance before and after is kept as well, "what they held").
 *  Out: the amount is what left the migration wallet, up to what the wallet that gained the most received. */
async function readMove(signature) {
  const tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  if (!tx) return { status: 'pending' };
  if (tx.meta?.err) return { status: 'failed', reason: 'that transaction failed on chain, so nothing moved.' };
  const mint = cfg.migrateMint, sums = new Map();
  const add = (list, k) => {
    for (const t of list || []) {
      if (t.mint !== mint || !t.owner) continue;
      const e = sums.get(t.owner) || { pre: 0n, post: 0n };
      e[k] += BigInt(t.uiTokenAmount?.amount || '0'); sums.set(t.owner, e);
    }
  };
  add(tx.meta?.preTokenBalances, 'pre'); add(tx.meta?.postTokenBalances, 'post');
  const mine = sums.get(cfg.migrationWallet);
  const delta = mine ? mine.post - mine.pre : 0n;
  if (delta > 0n) {
    let from = null, drop = 0n;
    for (const [owner, e] of sums) if (owner !== cfg.migrationWallet && e.pre - e.post > drop) { drop = e.pre - e.post; from = owner; }
    if (!from) return { status: 'none', reason: 'could not tell who sent it.' };
    const f = sums.get(from);
    return { status: 'deposit', deposit: { signature, wallet: from, amount: delta.toString(), held_before: f.pre.toString(), held_after: f.post.toString(), slot: tx.slot, block_time: tx.blockTime || null } };
  }
  if (delta < 0n) {
    let to = null, rise = 0n;
    for (const [owner, e] of sums) if (owner !== cfg.migrationWallet && e.post - e.pre > rise) { rise = e.post - e.pre; to = owner; }
    if (!to) return { status: 'none', reason: '$SB left the migration wallet but no wallet received it.' };
    const amt = -delta < rise ? -delta : rise;
    return { status: 'outgoing', out: { signature, wallet: to, amount: amt.toString(), slot: tx.slot, block_time: tx.blockTime || null } };
  }
  return { status: 'none', reason: 'that transaction did not send $SB to the migration wallet.' };
}
export async function readDeposit(signature) {
  const r = await readMove(signature);
  if (r.status === 'outgoing') return { status: 'none', reason: 'that transaction sent $SB out of the migration wallet, not in.', out: r.out };
  return r;
}

/** Record a deposit from its signature (the page calls this right after the wallet sends it). `want` is what the page asked
 *  for, 'swap' or 'airdrop'; a deposit found by the scanner is a swap while swaps are live. */
export async function record(signature, source = 'page', want = null) {
  if (typeof signature !== 'string' || b58decode(signature)?.length !== 64) return { status: 'rejected', reason: 'that is not a transaction signature.' };
  const have = store.migrateDeposit(signature);
  if (have) return { status: 'recorded', deposit: have, payout: store.migratePayout(signature), already: true };
  if (!configured()) return { status: 'closed', reason: 'deposits are not open.' };
  const r = await readDeposit(signature);
  if (r.status !== 'deposit') return r;
  const mode = want === 'airdrop' || !swap.configured() ? 'airdrop' : 'swap';   // while swaps are paused a swap still joins the line, and waits
  let newDec = null;
  if (mode === 'swap') newDec = (await swap.newMint().catch(() => null))?.decimals ?? null;
  const oldDec = mode === 'swap' ? (await mintInfo()).decimals : null;   // read first: from here on nothing waits, so the deposit and its payout are written together
  if (store.migrateDeposit(signature)) return { status: 'recorded', deposit: store.migrateDeposit(signature), payout: store.migratePayout(signature), already: true };
  store.insertMigrateDeposit({ ...r.deposit, source });
  store.setMigrateDepositMode(signature, mode);
  console.log(`migrate: ${r.deposit.wallet} deposited ${r.deposit.amount} raw (${source}, ${mode}) in ${signature.slice(0, 12)}…`);
  const dep = store.migrateDeposit(signature);
  const payout = mode === 'swap' && newDec !== null ? swap.enqueue(dep, oldDec, newDec) : null;   // the new token could not be read just now: swap.js queues it on its next round
  return { status: 'recorded', deposit: dep, payout };
}

// ---- refunds ----
const validSig = (x) => typeof x === 'string' && b58decode(x)?.length === 64;
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
function saveRefund(out, source, note) {
  if (!store.migrateDepositsOf(out.wallet).length) return { status: 'not_depositor', reason: `${short(out.wallet)} never deposited, so that is not a refund.`, out };
  store.insertMigrateRefund({ id: out.signature, ...out, source, note });
  console.log(`migrate: refunded ${out.amount} raw to ${out.wallet} (${source}) in ${out.signature.slice(0, 12)}…`);
  return { status: 'recorded', refund: store.migrateRefund(out.signature) };
}
/** Record a refund from the signature of the transaction that sent $SB back from the migration wallet. */
export async function recordRefund(signature, { source = 'admin', note = null, wallet = null } = {}) {
  if (!validSig(signature)) return { status: 'rejected', reason: 'that is not a transaction signature.' };
  const have = store.migrateRefund(signature);
  if (have) return { status: 'recorded', refund: have, already: true };
  if (store.migrateDeposit(signature)) return { status: 'rejected', reason: 'that transaction is a deposit, not a refund.' };
  if (!configured()) return { status: 'closed', reason: 'MIGRATION_WALLET is not set.' };
  const r = await readMove(signature);
  if (r.status === 'deposit') return { status: 'rejected', reason: 'that transaction sent $SB into the migration wallet, not out.' };
  if (r.status !== 'outgoing') return r;
  if (wallet && wallet !== r.out.wallet) return { status: 'rejected', reason: `that transaction sent $SB to ${short(r.out.wallet)}, not to ${short(wallet)}.` };
  return saveRefund(r.out, source, note);
}
/** A refund entered by hand: for one paid from another wallet, or in another way. Nothing on chain is checked. */
export async function manualRefund({ wallet, amount, signature = null, note = null }) {
  if (!isAddress(wallet)) return { status: 'rejected', reason: 'that is not a Solana wallet address.' };
  if (!store.migrateDepositsOf(wallet).length) return { status: 'not_depositor', reason: `${short(wallet)} never deposited.` };
  if (signature && !validSig(signature)) return { status: 'rejected', reason: 'that is not a transaction signature.' };
  if (signature && (store.migrateRefund(signature) || store.migrateDeposit(signature))) return { status: 'rejected', reason: 'that signature is already recorded.' };
  const dec = (mintCache || await mintInfo().catch(() => null))?.decimals ?? 6;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(amount ?? '').trim().replace(/,/g, ''));
  if (!m || (m[2] || '').length > dec) return { status: 'rejected', reason: `amount must be a number of $SB with up to ${dec} decimals.` };
  const raw = BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
  if (raw <= 0n) return { status: 'rejected', reason: 'amount must be more than 0.' };
  const id = signature || `manual-${crypto.randomBytes(6).toString('hex')}`;
  store.insertMigrateRefund({ id, wallet, amount: raw.toString(), signature, source: 'manual', note });
  console.log(`migrate: refund of ${raw} raw to ${wallet} entered by hand (${id.slice(0, 16)})`);
  return { status: 'recorded', refund: store.migrateRefund(id) };
}
export function undoRefund(id) {
  const r = store.migrateRefund(String(id || ''));
  if (!r) return { status: 'not_found', reason: 'no refund with that id or signature.' };
  store.deleteMigrateRefund(r.id);
  console.log(`migrate: refund ${r.id.slice(0, 16)} to ${r.wallet} removed by the admin`);
  return { status: 'removed', refund: r };
}

/** Catch deposits sent straight to the migration wallet: walk its token account's new transactions. */
let scanning = false;
export async function scan() {
  if (scanning || !configured()) return { scanned: 0, added: 0 };
  scanning = true;
  try {
    const m = await mintInfo();
    const acct = ataOf(cfg.migrationWallet, m.mint, m.tokenProgram);
    const until = store.getState('migrate_scan_until') || undefined;
    const sigs = []; let before;
    for (let page = 0; page < 20; page++) {
      const r = await rpc('getSignaturesForAddress', [acct, { limit: 1000, ...(before ? { before } : {}), ...(until ? { until } : {}), commitment: 'confirmed' }]);
      if (!r?.length) break;
      sigs.push(...r); before = r[r.length - 1].signature;
      if (r.length < 1000) break;
    }
    let added = 0, refunds = 0;
    for (const s of sigs.slice().reverse()) {
      if (s.err || store.migrateDeposit(s.signature) || store.migrateRefund(s.signature)) continue;
      const r = await record(s.signature, 'scan').catch((e) => ({ status: 'error', reason: e.message }));
      if (r.status === 'recorded' && !r.already) added++;
      if (r.out) {   // $SB sent out of the migration wallet: a refund if it went to a depositor
        const f = saveRefund(r.out, 'scan', null);
        if (f.status === 'recorded') refunds++;
        else console.log(`migrate: ${r.out.amount} raw sent from the migration wallet to ${r.out.wallet}, not a depositor, so not counted (${s.signature.slice(0, 12)}…)`);
      }
      if (r.status === 'pending' || r.status === 'error') return { scanned: sigs.length, added, refunds, stopped: s.signature };   // retry from here next time
    }
    if (sigs.length) store.setState('migrate_scan_until', sigs[0].signature);
    return { scanned: sigs.length, added, refunds };
  } finally { scanning = false; }
}
let timer = null;
export function startScanner() {
  if (timer || !configured()) return;
  const tick = () => scan().catch((e) => console.error(`migrate scan: ${e.message}`));
  setTimeout(tick, 15_000);
  timer = setInterval(tick, cfg.migrateScanMs);
  console.log(`migrate: watching deposits to ${cfg.migrationWallet}`);
  mintInfo().then((m) => swap.start(m.decimals)).catch(() => swap.start(6));
}

/** Per-wallet totals (what the airdrop of the new token is built from): deposited minus refunded, never below 0. */
export function summary() {
  const rows = store.migrateDeposits(), refs = store.migrateRefunds();
  const by = new Map();
  const get = (w, d) => by.get(w) || by.set(w, { wallet: w, deposited: 0n, refunded: 0n, deposits: 0, refunds: 0, held_before: d?.held_before ?? '0', first_at: d?.block_time ?? null, last_at: d?.block_time ?? null, signatures: [], refund_ids: [] }).get(w);
  for (const d of rows) {
    if (d.mode === 'swap') continue;   // paid by the instant swap, not the airdrop
    const e = get(d.wallet, d);
    e.deposited += BigInt(d.amount); e.deposits++; e.signatures.push(d.signature);
    if ((d.block_time || 0) < (e.first_at || Infinity)) { e.first_at = d.block_time; e.held_before = d.held_before; }
    if ((d.block_time || 0) > (e.last_at || 0)) e.last_at = d.block_time;
  }
  for (const r of refs) { const e = get(r.wallet); e.refunded += BigInt(r.amount); e.refunds++; e.refund_ids.push(r.id); }
  for (const e of by.values()) { e.total = e.deposited > e.refunded ? e.deposited - e.refunded : 0n; }
  const wallets = [...by.values()].sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
  const sum = (k) => wallets.reduce((t, w) => t + w[k], 0n);
  return { wallets, deposits: rows.filter((d) => d.mode !== 'swap').length, swaps: rows.filter((d) => d.mode === 'swap').length, refunds: refs.length, total: sum('total'), deposited: sum('deposited'), refunded: sum('refunded') };
}
export async function status(wallet) {
  const s = summary(), m = mintCache || (configured() ? await mintInfo().catch(() => null) : null);
  const dec = m?.decimals ?? 6;
  const out = {
    open: isOpen(), configured: configured(), mint: cfg.migrateMint, decimals: dec, ends_at: cfg.migrateEndsAt || null, help_url: cfg.migrateHelpUrl,
    migration_wallet: configured() ? cfg.migrationWallet : null,
    deposit_account: configured() && m ? ataOf(cfg.migrationWallet, m.mint, m.tokenProgram) : null,
    totals: { wallets: s.wallets.filter((w) => w.total > 0n).length, deposits: s.deposits, amount: ui(s.total, dec), refunds: s.refunds, refunded: ui(s.refunded, dec),
      swaps: s.swaps, swapped: ui(store.migrateDeposits().filter((d) => d.mode === 'swap').reduce((t, d) => t + BigInt(d.amount), 0n), dec) },
  };
  if (wallet && isAddress(wallet)) {
    const mine = store.migrateDepositsOf(wallet), refs = store.migrateRefunds().filter((r) => r.wallet === wallet);
    const dep = mine.filter((d) => d.mode !== 'swap').reduce((t, d) => t + BigInt(d.amount), 0n), back = refs.reduce((t, r) => t + BigInt(r.amount), 0n);
    out.mine = {
      total: ui(dep > back ? dep - back : 0n, dec), deposited: ui(dep, dec), refunded: ui(back, dec),
      deposits: mine.map((d) => ({ signature: d.signature, amount: ui(d.amount, dec), at: d.block_time, mode: d.mode || 'airdrop' })),
      refunds: refs.map((r) => ({ signature: r.signature, amount: ui(r.amount, dec), at: r.block_time || Math.floor(r.recorded_at / 1000) })),
    };
  }
  out.swap = await swap.info(wallet, dec, ui).catch((e) => ({ live: false, error: e.message }));
  return out;
}
const iso = (t) => (t ? new Date(t * 1000).toISOString() : '');
// CSV cells: quote when needed, and keep spreadsheet apps from reading a cell as a formula
const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
const line = (a) => a.map(cell).join(',');
export function csv(per = 'wallet') {
  const dec = mintCache?.decimals ?? 6;
  if (per === 'deposit') {
    return [line(['signature', 'wallet', 'amount', 'held_before', 'held_after', 'amount_raw', 'slot', 'time', 'source', 'mode']),
      ...store.migrateDeposits().map((d) => line([d.signature, d.wallet, ui(d.amount, dec), ui(d.held_before, dec), ui(d.held_after, dec), d.amount, d.slot, iso(d.block_time), d.source, d.mode || 'airdrop']))].join('\n') + '\n';
  }
  if (per === 'payout') return swap.csv(ui, dec);
  if (per === 'refund') {
    return [line(['id', 'wallet', 'amount', 'amount_raw', 'signature', 'time', 'source', 'note', 'recorded']),
      ...store.migrateRefunds().map((r) => line([r.id, r.wallet, ui(r.amount, dec), r.amount, r.signature || '', iso(r.block_time), r.source, r.note || '', new Date(r.recorded_at).toISOString()]))].join('\n') + '\n';
  }
  // with a snapshot loaded, the airdrop is capped like the swap: the wallet's allowance less what it swapped; the rest is "over"
  const capped = store.migrateAllowanceCount() > 0;
  const pay = (w) => { if (!capped) return w.total; const left = BigInt(store.migrateAllowance(w.wallet)?.amount || '0') - store.migratePayoutsOf(w.wallet).filter((p) => p.state !== 'none').reduce((t, p) => t + BigInt(p.old_amount), 0n); return left <= 0n ? 0n : w.total < left ? w.total : left; };
  return [line(['wallet', 'airdrop', 'airdrop_raw', 'deposited', 'refunded', 'deposits', 'refunds', 'held_before_first_deposit', 'first_deposit', 'last_deposit', 'signatures', 'refund_ids', 'over_snapshot']),
    ...summary().wallets.map((w) => line([w.wallet, ui(pay(w), dec), pay(w).toString(), ui(w.deposited, dec), ui(w.refunded, dec), w.deposits, w.refunds, ui(w.held_before, dec), iso(w.first_at), iso(w.last_at), w.signatures.join(' '), w.refund_ids.join(' '), ui(w.total - pay(w), dec)]))].join('\n') + '\n';
}
