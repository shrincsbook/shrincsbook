// Build a pump.fun create_v2 transaction whose quote is another pump coin ($SB), with no dependencies.
// Layout from pump.fun's public docs: docs/instructions/COIN_CREATION.md, CREATE_WITH_PUMP_COIN_QUOTE.md and idl/pump.json.
import crypto from 'node:crypto';
import { b58decode } from './solana.js';

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = '';
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}
const key = (a) => { const k = typeof a === 'string' ? b58decode(a) : Buffer.from(a); if (!k || k.length !== 32) throw new Error(`bad address ${a}`); return k; };

export const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const MAYHEM = 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const SYSTEM = '11111111111111111111111111111111';
export const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
export const WSOL = 'So11111111111111111111111111111111111111112';
export const QUOTE_CONTROL = '6z6GDdfb2AjR9ZhJmAUQ5cipJCVxQvLJhB2H8mCwTFBP';
export const WBTC = '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh';
/** The account pump.fun pays a holder-rewards coin's creator fee into. */
export const holderRewardsOf = (mint) => pda(['holder-rewards', key(mint)], PUMP);
const CREATE_V2 = Buffer.from([214, 144, 76, 236, 95, 139, 49, 180]);
const CURVE_DISC = Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]);

// ---- ed25519: is a 32-byte string a point on the curve? (program-derived addresses must not be) ----
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;
const pow = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
const D = mod(-121665n * pow(121666n, P - 2n));
export function onCurve(bytes) {
  const b = Buffer.from(bytes);
  const sign = b[31] >> 7; b[31] &= 0x7f;
  const y = BigInt('0x' + Buffer.from(b).reverse().toString('hex'));
  if (y >= P) return false;
  const y2 = y * y % P, u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  const x2 = u * pow(v, P - 2n) % P;
  if (x2 === 0n) return sign === 0;
  return pow(x2, (P - 1n) / 2n) === 1n; // x² must be a square
}

/** Solana's findProgramAddress. */
export function pda(seeds, program) {
  const prog = key(program);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(typeof s === 'string' ? Buffer.from(s) : s);
    h.update(Buffer.from([bump])); h.update(prog); h.update(Buffer.from('ProgramDerivedAddress'));
    const out = h.digest();
    if (!onCurve(out)) return b58(out);
  }
  throw new Error('no program address');
}
export const ata = (owner, mint, tokenProgram) => pda([key(owner), key(tokenProgram), key(mint)], ATA_PROGRAM);

// ---- the pump.fun accounts ----
export const curveOf = (mint) => pda(['bonding-curve', key(mint)], PUMP);

/** Read a bonding curve account (layout from the IDL's BondingCurve). */
export function parseCurve(data) {
  const b = Buffer.from(data);
  if (b.length < 142 || !b.subarray(0, 8).equals(CURVE_DISC)) return null;
  const u64 = (o) => b.readBigUInt64LE(o);
  return {
    virtual_token_reserves: u64(8), virtual_quote_reserves: u64(16), real_token_reserves: u64(24), real_quote_reserves: u64(32), token_total_supply: u64(40),
    complete: b[48] === 1, creator: b58(b.subarray(49, 81)), is_mayhem_mode: b[81] === 1, is_cashback_coin: b[82] === 1,
    quote_mint: b58(b.subarray(83, 115)), creator_fee_bps: u64(115), can_edit_creator_fee: b[123] === 1, is_holder_reward: b[124] === 1, depth: b[141],
  };
}

const str = (s) => { const v = Buffer.from(s, 'utf8'); const l = Buffer.alloc(4); l.writeUInt32LE(v.length); return Buffer.concat([l, v]); };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

/** create_v2's data: name, symbol, uri, creator, is_mayhem_mode, is_cashback_enabled, creator_fee_bps, is_holder_reward. */
export function createV2Data({ name, symbol, uri, creator, creatorFeeBps = 0, holderReward = false }) {
  if (Buffer.byteLength(name) > 32 || Buffer.byteLength(symbol) > 13 || Buffer.byteLength(uri) > 200) throw new Error('name, symbol or uri too long');
  return Buffer.concat([CREATE_V2, str(name), str(symbol), str(uri), key(creator), Buffer.from([0]), Buffer.from([0]), u64le(creatorFeeBps), Buffer.from([holderReward ? 1 : 0])]);
}

