// $SB migration deposits. Holders send their current $SB to the migration wallet (MIGRATION_WALLET) from /migrate.
// Nothing a browser says is trusted: every deposit is read back from the chain, and the amount is what the
// migration wallet actually received in that transaction. A scanner also watches the migration wallet's token
// account, so tokens sent there directly (not through the page) are recorded too.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import * as store from './db.js';
import { b58decode, b58encode, isAddress } from './solana.js';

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

/** Read one transaction back from the chain and work out the deposit in it, if any.
 *  The amount is what the migration wallet's balance of the token went up by; the depositor is the wallet whose
 *  balance went down the most. Their balance before and after is kept as well ("what they held"). */
export async function readDeposit(signature) {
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
  const got = mine ? mine.post - mine.pre : 0n;
  if (got <= 0n) return { status: 'none', reason: 'that transaction did not send $SB to the migration wallet.' };
  let from = null, drop = 0n;
  for (const [owner, e] of sums) if (owner !== cfg.migrationWallet && e.pre - e.post > drop) { drop = e.pre - e.post; from = owner; }
  if (!from) return { status: 'none', reason: 'could not tell who sent it.' };
  const s = sums.get(from);
  return { status: 'deposit', deposit: { signature, wallet: from, amount: got.toString(), held_before: s.pre.toString(), held_after: s.post.toString(), slot: tx.slot, block_time: tx.blockTime || null } };
}

/** Record a deposit from its signature (the page calls this right after the wallet sends it). */
export async function record(signature, source = 'page') {
  if (typeof signature !== 'string' || b58decode(signature)?.length !== 64) return { status: 'rejected', reason: 'that is not a transaction signature.' };
  const have = store.migrateDeposit(signature);
  if (have) return { status: 'recorded', deposit: have, already: true };
  if (!configured()) return { status: 'closed', reason: 'deposits are not open.' };
  const r = await readDeposit(signature);
  if (r.status !== 'deposit') return r;
  store.insertMigrateDeposit({ ...r.deposit, source });
  console.log(`migrate: ${r.deposit.wallet} deposited ${r.deposit.amount} raw (${source}) in ${signature.slice(0, 12)}…`);
  return { status: 'recorded', deposit: store.migrateDeposit(signature) };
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
    let added = 0;
    for (const s of sigs.slice().reverse()) {
      if (s.err || store.migrateDeposit(s.signature)) continue;
      const r = await record(s.signature, 'scan').catch((e) => ({ status: 'error', reason: e.message }));
      if (r.status === 'recorded' && !r.already) added++;
      if (r.status === 'pending' || r.status === 'error') return { scanned: sigs.length, added, stopped: s.signature };   // retry from here next time
    }
    if (sigs.length) store.setState('migrate_scan_until', sigs[0].signature);
    return { scanned: sigs.length, added };
  } finally { scanning = false; }
}
let timer = null;
export function startScanner() {
  if (timer || !configured()) return;
  const tick = () => scan().catch((e) => console.error(`migrate scan: ${e.message}`));
  setTimeout(tick, 15_000);
  timer = setInterval(tick, cfg.migrateScanMs);
  console.log(`migrate: watching deposits to ${cfg.migrationWallet}`);
}

/** Per-wallet totals (what the airdrop of the new token is built from). */
export function summary() {
  const rows = store.migrateDeposits();
  const by = new Map();
  for (const d of rows) {
    const e = by.get(d.wallet) || { wallet: d.wallet, total: 0n, deposits: 0, held_before: d.held_before, first_at: d.block_time, last_at: d.block_time, signatures: [] };
    e.total += BigInt(d.amount); e.deposits++; e.signatures.push(d.signature);
    if ((d.block_time || 0) < (e.first_at || Infinity)) { e.first_at = d.block_time; e.held_before = d.held_before; }
    if ((d.block_time || 0) > (e.last_at || 0)) e.last_at = d.block_time;
    by.set(d.wallet, e);
  }
  const wallets = [...by.values()].sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
  return { wallets, deposits: rows.length, total: wallets.reduce((s, w) => s + w.total, 0n) };
}
export async function status(wallet) {
  const s = summary(), m = mintCache || (configured() ? await mintInfo().catch(() => null) : null);
  const dec = m?.decimals ?? 6;
  const out = {
    open: isOpen(), configured: configured(), mint: cfg.migrateMint, decimals: dec, ends_at: cfg.migrateEndsAt || null, help_url: cfg.migrateHelpUrl,
    migration_wallet: configured() ? cfg.migrationWallet : null,
    deposit_account: configured() && m ? ataOf(cfg.migrationWallet, m.mint, m.tokenProgram) : null,
    totals: { wallets: s.wallets.length, deposits: s.deposits, amount: ui(s.total, dec) },
  };
  if (wallet && isAddress(wallet)) {
    const mine = store.migrateDeposits().filter((d) => d.wallet === wallet);
    out.mine = { total: ui(mine.reduce((t, d) => t + BigInt(d.amount), 0n), dec), deposits: mine.map((d) => ({ signature: d.signature, amount: ui(d.amount, dec), at: d.block_time })) };
  }
  return out;
}
const iso = (t) => (t ? new Date(t * 1000).toISOString() : '');
export function csv(per = 'wallet') {
  const dec = mintCache?.decimals ?? 6;
  if (per === 'deposit') {
    const rows = store.migrateDeposits();
    return ['signature,wallet,amount,held_before,held_after,amount_raw,slot,time,source',
      ...rows.map((d) => [d.signature, d.wallet, ui(d.amount, dec), ui(d.held_before, dec), ui(d.held_after, dec), d.amount, d.slot, iso(d.block_time), d.source].join(','))].join('\n') + '\n';
  }
  return ['wallet,total_deposited,total_deposited_raw,deposits,held_before_first_deposit,first_deposit,last_deposit,signatures',
    ...summary().wallets.map((w) => [w.wallet, ui(w.total, dec), w.total.toString(), w.deposits, ui(w.held_before, dec), iso(w.first_at), iso(w.last_at), w.signatures.join(' ')].join(','))].join('\n') + '\n';
}
