import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PUMP_QUOTE_MINT = 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH';

test('pump: agent coins launch paired with $SB through create_v2', { timeout: 20_000 }, async () => {
  const SB = 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH';
  let curveState = { complete: false, depth: 0, mayhem: false };
  const WBTC = '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', VA = 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe', VB = '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5';
  const sent = [], bundles = [];
  let swapPayer = null; // who Jupiter's mock swap makes the fee payer
  const jupiter = async (req, body, res) => {
    const T = await import('../src/pumptx.js');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/jup/quote')) {
      const q = new URL(req.url, 'http://x').searchParams;
      assert.equal(q.get('inputMint'), T.WSOL); assert.equal(q.get('outputMint'), SB); assert.equal(q.get('amount'), '250000000');
      return res.end(JSON.stringify({ inAmount: '250000000', outAmount: '130000', otherAmountThreshold: '123456', routePlan: [] }));
    }
    const { userPublicKey } = JSON.parse(body);
    const m = T.compile(T.computeIxs(1000, 0), swapPayer || userPublicKey, '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn').message;
    const v0 = Buffer.concat([Buffer.from([0x80]), m, Buffer.from([0])]); // a v0 message with no lookup tables
    res.end(JSON.stringify({ swapTransaction: Buffer.concat([Buffer.from([1]), Buffer.alloc(64), v0]).toString('base64') }));
  };
  const mock = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    if (req.url.startsWith('/jup/')) return jupiter(req, b, res);
    if (req.url === '/jito/api/v1/getTipAccounts') { res.writeHead(200); return res.end(JSON.stringify({ result: ['HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe'] })); }
    if (req.url === '/jito/api/v1/bundles') { bundles.push(JSON.parse(b).params[0].map((t) => Buffer.from(t, 'base64'))); res.writeHead(200); return res.end(JSON.stringify({ result: 'bundle1' })); }
    const j = JSON.parse(b), send = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ result })); };
    const { curveOf, PUMP, TOKEN_2022 } = await import('../src/pumptx.js');
    const T2 = await import('../src/pumptx.js'), b58decodeT = (await import('../src/solana.js')).b58decode;
    if (j.method === 'sendTransaction') { sent.push(Buffer.from(j.params[0], 'base64')); return send(`sig${sent.length}`.padEnd(88, 'x')); }
    if (j.method === 'getSignatureStatuses') return send({ value: j.params[0].map(() => ({ confirmationStatus: 'confirmed', err: null })) });
    if (j.method === 'getLatestBlockhash') return send({ value: { blockhash: '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn' } });
    if (j.method === 'getAccountInfo') {
      const addr = j.params[0];
      if (addr === SB) return send({ value: { owner: TOKEN_2022, data: ['', 'base64'] } });
      if (addr === curveOf(SB)) {
        const d = Buffer.alloc(200); Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]).copy(d, 0);
        if (curveState.quote) Buffer.from(b58decodeT(curveState.quote)).copy(d, 83);
        d[48] = curveState.complete ? 1 : 0; d[81] = curveState.mayhem ? 1 : 0; d[141] = curveState.depth;
        return send({ value: { owner: PUMP, data: [d.toString('base64'), 'base64'] } });
      }
      if (curveState.pool && addr === curveState.pool) {
        const d = Buffer.alloc(300); Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]).copy(d, 0);
        Buffer.from(b58decodeT(VA)).copy(d, 139); Buffer.from(b58decodeT(VB)).copy(d, 171);
        return send({ value: { owner: T2.PUMP_SWAP, data: [d.toString('base64'), 'base64'] } });
      }
      return send({ value: null });
    }
    res.writeHead(404); res.end();
  }).listen(0);
  Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbpp-')), 'db.sqlite'), SOLANA_RPC: `http://127.0.0.1:${mock.address().port}`, JUPITER_API: `http://127.0.0.1:${mock.address().port}/jup`, JITO_URL: `http://127.0.0.1:${mock.address().port}/jito` });
  try {
    const { cfg } = await import('../src/config.js');
    const { buildPaired, newMint, b58encode } = await import('../src/pump.js');
    const T = await import('../src/pumptx.js');
    const { b58decode } = await import('../src/solana.js');
    assert.equal(cfg.pumpQuoteMint, SB, 'pairs with $SB by default');
    assert.equal(cfg.pumpCreatorFeeBps, 100, '1% creator fee');

    const owner = b58encode(crypto.randomBytes(32)), mint = newMint();
    const uri = 'https://shrincsbook.net/m/' + mint.address + '.json';
    const nb = await buildPaired({ wallet: owner, mint, name: 'Post Quantum Scout', symbol: 'PQS', uri });
    assert.equal(nb.swap, null, 'no first buy, no swap');
    const tx = nb.launch;
    assert.ok(tx.length <= 1232, `fits in a packet (${tx.length} bytes)`);

    // decode the legacy transaction
    assert.equal(tx[0], 2, 'two signatures: owner, then mint');
    const msg = tx.subarray(1 + 128);
    const [nsig, roS, roU, nkeys] = msg;
    assert.equal(nsig, 2);
    const keys = []; for (let i = 0; i < nkeys; i++) keys.push(b58encode(msg.subarray(4 + 32 * i, 4 + 32 * (i + 1))));
    assert.equal(keys[0], owner, 'the owner pays');
    assert.equal(keys[1], mint.address, 'the mint signs');
    assert.ok(tx.subarray(1, 65).equals(Buffer.alloc(64)), 'owner slot left for Phantom');
    const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b58decode(mint.address).toString('base64url') }, format: 'jwk' });
    assert.ok(crypto.verify(null, msg, pub, tx.subarray(65, 129)), 'mint signature is valid over the message');

    // walk the instructions: compute budget x2, then create_v2
    let o = 4 + 32 * nkeys + 32; const nix = msg[o++]; assert.equal(nix, 3);
    const ixs = [];
    for (let i = 0; i < nix; i++) { const prog = keys[msg[o++]]; const na = msg[o++]; const acc = [...msg.subarray(o, o + na)].map((k) => keys[k]); o += na; let dl = msg[o++]; if (dl & 0x80) { dl = (dl & 0x7f) | (msg[o++] << 7); } const data = msg.subarray(o, o + dl); o += dl; ixs.push({ prog, acc, data }); }
    assert.equal(o, msg.length, 'message fully consumed');
    assert.equal(ixs[0].prog, T.COMPUTE_BUDGET);
    const c = ixs[2];
    assert.equal(c.prog, T.PUMP);
    assert.deepEqual([...c.data.subarray(0, 8)], [214, 144, 76, 236, 95, 139, 49, 180], 'create_v2 discriminator');
    assert.equal(c.acc.length, 21, '16 fixed accounts + 5 for a pump-coin quote on its curve');
    assert.equal(c.acc[0], mint.address); assert.equal(c.acc[5], owner);
    assert.equal(c.acc[2], T.curveOf(mint.address));
    assert.equal(c.acc[4], '4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf', 'pump global');
    assert.equal(c.acc[16], SB, 'quote mint');
    assert.equal(c.acc[17], T.ata(T.curveOf(mint.address), SB, T.TOKEN_2022), "the new curve's $SB account");
    assert.equal(c.acc[18], T.TOKEN_2022); assert.equal(c.acc[19], T.QUOTE_CONTROL); assert.equal(c.acc[20], T.curveOf(SB));
    // args: name, symbol, uri, creator, mayhem false, cashback false, creator_fee_bps 100, holder reward false
    let a = 8; const rd = () => { const n = c.data.readUInt32LE(a); const v = c.data.subarray(a + 4, a + 4 + n).toString(); a += 4 + n; return v; };
    assert.equal(rd(), 'Post Quantum Scout'); assert.equal(rd(), 'PQS'); assert.equal(rd(), uri);
    assert.equal(b58encode(c.data.subarray(a, a + 32)), owner, 'creator is the deployer'); a += 32;
    assert.equal(c.data[a++], 0); assert.equal(c.data[a++], 0);
    assert.equal(c.data.readBigUInt64LE(a), 100n); a += 8;
    assert.equal(c.data[a++], 0); assert.equal(a, c.data.length);

    // ---- a first buy: Jupiter swaps SOL to $SB, the launch spends it on the new coin ----
    const mint2 = newMint();
    const b = await buildPaired({ wallet: owner, mint: mint2, name: 'Post Quantum Scout', symbol: 'PQS', uri, devLamports: 250_000_000 });
    assert.ok(b.swap, 'a swap transaction comes back'); assert.equal(b.quoteIn, '123456');
    const decode = (tx) => {
      const L = T.splitTx(tx); let q = 4 + 32 * L.keys.length + 32; const n = L.message[q++]; const ixs = [];
      for (let i = 0; i < n; i++) { const prog = L.keys[L.message[q++]]; const na = L.message[q++]; const acc = [...L.message.subarray(q, q + na)].map((k) => L.keys[k]); q += na; let dl = L.message[q++]; if (dl & 0x80) { dl = (dl & 0x7f) | (L.message[q++] << 7); } const data = L.message.subarray(q, q + dl); q += dl; ixs.push({ prog, acc, data }); }
      assert.equal(q, L.message.length); return { ...L, ixs };
    };
    const C = decode(b.launch), B = decode(b.buy);
    assert.ok(b.launch.length <= 1232 && b.buy.length <= 1232, `both fit (${b.launch.length}, ${b.buy.length} bytes)`);
    assert.deepEqual(C.ixs.map((x) => x.prog), [T.COMPUTE_BUDGET, T.COMPUTE_BUDGET, T.PUMP], 'the create is unchanged');
    assert.equal(B.required, 1); assert.equal(B.keys[0], owner, 'the owner alone signs the buy');
    assert.ok(B.message.subarray(4 + 32 * B.keys.length, 4 + 32 * B.keys.length + 32).equals(C.message.subarray(4 + 32 * C.keys.length, 4 + 32 * C.keys.length + 32)), 'same blockhash');
    assert.deepEqual(B.ixs.map((x) => x.prog), [T.COMPUTE_BUDGET, T.COMPUTE_BUDGET, T.ATA_PROGRAM, T.ATA_PROGRAM, T.PUMP, T.SYSTEM], 'budget, two account creates, the buy, the tip');
    assert.equal(B.ixs[2].acc[1], T.ata(owner, mint2.address, T.TOKEN_2022), "the owner's account for the new coin");
    const buy = B.ixs[4];
    assert.deepEqual([...buy.data.subarray(0, 8)], [225, 247, 80, 30, 213, 179, 132, 136], 'buy_exact_quote_in_v3');
    assert.equal(buy.data.readBigUInt64LE(8), 123456n, "spends the swap's guaranteed minimum"); assert.equal(buy.data.readBigUInt64LE(16), 1n);
    assert.equal(buy.acc.length, 17); assert.equal(buy.acc[1], mint2.address); assert.equal(buy.acc[2], SB);
    assert.equal(buy.acc[10], T.ata(owner, SB, T.TOKEN_2022), 'paid from the $SB the swap delivers');
    assert.ok(T.BUYBACK.some((w) => buy.acc[13] === T.ata(w, SB, T.TOKEN_2022)), "a buyback wallet's $SB account");
    assert.equal(B.ixs[3].acc[1], buy.acc[13], 'and that account is created first');
    assert.equal(buy.acc[12], T.FEE_CONFIG);
    const tip = B.ixs[5];
    assert.equal(tip.acc[1], 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe', 'tips a Jito tip account');
    assert.equal(tip.data.readUInt32LE(0), 2); assert.equal(tip.data.readBigUInt64LE(4), 200_000n, '0.0002 SOL tip');

    // a Jupiter swap paid by someone else is never passed on
    swapPayer = b58encode(crypto.randomBytes(32));
    await assert.rejects(buildPaired({ wallet: owner, mint: newMint(), name: 'x', symbol: 'X', uri, devLamports: 250_000_000 }), (e) => /did not look right/.test(e.public));
    swapPayer = null;

    // the relay: only the prepared three, fully signed, as one bundle in order
    const { sendLaunch, _pendingSends } = await import('../src/pump.js');
    const prep = () => _pendingSends.set(mint2.address, { handle: 'scout', messages: [b.swap, b.launch, b.buy].map((t) => T.splitTx(t).message), at: Date.now() });
    const signAll = (tx) => { const t = Buffer.from(tx); t.fill(7, 1, 65); return t.toString('base64'); }; // stands in for Phantom's signature
    prep();
    let r = await sendLaunch('scout', { mint: mint2.address, transactions: [signAll(b.swap), signAll(b.launch), b.buy.toString('base64')] });
    assert.equal(r.status, 'rejected', 'an unsigned buy is refused'); assert.equal(bundles.length, 0);
    prep();
    const other = await buildPaired({ wallet: owner, mint: newMint(), name: 'x', symbol: 'X', uri, devLamports: 250_000_000 });
    r = await sendLaunch('scout', { mint: mint2.address, transactions: [signAll(b.swap), signAll(other.launch), signAll(b.buy)] });
    assert.equal(r.status, 'rejected', 'a different launch is refused'); assert.equal(bundles.length, 0);
    prep();
    r = await sendLaunch('scout', { mint: mint2.address, transactions: [signAll(b.swap), signAll(b.launch), signAll(b.buy)] });
    assert.equal(r.status, 'sent'); assert.equal(bundles.length, 1, 'one bundle, landed first try');
    assert.deepEqual(bundles[0].map((t) => T.splitTx(t).message.toString('hex')), [b.swap, b.launch, b.buy].map((t) => T.splitTx(t).message.toString('hex')), 'swap, create, buy, in that order');
    assert.equal(r.signature, b58encode(T.splitTx(Buffer.from(signAll(b.launch), 'base64')).signatures[0]), 'watches the create');
    r = await sendLaunch('scout', { mint: mint2.address, transactions: [signAll(b.swap), signAll(b.launch), signAll(b.buy)] });
    assert.equal(r.status, 'rejected', 'relayed once');

    // pump.fun's rules for pump-coin quotes
    curveState = { complete: false, depth: 1, mayhem: false };
    await assert.rejects(buildPaired({ wallet: owner, mint: newMint(), name: 'x', symbol: 'X', uri }), (e) => /paired with a pump coin/.test(e.public));
    curveState = { complete: false, depth: 0, mayhem: true };
    await assert.rejects(buildPaired({ wallet: owner, mint: newMint(), name: 'x', symbol: 'X', uri }), (e) => /mayhem/.test(e.public));
    curveState = { complete: true, depth: 0, mayhem: false };
    await assert.rejects(buildPaired({ wallet: owner, mint: newMint(), name: 'x', symbol: 'X', uri }), (e) => /pool/.test(e.public), 'a migrated quote needs its pool');
    // $SB today: migrated to its PumpSwap pool against WBTC
    const pool = T.pda(['pool', Buffer.from([0, 0]), b58decode(T.pda(['pool-authority', b58decode(SB)], T.PUMP)), b58decode(SB), b58decode(WBTC)], T.PUMP_SWAP);
    curveState = { complete: true, depth: 0, mayhem: false, quote: WBTC, pool };
    const longUri = 'https://ipfs.io/ipfs/bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';
    const mg = await buildPaired({ wallet: owner, mint: newMint(), name: 'Post Quantum Scout Thirty Two Ch', symbol: 'PQSCOUTXYZ', uri: longUri, devLamports: 250_000_000 });
    assert.ok(mg.launch.length <= 1232, `migrated-quote create fits with the longest name and an IPFS uri (${mg.launch.length} bytes)`);
    const mc = T.splitTx(mg.launch);
    for (const a of [pool, VA, VB]) assert.ok(mc.keys.includes(a), 'passes the pool and the vaults read from it');
  } finally { mock.close(); }
});