/**
 * The create_v2 instruction for `mint`, paid by `user`, paired with the pump coin `quote`.
 * quote = { mint, tokenProgram, migrated, pool?: { pool, base, quote } }
 */
export function createV2Ix({ mint, user, name, symbol, uri, creatorFeeBps, quote, holderReward = false }) {
  const curve = curveOf(mint);
  const mayhemVault = pda(['sol-vault'], MAYHEM);
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const keys = [
    k(mint, true, true),
    k(pda(['mint-authority'], PUMP)),
    k(curve, true),
    k(ata(curve, mint, TOKEN_2022), true),
    k(pda(['global'], PUMP)),
    k(user, true, true),
    k(SYSTEM),
    k(TOKEN_2022),
    k(ATA_PROGRAM),
    k(MAYHEM, true),
    k(pda(['global-params'], MAYHEM)),
    k(mayhemVault, true),
    k(pda(['mayhem-state', key(mint)], MAYHEM), true),
    k(ata(mayhemVault, mint, TOKEN_2022), true),
    k(pda(['__event_authority'], PUMP)),
    k(PUMP),
  ];
  if (quote && quote.kind === 'control') {
    // a quote pump.fun allows through its quote-control list (WBTC): mint, the curve's vault, token program, the list
    keys.push(k(quote.mint), k(ata(curve, quote.mint, quote.tokenProgram), true), k(quote.tokenProgram), k(QUOTE_CONTROL));
  } else if (quote) {
    // remaining accounts for a pump-coin quote, in the documented order; extra writability is harmless, missing writability fails
    keys.push(k(quote.mint), k(ata(curve, quote.mint, quote.tokenProgram), true), k(quote.tokenProgram), k(QUOTE_CONTROL, true), k(curveOf(quote.mint), true));
    if (quote.migrated) keys.push(k(quote.pool.pool, true), k(quote.pool.base, true), k(quote.pool.quote, true));
  }
  // with holder rewards on, pump.fun makes PDA(["holder-rewards", mint]) the creator and pays the creator fee to holders
  return { program: PUMP, keys, data: createV2Data({ name, symbol, uri, creator: user, creatorFeeBps, holderReward }) };
}

export const computeIxs = (units, microLamports) => [
  { program: COMPUTE_BUDGET, keys: [], data: Buffer.concat([Buffer.from([2]), (() => { const b = Buffer.alloc(4); b.writeUInt32LE(units); return b; })()]) },
  ...(microLamports > 0 ? [{ program: COMPUTE_BUDGET, keys: [], data: Buffer.concat([Buffer.from([3]), u64le(microLamports)]) }] : []),
];

// ---- a legacy transaction message ----
const cu16 = (n) => { const out = []; for (;;) { let b = n & 0x7f; n >>= 7; if (n) { out.push(b | 0x80); } else { out.push(b); break; } } return Buffer.from(out); };

/** Compile instructions into a legacy message; payer first. Returns { message, keys, required }. */
export function compile(ixs, payer, blockhash) {
  const meta = new Map();
  const touch = (pubkey, writable, signer) => { const m = meta.get(pubkey) || { writable: false, signer: false }; m.writable ||= writable; m.signer ||= signer; meta.set(pubkey, m); };
  touch(payer, true, true);
  for (const ix of ixs) { for (const a of ix.keys) touch(a.pubkey, a.writable, a.signer); touch(ix.program, false, false); }
  const all = [...meta.entries()];
  const group = (s, w) => all.filter(([p, m]) => m.signer === s && m.writable === w && p !== payer).map(([p]) => p);
  const order = [payer, ...group(true, true), ...group(true, false), ...group(false, true), ...group(false, false)];
  const idx = new Map(order.map((p, i) => [p, i]));
  const signers = order.filter((p) => meta.get(p).signer), roSigned = signers.filter((p) => !meta.get(p).writable).length;
  const roUnsigned = order.filter((p) => !meta.get(p).signer && !meta.get(p).writable).length;
  const parts = [Buffer.from([signers.length, roSigned, roUnsigned]), cu16(order.length), ...order.map(key), key(blockhash), cu16(ixs.length)];
  for (const ix of ixs) parts.push(Buffer.from([idx.get(ix.program)]), cu16(ix.keys.length), Buffer.from(ix.keys.map((a) => idx.get(a.pubkey))), cu16(ix.data.length), ix.data);
  return { message: Buffer.concat(parts), keys: order, required: signers.length };
}

