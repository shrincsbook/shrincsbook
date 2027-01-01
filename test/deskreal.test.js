import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
const priv = crypto.generateKeyPairSync('ed25519').privateKey, seed = priv.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
const SB = '2BK97foTcR57c1io3QKMvydzFYFoKyNgQmWxVEXgETCH', SOL = 'So11111111111111111111111111111111111111112', RENT = 2_039_280, COST = 0.015;
// a small Solana with one pool: whole balances, real accounting, transactions that go missing or fail on request
const c = { height: 1000, slot: 50, lamports: {}, sb: {}, wbtc: new Set(), txs: new Map(), sent: [], drop: 0, fail: 0, usd: 0.0002, skim: 0 };
let tx, enc, dec; const inSol = () => c.usd / 60, total = () => Object.values(c.lamports).reduce((a, b) => a + b, 0);
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const x of req) b += x; const J = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }, u = new URL(req.url, 'http://x');
  if (u.pathname === '/price') return J({ [SB]: { usdPrice: c.usd, liquidity: 18000, priceChange24h: 1 }, [SOL]: { usdPrice: 60 } });
  if (u.pathname === '/quote') {
    const n = Number(u.searchParams.get('amount')), sell = u.searchParams.get('inputMint') === SB, out = Math.floor((sell ? n * inSol() * 1e3 : n / 1e3 / inSol()) * (1 - COST - c.skim));
    return J({ inputMint: u.searchParams.get('inputMint'), inAmount: String(n), outAmount: String(out), otherAmountThreshold: String(Math.floor(out * 0.985)), priceImpactPct: '0.004' });
  }
  if (u.pathname === '/swap') {
    const q = JSON.parse(b), me = q.userPublicKey, k = (pubkey, writable, signer = false) => ({ pubkey, writable, signer });
    return J({ swapTransaction: tx.unsigned(tx.compile([{ program: tx.JUPITER_V6, keys: [k(me, true, true)], data: Buffer.from(JSON.stringify([q.quoteResponse.inputMint === SB ? 'sell' : 'buy', q.quoteResponse.inAmount, q.quoteResponse.outAmount, Math.random()])) }], me, enc(crypto.randomBytes(32)))).toString('base64'), lastValidBlockHeight: c.height + 150 });
  }
  const { method, params: p } = JSON.parse(b), ok = (result) => J({ jsonrpc: '2.0', id: 1, result });
  const acc = (a) => { for (const [o, n] of Object.entries(c.sb)) if (tx.ata(o, SB, tx.TOKEN_2022) === a) return { lamports: RENT, data: { parsed: { info: { tokenAmount: { amount: String(n) } } } } }; if (c.wbtc.has(a)) return { lamports: RENT, data: { parsed: { info: { tokenAmount: { amount: '0' } } } } }; return c.lamports[a] ? { lamports: c.lamports[a], data: ['', 'base64'] } : null; };
  if (method === 'getBalance') return ok({ value: c.lamports[p[0]] || 0 });
  if (method === 'getAccountInfo') return ok({ value: { owner: tx.TOKEN_2022, data: { parsed: { info: { decimals: 6, extensions: [] } } } } });
  if (method === 'getMultipleAccounts') { if ((p[1].minContextSlot || 0) > c.slot) return J({ error: { message: 'Minimum context slot has not been reached' } }); return ok({ value: p[0].map(acc) }); }
  if (method === 'getBlockHeight') return ok(c.height);
  if (method === 'getLatestBlockhash') return ok({ value: { blockhash: enc(crypto.randomBytes(32)), lastValidBlockHeight: c.height + 150 } });
  if (method === 'getSignatureStatuses') return ok({ value: p[0].map((s) => { const t = c.txs.get(s); return t ? { slot: t.slot, confirmationStatus: 'finalized', err: t.err || null } : null; }) });
  if (method === 'sendTransaction') {
    const t = tx.splitTx(Buffer.from(p[0], 'base64')), sig = enc(t.signatures[0]), payer = t.keys[0], ixs = tx.instructionsOf(t.message); assert.ok(Buffer.from(p[0], 'base64').length <= 1232);
    t.signatures.forEach((s, i) => assert.ok(crypto.verify(null, t.message, crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: dec(t.keys[i]).toString('base64url') }, format: 'jwk' }), s), 'every signature is good'));
    c.sent.push({ sig, payer, ixs }); if (c.drop > 0) { c.drop--; return J({ error: { message: 'timed out' } }); }
    const rec = { slot: ++c.slot }; c.txs.set(sig, rec); c.lamports[payer] -= 5000 * t.required; if (c.fail > 0) { c.fail--; rec.err = { InstructionError: [0, 'Custom'] }; return ok(sig); }
    for (const ix of ixs) {
      if (ix.program === tx.SYSTEM) { const n = Number(ix.data.readBigUInt64LE(4)); assert.ok(c.lamports[ix.accounts[0]] >= n, 'never more than it has'); c.lamports[ix.accounts[0]] -= n; c.lamports[ix.accounts[1]] = (c.lamports[ix.accounts[1]] || 0) + n; }
      if (ix.program === tx.ATA_PROGRAM && c.sb[ix.accounts[2]] === undefined) { c.sb[ix.accounts[2]] = 0; c.lamports[payer] -= RENT; }
      if (ix.program === tx.JUPITER_V6) {
        const [kind, n, out] = JSON.parse(ix.data.toString()); rec.trade = { kind, payer };
        if (kind === 'buy') { if (c.sb[payer] === undefined) { c.sb[payer] = 0; c.lamports[payer] -= RENT; } const w = tx.ata(payer, tx.WBTC, tx.TOKEN); if (!c.wbtc.has(w)) { c.wbtc.add(w); c.lamports[payer] -= RENT; } c.lamports[payer] -= +n; c.sb[payer] += +out; }
        else { assert.ok(c.sb[payer] >= +n); c.sb[payer] -= +n; c.lamports[payer] += +out; }
        assert.ok(c.lamports[payer] >= 890_880, 'a wallet always keeps enough to exist');
      }
      if ([tx.TOKEN, tx.TOKEN_2022].includes(ix.program)) {
        const own = (a) => Object.keys(c.sb).find((o) => tx.ata(o, SB, tx.TOKEN_2022) === a);
        if (ix.data[0] === 12) { const n = Number(ix.data.readBigUInt64LE(1)), from = own(ix.accounts[0]), to = own(ix.accounts[2]); assert.ok(from && to && c.sb[from] >= n); c.sb[from] -= n; c.sb[to] += n; rec.home = to; }
        else { assert.equal(ix.data[0], 9); const o = own(ix.accounts[0]); if (o) { assert.equal(c.sb[o], 0); delete c.sb[o]; } else assert.ok(c.wbtc.delete(ix.accounts[0])); c.lamports[ix.accounts[1]] += RENT; }
      }
    }
    return ok(sig);
  }
  J({ error: { message: `no ${method}` } });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); after(() => srv.close()); const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off', SOLANA_RPC: base, JUPITER_API: base, JUPITER_PRICE: `${base}/price` }); delete process.env.DESK_SECRET;
