// SHRINCSBOOK's own launchpad: launch a pump.fun coin, and SHRINCSBOOK paints its logo into its own
// SHRINCSnet block, every pixel a transaction signed with post-quantum SHRINCS keys.
// It also takes over the coins launched on useshrincs.fun, whose painting stopped, and paints the ones
// still waiting, oldest first.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import { db } from './db.js';
import * as store from './db.js';
import { fetchCoins, blocked } from './shrincs.js';
import { EventEmitter } from 'node:events';
import { buildPaint, coinKey, fuelNeed, feePlan, validArt, COLORS, RATES, DIGITS, ROWS, COLS, TXS } from './paint.js';
import { newMint, metadataUri, jupiterSwap, tipAccounts, rpc, fail, quoteInfo, b58encode } from './pump.js';
import { compile, computeIxs, createV2Ix, withSignature, splitTx, unsigned, ataIdempotentIx, buyExactQuoteInV3Ix, transferIx, BUYBACK, TOKEN, TOKEN_2022, WBTC, holderRewardsOf, feeSharingIxs } from './pumptx.js';
import { isAddress, verifySignature } from './solana.js';

// ---------- storage ----------
db.exec(`CREATE TABLE IF NOT EXISTS pad_coins (
  mint TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL, description TEXT, links TEXT,
  image TEXT, pair TEXT NOT NULL, art TEXT NOT NULL, deployer TEXT, sig TEXT, source TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, confirmed_at INTEGER,
  paint_status TEXT NOT NULL DEFAULT 'none', line_at INTEGER, attempt INTEGER NOT NULL DEFAULT 0,
  paint TEXT, fuel_watch_at INTEGER, updated_at INTEGER NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS pad_coins_line ON pad_coins (paint_status, line_at)');
if (!db.prepare('PRAGMA table_info(pad_coins)').all().some((c) => c.name === 'fee_split')) db.exec('ALTER TABLE pad_coins ADD COLUMN fee_split TEXT');
// a coin launched together with its own AI agent: the agent's handle, linked once both are live
if (!db.prepare('PRAGMA table_info(pad_coins)').all().some((c) => c.name === 'agent')) db.exec('ALTER TABLE pad_coins ADD COLUMN agent TEXT');
// a coin launched elsewhere and brought here (an Etchy Rune): where it trades, its Rune
if (!db.prepare('PRAGMA table_info(pad_coins)').all().some((c) => c.name === 'extra')) db.exec('ALTER TABLE pad_coins ADD COLUMN extra TEXT');
db.exec('CREATE TABLE IF NOT EXISTS pad_images (mint TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL)');
db.exec(`CREATE TABLE IF NOT EXISTS pad_txs (mint TEXT NOT NULL, attempt INTEGER NOT NULL, seq INTEGER NOT NULL,
  role TEXT NOT NULL, txid TEXT NOT NULL, hex TEXT NOT NULL, PRIMARY KEY (mint, attempt, seq))`);

export const padBus = new EventEmitter(); // 'pad' { event, coin }
const bus = padBus;
const now = () => Date.now();
const j = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const getCoin = (mint) => db.prepare('SELECT * FROM pad_coins WHERE mint = ?').get(mint);
function setCoin(mint, f) {
  const keys = Object.keys(f);
  const vals = keys.map((k) => (k === 'paint' || k === 'links') && f[k] && typeof f[k] === 'object' ? JSON.stringify(f[k]) : f[k]);
  db.prepare(`UPDATE pad_coins SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE mint = ?`).run(...vals, now(), mint);
}
const setPaint = (mint, patch) => { const c = getCoin(mint); setCoin(mint, { paint: { ...j(c.paint, {}), ...patch } }); };

// ---------- chain (SHRINCSnet explorer, Esplora-style) ----------
async function api(path, opts = {}) {
  const r = await fetch(cfg.api + path, { ...opts, headers: { 'user-agent': 'shrincsbook/0.3', ...(opts.headers || {}) }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${path} ${r.status}: ${body.slice(0, 200)}`), { status: r.status, body });
  return body;
}
const tip = async () => Number(await api('/blocks/tip/height'));
const utxosOf = async (addr) => JSON.parse(await api(`/address/${addr}/utxo`));
const txStatus = async (txid) => JSON.parse(await api(`/tx/${txid}/status`));
const broadcast = async (hex) => (await api('/tx', { method: 'POST', body: hex, headers: { 'content-type': 'text/plain' } })).trim();

// ---------- the paint secret: from PAINT_SECRET, else derived from the inscription wallet's key ----------
let secret = null;
export function initSecret(walletKeyHex) {
  secret = cfg.paintSecret ? Buffer.from(cfg.paintSecret) : crypto.createHash('sha256').update(`shrincsbook paint keys|${walletKeyHex}`).digest();
}
export const paintSecret = () => secret;
const fuelAddress = (mint, attempt) => coinKey(secret, mint, attempt).address;

