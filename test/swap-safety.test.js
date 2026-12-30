// The swap against a chain that misbehaves: every wallet in the shipped snapshot, transactions that land late, land after the node
// said no, vanish, or land while they are being checked. Whatever happens, a wallet ends with exactly min(sent, snapshot balance).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const OLD = 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH', NEW = 'GM8EysYT8NRSsoULdeYShbRsUdhoUoiB9EN4eW3YETCH', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MW = '6Agsy98e28WZfon1YBQkmvm5zsrFnrhVL4faNgRzrwHp';
const SNAP = new URL('../snapshots/migrate-snapshot.csv', import.meta.url);
const raw6 = (s) => { const [a, b = ''] = s.split('.'); return BigInt(a + b.padEnd(6, '0')); };
const HOLD = new Map(fs.readFileSync(SNAP, 'utf8').split('\n').filter((l) => /^[1-9A-HJ-NP-Za-km-z]{32,44},[\d.]+$/.test(l.trim())).map((l) => { const [w, a] = l.trim().split(','); return [w, raw6(a)]; }));
const SUPPLY = [...HOLD.values()].reduce((a, b) => a + b, 0n);
let seedN = Number(process.env.SWAP_SEED || 7); const rnd = () => { seedN = (seedN * 1103515245 + 12345) % 2147483648; return seedN / 2147483648; }, int = (n) => Math.floor(rnd() * n);

const kp = crypto.generateKeyPairSync('ed25519');
const seed = Buffer.from(kp.privateKey.export({ format: 'jwk' }).d, 'base64url'), pub = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');
// base58 here: importing anything from src/ reads the config, and the environment is only set below
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58encode = (buf) => { let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x === 0) s = '1' + s; else break; } return s; };
const SW = b58encode(pub);