({ b58encode: enc, b58decode: dec } = await import('../src/solana.js')); tx = await import('../src/pumptx.js');
const { cfg } = await import('../src/config.js'), desk = await import('../src/desk.js'), price = await import('../src/sbprice.js'), store = await import('../src/db.js');
const MAIN = enc(crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32)), RealNow = Date.now; let skew = 0; Date.now = () => RealNow() + skew;
/** One look at the price, some seconds later. */
const look = async (usd = c.usd, s = 15) => { c.usd = usd; skew += s * 1000; price.forget(); await desk.tick(); return desk.info(); };
const until = async (f, max = 30) => { let i; for (let k = 0; k < max; k++) { i = await look(); if (f(i)) return i; } assert.fail(`never got there: ${JSON.stringify(i.real)} ${i.log[0]?.title} ${i.log[0]?.why}`); };


test('no key, a key with another job, a silly amount or an empty wallet: it stays pretend and nothing is sent', async () => {
  await look(); const r = async (sol) => (await desk.setReal({ real: true, sol })).reason;
  cfg.swapWallet = MAIN; cfg.deskSecret = enc(Buffer.concat([seed, dec(MAIN)])); const h = await import('../src/deskreal.js?swap'); assert.equal(h.mainKey(), null, 'never the swap wallet'); cfg.swapWallet = '';
  cfg.deskSecret = ''; const o = await import('../src/deskreal.js?none'); assert.equal(o.mainKey(), null); cfg.deskSecret = enc(Buffer.concat([seed, dec(MAIN)]));
  assert.match(await r(50), /choose 0.2 to 10 SOL/); assert.match(await r('lots'), /choose/); assert.match(await r(0.01), /choose/); assert.match(await r(1), /has 0.000 SOL and needs 1.020/);
  assert.equal(desk.info().pretend_money, true); assert.equal(c.sent.length, 0); assert.equal((await desk.setReal({ real: false })).status, 'rejected');
});
const trades = () => [...c.txs.values()].filter((t) => t.trade && !t.err).map((t) => t.trade);
test('switched on: his wallets are funded, he opens, and every trade is his own side only, on a real move', async () => {
  c.lamports[MAIN] = 3e9; const pretend = desk.info().money.equity; assert.equal((await desk.setReal({ real: true, sol: 1 })).status, 'on'); assert.match((await desk.setReal({ real: true, sol: 1 })).reason, /already on/);
  let i = desk.info(); assert.equal(i.pretend_money, false); assert.equal(i.money.equity, 1); assert.equal(i.real.desk_wallet, MAIN); assert.equal(new Set(i.wallets.map((w) => w.address)).size, 4);
  c.drop = 1; await look(); const n = c.sent.length; await look(); await look(); assert.equal(c.sent.length, n, 'a send that went missing is not made again while it could still land'); c.height += 200;
  i = await until((x) => x.real.phase === 'open' && x.bid && x.ask); assert.ok(3e9 - c.lamports[MAIN] < 1.001e9, 'funded once'); assert.ok(i.money.held > 0.35 && i.money.held < 0.42, String(i.money.held)); assert.ok(i.money.equity > 0.98 && i.money.equity <= 1);
  assert.ok(i.bid.gap > i.cost * 100 && i.ask.gap > i.cost * 100, 'fast or not, real orders stay further off than a trade costs'); const m = trades().length; for (let k = 0; k < 20; k++) await look(); assert.equal(trades().length, m, 'a price that stands still is no trade');
  let r = 9; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647, kinds = new Set(); let p = c.usd;
  for (let k = 0; k < 260; k++) {
    const b = trades().length, was = desk.info(); p *= Math.exp((rnd() - 0.5) * 0.06); i = await look(p); const now = trades().slice(b); if (i.status === 'closed') desk.control({ paused: false });
    assert.ok(new Set(now.map((t) => t.kind)).size <= 1, 'one side at a time');
    if (now.length) { kinds.add(now[0].kind); assert.ok(now[0].kind === 'buy' ? p <= was.bid.usd : p >= was.ask.usd, 'a real move reached his order'); const half = now.map((t) => i.wallets.findIndex((w) => w.address === t.payer) % 2); assert.equal(new Set(half).size, 1); }
  }
  i = desk.info(); assert.ok(i.money.trades > 10, String(i.money.trades)); assert.deepEqual([...kinds].sort(), ['buy', 'sell']);
  i = await until((x) => !x.real.waiting); for (const w of i.wallets) { assert.ok(Math.abs(w.sol * 1e9 - c.lamports[w.address]) < 1, 'his book is what the chain says'); assert.ok(Math.abs(w.units * 1e6 - c.sb[w.address]) < 1); }
  assert.ok(i.log.some((l) => l.kind === 'sell' && l.tx?.length && c.txs.has(l.tx[0]))); assert.ok(!JSON.stringify([i, desk.adminInfo()]).includes(cfg.deskSecret)); assert.ok(pretend > 0);
  assert.equal(desk.control({ restart: true }).status, 'rejected'); assert.equal(desk.control({ limits: { wallets: 2 } }).status, 'rejected'); desk.reload(); assert.equal(desk.info().pretend_money, false, 'a restart changes nothing');
});
test('a trade that fails, a quote that is far off and a pause all leave him with what he had', async () => {
  let i = await until((x) => x.status === 'open' && x.bid && !x.real.waiting); const u = i.money.units; c.fail = 9; i = await look(i.bid.usd * 0.999); i = await look(); i = await look(); c.fail = 0; assert.ok(i.log.some((l) => /did not go through/.test(l.title))); assert.ok(Math.abs(i.money.units - u) < 1e-6);
  i = await until((x) => x.bid && !x.real.waiting); const n = c.sent.length; c.skim = 0.2; i = await look(i.bid.usd * 0.999); await look(); assert.equal(c.sent.length, n, 'never signed'); c.skim = 0;
  i = await until((x) => x.bid && !x.real.waiting); desk.control({ paused: true }); const m = c.sent.length; await look(c.usd * 0.9); await look(c.usd * 0.97); assert.equal(c.sent.length, m); desk.control({ paused: false });
});
test('the owner adds SOL while he trades: it lands in his wallets and his result carries on', async () => {
  let i = await until((x) => x.status === 'open' && !x.real.waiting); const was = i.money, fund = c.lamports[MAIN];
  assert.match((await desk.addSol(50)).reason, /choose 0.08 to 9/); assert.match((await desk.addSol(0.01)).reason, /choose/); c.lamports[MAIN] = 0.1e9; assert.match((await desk.addSol(0.5)).reason, /needs 0.510/); c.lamports[MAIN] = fund;
  assert.equal((await desk.addSol(0.5)).status, 'adding'); assert.match((await desk.addSol(0.5)).reason, /on its way/);
  i = await until((x) => /Added 0.5/.test(x.log[0]?.title) || x.log.some((l) => /Added 0.5/.test(l.title)));
  assert.equal(i.real.budget, 1.5); assert.ok(Math.abs(i.money.result - was.result) < 0.02, `${i.money.result} vs ${was.result}`); assert.ok(i.money.sol > was.sol + 0.45); assert.ok(fund - c.lamports[MAIN] < 0.501e9);
});
test('the loss cap stops real trading', async () => {
  let i = await until((x) => x.bid && !x.real.waiting); for (let k = 0; k < 12 && i.status === 'open'; k++) i = await look(c.usd * 0.8); assert.equal(i.status, 'closed'); await look(); const n = c.sent.length; await look(c.usd * 0.7); await look(c.usd * 3); assert.equal(c.sent.length, n);
});
test('switched off: everything goes back to the desk wallet, nothing stays behind, and the pretend book is where it was', async () => {
  const at = desk.info(), before = total(); c.drop = 1; assert.equal((await desk.setReal({ real: false })).status, 'closing'); await look(); await look(); c.height += 200; const i = await until((x) => x.pretend_money, 60);
  for (const w of at.wallets) { assert.equal(c.lamports[w.address] || 0, 0); assert.equal(c.sb[w.address], undefined); } assert.equal(c.wbtc.size, 0); assert.ok(Math.abs(c.sb[MAIN] / 1e6 - at.money.units) < 1e-3); assert.ok(total() >= before);
  const homes = c.sent.filter((s) => s.ixs.some((x) => x.program === tx.TOKEN_2022)); assert.ok(homes.every((h) => h.payer === MAIN)); assert.equal(i.real, null); assert.ok(i.wallets.every((w) => !w.address)); assert.ok(i.money.equity > 5, 'pretend money again'); assert.match(i.log.map((l) => l.title).join(), /Real SOL is off/);
  const a = desk.adminInfo(); assert.equal(a.last.budget, 1.5); assert.ok(a.last.back > 0); const n = c.sent.length; await look(); await look(c.usd * 0.5); assert.equal(c.sent.length, n, 'pretend money sends nothing');
  assert.equal((await desk.setReal({ real: true, sol: 0.5 })).status, 'on', 'and it can be switched on again'); await until((x) => x.real.phase === 'open' && x.bid); assert.equal((await desk.setReal({ real: false })).status, 'closing'); await until((x) => x.pretend_money, 60);
});