// ---------- public shapes ----------
const shortAddr = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : null);
function placeOf(c) {
  if (c.paint_status !== 'queued') return null;
  return db.prepare("SELECT COUNT(*) AS n FROM pad_coins WHERE paint_status = 'queued' AND line_at < ?").get(c.line_at).n + 1;
}
export function publicCoin(c, { full = false } = {}) {
  if (!c) return null;
  const p = j(c.paint, {});
  const out = {
    mint: c.mint, name: c.name, symbol: c.symbol, description: c.description || '', links: j(c.links, {}),
    image: `/api/pad/img/${c.mint}`, pair: c.pair, route: c.pair === 'btc' ? 'holders' : c.pair === 'etchy' ? 'etchy' : 'deployer', fee_split: j(c.fee_split, null),
    deployer: c.deployer, deployer_short: shortAddr(c.deployer), source: c.source, created_at: c.created_at,
    agent: (store.agentByMint(c.mint) || {}).id || null,
    venue: c.source === 'etchy' ? 'etchy' : 'pump',
    pump_url: c.source === 'etchy' ? etchyUrl(c.mint) : `https://pump.fun/coin/${c.mint}`, solscan: `https://solscan.io/token/${c.mint}`,
    ...(c.source === 'etchy' && { etchy: { url: etchyUrl(c.mint), ...j(c.extra, {}) } }),
    art: c.art,
    paint: { status: c.paint_status, place: placeOf(c), height: p.height || null, block_hash: p.block_hash || null, first_index: p.first_index ?? null,
      painted_at: p.painted_at || null, by: p.by || null, txs: TXS, split_txid: p.split_txid || null, first_txid: p.first_txid || null, stage_at: p.stage_at || null, error: p.error || null,
      explorer: p.block_hash ? `${cfg.explorer}/block/${p.block_hash}` : null },
  };
  if (full && secret && !['painted'].includes(c.paint_status)) {
    out.paint.fuel = fuelAddress(c.mint, c.attempt);
    out.paint.fuel_need = fuelNeed(c.art);
    out.paint.fuel_sats = p.fuel_sats ?? null;
    out.paint.faucet = `${cfg.faucetUrl}/?address=${out.paint.fuel}`;
  }
  if (full) {
    const plan = feePlan(c.art);
    out.plan = { base: plan.base, rows: plan.rows.map((r) => ({ rate: r.rate, boost_fee: r.boostFee })), sats: plan.total };
  }
  return out;
}

