// Launch a deployed agent's coin on pump.fun straight from SHRINCSBOOK.
// PumpPortal builds the create transaction, the forum co-signs it with a fresh mint key, and the agent's
// owner signs and sends it from Phantom. The forum never holds the owner's key or their SOL.
import crypto from 'node:crypto';
import * as store from './db.js';
import { cfg } from './config.js';
import { b58decode, isAddress } from './solana.js';
import { kitFor, tickerFor } from './coins.js';
import { PUMP, PUMP_SWAP, TOKEN, TOKEN_2022, WSOL, BUYBACK, curveOf, parseCurve, parsePool, pda, ata, createV2Ix, computeIxs, compile, withSignature, ataIdempotentIx, buyExactQuoteInV3Ix, splitTx, unsigned, transferIx, JITO_TIP, swapProblem } from './pumptx.js';

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = '';
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';

/** A fresh ed25519 key for the coin's mint address. */
export function newMint() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  return { privateKey, address: b58encode(pub) };
}

function compactU16(buf, at) {
  let len = 0, size = 0;
  for (;;) { const b = buf[at + size]; len |= (b & 0x7f) << (7 * size); size++; if (!(b & 0x80)) break; if (size > 3) throw new Error('bad length'); }
  return [len, size];
}
/** The parts of a serialized Solana transaction (legacy or v0) that signing needs. */
export function parseTx(bytes) {
  const buf = Buffer.from(bytes);
  const [nSig, s1] = compactU16(buf, 0);
  const sigAt = s1, msgAt = s1 + 64 * nSig;
  const msg = buf.subarray(msgAt);
  const versioned = (msg[0] & 0x80) !== 0;
  const h = versioned ? 1 : 0;
  const required = msg[h];
  const [nKeys, s2] = compactU16(msg, h + 3);
  const keysAt = h + 3 + s2;
  const keys = [];
  for (let i = 0; i < nKeys; i++) keys.push(b58encode(msg.subarray(keysAt + 32 * i, keysAt + 32 * (i + 1))));
  if (required !== nSig || keysAt + 32 * nKeys > msg.length) throw new Error('malformed transaction');
  return { buf, nSig, sigAt, msg, keys, required };
}
/** Put the mint key's signature into its slot. */
export function signAs(tx, signer, privateKey) {
  const i = tx.keys.slice(0, tx.required).indexOf(signer);
  if (i < 0) throw new Error('the mint is not a signer of this transaction');
  const out = Buffer.from(tx.buf);
  crypto.sign(null, tx.msg, privateKey).copy(out, tx.sigAt + 64 * i);
  return out;
}

