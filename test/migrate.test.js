import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

const MINT = 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MW = '6Agsy98e28WZfon1YBQkmvm5zsrFnrhVL4faNgRzrwHp';
const ALICE = 'AeQ53N8iognhxxeHAPfJ7YN5XBQWArwJqddt9idqYnfz', BOB = '3BFPttG2QNAZqhxYXAiRU3nTxksM6c1qFscxvuoaWYaE';

// a fake chain: transactions by signature, and the migration account's signature list
const TX = new Map(); let SIGS = [];
const bal = (owner, amount, i) => ({ accountIndex: i, mint: MINT, owner, uiTokenAmount: { amount: String(amount), decimals: 6 } });
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const { method, params } = JSON.parse(b);
  let result = null;
  if (method === 'getAccountInfo') result = { value: { owner: TOKEN, data: { parsed: { info: { decimals: 6 } } } } };
  if (method === 'getTokenAccountsByOwner') result = { value: params[0] === ALICE ? [{ pubkey: 'AliceAta1111111111111111111111111111111111', account: { data: { parsed: { info: { tokenAmount: { amount: '5000000000' } } } } } }] : [] };
  if (method === 'getLatestBlockhash') result = { value: { blockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi', lastValidBlockHeight: 99 } };
  if (method === 'getTransaction') result = TX.get(params[0]) || null;
  if (method === 'getSignaturesForAddress') { const until = params[1]?.until; const out = []; for (const s of SIGS) { if (s.signature === until) break; out.push(s); } result = out; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
}).listen(0);
after(() => mock.close());
Object.assign(process.env, { DB_PATH: ':memory:', SOLANA_RPC: `http://127.0.0.1:${mock.address().port}`, X_FEED: 'off' });

const migrate = await import('../src/migrate.js');
const { cfg } = await import('../src/config.js');
const { b58encode } = await import('../src/solana.js');
const sig = () => b58encode(crypto.randomBytes(64));

test('closed until MIGRATION_WALLET is set', async () => {
  const s = await migrate.status();
  assert.equal(s.open, false); assert.equal(s.migration_wallet, null);
  assert.equal((await migrate.prepare(ALICE)).status, 'closed');
});

test('prepare: the token, the derived deposit account and a blockhash', async () => {
  cfg.migrationWallet = MW;
  const p = await migrate.prepare(ALICE);
  assert.equal(p.status, 'ready');
  assert.equal(p.deposit_account, migrate.ataOf(MW, MINT, TOKEN));
  assert.equal(p.source_raw, '5000000000'); assert.equal(p.decimals, 6); assert.ok(p.blockhash);
  assert.match((await migrate.prepare(BOB)).reason, /holds no \$SB/);
  assert.match((await migrate.prepare('nope')).reason, /not a Solana wallet/);
  assert.equal((await migrate.prepare(MW)).status, 'rejected');
});

test('a deposit is read from the chain, never from the page', async () => {
  const s = sig();
  assert.equal((await migrate.record(s)).status, 'pending');                     // not landed yet
  TX.set(s, { slot: 10, blockTime: 1797800000, meta: { err: null,
    preTokenBalances: [bal(ALICE, 5000000000, 1)], postTokenBalances: [bal(ALICE, 3000000000, 1), bal(MW, 2000000000, 2)] } });
  const r = await migrate.record(s);
  assert.equal(r.status, 'recorded');
  assert.deepEqual([r.deposit.wallet, r.deposit.amount, r.deposit.held_before, r.deposit.held_after], [ALICE, '2000000000', '5000000000', '3000000000']);
  assert.equal((await migrate.record(s)).already, true);                         // same signature twice: one row
  const st = await migrate.status(ALICE);
  assert.equal(st.mine.total, '2000'); assert.equal(st.totals.wallets, 1);

  const bad = sig(); TX.set(bad, { slot: 11, meta: { err: { InstructionError: [1, 'x'] } } });
  assert.equal((await migrate.record(bad)).status, 'failed');
  const other = sig(); TX.set(other, { slot: 12, meta: { err: null, preTokenBalances: [bal(ALICE, 3000000000, 1)], postTokenBalances: [bal(ALICE, 2000000000, 1), bal(BOB, 1000000000, 2)] } });
  assert.equal((await migrate.record(other)).status, 'none');                    // sent to someone else
  assert.equal((await migrate.record('xyz')).status, 'rejected');
});

test('the scanner records tokens sent straight to the migration wallet', async () => {
  const d = sig();
  TX.set(d, { slot: 20, blockTime: 1797800500, meta: { err: null, preTokenBalances: [bal(BOB, 700000000, 1), bal(MW, 2000000000, 2)], postTokenBalances: [bal(BOB, 0, 1), bal(MW, 2700000000, 2)] } });
  SIGS = [{ signature: d, err: null }];
  const r = await migrate.scan();
  assert.equal(r.added, 1);
  assert.equal((await migrate.scan()).scanned, 0, 'next scan starts after what it saw');
  const csv = migrate.csv();
  assert.match(csv, new RegExp(`^${ALICE},2000,2000000000,2000,0,1,0,5000,`, 'm'));
  assert.match(csv, new RegExp(`^${BOB},700,700000000,700,0,1,0,700,`, 'm'));
  assert.equal(migrate.csv('deposit').trim().split('\n').length, 3);
  assert.equal((await migrate.status()).totals.amount, '2700');
});

test('refunds: found by the scanner, recorded by signature or by hand, and taken off the airdrop', async () => {
  const carol = b58encode(crypto.randomBytes(32));
  const prev = SIGS[0].signature;
  // the migration wallet sends 500 back to ALICE, and 100 to carol (who never deposited)
  const r1 = sig(), r2 = sig();
  TX.set(r1, { slot: 30, blockTime: 1797801000, meta: { err: null, preTokenBalances: [bal(MW, 2700000000, 1), bal(ALICE, 3000000000, 2)], postTokenBalances: [bal(MW, 2200000000, 1), bal(ALICE, 3500000000, 2)] } });
  TX.set(r2, { slot: 31, blockTime: 1797801100, meta: { err: null, preTokenBalances: [bal(MW, 2200000000, 1)], postTokenBalances: [bal(MW, 2100000000, 1), bal(carol, 100000000, 2)] } });
  SIGS = [{ signature: r2, err: null }, { signature: r1, err: null }, { signature: prev, err: null }];
  const sc = await migrate.scan();
  assert.equal(sc.refunds, 1); assert.equal(sc.added, 0);
  let st = await migrate.status(ALICE);
  assert.deepEqual([st.mine.total, st.mine.deposited, st.mine.refunded, st.mine.refunds.length], ['1500', '2000', '500', 1]);
  assert.equal(st.totals.amount, '2200'); assert.equal(st.totals.refunded, '500');
  assert.match(migrate.csv(), new RegExp(`^${ALICE},1500,1500000000,2000,500,1,1,5000,`, 'm'));

  // by signature: already recorded, a deposit is not a refund, carol is not a depositor, wrong wallet
  assert.equal((await migrate.recordRefund(r1)).already, true);
  assert.match((await migrate.recordRefund(prev)).reason, /deposit, not a refund/);
  assert.equal((await migrate.recordRefund(r2)).status, 'not_depositor');
  const r3 = sig();
  TX.set(r3, { slot: 32, meta: { err: null, preTokenBalances: [bal(MW, 2100000000, 1), bal(BOB, 0, 2)], postTokenBalances: [bal(MW, 2000000000, 1), bal(BOB, 100000000, 2)] } });
  assert.match((await migrate.recordRefund(r3, { wallet: ALICE })).reason, /not to/);
  assert.equal((await migrate.recordRefund(r3, { note: 'asked on X' })).status, 'recorded');
  assert.equal((await migrate.status(BOB)).mine.total, '600');

  // by hand: BOB was paid the rest another way
  assert.match((await migrate.manualRefund({ wallet: BOB, amount: '1.1234567' })).reason, /decimals/);
  assert.equal((await migrate.manualRefund({ wallet: carol, amount: '5' })).status, 'not_depositor');
  const m = await migrate.manualRefund({ wallet: BOB, amount: '600', note: '=paid, from the team wallet' });
  assert.equal(m.status, 'recorded'); assert.match(m.refund.id, /^manual-/);
  st = await migrate.status(BOB);
  assert.equal(st.mine.total, '0'); assert.equal(st.totals.wallets, 1);
  const rc = migrate.csv('refund');
  assert.equal(rc.trim().split('\n').length, 4);
  assert.match(rc, /"'=paid, from the team wallet"/, 'notes are quoted and never read as a formula');

  // undo
  assert.equal(migrate.undoRefund(m.refund.id).status, 'removed');
  assert.equal((await migrate.status(BOB)).mine.total, '600');
  assert.equal(migrate.undoRefund('nope').status, 'not_found');
});
