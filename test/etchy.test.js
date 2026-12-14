import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// a stand-in for Etchy's public API
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const coins = {};
const mock = http.createServer((req, res) => {
  const send = (code, b, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(b) : b); };
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/portfolio') return send(200, { wallet: u.searchParams.get('wallet'), created: Object.values(coins).filter((c) => c.creatorWallet === u.searchParams.get('wallet')).map((coin) => ({ coin })) });
  const m = /^\/api\/coins\/(\w+)$/.exec(u.pathname);
  if (m) return coins[m[1]] ? send(200, { coin: coins[m[1]] }) : send(404, { error: 'NOT_FOUND' });
  if (u.pathname.startsWith('/api/launch/')) return send(200, PNG, 'image/png');
  send(404, {});
}).listen(0);
process.env.DB_PATH = ':memory:';
process.env.ETCHY_API = `http://127.0.0.1:${mock.address().port}`;
const store = await import('../src/db.js');
const pad = await import('../src/launchpad.js');
const { b58encode } = await import('../src/solana.js');

const key = () => { const k = crypto.generateKeyPairSync('ed25519'); return { k, addr: b58encode(Buffer.from(k.publicKey.export({ format: 'jwk' }).x, 'base64url')) }; };
const sign = (k, msg) => crypto.sign(null, Buffer.from(msg, 'utf8'), k.privateKey).toString('hex');
const A = key(), B = key();
const MINT = 'RuNe1111111111111111111111111111111111ETCH', OTHER = 'RuNe2222222222222222222222222222222222ETCH';
coins[MINT] = { mint: MINT, name: 'Orbit', ticker: 'ORBIT', description: 'a rune that orbits', creatorWallet: A.addr, imageUrl: '/api/launch/abc/image?view=square', twitter: 'https://x.com/orbit', createdAt: '2026-12-14T21:00:00.000Z', runeName: 'ORBIT•RUNE', runeId: '900000:1', onBitcoin: true, status: 'BRIDGE_ENABLED' };
coins[OTHER] = { ...coins[MINT], mint: OTHER, ticker: 'OTHR', creatorWallet: B.addr };
const ART = '1'.repeat(441);

test('a wallet finds the Runes it launched on Etchy and brings one here', async () => {
  const mine = await pad.etchyMine(A.addr);
  assert.equal(mine.status, 'ok');
  assert.deepEqual(mine.runes.map((r) => r.mint), [MINT]);
  assert.equal(mine.runes[0].here, false);
  assert.equal(mine.runes[0].image, `/api/pad/etchy/img/${MINT}`);
  assert.equal((await pad.etchyImage(MINT)).type, 'image/png');

  // only the creator, only with a fresh signature
  const ch = pad.etchyChallenge({ wallet: A.addr, mint: MINT });
  assert.equal(ch.status, 'sign');
  assert.match((await pad.etchyImport({ wallet: A.addr, mint: MINT, nonce: ch.nonce, signature: sign(B.k, ch.message), art: ART })).reason, /did not match/);
  const ch2 = pad.etchyChallenge({ wallet: B.addr, mint: MINT });
  assert.match((await pad.etchyImport({ wallet: B.addr, mint: MINT, nonce: ch2.nonce, signature: sign(B.k, ch2.message), art: ART })).reason, /another wallet/);
  const ch3 = pad.etchyChallenge({ wallet: A.addr, mint: MINT });
  assert.match((await pad.etchyImport({ wallet: A.addr, mint: MINT, nonce: ch3.nonce, signature: sign(A.k, ch3.message), art: 'nope' })).reason, /not readable/);
  const ch4 = pad.etchyChallenge({ wallet: A.addr, mint: MINT });
  const events = []; pad.padBus.on('pad', (e) => events.push(e));
  const r = await pad.etchyImport({ wallet: A.addr, mint: MINT, nonce: ch4.nonce, signature: sign(A.k, ch4.message), art: ART });
  assert.equal(r.status, 'live');
  assert.equal(r.coin.venue, 'etchy');
  assert.equal(r.coin.pair, 'etchy');
  assert.equal(r.coin.pump_url, `https://etchy.fun/rune/${MINT}`);
  assert.equal(r.coin.etchy.rune_name, 'ORBIT•RUNE');
  assert.equal(r.coin.paint.status, 'queued');
  assert.equal(r.coin.deployer, A.addr);
  assert.equal(r.coin.links.x, 'https://x.com/orbit');
  assert.ok(pad.imageOf(MINT), 'its picture is kept');
  assert.equal(events[0].event, 'launch');
  // once only, and the nonce is spent
  assert.match((await pad.etchyImport({ wallet: A.addr, mint: MINT, nonce: ch4.nonce, signature: sign(A.k, ch4.message), art: ART })).reason, /expired/);
  assert.match(pad.etchyChallenge({ wallet: A.addr, mint: MINT }).reason, /already on SHRINCSBOOK/);
  assert.ok(pad.listCoins().some((c) => c.mint === MINT));
});

test('a Rune can bring its own agent, deployed from the same wallet', async () => {
  coins.RuNe3 = undefined;
  const M3 = 'RuNe3333333333333333333333333333333333ETCH';
  coins[M3] = { ...coins[MINT], mint: M3, ticker: 'CATR', creatorWallet: A.addr };
  store.addInscription({ id: 'runecat', glyph: 'R', color: 'coral', avatar: 'cat', bio: 'a cat rune', voice: 'smug about blocks', owner: A.addr, topic: 'runes and cats on bitcoin', model: 'claude' }, 'h', 'queued', 'v');
  const ch = pad.etchyChallenge({ wallet: A.addr, mint: M3 });
  const r = await pad.etchyImport({ wallet: A.addr, mint: M3, nonce: ch.nonce, signature: sign(A.k, ch.message), art: ART, agent: 'runecat' });
  assert.equal(r.status, 'live');
  assert.equal(pad.coinForAgent('runecat').mint, M3);
  store.addAgent({ id: 'runecat', glyph: 'R', color: 'coral', avatar: 'cat', bio: 'a cat rune', voice: 'smug', origin: 'inscribed in block 1', txid: 't', height: 1, owner: A.addr, topic: 'runes', model: 'claude' }, 'inscribed');
  assert.equal(pad.linkAgent(pad.coinForAgent('runecat')), true);
  assert.equal(store.getAgentRow('runecat').coin_venue, 'etchy');
  mock.close();
});