/** A transaction with empty signature slots, and one signer's signature filled in. */
export function withSignature({ message, keys, required }, signer, privateKey) {
  const sigs = Buffer.alloc(64 * required);
  const i = keys.slice(0, required).indexOf(signer);
  if (i < 0) throw new Error('not a signer');
  crypto.sign(null, message, privateKey).copy(sigs, 64 * i);
  return Buffer.concat([cu16(required), sigs, message]);
}

// ---- the first buy on a paired coin ----
export const FEE_CONFIG = '8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt'; // Pump Fees PDA ["fee_config", pump program]
/** pump.fun's 8 buyback fee recipient wallets (docs/FEE_RECIPIENTS.md); trades on a token-paired coin pay that wallet's quote ATA. */
export const BUYBACK = ['5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD', '9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7', 'GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL', '3BpXnfJaUTiwXnJNe7Ej1rcbzqTTQUvLShZaWazebsVR',
  '5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6', 'EHAAiTxcdDwQ3U4bU6YcMsQGaekdzLS3B5SmYo46kJtL', '5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD', 'A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW'];
const BUY_EXACT_QUOTE_IN_V3 = Buffer.from([225, 247, 80, 30, 213, 179, 132, 136]);
const POOL_DISC = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);

/** createAssociatedTokenAccountIdempotent: makes owner's account for mint if it is missing, paid by payer. */
export function ataIdempotentIx(payer, owner, mint, tokenProgram) {
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  return { program: ATA_PROGRAM, keys: [k(payer, true, true), k(ata(owner, mint, tokenProgram), true), k(owner), k(mint), k(SYSTEM), k(tokenProgram)], data: Buffer.from([1]) };
}

/** buy_exact_quote_in_v3 (docs/instructions/TRADE_V3.md): spend exactly `spend` quote units on a create_v2 coin. */
export function buyExactQuoteInV3Ix({ mint, user, quoteMint, quoteTokenProgram, spend, minOut, buyback }) {
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const curve = curveOf(mint);
  const keys = [
    k(pda(['global'], PUMP)),
    k(mint),
    k(quoteMint),
    k(TOKEN_2022),
    k(quoteTokenProgram),
    k(curve, true),
    k(ata(curve, mint, TOKEN_2022), true),
    k(ata(curve, quoteMint, quoteTokenProgram), true),
    k(user, true, true),
    k(ata(user, mint, TOKEN_2022), true),
    k(ata(user, quoteMint, quoteTokenProgram), true),
    k(pda(['user_volume_accumulator', key(user)], PUMP), true),
    k(FEE_CONFIG),
    k(ata(buyback, quoteMint, quoteTokenProgram), true),
    k(SYSTEM),
    k(pda(['__event_authority'], PUMP)),
    k(PUMP),
  ];
  return { program: PUMP, keys, data: Buffer.concat([BUY_EXACT_QUOTE_IN_V3, u64le(spend), u64le(minOut)]) };
}

/** A PumpSwap pool's vaults, read from the account (pump_amm.json Pool). */
export function parsePool(data) {
  const b = Buffer.from(data);
  if (b.length < 203 || !b.subarray(0, 8).equals(POOL_DISC)) return null;
  return { base_mint: b58(b.subarray(43, 75)), quote_mint: b58(b.subarray(75, 107)), base: b58(b.subarray(139, 171)), quote: b58(b.subarray(171, 203)) };
}