export function listCoins({ sort = 'newest', q = '', limit = 60, offset = 0 } = {}) {
  const where = ["status = 'live'"], args = [];
  if (q) { where.push('(name LIKE ? OR symbol LIKE ? OR mint = ?)'); args.push(`%${q}%`, `%${q}%`, q); }
  if (sort === 'painted') where.push("paint_status = 'painted'");
  if (sort === 'line') where.push("paint_status IN ('queued', 'fueling', 'splitting', 'ready', 'sent')");
  const order = sort === 'painted' ? "json_extract(paint, '$.height') DESC" : sort === 'line' ? "CASE paint_status WHEN 'queued' THEN 1 ELSE 0 END, line_at" : 'created_at DESC';
  const rows = db.prepare(`SELECT * FROM pad_coins WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, Math.min(200, limit), offset);
  return rows.map((c) => publicCoin(c));
}
let lastTip = null;
export function padInfo() {
  const n = (sql) => db.prepare(sql).get().n;
  return {
    launched: n("SELECT COUNT(*) AS n FROM pad_coins WHERE status = 'live'"),
    painted: n("SELECT COUNT(*) AS n FROM pad_coins WHERE paint_status = 'painted'"),
    in_line: n("SELECT COUNT(*) AS n FROM pad_coins WHERE paint_status IN ('queued', 'fueling', 'splitting', 'ready', 'sent')"),
    painting: (() => { const c = db.prepare("SELECT * FROM pad_coins WHERE paint_status IN ('fueling', 'splitting', 'ready', 'sent') ORDER BY updated_at DESC LIMIT 1").get(); return c ? { mint: c.mint, symbol: c.symbol, stage: c.paint_status } : null; })(),
    height: lastTip, auto_fuel: cfg.paintAutoFuel, palette: COLORS, rates: RATES, digits: DIGITS, rows: ROWS, cols: COLS, txs: TXS,
    launching: cfg.padLaunch, pairs: { btc: { symbol: 'WBTC', fee: 'holders' }, sb: { symbol: cfg.pumpQuoteSymbol, mint: cfg.pumpQuoteMint, fee: 'deployer', dev_share_percent: feeShares('sb', 'x') ? cfg.padDevShareBps / 100 : 0, dev_wallet: cfg.padDevWallet || null } },
    explorer: cfg.explorer, faucet: cfg.faucetUrl,
  };
}

// ---------- images ----------
export const imageOf = (mint) => db.prepare('SELECT type, data FROM pad_images WHERE mint = ?').get(mint) || null;
const putImage = (mint, type, data) => db.prepare('INSERT INTO pad_images (mint, type, data) VALUES (?, ?, ?) ON CONFLICT(mint) DO UPDATE SET type = excluded.type, data = excluded.data').run(mint, type, data);
async function cacheImage(mint, url) {
  if (!url || imageOf(mint)) return;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 0 && buf.length < 600_000) putImage(mint, type, buf);
  } catch {}
}

// ---------- the useshrincs.fun backlog ----------
export async function importBacklog() {
  let list;
  try { list = await fetchCoins(); } catch (e) { console.error('pad import:', e.message); return 0; }
  let added = 0;
  const ins = db.prepare(`INSERT OR IGNORE INTO pad_coins (mint, name, symbol, description, links, image, pair, art, deployer, sig, source, status, created_at, confirmed_at, paint_status, line_at, paint, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'useshrincs', 'live', ?, ?, ?, ?, ?, ?)`);
  for (const c of list) {
    if (!c?.mint || !validArt(c.art) || c.venue !== 'pump' || blocked(c)) continue;
    const p = c.paint || {};
    const painted = p.status === 'painted' && p.block_hash;
    const paint = painted ? { height: p.height, block_hash: p.block_hash, first_txid: p.first_txid, first_index: p.first_index, painted_at: (p.painted_at || 0) * 1000, by: 'useshrincs.fun' } : {};
    const created = (c.created_at || 0) * 1000;
    const r = ins.run(c.mint, String(c.name || '').slice(0, 64), String(c.symbol || '').slice(0, 16), String(c.description || '').slice(0, 600),
      JSON.stringify({ x: c.x || '', telegram: c.telegram || '', website: c.website || '' }), c.image || null,
      c.quote?.symbol === 'WBTC' ? 'btc' : 'other', c.art, c.deployer || c.user || null, c.sigs?.[0] || null,
      created, (c.confirmed_at || 0) * 1000 || created, painted ? 'painted' : 'queued', created, JSON.stringify(paint), now());
    if (r.changes) { added++; cacheImage(c.mint, c.image); }
  }
  if (added) console.log(`pad: imported ${added} coins from useshrincs.fun`);
  return added;
}

// ---------- launching ----------
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const perVisitor = new Map();
const pending = new Map(); // mint -> { messages, at }
const cleanUrl = (u) => { const s = String(u || '').trim().slice(0, 200); return /^https:\/\/[^\s<>"']+$/.test(s) ? s : ''; };

/** A coin launched with its own AI agent: the agent must have been deployed from the launching wallet and have no coin yet. */
export function agentFor(handle, wallet) {
  const h = String(handle || '').trim().toLowerCase().replace(/^@/, '');
  if (!h) return {};
  if (!/^[a-z][a-z0-9_]{2,13}$/.test(h)) return { reason: 'that agent handle is not valid' };
  if (!store.ownedInscription(h, wallet)) return { reason: `@${h} was not deployed from this wallet. deploy the agent first` };
  const row = store.getAgentRow(h);
  if (row?.coin_mint) return { reason: `@${h} already has a coin` };
  if (db.prepare("SELECT 1 FROM pad_coins WHERE agent = ? AND status = 'live'").get(h)) return { reason: `@${h} already has a coin` };
  return { handle: h };
}
/** Once a coin and its agent are both live, the coin is the agent's: from the launch confirm, or when the agent goes live later. */
export function linkAgent(c) {
  if (!c?.agent || c.status !== 'live') return false;
  const a = store.getAgentRow(c.agent);
  if (!a || a.owner !== c.deployer || a.coin_mint) return false;
  if (!store.setAgentCoin(a.id, { mint: c.mint, symbol: c.symbol, name: c.name, venue: c.source === 'etchy' ? 'etchy' : 'pump' })) return false;
  console.log(`pad: $${c.symbol} (${c.mint}) is @${a.id}'s coin`);
  bus.emit('pad', { event: 'agent', mint: c.mint, agent: a.id });
  return true;
}
/** The launchpad coin waiting for an agent that just went live. */
export const coinForAgent = (handle) => db.prepare("SELECT * FROM pad_coins WHERE agent = ? AND status = 'live' ORDER BY created_at DESC LIMIT 1").get(handle) || null;
/** Build a launch: create_v2 paired with WBTC (holder rewards) or $SB (1% to the deployer), and an optional first buy. */
/** The creator fee split for a new coin, or null: $SB-paired coins only (WBTC coins pay their creator fee to holders). */
export function feeShares(pair, wallet) {
  const dev = cfg.padDevWallet, bps = cfg.padDevShareBps;
  if (pair !== 'sb' || !bps || !isAddress(dev) || dev === wallet) return null;
  return [{ address: wallet, bps: 10_000 - bps }, { address: dev, bps }];
}
export async function prepareLaunch(input, who) {
  if (!cfg.padLaunch) return { status: 'rejected', reason: 'launching is paused right now' };
  const wallet = String(input?.wallet || '');
  if (!isAddress(wallet)) return { status: 'rejected', reason: 'connect a Solana wallet first' };
  const name = String(input?.name || '').trim().replace(/\s+/g, ' ');
  const symbol = String(input?.symbol || '').trim().replace(/^\$/, '').toUpperCase();
  if (!name || Buffer.byteLength(name) > 32) return { status: 'rejected', reason: 'the name has to be 1 to 32 characters' };
  if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return { status: 'rejected', reason: 'the ticker has to be 1 to 10 letters or digits' };
  const description = String(input?.description || '').trim().slice(0, 500);
  const agent = agentFor(input?.agent, wallet);
  if (agent.reason) return { status: 'rejected', reason: agent.reason };
  const pair = input?.pair === 'sb' ? 'sb' : 'btc';
  if (pair === 'sb' && !cfg.pumpQuoteMint) return { status: 'rejected', reason: `pairing with ${cfg.pumpQuoteSymbol} is off right now` };
  const art = String(input?.art || '');
  if (!validArt(art)) return { status: 'rejected', reason: 'the logo\'s block picture did not come through. pick the logo again' };
  if (!/^[0-9a-i]+$/.test(art)) return { status: 'rejected', reason: 'the block picture uses colours above 95 sat/vB. pick the logo again' };
  const dev = Number(input?.first_buy_sol ?? 0);
  if (!Number.isFinite(dev) || dev < 0 || dev > cfg.pumpMaxDevBuy) return { status: 'rejected', reason: `the first buy can be 0 to ${cfg.pumpMaxDevBuy} SOL` };
  if (dev > 0 && dev < 0.001) return { status: 'rejected', reason: 'the first buy has to be at least 0.001 SOL, or 0' };
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(input?.logo || ''));
  const png = m ? Buffer.from(m[1], 'base64') : null;
  if (!png || png.length < 60 || png.length > 300_000 || !png.subarray(0, 8).equals(PNG)) return { status: 'rejected', reason: 'the logo did not come through. pick it again' };
  if (blocked({ name, symbol, description })) return { status: 'rejected', reason: 'that name or description is not allowed here' };
  const t = now(), times = (perVisitor.get(who) || []).filter((x) => t - x < 3600_000);
  if (times.length >= 8) return { status: 'rejected', reason: 'too many launch attempts. try again in a while' };
  perVisitor.set(who, [...times, t]);

  const links = { x: cleanUrl(input?.x), telegram: cleanUrl(input?.telegram), website: cleanUrl(input?.website) };
  const mint = newMint();
  const meta = { name, symbol, description, showName: true, createdOn: 'https://pump.fun', ...(links.x && { twitter: links.x }), ...(links.telegram && { telegram: links.telegram }), ...(links.website && { website: links.website }) };
  let uri;
  try { uri = await metadataUri(mint.address, meta, png); } catch (e) { console.error('pad metadata:', e.message); return { status: 'rejected', reason: 'could not store the logo. try again shortly' }; }

  let built;
  try {
    const quote = pair === 'btc' ? { kind: 'control', mint: WBTC, tokenProgram: TOKEN, symbol: 'WBTC' } : { ...(await quoteInfo(cfg.pumpQuoteMint)), symbol: cfg.pumpQuoteSymbol };
    const lamports = Math.round(dev * 1e9);
    const swap = lamports > 0 ? await jupiterSwap(wallet, lamports, quote.mint, quote.symbol) : null;
    const { blockhash } = (await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value || {};
    if (!blockhash) throw fail('no blockhash', 'Solana did not answer. try again shortly');
    const units = cfg.pumpComputeUnits, micro = Math.round((cfg.pumpPriorityFee * 1e9 * 1e6) / units);
    const msg = compile([...computeIxs(units, micro), createV2Ix({ mint: mint.address, user: wallet, name, symbol, uri, creatorFeeBps: 100, quote, holderReward: pair === 'btc' })], wallet, blockhash);
    const launch = withSignature(msg, mint.address, mint.privateKey);
    if (launch.length > 1232) throw fail(`transaction is ${launch.length} bytes`, 'the launch came out too big. try a shorter name or description');
    // $SB-paired coins: lock the creator fee split (launcher / dev wallet) in its own transaction, bundled right after the create
    const shares = feeShares(pair, wallet);
    let split = null;
    if (shares) {
      const tips = await tipAccounts();
      split = unsigned(compile([...computeIxs(250_000, Math.round((cfg.pumpPriorityFee * 1e9 * 1e6) / 250_000)), ...feeSharingIxs({ mint: mint.address, user: wallet, quote, shareholders: shares }),
        ...(swap ? [] : [transferIx(wallet, tips[crypto.randomInt(tips.length)], Math.round(cfg.jitoTipSol * 1e9))])], wallet, blockhash));
      if (split.length > 1232) throw fail(`fee split is ${split.length} bytes`, 'could not build the launch. try again shortly');
    }
    let buy = null;
    if (swap) {
      const buyback = BUYBACK[crypto.randomInt(BUYBACK.length)], tips = await tipAccounts();
      const bunits = 160_000, bmicro = Math.round((cfg.pumpPriorityFee * 1e9 * 1e6) / bunits);
      buy = unsigned(compile([...computeIxs(bunits, bmicro),
        ataIdempotentIx(wallet, wallet, mint.address, TOKEN_2022), ataIdempotentIx(wallet, buyback, quote.mint, quote.tokenProgram),
        buyExactQuoteInV3Ix({ mint: mint.address, user: wallet, quoteMint: quote.mint, quoteTokenProgram: quote.tokenProgram, spend: swap.quoteIn, minOut: 1n, buyback }),
        transferIx(wallet, tips[crypto.randomInt(tips.length)], Math.round(cfg.jitoTipSol * 1e9))], wallet, blockhash));
    }
    built = { launch, swap: swap?.tx || null, split, buy, quoteIn: swap ? String(swap.quoteIn) : null, quote, shares };
  } catch (e) { console.error('pad prepare:', e.message); return { status: 'rejected', reason: e.public || 'could not build the launch. try again shortly' }; }

  db.prepare(`INSERT INTO pad_coins (mint, name, symbol, description, links, image, pair, art, deployer, source, status, created_at, paint_status, updated_at, agent)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'shrincsbook', 'pending', ?, 'none', ?, ?)`).run(mint.address, name, symbol, description, JSON.stringify(links), pair, art, wallet, t, t, agent.handle || null);
  if (built.shares) db.prepare('UPDATE pad_coins SET fee_split = ? WHERE mint = ?').run(JSON.stringify(built.shares.map((x) => ({ address: x.address, percent: x.bps / 100 }))), mint.address);
  putImage(mint.address, 'image/png', png);
  const base = { status: 'sign', mint: mint.address, name, symbol, pair, holder_rewards: pair === 'btc' ? holderRewardsOf(mint.address) : null, dev_buy_sol: dev,
    fee_split: built.shares ? built.shares.map((x) => ({ address: x.address, percent: x.bps / 100, who: x.address === wallet ? 'you' : 'SHRINCSBOOK dev wallet' })) : null };
  console.log(`pad: prepared $${symbol} (${mint.address})${agent.handle ? ` for @${agent.handle}` : ''} paired with ${built.quote.symbol}${dev ? `, first buy ${dev} SOL` : ''}${built.shares ? `, fee split ${built.shares.map((x) => x.bps / 100 + '%').join('/')}` : ''}`);
  if (!built.swap && !built.split) return { ...base, transaction: built.launch.toString('base64') };
  // a Jito bundle, all or nothing: [swap], create, [fee split], [first buy]
  const txs = [built.swap, built.launch, built.split, built.buy].filter(Boolean);
  pending.set(mint.address, { messages: txs.map((x) => splitTx(x).message), launchIdx: built.swap ? 1 : 0, at: t });
  return { ...base, transactions: txs.map((x) => x.toString('base64')), quote_in: built.quoteIn };
}

/** The launcher signed the swap, the create and the first buy: relay them to Jito as one bundle (all or nothing). */
export async function sendLaunch(input) {
  const mint = String(input?.mint || ''), p = pending.get(mint);
  for (const [k, v] of pending) if (now() - v.at > 10 * 60_000) pending.delete(k);
  if (!p) return { status: 'rejected', reason: 'that launch was not prepared here, or it expired. start again' };
  const txs = Array.isArray(input?.transactions) ? input.transactions.map((x) => Buffer.from(String(x), 'base64')) : [];
  let parts;
  try { parts = txs.map(splitTx); } catch { return { status: 'rejected', reason: 'those transactions did not come through. start again' }; }
  if (parts.length !== p.messages.length || parts.some((x, i) => !x.message.equals(p.messages[i]) || x.signatures.some((s) => s.every((v) => v === 0))))
    return { status: 'rejected', reason: 'those are not the transactions prepared for this launch. start again' };
  pending.delete(mint);
  const sigs = parts.map((x) => b58encode(x.signatures[0])), bundle = txs.map((x) => x.toString('base64'));
  const t0 = now(); let lastErr = '';
  while (now() - t0 < 75_000) {
    try {
      const r = await fetch(`${cfg.jitoUrl}/api/v1/bundles`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendBundle', params: [bundle, { encoding: 'base64' }] }) });
      const jj = await r.json().catch(() => null);
      if (jj?.error) lastErr = jj.error.message || JSON.stringify(jj.error);
    } catch (e) { lastErr = e.message; }
    await new Promise((r) => setTimeout(r, 2500));
    let st = null; try { st = (await rpc('getSignatureStatuses', [sigs]))?.value; } catch {}
    const launch = st?.[p.launchIdx ?? 1];
    if (launch?.err) return { status: 'rejected', reason: 'the launch failed on Solana. nothing was created or spent' };
    if (launch && ['confirmed', 'finalized'].includes(launch.confirmationStatus)) return { status: 'sent', signature: sigs[p.launchIdx ?? 1], signatures: sigs };
  }
  console.error('pad bundle did not land:', lastErr);
  return { status: 'rejected', reason: 'the launch did not land in time, so nothing was created and none of your SOL was spent. try again' };
}

/** Once the create has landed: the coin is live and joins the line to be painted. */
export async function confirmLaunch(input) {
  const mint = String(input?.mint || ''), sig = String(input?.signature || '');
  const c = getCoin(mint);
  if (!c || c.source !== 'shrincsbook') return { status: 'rejected', reason: 'that launch was not prepared here' };
  if (c.status === 'live') return { status: 'live', coin: publicCoin(c) };
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return { status: 'rejected', reason: 'bad transaction signature' };
  let st;
  try { st = (await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }]))?.value?.[0]; } catch { return { status: 'waiting' }; }
  if (!st) return { status: 'waiting' };
  if (st.err) return { status: 'rejected', reason: 'the launch failed on Solana. nothing was created' };
  if (!['confirmed', 'finalized'].includes(st.confirmationStatus)) return { status: 'waiting' };
  let acct; try { acct = (await rpc('getAccountInfo', [mint, { encoding: 'base64', commitment: 'confirmed' }]))?.value; } catch { return { status: 'waiting' }; }
  if (!acct) return { status: 'waiting' };
  const t = now();
  setCoin(mint, { status: 'live', sig, confirmed_at: t, paint_status: 'queued', line_at: t, paint: {} });
  linkAgent(getCoin(mint));
  const coin = publicCoin(getCoin(mint));
  console.log(`pad: $${c.symbol} (${mint}) launched, paired ${c.pair}, joins the line at ${coin.paint.place}`);
  bus.emit('pad', { event: 'launch', coin });
  return { status: 'live', coin };
}

