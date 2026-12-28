import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLD = 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH', NEW = 'GM8EysYT8NRSsoULdeYShbRsUdhoUoiB9EN4eW3YETCH', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MW = '6Agsy98e28WZfon1YBQkmvm5zsrFnrhVL4faNgRzrwHp';
const ALICE = 'AeQ53N8iognhxxeHAPfJ7YN5XBQWArwJqddt9idqYnfz', BOB = '3BFPttG2QNAZqhxYXAiRU3nTxksM6c1qFscxvuoaWYaE', CAROL = '71HqVejsALyNvTQmT2FKb2XfamiiDFPyvrZtZXr9qtj2';

// the swap wallet: a fresh key, exported the way wallets do (base58 of seed + public key)
const kp = crypto.generateKeyPairSync('ed25519');
const seed = Buffer.from(kp.privateKey.export({ format: 'jwk' }).d, 'base64url'), pub = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');

// a fake chain
const TX = new Map(), STATUS = new Map(), SENT = [];
let HEIGHT = 50, LVB = 100, SWAPBAL = 10_000_000_000n, SEND = 'ok';
const bal = (owner, amount, i) => ({ accountIndex: i, mint: OLD, owner, uiTokenAmount: { amount: String(amount), decimals: 6 } });
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const { method, params } = JSON.parse(b);
  let result = null, error = null;
  if (method === 'getAccountInfo') result = { value: { owner: TOKEN, data: { parsed: { info: { decimals: 6 } } } } };
  if (method === 'getTransaction') result = TX.get(params[0]) || null;
  if (method === 'getLatestBlockhash') result = { value: { blockhash: b58(crypto.createHash('sha256').update(String(LVB)).digest()), lastValidBlockHeight: LVB } };   // a new blockhash with each new validity window
  if (method === 'getTokenAccountBalance') result = { value: { amount: SWAPBAL.toString(), decimals: 6 } };
  if (method === 'getBlockHeight') result = HEIGHT;
  if (method === 'getSignatureStatuses') result = { value: params[0].map((s) => STATUS.get(s) || null) };
  if (method === 'sendTransaction') {
    if (SEND === 'drop') { req.socket.destroy(); return; }
    if (SEND === 'reject') error = { code: -32002, message: 'Transaction simulation failed' };
    else { SENT.push(Buffer.from(params[0], 'base64')); result = 'ignored'; }
  }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...(error ? { error } : { result }) }));
}).listen(0);
after(() => mock.close());

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
fs.writeFileSync(path.join(dir, 'snap.csv'), `# test snapshot\nwallet,amount\n${ALICE},3000\n${BOB},500.5\n`);
// base58 here, so the config is read only after the environment is set
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (buf) => { let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x === 0) s = '1' + s; else break; } return s; };
Object.assign(process.env, { DB_PATH: ':memory:', SOLANA_RPC: `http://127.0.0.1:${mock.address().port}`, X_FEED: 'off', MIGRATION_WALLET: MW,
  SWAP_MINT: NEW, SWAP_WALLET_SECRET: b58(Buffer.concat([seed, pub])), SWAP_SNAPSHOT_FILE: path.join(dir, 'snap.csv'), SWAP_PRIORITY_MICROLAMPORTS: '0', SWAP_APPROVAL: 'off', SWAP_WALLET: '' });
const migrate = await import('../src/migrate.js');
const swap = await import('../src/swap.js');
const store = await import('../src/db.js');
const { cfg } = await import('../src/config.js');
const tx = await import('../src/pumptx.js');
const { b58encode } = await import('../src/solana.js');
const sig = () => b58encode(crypto.randomBytes(64));
const SWAPW = b58encode(pub);

function deposit(wallet, amount) {
  const s = sig();
  TX.set(s, { slot: 10, blockTime: 1797800000 + TX.size, meta: { err: null,
    preTokenBalances: [bal(wallet, 9_000_000_000, 1)], postTokenBalances: [bal(wallet, 9_000_000_000 - amount, 1), bal(MW, amount, 2)] } });
  return s;
}
// read a payout transaction back: its signature checks out, and it sends `amount` of the new token to `to`
function checkSent(raw, to, amount) {
  const sigBytes = raw.subarray(1, 65), msg = raw.subarray(65);
  assert.equal(raw[0], 1, 'one signer');
  assert.ok(crypto.verify(null, msg, kp.publicKey, sigBytes), 'signed by the swap wallet');
  const keys = []; const n = msg[3]; for (let i = 0; i < n; i++) keys.push(b58encode(msg.subarray(4 + 32 * i, 36 + 32 * i)));
  assert.equal(keys[0], SWAPW, 'the swap wallet pays the fee');
  assert.ok(keys.includes(tx.ata(to, NEW, TOKEN)), 'to the holder\'s account for the new token');
  assert.ok(keys.includes(tx.ata(SWAPW, NEW, TOKEN)), 'from the swap wallet\'s account');
  const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = 6;
  assert.ok(msg.includes(data), 'TransferChecked of the amount');
  return b58encode(sigBytes);
}

