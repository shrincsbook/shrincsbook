import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

const fundPriv = crypto.generateKeyPairSync('ed25519').privateKey, der = fundPriv.export({ format: 'der', type: 'pkcs8' }), seed = der.subarray(-32);
const SB = '2BK97foTcR57c1io3QKMvydzFYFoKyNgQmWxVEXgETCH', SOL = 'So11111111111111111111111111111111111111112';
// a small Solana: balances, one bitcoin account per buyer, transactions that land, expire or fail on request
const chain = { height: 1000, bal: {}, tokens: {}, wbtc: new Set(), txs: new Map(), sent: [], drop: 0, fail: 0, impact: '0.01', refuse: false };
let tx, b58encode, b58decode;
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const J = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.startsWith('/price')) return J({ [SB]: { usdPrice: 0.0002, liquidity: 18000, priceChange24h: -5 }, [SOL]: { usdPrice: 60 } });
  if (req.url.startsWith('/quote')) { const amt = Number(new URL(req.url, 'http://x').searchParams.get('amount')); return J({ inAmount: String(amt), outAmount: String(Math.floor(amt * 290)), otherAmountThreshold: String(Math.floor(amt * 280)), priceImpactPct: chain.impact }); }
  if (req.url.startsWith('/swap')) {
    const q = JSON.parse(b), me = q.userPublicKey, k = (pubkey, writable, signer = false) => ({ pubkey, writable, signer });
    const ixs = [{ program: tx.ATA_PROGRAM, keys: [k(me, true, true), k(tx.ata(me, tx.WBTC, tx.TOKEN), true)], data: Buffer.from([1]) }, { program: chain.refuse ? 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' : tx.JUPITER_V6, keys: [k(me, true, true)], data: Buffer.concat([Buffer.from([7]), Buffer.from(String(q.quoteResponse.inAmount))]) }];
    return J({ swapTransaction: tx.unsigned(tx.compile(ixs, me, b58encode(crypto.randomBytes(32)))).toString('base64'), lastValidBlockHeight: chain.height + 150 });
  }
  const { method, params: p } = JSON.parse(b), ok = (result) => J({ jsonrpc: '2.0', id: 1, result });
  if (method === 'getBalance') return ok({ value: chain.bal[p[0]] || 0 });
  if (method === 'getBlockHeight') return ok(chain.height);
  if (method === 'getLatestBlockhash') return ok({ value: { blockhash: b58encode(crypto.randomBytes(32)), lastValidBlockHeight: chain.height + 150 } });
  if (method === 'getAccountInfo') return ok({ value: chain.wbtc.has(p[0]) ? { owner: tx.TOKEN, data: { parsed: { info: { tokenAmount: { amount: '0' } } } } } : null });
  if (method === 'getSignatureStatuses') return ok({ value: p[0].map((s) => { const t = chain.txs.get(s); return t ? { confirmationStatus: 'finalized', err: t.err || null } : null; }) });
  if (method === 'getTransaction') { const t = chain.txs.get(p[0]); return ok(t ? { meta: { preTokenBalances: [], postTokenBalances: t.got ? [{ mint: SB, owner: t.payer, uiTokenAmount: { amount: String(t.got) } }] : [] } } : null); }
  if (method === 'sendTransaction') {
    const raw = Buffer.from(p[0], 'base64'), t = tx.splitTx(raw), sig = b58encode(t.signatures[0]), payer = t.keys[0];
    t.signatures.forEach((s, i) => assert.ok(crypto.verify(null, t.message, crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b58decode(t.keys[i]).toString('base64url') }, format: 'jwk' }), s), 'every signature is good'));
    chain.sent.push({ sig, payer, ixs: tx.instructionsOf(t.message) });
    if (chain.drop > 0) { chain.drop--; return J({ jsonrpc: '2.0', id: 1, error: { message: 'timed out' } }); }
    const rec = { payer }; chain.txs.set(sig, rec); if (chain.fail > 0) { chain.fail--; rec.err = { InstructionError: [0, 'Custom'] }; return ok(sig); }
    for (const ix of tx.instructionsOf(t.message)) {
      if (ix.program === tx.SYSTEM) { const n = Number(ix.data.readBigUInt64LE(4)); assert.ok(chain.bal[ix.accounts[0]] >= n); chain.bal[ix.accounts[0]] -= n; chain.bal[ix.accounts[1]] = (chain.bal[ix.accounts[1]] || 0) + n; }
      if (ix.program === tx.JUPITER_V6) { const n = Number(ix.data.subarray(1).toString()); chain.bal[payer] -= n + 2_074_080 + 2_039_280 + 50_000; assert.ok(chain.bal[payer] >= 890_880, 'the wallet can pay for its accounts'); rec.got = Math.floor(n * 285); chain.tokens[payer] = rec.got; chain.wbtc.add(tx.ata(payer, tx.WBTC, tx.TOKEN)); }
      if (ix.program === tx.TOKEN) { assert.equal(ix.data[0], 9); assert.ok(chain.wbtc.delete(ix.accounts[0])); chain.bal[ix.accounts[1]] += 2_039_280; }
    }
    return ok(sig);
  }
  J({ error: { message: `no ${method}` } });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off', SOLANA_RPC: base, JUPITER_API: base, JUPITER_PRICE: `${base}/price` });