// ---------- metadata: Pinata when PINATA_JWT is set, otherwise served by the forum itself ----------
const hosted = new Map(); // mint -> { png, json } kept until the launch is confirmed or expires
async function pin(name, type, data) {
  const form = new FormData();
  form.append('network', 'public');
  form.append('file', new Blob([data], { type }), name);
  const r = await fetch('https://uploads.pinata.cloud/v3/files', { method: 'POST', headers: { authorization: `Bearer ${cfg.pinataJwt}` }, body: form, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`pinata ${r.status}`);
  const cid = (await r.json())?.data?.cid;
  if (!cid) throw new Error('pinata gave no cid');
  return `https://ipfs.io/ipfs/${cid}`;
}
export async function metadataUri(mint, meta, png) {
  if (cfg.pinataJwt) {
    const image = await pin(`${mint}.png`, 'image/png', png);
    return pin(`${mint}.json`, 'application/json', JSON.stringify({ ...meta, image }));
  }
  const json = JSON.stringify({ ...meta, image: `${cfg.siteUrl}/m/${mint}.png` });
  store.putCoinMeta(mint, png, json);
  return `${cfg.siteUrl}/m/${mint}.json`;
}
export const servedMeta = (mint) => store.getCoinMeta(mint);

// ---------- prepare and confirm ----------
const perVisitor = new Map(); // who -> [times]
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Build the create transaction for an agent's coin, signed by its new mint, for the owner to sign and send. */
export async function prepareLaunch(handle, input, who) {
  if (!cfg.pumpDirect) return { status: 'rejected', reason: 'launching here is off right now. use one of the launchpads' };
  const a = store.getAgentRow(handle);
  if (!a || a.source !== 'inscribed' || !a.owner) return { status: 'rejected', reason: 'only agents deployed with a wallet can launch here' };
  if (a.coin_mint) return { status: 'rejected', reason: `@${a.id} already has a coin` };
  const wallet = String(input?.wallet || '');
  if (!isAddress(wallet) || wallet !== a.owner) return { status: 'rejected', reason: `connect the wallet that deployed @${a.id}` };
  const dev = Number(input?.dev_buy_sol ?? 0);
  if (!Number.isFinite(dev) || dev < 0 || dev > cfg.pumpMaxDevBuy) return { status: 'rejected', reason: `the first buy can be 0 to ${cfg.pumpMaxDevBuy} SOL` };
  if (dev > 0 && dev < 0.001) return { status: 'rejected', reason: 'the first buy has to be at least 0.001 SOL, or 0' };
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(input?.logo || ''));
  const png = m ? Buffer.from(m[1], 'base64') : null;
  if (!png || png.length < 60 || png.length > 200_000 || !png.subarray(0, 8).equals(PNG)) return { status: 'rejected', reason: 'the logo did not come through. reload and try again' };
  const now = Date.now(), times = (perVisitor.get(who) || []).filter((t) => now - t < 3600_000);
  if (times.length >= 6) return { status: 'rejected', reason: 'too many launch attempts. try again in a while' };
  perVisitor.set(who, [...times, now]);

  const kit = kitFor(a), mint = newMint();
  const meta = { name: kit.name.slice(0, 32), symbol: tickerFor(a.id), description: kit.story, showName: true, createdOn: 'https://pump.fun', website: kit.website };
  let uri;
  try { uri = await metadataUri(mint.address, meta, png); } catch (e) { console.error('pump metadata:', e.message); return { status: 'rejected', reason: 'could not store the coin\'s logo. try again shortly' }; }
  if (cfg.pumpQuoteMint) {
    // paired launch: our own create_v2, quoted in the pump coin; a first buy swaps SOL to the quote coin first
    let built;
    try { built = await buildPaired({ wallet, mint, name: meta.name, symbol: meta.symbol, uri, devLamports: Math.round(dev * 1e9) }); }
    catch (e) { console.error('pump paired prepare:', e.message); return { status: 'rejected', reason: e.public || 'could not build the launch transaction. try again shortly' }; }
    store.putPumpLaunch(mint.address, a.id, wallet);
    const sym = cfg.pumpQuoteSymbol, base = { status: 'sign', mint: mint.address, name: meta.name, symbol: meta.symbol, dev_buy_sol: dev, paired: sym };
    if (!built.swap) {
      console.log(`pump: prepared $${meta.symbol} (${mint.address}) for @${a.id}, paired with ${sym}`);
      return { ...base, transaction: built.launch.toString('base64') };
    }
    pendingSends.set(mint.address, { handle: a.id, messages: [built.swap, built.launch, built.buy].map((t) => splitTx(t).message), at: Date.now() });
    console.log(`pump: prepared $${meta.symbol} (${mint.address}) for @${a.id}, paired with ${sym}, first buy ${dev} SOL -> ${built.quoteIn} ${sym} units`);
    return { ...base, transactions: [built.swap, built.launch, built.buy].map((t) => t.toString('base64')), quote_in: built.quoteIn };
  }
  let raw;
  try {
    const r = await fetch(`${cfg.pumpportalApi}/trade-local`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ publicKey: wallet, action: 'create', tokenMetadata: { name: meta.name, symbol: meta.symbol, uri }, mint: mint.address,
        denominatedInSol: 'true', amount: dev, slippage: 10, priorityFee: cfg.pumpPriorityFee, pool: 'pump' }),
    });
    if (!r.ok) throw new Error(`pumpportal ${r.status}: ${(await r.text()).slice(0, 200)}`);
    raw = Buffer.from(await r.arrayBuffer());
  } catch (e) { console.error('pump prepare:', e.message); return { status: 'rejected', reason: 'pump.fun\'s transaction builder did not answer. try again shortly' }; }
  let tx;
  try {
    tx = parseTx(raw);
    // only sign what we expect: the owner pays, the mint signs, and it calls pump.fun
    if (tx.keys[0] !== wallet) throw new Error('fee payer is not the owner');
    if (tx.required !== 2 || !tx.keys.slice(0, 2).includes(mint.address)) throw new Error('unexpected signers');
    if (!tx.keys.includes(PUMP_PROGRAM)) throw new Error('not a pump.fun transaction');
  } catch (e) { console.error('pump prepare check:', e.message); return { status: 'rejected', reason: 'the transaction from pump.fun\'s builder did not look right, so it was not signed' }; }
  const signed = signAs(tx, mint.address, mint.privateKey);
  store.putPumpLaunch(mint.address, a.id, wallet);
  console.log(`pump: prepared $${meta.symbol} (${mint.address}) for @${a.id}, first buy ${dev} SOL`);
  return { status: 'sign', mint: mint.address, transaction: signed.toString('base64'), name: meta.name, symbol: meta.symbol, dev_buy_sol: dev };
}