// ---- the chain ----
const C = { h: 1000, valid: new Map(), landed: new Map(), queue: [], got: new Map(), bank: SUPPLY * 3n, chaos: true, lag: 12, mode: null, hook: null, ext: null, mintDown: false, deps: new Map(), sends: 0 };
const settle = () => { for (const t of C.queue.splice(0)) { if (C.h < t.at) { C.queue.push(t); continue; } if (t.at <= C.valid.get(t.bh) && !C.landed.has(t.sig)) land(t, t.at); } };
function land(t, at) {
  const ok = C.bank >= t.amount;
  C.landed.set(t.sig, { at, to: t.to, amount: t.amount, err: ok ? null : { InstructionError: [3, { Custom: 1 }] } });
  if (ok) { C.bank -= t.amount; C.got.set(t.to, (C.got.get(t.to) || 0n) + t.amount); }
}
const step = (n) => { for (let i = 0; i < n; i++) { C.h++; settle(); } };
const OWNER = new Map();
function parse(raw, dry = false) {
  const msg = raw.subarray(65), n = msg[3], keys = []; for (let i = 0; i < n; i++) keys.push(b58encode(msg.subarray(4 + 32 * i, 36 + 32 * i)));
  if (!dry) assert.ok(crypto.verify(null, msg, kp.publicKey, raw.subarray(1, 65)));
  let o = 4 + 32 * n; const bh = b58encode(msg.subarray(o, o + 32)); o += 32; let out = null;
  const count = msg[o++];
  for (let i = 0; i < count; i++) { const prog = keys[msg[o++]], na = msg[o++], ac = [...msg.subarray(o, o + na)].map((k) => keys[k]); o += na; const nd = msg[o++], d = msg.subarray(o, o + nd); o += nd; if (prog === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL') OWNER.set(ac[1], ac[2]); if (prog === TOKEN && d[0] === 12) { assert.equal(out, null, 'one transfer in each payout'); assert.equal(ac[1], NEW); out = { to: ac[2], amount: d.readBigUInt64LE(1) }; } }
  return { sig: b58encode(raw.subarray(1, 65)), bh, ...out };
}
const rpc = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const { method, params } = JSON.parse(b); let result = null, error = null;
  if (C.chaos) step(int(6));
  if (method === 'getAccountInfo') { if (C.mintDown && params[0] === OLD) { res.writeHead(500); return res.end(); } result = { value: { owner: TOKEN, data: { parsed: { info: { decimals: 6, ...(params[0] === NEW && C.ext ? { extensions: C.ext } : {}) } } } } }; }
  if (method === 'getTransaction') { const l = C.landed.get(params[0]), own = l && OWNER.get(l.to); result = C.deps.get(params[0]) || (l && !l.err ? { slot: 1, meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: NEW, owner: own, uiTokenAmount: { amount: (l.amount - (C.skim || 0n)).toString(), decimals: 6 } }] } } : null); }
  if (method === 'getBalance') result = { value: C.sol ?? 1e9 };
  if (method === 'getMultipleAccounts') result = { value: params[0].map((_, i) => (i % 2 ? { data: ['', 'base64'] } : null)) };
  if (method === 'getMinimumBalanceForRentExemption') result = 2_157_600;
  if (method === 'simulateTransaction') { assert.equal(params[1].sigVerify, false); const t = parse(Buffer.from(params[0], 'base64'), true); C.simmed = (C.simmed || 0) + 1; result = { value: { err: t.amount > C.bank ? { InstructionError: [3, { Custom: 1 }] } : C.badTo === t.to ? { InstructionError: [2, 'Frozen'] } : null } }; }
  if (method === 'getLatestBlockhash') { const v = C.h + 150, bh = b58encode(crypto.createHash('sha256').update(`${v}:${C.valid.size}`).digest()); C.valid.set(bh, v); result = { value: { blockhash: bh, lastValidBlockHeight: v } }; }
  if (method === 'getTokenAccountBalance') result = { value: { amount: C.bank.toString(), decimals: 6 } };
  if (method === 'getBlockHeight') result = params?.[0]?.commitment === 'finalized' ? C.h - 32 : C.h;
  if (method === 'getSignatureStatuses') { result = { value: params[0].map((s) => { const l = C.landed.get(s); return l && C.h - l.at >= C.lag ? { confirmationStatus: 'confirmed', err: l.err } : null; }) }; C.hook?.(); }
  if (method === 'sendTransaction') {
    const t = parse(Buffer.from(params[0], 'base64')); C.sends++;
    const m = C.mode || (C.chaos ? ['ok', 'ok', 'ok', 'late', 'lost', 'reject', 'liar', 'drop', 'droplate'][int(9)] : 'ok');
    const v = C.valid.get(t.bh), at = m === 'late' || m === 'droplate' ? v - int(3) : C.h + 1 + int(4);
    if (!['lost', 'reject', 'drop'].includes(m)) C.queue.push({ ...t, at });
    if (m === 'drop' || m === 'droplate') return req.socket.destroy();
    if (m === 'reject') error = { code: -32002, message: 'Transaction simulation failed: Blockhash not found' };
    else if (m === 'liar') error = { code: -32002, message: 'Transaction simulation failed: This transaction has already been processed' };
    else result = t.sig;
  }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...(error ? { error } : { result }) }));
}).listen(0);
after(() => rpc.close());

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swapsafe-'));
const ENV = { DB_PATH: path.join(dir, 'a.db'), SOLANA_RPC: `http://127.0.0.1:${rpc.address().port}`, X_FEED: 'off', MIGRATION_WALLET: MW, SWAP_MINT: NEW, SWAP_WALLET_SECRET: b58encode(Buffer.concat([seed, pub])), SWAP_PRIORITY_MICROLAMPORTS: '0', SWAP_APPROVAL: 'off', SWAP_WALLET: '', SWAP_DRY_GAP_MS: '0', NO_ENGINE: '1' };
Object.assign(process.env, ENV);
const migrate = await import('../src/migrate.js'), swap = await import('../src/swap.js'), store = await import('../src/db.js'), tx = await import('../src/pumptx.js');
swap.seedSnapshot(6);
const ataNew = (w) => { const a = tx.ata(w, NEW, TOKEN); OWNER.set(a, w); return a; }, received = (w) => C.got.get(ataNew(w)) || 0n;
const wallet = () => b58encode(crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
function deposit(w, amount) {
  const s = b58encode(crypto.randomBytes(64)), bal = (owner, a, i) => ({ accountIndex: i, mint: OLD, owner, uiTokenAmount: { amount: String(a), decimals: 6 } });
  C.deps.set(s, { slot: 1, blockTime: 1798000000 + C.deps.size, meta: { err: null, preTokenBalances: [bal(w, amount + 5n, 1)], postTokenBalances: [bal(w, 5n, 1), bal(MW, amount, 2)] } });
  return s;
}
async function drain() {
  for (let i = 0; i < 4000; i++) {
    await swap.processPayouts();
    for (const p of store.migratePayoutsIn(['failed'])) swap.retry(p.deposit);
    if (!store.migratePayoutsIn(['pending', 'sending']).length) { step(400); return; }
    step(25);
  }
  assert.fail('payouts never finished');
}
const quiet = console.log, quietE = console.error; console.log = () => {}; console.error = () => {};
after(() => { console.log = quiet; console.error = quietE; });

test('the snapshot in use: every wallet and amount is loaded exactly', () => {
  assert.equal(HOLD.size, 153); assert.equal(SUPPLY, 604_291_405_744_796n); assert.equal(store.migrateAllowanceCount(), HOLD.size);
  for (const [w, a] of HOLD) assert.equal(store.migrateAllowance(w).amount, a.toString());
  for (const w of [MW, '3ztrPGTuQj82AmzVvQRn7UfHkFFaV8XT8LVCivAzneNR', 'Gsu4a6DhFf5KbC1c98ULyAk62g3UAt2JoFXmDYurjaLw', SW]) assert.ok(!HOLD.has(w), 'no project wallet in the list');
});

test('all holders swap on a misbehaving chain, and each gets exactly what they are owed', { timeout: 280_000 }, async () => {
  const owed = new Map(), jobs = [];
  for (const [w, a] of HOLD) {
    const kind = int(6), parts = kind === 0 ? [a] : kind === 1 ? [a / 3n, a / 3n, a - 2n * (a / 3n)] : kind === 2 ? [a * 5n + 1n] : kind === 3 ? [a, a, a] : kind === 4 ? [a / 2n] : [a - 1n, 957_000_000_000_000n];
    const p = parts.filter((x) => x > 0n), sent = p.reduce((x, y) => x + y, 0n); owed.set(w, sent < a ? sent : a);
    for (const amt of p) { const s = deposit(w, amt); jobs.push(s, s, s); }   // the page, a double click and the scanner all report it
  }
  const strangers = [...Array(25)].map(wallet); for (const w of strangers) jobs.push(deposit(w, 900_000_000_000_000n));
  jobs.sort(() => rnd() - 0.5);
  for (let i = 0; i < jobs.length; i += 40) { await Promise.all(jobs.slice(i, i + 40).map((s, k) => migrate.record(s, k % 2 ? 'scan' : 'page', k % 2 ? null : 'swap'))); await swap.processPayouts(); }
  await drain();
  const wrong = [...owed].filter(([w, a]) => received(w) !== a);
  assert.deepEqual(wrong.map(([w, a]) => ({ w: w.slice(0, 6), owed: a.toString(), got: received(w).toString() })), []);
  for (const w of strangers) assert.equal(received(w), 0n, 'not in the snapshot, nothing paid');
  assert.equal(SUPPLY * 3n - C.bank, [...owed.values()].reduce((a, b) => a + b, 0n), 'the swap wallet paid out exactly the total owed');
  // everyone comes back for more
  const before = C.bank; for (const [w, a] of [...HOLD].filter(([w, a]) => owed.get(w) === a).slice(0, 60)) await migrate.record(deposit(w, a), 'page', 'swap');
  await drain(); assert.equal(C.bank, before, 'a full allowance pays nothing more');
});

const calm = () => { Object.assign(C, { chaos: false, mode: null, hook: null, lag: 0 }); };
async function one(amount = 1_000_000n) { const w = wallet(); swap.loadAllowances(`${w},1000`); C.bank += 1_000_000_000n; const s = deposit(w, amount); await migrate.record(s, 'page', 'swap'); return { w, s }; }

test('a payout that lands at its last block, while it is being checked, is not sent twice', async () => {
  calm(); const { w, s } = await one(); C.mode = 'lost'; await swap.processPayouts(); C.mode = null;
  const p = store.migratePayout(s); C.h = p.last_valid;
  C.hook = () => { C.hook = null; land({ sig: p.tx, to: ataNew(w), amount: 1_000_000n }, C.h); C.h += 1; };
  await swap.processPayouts(); C.hook = null; await drain();
  assert.equal(received(w), 1_000_000n);
});
test('a node that says no but sent it anyway does not cause a second payment', async () => {
  calm(); const { w } = await one(); C.mode = 'liar'; await swap.processPayouts(); C.mode = null; await drain();
  assert.equal(received(w), 1_000_000n);
});
test('two copies of the server on one database pay each deposit once', { timeout: 60_000 }, async () => {
  calm(); const L = []; for (let i = 0; i < 12; i++) L.push(await one());
  const code = `const s=await import('./src/swap.js');console.log=()=>{};console.error=()=>{};for(let i=0;i<25;i++){await s.processPayouts().catch(()=>{});await new Promise(r=>setTimeout(r,15))}process.exit(0)`;
  await Promise.all([1, 2, 3].map(() => new Promise((ok) => spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], { env: { ...process.env, ...ENV }, stdio: 'ignore' }).on('exit', ok))));
  await drain();
  assert.deepEqual(L.map((x) => received(x.w)), L.map(() => 1_000_000n));
});
test('a restart between recording a deposit and queueing its payout does not lose it', async () => {
  calm(); const w = wallet(); swap.loadAllowances(`${w},1000`); C.bank += 1_000_000_000n;
  store.insertMigrateDeposit({ signature: 'x'.repeat(64), wallet: w, amount: '7000000', held_before: '7000000', held_after: '0', source: 'page' }); store.setMigrateDepositMode('x'.repeat(64), 'swap');
  await swap.processPayouts(); await drain(); assert.equal(received(w), 7_000_000n);
});
test('one payout can never carry more than the wallet\'s allowance, even if its row is wrong', async () => {
  calm(); const { w, s } = await one(); store.updateMigratePayout(s, { old_amount: '900000000000000', amount: '900000000000000' }); C.bank = SUPPLY * 3n;
  for (let i = 0; i < 4; i++) { await swap.processPayouts(); step(5); }
  assert.equal(received(w), 0n); assert.equal(store.migratePayout(s).state, 'held');
});
test('the airdrop list is capped by the snapshot too, and shares it with swaps', async () => {
  calm(); const w = wallet(), x = wallet(); swap.loadAllowances(`${w},1000`);
  await migrate.record(deposit(w, 400_000_000n), 'page', 'swap'); await migrate.record(deposit(w, 5_000_000_000n), 'page', 'airdrop'); await migrate.record(deposit(x, 5_000_000_000n), 'page', 'airdrop');
  await drain(); assert.equal(received(w), 400_000_000n);
  const row = (a) => migrate.csv('wallet').split('\n').find((l) => l.startsWith(a)).split(',');
  assert.equal(row(w)[1], '600'); assert.equal(row(w).at(-1), '4400'); assert.equal(row(x)[1], '0'); assert.equal(row(x).at(-1), '5000');
});
test('a new token that takes a transfer fee, or is the old one, never goes live', async () => {
  const { cfg } = await import('../src/config.js'); calm(); const other = wallet(), was = cfg.swapMint;
  C.ext = null; cfg.swapMint = OLD; assert.equal(swap.live(), false);
  cfg.swapMint = NEW; const bad = (ext) => { C.ext = ext; return import(`../src/swap.js?x=${Math.random()}`).then((s) => s.newMint()); };
  await assert.rejects(bad([{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 100 }, olderTransferFee: { transferFeeBasisPoints: 0 } } }]), /1% fee/);
  await assert.rejects(bad([{ extension: 'transferHook', state: { programId: other } }]), /hook/);
  await bad([{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 0 }, olderTransferFee: { transferFeeBasisPoints: 0 } } }, { extension: 'transferHook', state: { programId: null } }]);
  C.ext = null; cfg.swapMint = was;
});
test('1:1 whatever the new token\'s decimals', () => {
  for (const [w, a] of HOLD) { assert.equal(swap.convert(a, 6, 9), a * 1000n); assert.equal(swap.convert(a, 6, 6), a); assert.ok(swap.convert(a, 6, 5) * 10n <= a); }
});