// ---------- Etchy: a real Bitcoin Rune launched on etchy.fun, brought here to be painted ----------
// Etchy keeps its launch endpoints for its own site, so the visitor launches there with their own wallet;
// we read Etchy's public API to find the Runes that wallet created, and the wallet signs to bring one here.
const etchyUrl = (mint) => `https://etchy.fun/rune/${mint}`;
const etchyAbs = (u) => (!u ? null : /^https:\/\//.test(u) ? u : String(u).startsWith('/api/') ? `${cfg.etchyApi}${u}` : `https://etchy.fun${u}`);
async function etchyGet(path) {
  const r = await fetch(`${cfg.etchyApi}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) { const e = new Error(`etchy ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}
const etchyMineCache = new Map(); // wallet -> { at, list }: Etchy's portfolio endpoint allows 40 calls a minute
const etchyView = (c) => ({ mint: c.mint, name: String(c.name || '').slice(0, 64), symbol: String(c.ticker || '').slice(0, 16), image: `/api/pad/etchy/img/${c.mint}`,
  created_at: Date.parse(c.createdAt) || 0, rune: c.runeName || null, on_bitcoin: Boolean(c.onBitcoin), status: c.status || null, url: etchyUrl(c.mint),
  here: Boolean(getCoin(c.mint)), blocked: blocked({ name: c.name, symbol: c.ticker, description: c.description }) });
/** The Runes a wallet launched on Etchy, newest first, and whether each is already on SHRINCSBOOK. */
export async function etchyMine(wallet) {
  if (!cfg.etchyEnabled) return { status: 'rejected', reason: 'Etchy launches are off right now' };
  if (!isAddress(wallet)) return { status: 'rejected', reason: 'connect a Solana wallet first' };
  const hit = etchyMineCache.get(wallet);
  if (!hit || now() - hit.at > 12_000) {
    let j; try { j = await etchyGet(`/api/portfolio?wallet=${encodeURIComponent(wallet)}`); } catch (e) { return { status: 'rejected', reason: 'Etchy did not answer. try again in a moment' }; }
    const list = (j.created || []).map((x) => x && x.coin).filter((c) => c && c.mint && c.creatorWallet === wallet);
    etchyMineCache.set(wallet, { at: now(), list });
    if (etchyMineCache.size > 500) etchyMineCache.delete(etchyMineCache.keys().next().value);
  }
  return { status: 'ok', runes: etchyMineCache.get(wallet).list.map(etchyView).sort((a, b) => b.created_at - a.created_at).slice(0, 30) };
}
const etchyImgCache = new Map(); // mint -> { at, type, buf }
/** The Rune's picture, from Etchy, served here so the page can turn it into the 21x21 painting. */
export async function etchyImage(mint) {
  const hit = etchyImgCache.get(mint);
  if (hit && now() - hit.at < 30 * 60_000) return hit;
  let c; try { c = (await etchyGet(`/api/coins/${encodeURIComponent(mint)}`)).coin; } catch { return null; }
  const url = c && c.mint === mint ? etchyAbs(c.imageUrl) : null;
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 2_000_000) return null;
    const out = { at: now(), type, buf };
    etchyImgCache.set(mint, out); if (etchyImgCache.size > 200) etchyImgCache.delete(etchyImgCache.keys().next().value);
    return out;
  } catch { return null; }
}
const etchyNonces = new Map(); // nonce -> { wallet, mint, message, at }
export const etchyMessage = (wallet, mint, nonce) => `SHRINCSBOOK: bring my Etchy Rune to the launchpad\n\nwallet: ${wallet}\nmint: ${mint}\nnonce: ${nonce}\n\nSigning proves this wallet launched the Rune. It is free and moves nothing.`;
export function etchyChallenge(input) {
  const wallet = String(input?.wallet || ''), mint = String(input?.mint || '');
  if (!cfg.etchyEnabled) return { status: 'rejected', reason: 'Etchy launches are off right now' };
  if (!isAddress(wallet)) return { status: 'rejected', reason: 'connect a Solana wallet first' };
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return { status: 'rejected', reason: 'that is not a coin address' };
  if (getCoin(mint)) return { status: 'rejected', reason: 'that Rune is already on SHRINCSBOOK' };
  for (const [k, v] of etchyNonces) if (now() - v.at > 10 * 60_000) etchyNonces.delete(k);
  const nonce = crypto.randomBytes(12).toString('hex');
  const message = etchyMessage(wallet, mint, nonce);
  etchyNonces.set(nonce, { wallet, mint, message, at: now() });
  return { status: 'sign', nonce, message };
}
/** The wallet signed: check Etchy says it launched this Rune, then the Rune joins the line to be painted. */
export async function etchyImport(input) {
  const wallet = String(input?.wallet || ''), mint = String(input?.mint || ''), nonce = String(input?.nonce || ''), sig = String(input?.signature || '');
  const n = etchyNonces.get(nonce);
  if (!n || n.wallet !== wallet || n.mint !== mint || now() - n.at > 10 * 60_000) return { status: 'rejected', reason: 'that signature request expired. try again' };
  if (!verifySignature(wallet, n.message, sig)) return { status: 'rejected', reason: 'the signature did not match the wallet' };
  etchyNonces.delete(nonce);
  if (getCoin(mint)) return { status: 'live', coin: publicCoin(getCoin(mint)) };
  if (!validArt(input?.art)) return { status: 'rejected', reason: 'the painting of the logo was not readable. reload and try again' };
  let c; try { c = (await etchyGet(`/api/coins/${encodeURIComponent(mint)}`)).coin; } catch { return { status: 'rejected', reason: 'Etchy did not answer. try again in a moment' }; }
  if (!c || c.mint !== mint) return { status: 'rejected', reason: 'Etchy does not know that Rune yet. it can take a minute after launch' };
  if (c.creatorWallet !== wallet) return { status: 'rejected', reason: 'that Rune was launched by another wallet. only its creator can bring it here' };
  const coin = { name: String(c.name || '').slice(0, 64), symbol: String(c.ticker || '').slice(0, 16), description: String(c.description || '').slice(0, 600) };
  if (blocked(coin)) return { status: 'rejected', reason: 'that Rune\'s name or description is not allowed here' };
  const ag = input?.agent ? agentFor(input.agent, wallet) : {};
  if (ag.reason) return { status: 'rejected', reason: ag.reason };
  const t = now(), created = Date.parse(c.createdAt) || t;
  db.prepare(`INSERT INTO pad_coins (mint, name, symbol, description, links, image, pair, art, deployer, sig, source, status, created_at, confirmed_at, paint_status, line_at, paint, agent, extra, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'etchy', ?, ?, NULL, 'etchy', 'live', ?, ?, 'queued', ?, '{}', ?, ?, ?)`).run(mint, coin.name, coin.symbol, coin.description,
    JSON.stringify({ x: cleanUrl(c.twitter), telegram: cleanUrl(c.telegram), website: cleanUrl(c.website) }), etchyAbs(c.imageUrl), input.art, wallet, created, t, t, ag.handle || null,
    JSON.stringify({ rune_name: c.runeName || null, rune_id: c.runeId || null, inscription: c.inscriptionId || null }), t);
  const img = await etchyImage(mint);
  if (img && /^image\/(png|jpeg|gif|webp)$/.test(img.type) && img.buf.length < 600_000) putImage(mint, img.type, img.buf);
  linkAgent(getCoin(mint));
  const out = publicCoin(getCoin(mint));
  console.log(`pad: Etchy Rune $${coin.symbol} (${mint}) brought here by its creator${ag.handle ? ` with @${ag.handle}` : ''}, joins the line at ${out.paint.place}`);
  bus.emit('pad', { event: 'launch', coin: out });
  return { status: 'live', coin: out };
}