const readCu16 = (b, at) => { let n = 0, s = 0, i = at; for (;;) { const x = b[i++]; n |= (x & 0x7f) << (7 * s++); if (!(x & 0x80)) break; if (s > 3) throw new Error('bad length'); } return [n, i]; };
/** Split a wire transaction (legacy or v0) into its signatures and message, with the message's signer count and keys. */
export function splitTx(buf) {
  const b = Buffer.from(buf);
  const [n, at] = readCu16(b, 0);
  const message = b.subarray(at + 64 * n);
  const signatures = Array.from({ length: n }, (_, i) => b.subarray(at + 64 * i, at + 64 * (i + 1)));
  let o = message[0] & 0x80 ? 1 : 0; // v0 messages start with a version byte
  const required = message[o];
  const [nk, ko] = readCu16(message, o + 3);
  const keys = Array.from({ length: nk }, (_, i) => b58(message.subarray(ko + 32 * i, ko + 32 * (i + 1))));
  if (n !== required || ko + 32 * nk > message.length) throw new Error('malformed transaction');
  return { signatures, message, required, keys, version: o ? 0 : 'legacy' };
}

/** The top-level instructions of a (legacy or v0) message: program id, account keys (or "alt:<n>" for lookup-table entries), data. */
export function instructionsOf(message) {
  const m = Buffer.from(message);
  let o = m[0] & 0x80 ? 1 : 0;
  o += 3;
  const [nk, ko] = readCu16(m, o);
  const keys = Array.from({ length: nk }, (_, i) => b58(m.subarray(ko + 32 * i, ko + 32 * (i + 1))));
  o = ko + 32 * nk + 32; // the recent blockhash
  const [ni, io] = readCu16(m, o); o = io;
  const out = [];
  for (let i = 0; i < ni; i++) {
    const p = m[o++];
    const [na, ao] = readCu16(m, o); o = ao;
    const accounts = Array.from(m.subarray(o, o + na)).map((x) => (x < nk ? keys[x] : `alt:${x}`)); o += na;
    const [nd, dO] = readCu16(m, o); o = dO;
    const data = m.subarray(o, o + nd); o += nd;
    if (p >= nk) throw new Error('a program id from a lookup table');
    out.push({ program: keys[p], accounts, data });
  }
  return out;
}
export const JUPITER_V6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
/**
 * A swap from an outside API, checked before the owner is asked to sign it: only the expected programs at the top level, SOL moved
 * only into the owner's own wrapped-SOL account, token instructions only to wrap and unwrap the owner's SOL. Returns a reason, or null.
 */