test('with approval on, nothing is sent until the admin approves that exact amount', async () => {
  const { cfg } = await import('../src/config.js'); calm(); C.bank = SUPPLY * 3n; cfg.swapApproval = true;
  const a = await one(), b = await one(2_000_000n), run = async (n = 4) => { for (let i = 0; i < n; i++) { await swap.processPayouts(); step(5); } };
  assert.equal(store.migratePayout(a.s).state, 'approval');
  await run(); assert.equal(received(a.w), 0n, 'waiting, not sent');
  assert.equal(swap.approve([{ deposit: a.s, amount: '999' }]).approved, 0, 'not the amount shown');
  store.updateMigratePayout(a.s, { state: 'pending' }); await run(); assert.equal(received(a.w), 0n, 'queued without an approval: sent back to waiting'); assert.equal(store.migratePayout(a.s).state, 'approval');
  store.updateMigratePayout(a.s, { state: 'failed' }); assert.equal(swap.retry(a.s).status, 'needs_approval');
  const seen = await swap.approvals(6, migrate.ui); const ra = seen.waiting.find((x) => x.deposit === a.s); assert.equal(ra.pays, '1'); assert.equal(ra.snapshot, '1000'); assert.ok(ra.fits);
  assert.equal(swap.reject(b.s).status, 'rejected_swap'); assert.equal(swap.approve([{ deposit: a.s, amount: ra.amount }, { deposit: a.s, amount: ra.amount }]).approved, 1, 'once');
  await run(); await drain(); assert.equal(received(a.w), 1_000_000n); assert.equal(received(b.w), 0n, 'turned down: not sent');
  assert.equal(swap.approve([{ deposit: a.s, amount: ra.amount }]).approved, 0, 'already paid'); await run(); assert.equal(received(a.w), 1_000_000n);
  assert.equal(swap.approve([{ deposit: b.s, amount: '2000000' }]).approved, 1, 'a turned-down swap can still be approved'); await drain(); assert.equal(received(b.w), 2_000_000n);
  const c = await one(); store.updateMigratePayout(c.s, { old_amount: '900000000000000', amount: '900000000000000' });
  assert.match(swap.approve([{ deposit: c.s, amount: '900000000000000' }]).results[0].reason, /more than/, 'an approval cannot lift the cap'); await run(); assert.equal(received(c.w), 0n);
  // an approved payout that never landed goes again on the same approval
  const d = await one(); swap.approve([{ deposit: d.s, amount: '1000000' }]); C.mode = 'lost'; await swap.processPayouts(); C.mode = null; await drain(); assert.equal(received(d.w), 1_000_000n);
  cfg.swapApproval = false;
});