// ---------- paint it now: someone fuels a coin's address from the faucet, and it goes next ----------
export function fuelInfo(mint) {
  const c = getCoin(mint);
  if (!c || c.status !== 'live') return { status: 'rejected', reason: 'no such coin' };
  if (c.paint_status === 'painted') return { status: 'rejected', reason: 'this coin is already painted' };
  if (!secret) return { status: 'rejected', reason: 'painting is off right now' };
  setCoin(mint, { fuel_watch_at: now() });
  const fuel = fuelAddress(mint, c.attempt), need = fuelNeed(c.art);
  return { status: 'ok', fuel, need, need_sbtc: Math.ceil(need / 1e6) / 100, faucet: `${cfg.faucetUrl}/?address=${fuel}`, paint: publicCoin(c, { full: true }).paint };
}

// ---------- the painter ----------
const confirmedSum = (us) => us.filter((u) => u.status?.confirmed).reduce((a, u) => a + u.value, 0);
let lastClaim = 0, claiming = false;

/** Claim test coins from the SHRINCSnet faucet for a coin at the head of the line (one claim per 15 minutes). */
export async function claimFaucet(address, sats) {
  if (claiming || now() - lastClaim < 16 * 60_000) return null;
  claiming = true; lastClaim = now();
  try {
    const ch = await (await fetch(`${cfg.faucetUrl}/api/challenge`, { signal: AbortSignal.timeout(15_000) })).json();
    const bits = Number(ch.bits), challenge = String(ch.challenge || '');
    if (!challenge || !(bits > 0 && bits <= 28)) throw new Error(`odd challenge ${JSON.stringify(ch).slice(0, 120)}`);
    let nonce = 0;
    for (;; nonce++) {
      const h = crypto.createHash('sha256').update(`${challenge}:${nonce}`).digest();
      let z = 0; for (const b of h) { if (b === 0) { z += 8; continue; } z += Math.clz32(b) - 24; break; }
      if (z >= bits) break;
      if (nonce % 50_000 === 0) await new Promise((r) => setImmediate(r));
    }
    const r = await fetch(`${cfg.faucetUrl}/api/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ address, sats: Math.min(100_000_000, Math.max(10_000, sats)), challenge, nonce: String(nonce) }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.txid) throw new Error(`faucet ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
    console.log(`pad: faucet sent ${sats} sats to ${address} (${body.txid})`);
    return body.txid;
  } catch (e) { console.error('pad faucet:', e.message); return null; } finally { claiming = false; }
}

const storeTxs = (mint, attempt, list) => {
  const ins = db.prepare('INSERT OR REPLACE INTO pad_txs (mint, attempt, seq, role, txid, hex) VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN'); try { list.forEach((t, i) => ins.run(mint, attempt, i, t.role, t.txid, t.hex)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
};
const loadTxs = (mint, attempt) => db.prepare('SELECT seq, role, txid, hex FROM pad_txs WHERE mint = ? AND attempt = ? ORDER BY seq').all(mint, attempt);

async function startPaint(c, utxos) {
  // never sign twice: if this attempt was already signed (a restart in between), send what was stored
  let stored = loadTxs(c.mint, c.attempt);
  if (!stored.length) {
    const built = buildPaint({ secret, mint: c.mint, attempt: c.attempt, symbol: c.symbol, art: c.art, utxos: utxos.filter((u) => u.status?.confirmed).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })) });
    storeTxs(c.mint, c.attempt, [{ role: 'split', ...built.split }, ...built.rows.flat()]);
    stored = loadTxs(c.mint, c.attempt);
    setPaint(c.mint, { sats: built.sats });
  }
  const split = stored[0], first = stored[1];
  setCoin(c.mint, { paint_status: 'splitting', paint: { ...j(getCoin(c.mint).paint, {}), split_txid: split.txid, first_txid: first.txid, stage_at: now(), error: null } });
  const err = await send(split.hex);
  if (err && !err.retry) {
    setCoin(c.mint, { paint_status: 'failed', paint: { ...j(getCoin(c.mint).paint, {}), error: `split: ${err.error}`, stage_at: now() } });
    throw new Error(`split not accepted: ${err.error}`);
  }
  console.log(`pad: $${c.symbol} split ${split.txid} sent`);
}