test('the swap wallet key is read from its secret and never shown', () => {
  assert.equal(swap.swapWallet(), SWAPW);
  assert.equal(swap.configured(), true);
  assert.equal(swap.seedSnapshot(6).loaded, 2);
  assert.equal(swap.remaining(ALICE).left, 3_000_000_000n);
  assert.equal(swap.remaining(BOB).left, 500_500_000n);
  assert.equal(swap.remaining(CAROL).left, 0n);
  assert.equal(swap.convert(1_000_000n, 6, 9), 1_000_000_000n); assert.equal(swap.convert(1_000_000n, 6, 2), 100n);
});

test('a deposit asked for the airdrop is not swapped, and still uses up allowance', async () => {
  const s = deposit(BOB, 100_000_000);
  const r = await migrate.record(s, 'page', 'airdrop');
  assert.equal(r.status, 'recorded'); assert.equal(r.payout, null);
  assert.equal(store.migrateDeposit(s).mode, 'airdrop');
  assert.equal(swap.remaining(BOB).left, 400_500_000n);
  assert.equal((await migrate.status()).totals.amount, '100');
});

test('a swap pays the new token 1:1, recorded before it is sent, confirmed from the chain', async () => {
  const s = deposit(ALICE, 2_000_000_000);
  const r = await migrate.record(s, 'page', 'swap');
  assert.equal(r.payout.state, 'pending'); assert.equal(r.payout.amount, '2000000000'); assert.equal(r.payout.over, '0');
  const d = await swap.processPayouts();
  assert.equal(d.sent, 1); assert.equal(SENT.length, 1);
  const txSig = checkSent(SENT[0], ALICE, 2_000_000_000);
  const p = store.migratePayout(s);
  assert.equal(p.state, 'sending'); assert.equal(p.tx, txSig); assert.equal(p.last_valid, LVB);
  await swap.processPayouts();                                   // not seen on chain yet, blockhash still valid: nothing new is sent
  assert.equal(SENT.length, 1); assert.equal(store.migratePayout(s).state, 'sending');
  STATUS.set(txSig, { confirmationStatus: 'confirmed', err: null });
  await swap.processPayouts();
  assert.equal(store.migratePayout(s).state, 'sent'); assert.equal(SENT.length, 1);
  const st = await migrate.status(ALICE);
  assert.equal(st.swap.mine.left, '1000'); assert.equal(st.swap.mine.payouts[0].state, 'sent'); assert.equal(st.swap.totals.paid, '2000');
  assert.equal(st.mine.total, '0', 'a swap is not in the airdrop');
  assert.equal((await migrate.record(s, 'page', 'swap')).already, true);
  assert.equal(store.migratePayouts().length, 1, 'one payout per deposit');
});

test('only up to the allowance is paid; the rest is recorded as over, and an empty allowance pays nothing', async () => {
  const s = deposit(ALICE, 1_500_000_000);
  const r = await migrate.record(s, 'scan');                    // found by the scanner: a swap while swaps are live
  assert.equal(store.migrateDeposit(s).mode, 'swap');
  assert.deepEqual([r.payout.amount, r.payout.old_amount, r.payout.over], ['1000000000', '1000000000', '500000000']);
  const c = await migrate.record(deposit(CAROL, 5_000_000), 'page', 'swap');
  assert.equal(c.payout.state, 'none'); assert.equal(c.payout.over, '5000000');
  await swap.processPayouts();
  checkSent(SENT.at(-1), ALICE, 1_000_000_000);
  STATUS.set(store.migratePayout(s).tx, { confirmationStatus: 'finalized', err: null });
  await swap.processPayouts();
  assert.equal(swap.remaining(ALICE).left, 0n);
  assert.match(migrate.csv('payout'), /old_over_allowance/);
});

test('a transaction that never lands is sent again only after its blockhash expires', async () => {
  const s = deposit(BOB, 200_000_000);
  await migrate.record(s, 'page', 'swap');
  await swap.processPayouts();
  const first = store.migratePayout(s).tx, n = SENT.length;
  HEIGHT = LVB;                                                    // still valid at its last block: wait
  await swap.processPayouts(); assert.equal(SENT.length, n);
  HEIGHT = LVB + 21; LVB = 300;                                     // expired, unseen: safe to send a new one
  await swap.processPayouts();                                     // marks it pending again
  await swap.processPayouts();                                     // sends the new one
  const p = store.migratePayout(s);
  assert.equal(SENT.length, n + 1); assert.notEqual(p.tx, first); assert.equal(p.attempts, 2);
  STATUS.set(p.tx, { confirmationStatus: 'confirmed', err: null });
  await swap.processPayouts();
  assert.equal(store.migratePayout(s).state, 'sent');
});