test('a key that is not the swap wallet\'s keeps swaps off', async () => {
  const { cfg } = await import('../src/config.js'); cfg.swapWallet = 'Gsu4a6DhFf5KbC1c98ULyAk62g3UAt2JoFXmDYurjaLw';
  const s = await import('../src/swap.js?other'); assert.equal(s.swapWallet(), null); assert.equal(s.configured(), false);
  cfg.swapWallet = SW; const t = await import('../src/swap.js?right'); assert.equal(t.swapWallet(), SW);
  cfg.swapWallet = '';
});

test('the checklist follows each holder from not started to migrated', async () => {
  const { cfg } = await import('../src/config.js'); calm(); C.bank = SUPPLY * 3n; cfg.swapApproval = true;
  const w = wallet(), of = (x) => swap.holders(6, migrate.ui).rows.find((r) => r.wallet === x); swap.loadAllowances(`${w},10`);
  const before = swap.holders(6, migrate.ui); assert.equal(of(w).status, 'not_yet');
  const pay = async (amt) => { const s = deposit(w, amt); await migrate.record(s, 'page', 'swap'); assert.equal(of(w).status, 'waiting'); swap.approve([{ deposit: s, amount: store.migratePayout(s).amount }]); assert.equal(of(w).status, 'sending'); await drain(); };
  await pay(4_000_000n); assert.equal(of(w).status, 'part'); assert.equal(of(w).left, '6');
  await pay(9_000_000n); assert.equal(of(w).status, 'done'); assert.equal(of(w).got, '10'); assert.equal(of(w).over, '3'); assert.ok(of(w).tx);
  const after1 = swap.holders(6, migrate.ui); assert.equal(after1.done, before.done + 1); assert.equal(after1.total, before.total);
  const x = wallet(); await migrate.record(deposit(x, 5_000_000n), 'page', 'swap'); assert.equal(of(x).status, 'outside'); assert.equal(swap.holders(6, migrate.ui).total, before.total);
  const y = wallet(); swap.loadAllowances(`${y},10`); await migrate.record(deposit(y, 10_000_000n), 'page', 'airdrop'); assert.equal(of(y).status, 'airdrop');
  cfg.swapApproval = false;
});