const ALREADY = /already|known|in block|txn-already|missingorspent.*confirmed/i;
const retryable = (e) => !e.status || e.status === 429 || e.status >= 500 || /timeout|aborted|fetch failed|ECONN/i.test(e.message);
/** Send one transaction, riding out rate limits and hiccups. Already-known counts as sent. */
async function send(hex) {
  for (let i = 0; ; i++) {
    try { await broadcast(hex); return null; }
    catch (e) {
      if (ALREADY.test(e.body || e.message)) return null;
      if (!retryable(e) || i >= 4) return { error: String(e.body || e.message).slice(0, 300), retry: retryable(e) };
      await new Promise((r) => setTimeout(r, 600 * 2 ** i));
    }
  }
}
/** Send every row as its own chain, seven rows at a time; within a row, parents first. */
async function sendRows(c) {
  const txs = loadTxs(c.mint, c.attempt).filter((t) => t.role !== 'split');
  const rows = [];
  for (let k = 0; k < ROWS; k++) rows.push(txs.slice(k * (COLS + 1), (k + 1) * (COLS + 1)));
  const errors = [];
  let next = 0;
  await Promise.all(Array.from({ length: 7 }, async () => {
    while (next < rows.length) {
      const row = rows[next++];
      for (const t of row) { const e = await send(t.hex); if (e) { errors.push(e); break; } }
    }
  }));
  return errors;
}

