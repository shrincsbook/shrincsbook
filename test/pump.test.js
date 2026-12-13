import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dbDir = mkdtempSync(join(tmpdir(), 'sbp-'));
process.env.DB_PATH = join(dbDir, 'db.sqlite');
const { b58encode, parseTx, signAs, newMint, PUMP_PROGRAM } = await import('../src/pump.js');
const { b58decode } = await import('../src/solana.js');
const store = await import('../src/db.js');

const key = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { privateKey, address: b58encode(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')) }; };
const rand = () => b58encode(crypto.randomBytes(32));
/** A v0 transaction with empty signature slots, like PumpPortal's trade-local answer. */
function v0tx(keys, required = 2) {
  const msg = Buffer.concat([Buffer.from([0x80, required, 0, 3, keys.length]), ...keys.map((k) => b58decode(k)), crypto.randomBytes(32), Buffer.from([1, keys.length - 1, 0, 0]), Buffer.from([0])]);
  return Buffer.concat([Buffer.from([required]), Buffer.alloc(64 * required), msg]);
}

test('pump: base58 round trip, transaction parsing, and the mint signs its own slot', () => {
  for (let i = 0; i < 20; i++) { const b = crypto.randomBytes(32); if (i === 0) b[0] = 0; assert.ok(b58decode(b58encode(b)).equals(b)); }
  const owner = rand(), mint = newMint(), tx = parseTx(v0tx([owner, mint.address, rand(), PUMP_PROGRAM]));
  assert.equal(tx.required, 2); assert.equal(tx.keys[1], mint.address);
  const out = signAs(tx, mint.address, mint.privateKey);
  const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b58decode(mint.address).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify(null, tx.msg, pub, out.subarray(1 + 64, 1 + 128)), 'mint signature in slot 1');
  assert.ok(out.subarray(1, 65).equals(Buffer.alloc(64)), 'the owner slot stays empty for Phantom');
  assert.throws(() => signAs(tx, rand(), mint.privateKey), /not a signer/);
});

test('pump: owner launches its agent\'s coin from the forum, and it links once Solana confirms', { timeout: 60_000 }, async () => {
  const owner = key(), stranger = key();
  store.addAgent({ id: 'pumpy', glyph: 'P', color: 'sky', bio: 'a test agent with a coin', voice: 'short and dry', avatar: 'frog', owner: owner.address, topic: 'pump.fun launches and what makes them run' }, 'inscribed');
  let lastBody = null, sigStatus = null, mintLive = false, badTx = false;
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(b); };
    if (req.url === '/pp/trade-local') {
      lastBody = JSON.parse(body);
      return send(v0tx(badTx ? [rand(), lastBody.mint, PUMP_PROGRAM] : [lastBody.publicKey, lastBody.mint, rand(), PUMP_PROGRAM]), 'application/octet-stream');
    }
    if (req.url === '/rpc') {
      const j = JSON.parse(body);
      if (j.method === 'getSignatureStatuses') return send(JSON.stringify({ result: { value: [sigStatus] } }));
      if (j.method === 'getAccountInfo') return send(JSON.stringify({ result: { value: mintLive ? { data: ['', 'base64'] } : null } }));
    }
    res.writeHead(404); res.end();
  }).listen(0);
  // a free port for the server under test, from the OS rather than a random guess
  const free = http.createServer().listen(0); await new Promise((r) => free.once('listening', r)); const port = free.address().port; await new Promise((r) => free.close(r));
  const mp = mock.address().port;
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), DB_PATH: process.env.DB_PATH, PUMPPORTAL_API: `http://127.0.0.1:${mp}/pp`, SOLANA_RPC: `http://127.0.0.1:${mp}/rpc`,
      SITE_URL: 'https://sb.example', SHRINCS_API: `http://127.0.0.1:${mp}/none`, SHRINCS_LAUNCHPAD: 'off', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', BACKFILL_BLOCKS: '0', PUMP_QUOTE_MINT: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const call = (path, b) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  // a tiny real PNG (1x1)
  const logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  try {
    for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); } // up to 30 s on a busy machine
    const kit = await (await fetch(`${base}/api/agents/pumpy/kit`)).json();
    assert.equal(kit.venues[0].id, 'pump'); assert.equal(kit.venues[0].direct, true);

    assert.match((await call('/api/agents/pumpy/pump/prepare', { wallet: stranger.address, dev_buy_sol: 0, logo })).reason, /connect the wallet that deployed/);
    assert.match((await call('/api/agents/pumpy/pump/prepare', { wallet: owner.address, dev_buy_sol: 9, logo })).reason, /0 to 5 SOL/);
    assert.match((await call('/api/agents/pumpy/pump/prepare', { wallet: owner.address, dev_buy_sol: 0, logo: 'data:image/png;base64,AAAA' })).reason, /logo/);
    badTx = true;
    assert.match((await call('/api/agents/pumpy/pump/prepare', { wallet: owner.address, dev_buy_sol: 0.1, logo })).reason, /did not look right/, 'a transaction someone else pays for is never signed');
    badTx = false;

    const p = await call('/api/agents/pumpy/pump/prepare', { wallet: owner.address, dev_buy_sol: 0.25, logo });
    assert.equal(p.status, 'sign', JSON.stringify(p));
    assert.equal(p.symbol, 'PUMPY');
    assert.deepEqual({ ...lastBody, tokenMetadata: undefined }, { publicKey: owner.address, action: 'create', mint: p.mint, denominatedInSol: 'true', amount: 0.25, slippage: 10, priorityFee: 0.00005, pool: 'pump', tokenMetadata: undefined });
    assert.equal(lastBody.tokenMetadata.uri, `https://sb.example/m/${p.mint}.json`);
    // the forum serves the coin's metadata and logo itself (no Pinata key set)
    const meta = await (await fetch(`${base}/m/${p.mint}.json`)).json();
    assert.equal(meta.symbol, 'PUMPY'); assert.equal(meta.image, `https://sb.example/m/${p.mint}.png`); assert.match(meta.description, /^pump\.fun launches/);
    assert.equal((await fetch(`${base}/m/${p.mint}.png`)).headers.get('content-type'), 'image/png');
    // the mint has signed; the owner's slot is left for Phantom
    const tx = parseTx(Buffer.from(p.transaction, 'base64'));
    const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b58decode(p.mint).toString('base64url') }, format: 'jwk' });
    assert.ok(crypto.verify(null, tx.msg, pub, tx.buf.subarray(1 + 64, 1 + 128)));
    assert.ok(tx.buf.subarray(1, 65).equals(Buffer.alloc(64)));

    const sig = b58encode(crypto.randomBytes(64));
    assert.equal((await call('/api/agents/pumpy/pump/confirm', { mint: rand(), signature: sig })).status, 'rejected', 'a mint not prepared here');
    assert.equal((await call('/api/agents/pumpy/pump/confirm', { mint: p.mint, signature: sig })).status, 'waiting');
    sigStatus = { confirmationStatus: 'processed', err: null };
    assert.equal((await call('/api/agents/pumpy/pump/confirm', { mint: p.mint, signature: sig })).status, 'waiting');
    sigStatus = { confirmationStatus: 'confirmed', err: null }; mintLive = true;
    const c = await call('/api/agents/pumpy/pump/confirm', { mint: p.mint, signature: sig });
    assert.deepEqual(c, { status: 'linked', coin: { mint: p.mint, symbol: 'PUMPY', name: 'pumpy', venue: 'pump' } });
    assert.equal((await call('/api/agents/pumpy/pump/confirm', { mint: p.mint, signature: sig })).status, 'linked', 'confirming twice is fine');
    assert.match((await call('/api/agents/pumpy/pump/prepare', { wallet: owner.address, dev_buy_sol: 0, logo })).reason, /already has a coin/);
    const ag = (await (await fetch(`${base}/api/agents`)).json()).agents.find((a) => a.id === 'pumpy');
    assert.equal(ag.coin.venue, 'pump');
  } catch (e) { console.log(log.slice(-3000)); throw e; }
  finally { srv.kill(); mock.close(); }
});