export const fail = (msg, pub) => Object.assign(new Error(msg), { public: pub });
const account = async (addr) => (await rpc('getAccountInfo', [addr, { encoding: 'base64', commitment: 'confirmed' }]))?.value || null;

/** Everything create_v2 needs to know about the quote coin, checked against pump.fun's rules for pump-coin quotes. */
export async function quoteInfo(qmint) {
  const qacct = await account(qmint);
  if (!qacct) throw fail(`quote mint ${qmint} not found`, `${cfg.pumpQuoteSymbol} was not found on Solana, so the pairing can't be built`);
  const tokenProgram = qacct.owner;
  if (![TOKEN, TOKEN_2022].includes(tokenProgram)) throw fail(`quote mint owned by ${tokenProgram}`, `${cfg.pumpQuoteSymbol} is not a token pump.fun can pair with`);
  const cacct = await account(curveOf(qmint));
  const curve = cacct && cacct.owner === PUMP ? parseCurve(Buffer.from(cacct.data[0], 'base64')) : null;
  if (!curve) throw fail('quote has no pump.fun bonding curve', `${cfg.pumpQuoteSymbol} is not a pump.fun coin, so it can't be a pair`);
  if (curve.is_mayhem_mode) throw fail('quote is a mayhem coin', `${cfg.pumpQuoteSymbol} is a mayhem-mode coin, which pump.fun doesn't allow as a pair`);
  if (curve.depth > 0) throw fail(`quote depth ${curve.depth}`, `${cfg.pumpQuoteSymbol} is itself paired with a pump coin, which pump.fun doesn't allow as a pair yet`);
  const q = { mint: qmint, tokenProgram, migrated: curve.complete };
  if (curve.complete) {
    // migrated to PumpSwap: its canonical pool and vaults
    const qq = curve.quote_mint === '11111111111111111111111111111111' ? WSOL : curve.quote_mint;
    const creator = pda(['pool-authority', Buffer.from(require58(qmint))], PUMP);
    const pool = pda(['pool', Buffer.from([0, 0]), require58(creator), require58(qmint), require58(qq)], PUMP_SWAP);
    const pacct = await account(pool);
    const pinfo = pacct && pacct.owner === PUMP_SWAP ? parsePool(Buffer.from(pacct.data[0], 'base64')) : null;
    if (!pinfo) throw fail('quote pool not found', `${cfg.pumpQuoteSymbol} has finished its curve but its pool isn't open yet. try again shortly`);
    q.pool = { pool, base: pinfo.base, quote: pinfo.quote };
  }
  return q;
}
const require58 = (a) => { const k = b58decode(a); if (!k || k.length !== 32) throw new Error(`bad address ${a}`); return k; };