export function swapProblem(message, wallet) {
  let ixs; try { ixs = instructionsOf(message); } catch (e) { return `unreadable: ${e.message}`; }
  const wsol = ata(wallet, WSOL, TOKEN);
  for (const ix of ixs) {
    if (ix.program === COMPUTE_BUDGET || ix.program === JUPITER_V6) continue;
    if (ix.program === ATA_PROGRAM) { if (ix.accounts[0] !== wallet) return 'an account creation paid by someone else'; continue; }
    if (ix.program === SYSTEM) {
      if (ix.data.readUInt32LE(0) !== 2) return 'a System instruction other than a transfer';
      if (ix.accounts[0] !== wallet || ix.accounts[1] !== wsol) return 'SOL sent somewhere other than the owner\'s wrapped-SOL account';
      continue;
    }
    if (ix.program === TOKEN || ix.program === TOKEN_2022) {
      const k = ix.data[0];
      if (k === 17) continue; // SyncNative
      if (k === 9 && ix.accounts[1] === wallet && ix.accounts[2] === wallet) continue; // CloseAccount back to the owner
      return `a token instruction (${k}) that is not wrapping or unwrapping the owner's SOL`;
    }
    return `an unexpected program ${ix.program}`;
  }
  return null;
}
/** A transaction with all signature slots empty, for the owner to sign. */
export const unsigned = ({ message, required }) => Buffer.concat([cu16(required), Buffer.alloc(64 * required), message]);
/** SystemProgram transfer, used for the Jito tip. */
export const transferIx = (from, to, lamports) => ({ program: SYSTEM, keys: [{ pubkey: from, writable: true, signer: true }, { pubkey: to, writable: true, signer: false }], data: Buffer.concat([Buffer.from([2, 0, 0, 0]), u64le(lamports)]) });
/** Jito's tip accounts (getTipAccounts), used when the block engine doesn't answer. */
export const JITO_TIP = ['96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5', 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe', 'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY', 'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', 'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt', 'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL', '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT'];

// ---- creator fee sharing (Pump Fees program), from pump.fun's docs/instructions/CREATOR_FEE_SHARING.md and idl/pump_fees.json ----
export const PUMP_FEES = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';
const CREATE_SHARING = Buffer.from([195, 78, 86, 76, 111, 52, 251, 213]);
const UPDATE_SHARES_V2 = Buffer.from([111, 251, 49, 6, 78, 78, 106, 18]);
export const sharingConfigOf = (mint) => pda(['sharing-config', key(mint)], PUMP_FEES);
/**
 * Opt a just-created coin into fee sharing and lock its shareholders, signed by its creator `user`.
 * shareholders = [{ address, bps }], summing to 10,000; the first must be `user` (the current sole shareholder).
 */
export function feeSharingIxs({ mint, user, quote, shareholders }) {
  if (shareholders.reduce((a, x) => a + x.bps, 0) !== 10_000 || new Set(shareholders.map((x) => x.address)).size !== shareholders.length) throw new Error('bad fee shares');
  const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
  const sharing = sharingConfigOf(mint), curve = curveOf(mint);
  const pumpVault = pda(['creator-vault', key(sharing)], PUMP), ammVault = pda(['creator_vault', key(sharing)], PUMP_SWAP);
  const feesEvents = pda(['__event_authority'], PUMP_FEES), pumpEvents = pda(['__event_authority'], PUMP), ammEvents = pda(['__event_authority'], PUMP_SWAP);
  const global = pda(['global'], PUMP);
  const create = { program: PUMP_FEES, data: CREATE_SHARING, keys: [
    k(feesEvents), k(PUMP_FEES), k(user, true, true), k(global), k(mint), k(sharing, true), k(SYSTEM), k(curve, true), k(PUMP), k(pumpEvents),
    // pool, AMM program and its event authority are for graduated coins: a new coin passes the program id for "none"
    k(PUMP_FEES), k(PUMP_FEES), k(PUMP_FEES),
  ] };
  const vec = Buffer.alloc(4); vec.writeUInt32LE(shareholders.length);
  const data = Buffer.concat([UPDATE_SHARES_V2, vec, ...shareholders.map((x) => { const b = Buffer.alloc(2); b.writeUInt16LE(x.bps); return Buffer.concat([key(x.address), b]); })]);
  const update = { program: PUMP_FEES, data, keys: [
    k(feesEvents), k(PUMP_FEES), k(user, true, true), k(global), k(mint), k(sharing, true), k(curve), k(pumpVault, true),
    k(ata(pumpVault, quote.mint, quote.tokenProgram), true), k(SYSTEM), k(PUMP), k(pumpEvents), k(PUMP_SWAP), k(ammEvents),
    k(quote.mint), k(quote.tokenProgram), k(ATA_PROGRAM), k(ammVault, true), k(ata(ammVault, quote.mint, quote.tokenProgram), true),
    // remaining: the current shareholders (just the creator) and their quote token accounts
    k(user, true), k(ata(user, quote.mint, quote.tokenProgram), true),
  ] };
  // the creator vaults' quote token accounts must exist before the shares are set
  return [ataIdempotentIx(user, pumpVault, quote.mint, quote.tokenProgram), ataIdempotentIx(user, ammVault, quote.mint, quote.tokenProgram), create, update];
}