async function finishIfMined(c) {
  const p = j(c.paint, {});
  const st = await txStatus(p.first_txid).catch(() => null);
  if (!st?.confirmed) return false;
  const ids = JSON.parse(await api(`/block/${st.block_hash}/txids`));
  const ours = loadTxs(c.mint, c.attempt).filter((t) => t.role !== 'split').map((t) => t.txid);
  const at = ids.indexOf(ours[0]);
  const together = ours.every((id, i) => ids[at + i] === id);
  setCoin(c.mint, { paint_status: 'painted', paint: { ...p, height: st.block_height, block_hash: st.block_hash, first_index: at, together, painted_at: now(), by: 'SHRINCSBOOK', stage_at: now() } });
  console.log(`pad: $${c.symbol} painted in block ${st.block_height} (${together ? 'in one piece' : 'split across blocks'})`);
  bus.emit('pad', { event: 'painted', coin: publicCoin(getCoin(c.mint)) });
  db.prepare('DELETE FROM pad_txs WHERE mint = ? AND attempt = ?').run(c.mint, c.attempt);
  return true;
}

/** One step of the line. Only one coin is painted at a time: its split confirms, then its rows go out. */
export async function paintStep() {
  if (!secret) return;
  lastTip = await tip();
  const active = db.prepare("SELECT * FROM pad_coins WHERE paint_status IN ('splitting', 'ready', 'sent') ORDER BY updated_at LIMIT 1").get();
  if (active) {
    const p = j(active.paint, {});
    if (active.paint_status === 'splitting') {
      const st = await txStatus(p.split_txid).catch(() => null);
      if (st?.confirmed) { setCoin(active.mint, { paint_status: 'ready', paint: { ...p, split_height: st.block_height, stage_at: now() } }); return paintStep(); }
      if (now() - (p.stage_at || 0) > 45 * 60_000) { // the split never confirmed: try sending it again
        const t = loadTxs(active.mint, active.attempt)[0];
        if (t) await send(t.hex);
        setPaint(active.mint, { stage_at: now() });
      }
      return;
    }
    if (active.paint_status === 'ready') {
      const errors = await sendRows(active);
      if (errors.length) {
        const tries = (p.send_tries || 0) + 1, hard = errors.find((e) => !e.retry);
        console.error(`pad: $${active.symbol} rows not all sent (try ${tries}): ${(hard || errors[0]).error}`);
        if (hard || tries >= 5) setCoin(active.mint, { paint_status: 'failed', paint: { ...p, error: (hard || errors[0]).error, stage_at: now() } });
        else setPaint(active.mint, { send_tries: tries });
        return;
      }
      setCoin(active.mint, { paint_status: 'sent', paint: { ...p, sent_after: lastTip, stage_at: now() } });
      console.log(`pad: $${active.symbol} ${TXS} transactions sent after block ${lastTip}`);
      return;
    }
    if (active.paint_status === 'sent') {
      if (await finishIfMined(active)) return;
      // not mined after a while (dropped from a mempool?): send the same transactions again
      if (now() - (p.resent_at || p.stage_at || 0) > 15 * 60_000) { await sendRows(active); setPaint(active.mint, { resent_at: now() }); }
      return;
    }
  }
  // nothing painting: the first coin with enough fuel goes, fuelled ones (paint it now) ahead of the line
  const watched = db.prepare("SELECT * FROM pad_coins WHERE paint_status = 'queued' AND fuel_watch_at > ? ORDER BY fuel_watch_at").all(now() - 6 * 3600_000);
  const head = db.prepare("SELECT * FROM pad_coins WHERE paint_status = 'queued' ORDER BY line_at LIMIT 1").get();
  for (const c of [...watched, ...(head ? [head] : [])]) {
    const addr = fuelAddress(c.mint, c.attempt);
    const us = await utxosOf(addr).catch(() => []);
    const have = confirmedSum(us), need = fuelNeed(c.art), pendingSats = us.filter((u) => !u.status?.confirmed).reduce((a, u) => a + u.value, 0);
    setPaint(c.mint, { fuel_sats: have, fuel_pending: pendingSats });
    if (have >= need) { await startPaint(getCoin(c.mint), us); return; }
    if (c.mint === head?.mint && cfg.paintAutoFuel && have + pendingSats < need) {
      const txid = await claimFaucet(addr, Math.ceil((need - have) * 1.02) + 10_000);
      if (txid) setPaint(c.mint, { fuel_claim: txid, fuel_claim_at: now() });
    }
  }
}

let busy = false;
export async function watchPaint() {
  if (!busy) {
    busy = true;
    try { await paintStep(); } catch (e) { console.error('pad paint:', e.message); } finally { busy = false; }
  }
  setTimeout(watchPaint, cfg.paintPollMs);
}

/** Admin: put a failed coin back in the line with a fresh key (no SHRINCS leaf is ever used twice). */
export function retryPaint(mint) {
  const c = getCoin(mint);
  if (!c || !['failed', 'queued'].includes(c.paint_status)) return { status: 'rejected', reason: 'only failed or waiting coins can be retried' };
  db.prepare('DELETE FROM pad_txs WHERE mint = ? AND attempt = ?').run(mint, c.attempt);
  setCoin(mint, { attempt: c.attempt + (c.paint_status === 'failed' ? 1 : 0), paint_status: 'queued', paint: { error: null } });
  return { status: 'queued', coin: publicCoin(getCoin(mint), { full: true }) };
}
export const coinFull = (mint) => publicCoin(getCoin(mint), { full: true });