test('an early airdrop deposit moved to the swap line waits for approval and is paid once', async () => {
  const { cfg } = await import('../src/config.js'); calm(); C.bank = SUPPLY * 3n; cfg.swapApproval = true;
  const w = wallet(), r = wallet(), of = (x) => swap.holders(6, migrate.ui).rows.find((y) => y.wallet === x); swap.loadAllowances(`${w},10\n${r},10`);
  const s = deposit(w, 10_000_000n), s2 = deposit(r, 10_000_000n); await migrate.record(s, 'page', 'airdrop'); await migrate.record(s2, 'page', 'airdrop'); await migrate.manualRefund({ wallet: r, amount: '10' });
  const list = [[w, '10000000'], [r, '10000000']];
  assert.equal(swap.moveEarly(list), 1, 'the refunded one stays'); assert.equal(swap.moveEarly(list), 0, 'once');
  assert.equal(of(w).status, 'queued'); assert.ok(!migrate.csv('wallet').includes(w), 'off the airdrop list, so it cannot be paid twice');
  await swap.processPayouts(); assert.equal(store.migratePayout(s).state, 'approval'); assert.equal(of(w).status, 'waiting'); assert.equal(received(w), 0n);
  assert.equal(store.migratePayout(s).amount, '10000000'); swap.approve([{ deposit: s, amount: '10000000' }]); await drain();
  assert.equal(received(w), 10_000_000n); assert.equal(of(w).status, 'done'); assert.equal(received(r), 0n);
  cfg.swapApproval = false;
});