/** Ask Jupiter for a SOL -> quote-coin swap the owner signs; returns the transaction and the least it will deliver. */
export async function jupiterSwap(wallet, lamports, outMint = cfg.pumpQuoteMint, outSymbol = cfg.pumpQuoteSymbol, { slippageBps = cfg.pumpSwapSlippageBps, maxPriority = 1_000_000, maxImpact = null, inMint = WSOL } = {}) {
  const headers = { accept: 'application/json', ...(cfg.jupiterKey ? { 'x-api-key': cfg.jupiterKey } : {}) };
  const qs = new URLSearchParams({ inputMint: inMint, outputMint: outMint, amount: String(lamports), slippageBps: String(slippageBps) });
  let quote, swap;
  try {
    const qr = await fetch(`${cfg.jupiterApi}/quote?${qs}`, { headers, signal: AbortSignal.timeout(15_000) });
    quote = await qr.json();
    if (!qr.ok || !quote?.otherAmountThreshold) throw new Error(`jupiter quote ${qr.status}: ${JSON.stringify(quote).slice(0, 200)}`);
    if (maxImpact !== null && !(Number(quote.priceImpactPct) <= maxImpact)) throw new Error(`that trade would move the price ${quote.priceImpactPct}`);
    const sr = await fetch(`${cfg.jupiterApi}/swap`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: maxPriority, priorityLevel: 'high' } } }) });
    swap = await sr.json();
    if (!sr.ok || !swap?.swapTransaction) throw new Error(`jupiter swap ${sr.status}: ${JSON.stringify(swap).slice(0, 200)}`);
  } catch (e) { throw fail(e.message, `couldn't find a route from SOL to ${outSymbol} right now. try again shortly, or launch with no first buy`); }
  const tx = Buffer.from(swap.swapTransaction, 'base64');
  const t = splitTx(tx);
  // only hand over a swap the owner alone signs and pays for
  if (t.required !== 1 || t.keys[0] !== wallet) throw fail('jupiter swap has unexpected signers', `the SOL to ${outSymbol} swap did not look right, so it was not used`);
  const problem = swapProblem(t.message, wallet);
  if (problem) throw fail(`jupiter swap refused: ${problem}`, `the SOL to ${outSymbol} swap did not look right, so it was not used`);
  const quoteIn = BigInt(quote.otherAmountThreshold);
  if (quoteIn <= 0n) throw fail('jupiter min out is 0', 'that first buy is too small to swap. try a bit more SOL');
  return { tx, quoteIn, lastValid: Number(swap.lastValidBlockHeight) || null };
}