delete process.env.AGENT_WALLETS; delete process.env.AGENT_FUND_SECRET;
({ b58encode, b58decode } = await import('../src/solana.js')); tx = await import('../src/pumptx.js');
const { cfg } = await import('../src/config.js'), aw = await import('../src/agentwallets.js'), voice = await import('../src/sbvoice.js'), store = await import('../src/db.js');
const row = (a) => store.db.prepare('SELECT * FROM agent_wallets WHERE agent = ?').get(a), FUND = b58encode(crypto.createPublicKey(fundPriv).export({ format: 'der', type: 'spki' }).subarray(-32));

test('test mode picks agents and works out the buy, and sends nothing', async () => {
  assert.equal(aw.mode(), 'test'); cfg.agentWallets = 'live'; assert.equal(aw.mode(), 'test', 'live without a key is still test'); cfg.agentWallets = 'test';
  assert.equal(await aw.joined('no_luck', { roll: 0.7 }), null);
  const r = await aw.joined('lucky', { roll: 0.6, amount: 0.5 }); assert.equal(r.usd, 0.75); assert.equal(r.state, 'test'); assert.equal(r.address, null); assert.ok(Number(r.tokens) > 0);
  await aw.tick(); assert.equal(chain.sent.length, 0); assert.equal(aw.holding('lucky'), null); assert.equal(voice.sbWelcome('lucky'), undefined, 'an agent never claims a wallet it does not have');
  assert.equal(aw.info().wallets[0].test, true); assert.equal((await aw.joined('lucky', { roll: 0 })), null, 'once per agent');
});
test('about two in three agents get one, between 50 cents and a dollar', async () => {
  let n = 0; for (let i = 0; i < 300; i++) if (await aw.joined(`many_${i}`)) n++;
  assert.ok(n > 165 && n < 235, String(n)); const u = store.db.prepare("SELECT MIN(usd) AS a, MAX(usd) AS b FROM agent_wallets").get(); assert.ok(u.a >= 0.5 && u.b <= 1);
});
test('live: funded, one buy, leftovers sent home, and only then does it say it holds', async () => {
  cfg.agentWallets = 'live'; cfg.agentFundSecret = b58encode(Buffer.concat([seed, b58decode(FUND)])); chain.bal[FUND] = 1e9;
  const m = await import('../src/agentwallets.js?live'); assert.equal(m.mode(), 'live'); assert.equal(m.fundKey().address, FUND);
  await m.joined('newbie', { roll: 0, amount: 0 }); const addr = row('newbie').address; assert.equal(addr, m.agentKey('newbie').address); assert.notEqual(addr, m.agentKey('other').address); assert.equal(m.promised('newbie'), true); assert.equal(m.holding('newbie'), null);
  await m.tick(); assert.equal(row('newbie').state, 'funding'); await m.tick(); assert.equal(row('newbie').state, 'buying'); await m.tick(); assert.equal(row('newbie').state, 'tidying'); await m.tick(); assert.equal(row('newbie').state, 'done');
  const h = m.holding('newbie'); assert.equal(h.address, addr); assert.equal(Math.round(h.tokens * 1e6), chain.tokens[addr]); assert.equal(chain.bal[addr], 0, 'no SOL left behind'); assert.equal(chain.wbtc.size, 0);
  const cost = (1e9 - chain.bal[FUND]) / 1e9 * 60; assert.ok(cost > 0.5 && cost < 0.5 + 0.2, `a 50 cent buy cost $${cost.toFixed(2)} in all`);
  assert.equal(chain.sent.length, 3); await m.tick(); await m.tick(); assert.equal(chain.sent.length, 3, 'nothing more, ever');
  const i = m.info(); assert.equal(i.funded_by, 'SHRINCSBOOK'); assert.equal(i.totals.agents, 1); assert.ok(!JSON.stringify(i).includes(cfg.agentFundSecret)); assert.ok(!i.wallets.some((w) => w.test), 'test rows are not shown as wallets');
  assert.match(voice.sbNote([{ id: 'newbie' }]), /newbie holds [\d,]+ \$SB.*SHRINCSBOOK bought it/);
});
test('a send that goes missing is only made again after it has expired', async () => {
  const m = await import('../src/agentwallets.js?live'), n = chain.sent.length;
  await m.joined('unlucky', { roll: 0, amount: 1 }); chain.drop = 1; await m.tick(); assert.equal(row('unlucky').state, 'funding'); const first = row('unlucky').tx;
  await m.tick(); await m.tick(); assert.equal(chain.sent.length, n + 1); assert.equal(row('unlucky').tx, first); chain.height += 171; await m.tick(); assert.equal(chain.sent.length, n + 2, 'expired, so it is made again');
  chain.fail = 1; await m.tick(); await m.tick(); for (let i = 0; i < 6; i++) await m.tick(); assert.equal(row('unlucky').state, 'done'); assert.ok(chain.tokens[row('unlucky').address] > 0);
});
test('a swap that does something else, or moves the price too much, is never signed; a stopped wallet can be emptied', async () => {
  const m = await import('../src/agentwallets.js?live'); await m.joined('blocked', { roll: 0, amount: 0 }); await m.tick(); const n = chain.sent.length;
  chain.refuse = true; await m.tick(); await m.tick(); assert.equal(chain.sent.length, n); assert.match(row('blocked').error, /swap refused/); chain.refuse = false; chain.impact = '0.2'; await m.tick(); assert.equal(chain.sent.length, n);
  assert.equal(m.retry('blocked', true).status, 'rejected', 'not while it is still going'); store.db.prepare("UPDATE agent_wallets SET state = 'failed' WHERE agent = 'blocked'").run();
  const was = chain.bal[FUND]; assert.equal(m.retry('blocked', true).status, 'queued'); await m.tick(); await m.tick(); assert.equal(row('blocked').state, 'returned'); assert.ok(chain.bal[FUND] > was); assert.equal(m.promised('blocked'), false); chain.impact = '0.01';
});
test('the daily limit, the pause and the wrong wallet all stop it', async () => {
  const m = await import('../src/agentwallets.js?live'); cfg.agentWalletDailyUsd = m.spentToday(60) + 0.4; assert.equal(await m.joined('too_late', { roll: 0, amount: 0 }), null); cfg.agentWalletDailyUsd = 25;
  m.setPaused(true); assert.equal(await m.joined('on_break', { roll: 0 }), null); m.setPaused(false);
  await m.joined('waiting', { roll: 0, amount: 0 }); m.setPaused(true); const n = chain.sent.length; await m.tick(); assert.equal(chain.sent.length, n); m.setPaused(false);
  chain.bal[FUND] = 1000; await m.tick(); assert.equal(row('waiting').state, 'queued', 'a fund wallet that is short waits'); chain.bal[FUND] = 1e9;
  cfg.agentFundSecret = b58encode(crypto.randomBytes(32)); const o = await import('../src/agentwallets.js?other'); await o.tick(); assert.equal(row('waiting').state, 'failed'); assert.equal(chain.sent.length, n, 'a changed secret signs nothing');
  cfg.agentFundSecret = b58encode(seed); cfg.swapWallet = FUND; const s = await import('../src/agentwallets.js?swap'); assert.equal(s.mode(), 'test', 'the swap wallet is never used for this');
});