test('refused by the node, or a lost connection: left alone until it expires, then sent again', async () => {
  await migrate.record(deposit(BOB, 50_000_000), 'page', 'swap');
  const [p] = store.migratePayoutsIn(['pending']);
  SEND = 'reject'; await swap.processPayouts();
  assert.equal(store.migratePayout(p.deposit).state, 'sending', 'a refusal is no proof it went nowhere'); assert.match(store.migratePayout(p.deposit).error, /simulation/);
  HEIGHT = LVB + 21; LVB += 300;
  SEND = 'drop'; await swap.processPayouts(); await swap.processPayouts();
  assert.equal(store.migratePayout(p.deposit).state, 'sending', 'it may have gone out, so it is not sent again yet');
  SEND = 'ok';
  const n = SENT.length; await swap.processPayouts(); assert.equal(SENT.length, n);
  HEIGHT = LVB + 21; LVB = 1200;
  await swap.processPayouts(); await swap.processPayouts();
  assert.equal(SENT.length, n + 1);
  STATUS.set(store.migratePayout(p.deposit).tx, { confirmationStatus: 'confirmed', err: null });
  await swap.processPayouts(); assert.equal(store.migratePayout(p.deposit).state, 'sent');
});

test('paused, short of tokens, or over the per-payout cap: nothing is sent', async () => {
  store.putMigrateAllowance(CAROL, '9000000000000', 'admin');
  swap.setPaused(true);
  const a = deposit(CAROL, 1_000_000_000);
  await migrate.record(a, 'page', 'swap');
  assert.equal(store.migrateDeposit(a).mode, 'swap', 'while paused a swap joins the line and waits');
  const was = SENT.length; await swap.processPayouts(); assert.equal(SENT.length, was);
  swap.setPaused(false); await swap.processPayouts(); assert.equal(SENT.length, was + 1);
  const b = deposit(CAROL, 1_000_000_000); await migrate.record(b, 'page', 'swap');
  const n = SENT.length;
  SWAPBAL = 10n; await swap.processPayouts(); assert.equal(SENT.length, n, 'swap wallet too low');
  SWAPBAL = 10_000_000_000_000n; await swap.processPayouts(); assert.equal(SENT.length, n + 1);
  cfg.swapMaxPerPayout = '100';
  const c = deposit(CAROL, 500_000_000); const r = await migrate.record(c, 'page', 'swap');
  assert.equal(r.payout.state, 'held');
  await swap.processPayouts(); assert.equal(SENT.length, n + 1);
  assert.equal(swap.retry(c).status, 'queued');
  await swap.processPayouts(); assert.equal(SENT.length, n + 2);
  assert.equal(swap.retry('nope').status, 'not_found');
  cfg.swapMaxPerPayout = '';
});

test('allowances load from CSV, and bad lines are refused whole', () => {
  assert.equal(swap.loadAllowances(`wallet,amount\n${CAROL},12.5\nnot-a-wallet,1`).status, 'rejected');
  const r = swap.loadAllowances(`${CAROL},12.5`, { mode: 'add' });
  assert.equal(r.status, 'loaded'); assert.equal(store.migrateAllowance(CAROL).amount, '12500000');
});

test('a changed snapshot file is loaded on start, unless swaps are recorded; admin amounts are kept', () => {
  const file = path.join(dir, 'snap.csv'), before = fs.readFileSync(file, 'utf8');
  store.db.exec("DELETE FROM migrate_allowances"); swap.seedSnapshot(6);
  assert.equal(swap.seedSnapshot(6), null, 'the same file is not loaded twice');
  fs.writeFileSync(file, `wallet,amount\n${ALICE},10\n${CAROL},7\n`);
  assert.ok(store.migratePayoutCount() > 0);
  assert.equal(swap.seedSnapshot(6), null, 'swaps are recorded: the list stays');
  assert.equal(store.migrateAllowance(ALICE).amount, '3000000000');
  store.db.exec('DELETE FROM migrate_payouts');
  store.putMigrateAllowance(CAROL, '99', 'admin');
  assert.equal(swap.seedSnapshot(6).status, 'loaded');
  assert.equal(store.migrateAllowance(ALICE).amount, '10000000');
  assert.equal(store.migrateAllowance(BOB), null);
  assert.equal(store.migrateAllowance(CAROL).amount, '99');
  swap.loadAllowances(`${BOB},1`, { mode: 'replace' });
  assert.equal(swap.seedSnapshot(6), null, 'a list the admin replaced is left alone');
  fs.writeFileSync(file, before);
});