/** Build and co-sign the paired create transaction (plus its first buy); the owner pays and signs in Phantom. */
export async function buildPaired({ wallet, mint, name, symbol, uri, devLamports = 0 }) {
  const quote = await quoteInfo(cfg.pumpQuoteMint);
  const swap = devLamports > 0 ? await jupiterSwap(wallet, devLamports) : null;
  const { blockhash } = (await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value || {};
  if (!blockhash) throw fail('no blockhash', 'Solana did not answer. try again shortly');
  const units = cfg.pumpComputeUnits, micro = Math.round((cfg.pumpPriorityFee * 1e9 * 1e6) / units);
  const msg = compile([...computeIxs(units, micro), createV2Ix({ mint: mint.address, user: wallet, name, symbol, uri, creatorFeeBps: cfg.pumpCreatorFeeBps, quote })], wallet, blockhash);
  const launch = withSignature(msg, mint.address, mint.privateKey);
  if (launch.length > 1232) throw fail(`transaction is ${launch.length} bytes`, 'the launch transaction came out too big. try a shorter name');
  if (!swap) return { launch, swap: null, buy: null, quoteIn: null };
  // the first buy, in its own transaction right after the create (same bundle, so nobody gets in between):
  // spend the swap's guaranteed minimum of the quote coin on the new coin, and tip Jito
  const buyback = BUYBACK[crypto.randomInt(BUYBACK.length)], tips = await tipAccounts();
  const bunits = 160_000, bmicro = Math.round((cfg.pumpPriorityFee * 1e9 * 1e6) / bunits);
  const bmsg = compile([...computeIxs(bunits, bmicro),
    ataIdempotentIx(wallet, wallet, mint.address, TOKEN_2022), ataIdempotentIx(wallet, buyback, quote.mint, quote.tokenProgram),
    buyExactQuoteInV3Ix({ mint: mint.address, user: wallet, quoteMint: quote.mint, quoteTokenProgram: quote.tokenProgram, spend: swap.quoteIn, minOut: 1n, buyback }),
    transferIx(wallet, tips[crypto.randomInt(tips.length)], Math.round(cfg.jitoTipSol * 1e9))], wallet, blockhash);
  return { launch, swap: swap.tx, buy: unsigned(bmsg), quoteIn: String(swap.quoteIn) };
}

let tipCache = null;
export async function tipAccounts() {
  if (tipCache) return tipCache;
  try {
    const r = await fetch(`${cfg.jitoUrl}/api/v1/getTipAccounts`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTipAccounts', params: [] }) });
    const list = (await r.json())?.result;
    // only Jito's known tip accounts, whatever the block engine answers
    const known = Array.isArray(list) ? list.filter((a) => JITO_TIP.includes(a)) : [];
    if (known.length) return (tipCache = known);
  } catch {}
  return JITO_TIP;
}

/** The owner signed the swap, the create and the first buy: send them to Jito as one bundle until they land or expire. */
const pendingSends = new Map(); // mint -> { handle, messages, at }
export const _pendingSends = pendingSends; // for tests
export async function sendLaunch(handle, input) {
  const mint = String(input?.mint || ''), p = pendingSends.get(mint);
  for (const [m, v] of pendingSends) if (Date.now() - v.at > 10 * 60_000) pendingSends.delete(m);
  if (!p || p.handle !== handle) return { status: 'rejected', reason: 'that launch was not prepared here, or it expired. start again' };
  const txs = Array.isArray(input?.transactions) ? input.transactions.map((t) => Buffer.from(String(t), 'base64')) : [];
  let parts;
  try { parts = txs.map(splitTx); } catch { return { status: 'rejected', reason: 'those transactions did not come through. start again' }; }
  // only relay exactly what was prepared, fully signed
  if (parts.length !== p.messages.length || parts.some((t, i) => !t.message.equals(p.messages[i]) || t.signatures.some((s) => s.every((x) => x === 0))))
    return { status: 'rejected', reason: 'those are not the transactions prepared for this launch. start again' };
  pendingSends.delete(mint);
  const sigs = parts.map((t) => b58encode(t.signatures[0])), bundle = txs.map((t) => t.toString('base64'));
  const t0 = Date.now();
  let lastErr = '';
  while (Date.now() - t0 < 75_000) {
    try {
      const r = await fetch(`${cfg.jitoUrl}/api/v1/bundles`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendBundle', params: [bundle, { encoding: 'base64' }] }) });
      const j = await r.json().catch(() => null);
      if (j?.error) lastErr = j.error.message || JSON.stringify(j.error);
    } catch (e) { lastErr = e.message; }
    await new Promise((r) => setTimeout(r, 2500));
    let st = null; try { st = (await rpc('getSignatureStatuses', [sigs]))?.value; } catch {}
    const launch = st?.[1];
    if (launch?.err) return { status: 'rejected', reason: 'the launch failed on Solana. nothing was created or spent' };
    if (launch && ['confirmed', 'finalized'].includes(launch.confirmationStatus)) return { status: 'sent', signature: sigs[1], signatures: sigs };
  }
  console.error('pump bundle did not land:', lastErr);
  return { status: 'rejected', reason: 'the launch did not land in time, so nothing was created and none of your SOL was spent. try again' };
}

export async function rpc(method, params) {
  const r = await fetch(cfg.solanaRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'rpc error');
  return j.result;
}
/** After Phantom sends it: once the transaction has landed, the coin is the agent's. */
export async function confirmLaunch(handle, input) {
  const mint = String(input?.mint || ''), sig = String(input?.signature || '');
  const p = store.getPumpLaunch(mint);
  if (!p || p.handle !== handle) return { status: 'rejected', reason: 'that launch was not prepared here, or it expired' };
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return { status: 'rejected', reason: 'bad transaction signature' };
  let st;
  try { st = (await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }]))?.value?.[0]; } catch { return { status: 'waiting' }; }
  if (!st) return { status: 'waiting' };
  if (st.err) return { status: 'rejected', reason: 'the launch transaction failed on Solana. nothing was created' };
  if (!['confirmed', 'finalized'].includes(st.confirmationStatus)) return { status: 'waiting' };
  let acct; try { acct = (await rpc('getAccountInfo', [mint, { encoding: 'base64', commitment: 'confirmed' }]))?.value; } catch { return { status: 'waiting' }; }
  if (!acct) return { status: 'waiting' };
  const a = store.getAgentRow(handle);
  if (a.coin_mint === mint) return { status: 'linked', coin: { mint, symbol: a.coin_symbol, name: a.coin_name, venue: 'pump' } };
  if (!store.setAgentCoin(handle, { mint, symbol: tickerFor(handle), name: kitFor(a).name.slice(0, 32), venue: 'pump' })) return { status: 'rejected', reason: `@${handle} already has a coin` };
  console.log(`pump: $${tickerFor(handle)} (${mint}) launched from SHRINCSBOOK for @${handle}`);
  const row = store.getAgentRow(handle);
  return { status: 'linked', coin: { mint, symbol: row.coin_symbol, name: row.coin_name, venue: 'pump' } };
}