test('the admin can move an airdrop deposit to the swap line: it waits for approval and is paid once', async () => {
  const { cfg } = await import('../src/config.js'); calm(); C.bank = SUPPLY * 3n; cfg.swapApproval = true;
  const w = wallet(), r = wallet(); swap.loadAllowances(`${w},10\n${r},10`);
  const s = deposit(w, 10_000_000n), s2 = deposit(r, 10_000_000n); await migrate.record(s, 'page', 'airdrop'); await migrate.record(s2, 'page', 'airdrop'); await migrate.manualRefund({ wallet: r, amount: '10' });
  assert.equal(swap.toSwap(r).status, 'rejected', 'refunded'); assert.equal(swap.toSwap(wallet()).status, 'rejected', 'unknown wallet');
  assert.deepEqual(swap.toSwap(w), { status: 'moved', deposits: 1 }); assert.equal(swap.toSwap(w).status, 'rejected', 'only once');
  assert.ok(!migrate.csv('wallet').includes(w), 'off the airdrop list');
  await swap.processPayouts(); assert.equal(store.migratePayout(s).state, 'approval'); assert.equal(received(w), 0n);
  swap.approve([{ deposit: s, amount: '10000000' }]); await drain(); await drain(); assert.equal(received(w), 10_000_000n); assert.equal(received(r), 0n);
  cfg.swapApproval = false;
});

test('each payout is read back from the chain, and a wrong amount pauses swaps', async () => {
  calm(); C.bank = SUPPLY * 3n; const a = await one(); ataNew(a.w); await drain(); await swap.processPayouts();
  assert.equal(store.migratePayout(a.s).arrived, '1000000');
  C.skim = 5n; const b = await one(); ataNew(b.w); await drain(); await swap.processPayouts(); C.skim = 0n;
  assert.equal(store.migratePayout(b.s).arrived, '999995'); assert.equal(swap.paused(), true);
  assert.equal(swap.holders(6, migrate.ui).rows.find((r) => r.wallet === b.w).status, 'problem');
  const c = await one(); for (let i = 0; i < 3; i++) await swap.processPayouts(); assert.equal(received(c.w), 0n, 'nothing more goes out');
  swap.setPaused(false); await drain(); assert.equal(received(c.w), 1_000_000n);
});
test('the dry run checks every holder still owed, and sends nothing', async () => {
  calm(); C.bank = SUPPLY * 3n; const owed = swap.holders(6, migrate.ui).rows.filter((r) => r.status !== 'outside' && r.left !== '0'); C.simmed = 0;
  const run = async () => { await swap.startDryRun(); while (swap.dryRun().running) await new Promise((r) => setTimeout(r, 10)); return swap.dryRun(); };
  const sends = C.sends, bank = C.bank; let d = await run();
  assert.equal(d.error, undefined); assert.equal(d.total, owed.length); assert.equal(C.simmed, owed.length); assert.equal(d.ok, owed.length); assert.equal(C.sends, sends); assert.equal(C.bank, bank); assert.ok(d.sol > d.sol_need, `${d.sol_need}`);
  C.badTo = ataNew(owed[3].wallet); C.sol = 1000; d = await run(); C.badTo = null; C.sol = undefined;
  assert.deepEqual(d.bad.map((x) => x.wallet), [owed[3].wallet]); assert.ok(d.sol < d.sol_need);
  C.bank = 0n; d = await run(); C.bank = SUPPLY * 3n; assert.equal(d.ok, 0); assert.equal(d.have, '0');
});

test('a swap that comes in while swaps are paused, or the new token cannot be read, still joins the line', async () => {
  calm(); C.bank = SUPPLY * 3n; swap.setPaused(true); const a = await one();
  assert.equal(store.migrateDeposit(a.s).mode, 'swap'); for (let i = 0; i < 3; i++) await swap.processPayouts(); assert.equal(received(a.w), 0n);
  swap.setPaused(false); await drain(); assert.equal(received(a.w), 1_000_000n);
});

test('a holder the snapshot left out gets its allowance once, and its earlier deposit waits for approval instead of being paid', async () => {
  calm(); const { cfg } = await import('../src/config.js'), [w, held] = swap.MISSED[0], amt = held / 5n;
  const s = deposit(w, amt); await migrate.record(s, 'page', 'swap'); assert.equal(store.migratePayout(s).state, 'none');
  const was = cfg.swapApproval; cfg.swapApproval = true;
  try {
    assert.equal(swap.addMissed(), swap.MISSED.length); assert.equal(store.migrateAllowance(w).amount, held.toString());
    await swap.processPayouts(); await swap.processPayouts();
    const p = store.migratePayout(s); assert.equal(p.state, 'approval'); assert.equal(p.amount, amt.toString()); assert.equal(p.over, '0'); assert.equal(received(w), 0n, 'nothing is sent before approval');
    assert.equal(swap.addMissed(), 0, 'only once');
    const s2 = deposit(w, held); await migrate.record(s2, 'page', 'swap'); assert.equal(store.migratePayout(s2).amount, (held - amt).toString()); assert.equal(store.migratePayout(s2).over, amt.toString());
    assert.equal(swap.addMissed(), 0); assert.equal(store.migratePayoutsOf(w).length, 2);
    for (const x of [s, s2]) swap.approve([{ deposit: x, amount: store.migratePayout(x).amount }]);
    await drain(); assert.equal(received(w), held, 'exactly what it held, no more');
  } finally { cfg.swapApproval = was; }
});

test('a wallet added to the list later is taken once, and an amount the admin sets picks up a deposit that was owed nothing', async () => {
  calm(); const { cfg } = await import('../src/config.js'), was = cfg.swapApproval; cfg.swapApproval = true;
  try {
    const [w, held] = swap.MISSED[2]; assert.equal(w, 'H9UU8ZqR4E1CmLLcFDREoq4XhK6MwiTbhxsp9j3ZFm6n');
    store.db.prepare('DELETE FROM migrate_allowances WHERE wallet = ?').run(w); for (const [x] of swap.MISSED) store.setState(`swap_missed:${x}`, ''); store.setState('swap_missed_added', '1');   // as on the live site
    const s = deposit(w, held); await migrate.record(s, 'page', 'swap'); assert.equal(store.migratePayout(s).state, 'none');
    assert.equal(swap.addMissed(), 1, 'only the new one'); assert.equal(swap.addMissed(), 0);
    await swap.processPayouts(); const p = store.migratePayout(s); assert.equal(p.state, 'approval'); assert.equal(p.amount, held.toString()); assert.equal(p.over, '0');
    swap.approve([{ deposit: s, amount: p.amount }]); await drain(); assert.equal(received(w), held);
    // paid once: setting its amount again brings nothing back
    assert.equal(swap.loadAllowances(`${w},4637278.567795`).deposits_again, undefined); await drain(); assert.equal(received(w), held);
    // the admin's own tool, for a wallet nobody listed
    const o = 'GDgJzvV9WqexEnDfutsoAnRSLCKf5Ku9AzA6VnvvFkth', so = deposit(o, 5_000_000n); await migrate.record(so, 'page', 'swap'); assert.equal(store.migratePayout(so).state, 'none');
    assert.equal(swap.loadAllowances(`${o},5`).deposits_again, 1); await swap.processPayouts(); assert.equal(store.migratePayout(so).state, 'approval'); assert.equal(store.migratePayout(so).amount, '5000000'); assert.equal(received(o), 0n);
  } finally { cfg.swapApproval = was; }
});
