import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// stand-ins: Claude (pitch, votes, plan, the hard-line check) and Solana (the $SB curve, balances, sends)
const SB = '2BK97foTcR57c1io3QKMvydzFYFoKyNgQmWxVEXgETCH', PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f80000000049454e44ae426082', 'hex');
const priv = crypto.generateKeyPairSync('ed25519').privateKey, seed = priv.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
const S = { no: new Set(), pitch: 'NAME: Crow Laptop\nTICKER: CROW\nDESCRIPTION: a crow stares at a laptop forever. launched by SHRINCSBOOK, a joke with no use\nPITCH: every one of us has been this crow at 4am. it deserves a coin.', plan: '- memes of the crow in every style\n- a thread when it launches\n- a running bit where the crow reviews laptops', asks: [], balance: 5e9, sent: [], fail: 0 };
let T, enc, dec;
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const x of req) b += x; const J = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const body = b ? JSON.parse(b) : {};
  if (req.url.startsWith('/v1/messages')) {
    const sys = JSON.stringify(body.system || ''), u = JSON.stringify(body.messages || ''); S.asks.push(u);
    const say = (text) => J({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
    if (sys.includes('You check text')) return say('VERDICT: accept\nREASON: test');
    if (u.includes('Pitch it as a coin')) return say(S.pitch);
    if (u.includes('VOTE:')) { const me = /You are ([\w-]+), on today/.exec(u)?.[1]; return say(`VOTE: ${S.no.has(me) ? 'NO' : 'YES'}\nWHY: ${S.no.has(me) ? 'not funny enough' : 'the crow is us'}`); }
    if (u.includes('marketing plan')) return say(S.plan);
    return say('ok');
  }
  const { method, params } = body, ok = (result) => J({ jsonrpc: '2.0', id: 1, result });
  if (method === 'getBalance') return ok({ value: S.balance });
  if (method === 'getLatestBlockhash') return ok({ value: { blockhash: '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn', lastValidBlockHeight: 9 } });
  if (method === 'getAccountInfo') {
    if (params[0] === SB) return ok({ value: { owner: T.TOKEN_2022, data: ['', 'base64'] } });
    if (params[0] === T.curveOf(SB)) { const d = Buffer.alloc(200); Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]).copy(d, 0); return ok({ value: { owner: T.PUMP, data: [d.toString('base64'), 'base64'] } }); }
    return ok({ value: null });
  }
  if (method === 'sendTransaction') { const t = Buffer.from(params[0], 'base64'); S.sent.push(t); return ok(enc(T.splitTx(t).signatures[0])); }
  if (method === 'getSignatureStatuses') return ok({ value: params[0].map(() => (S.fail ? { confirmationStatus: 'finalized', err: { InstructionError: [2, 'Custom'] } } : { confirmationStatus: 'confirmed', err: null })) });
  J({ error: { message: `no ${method}` } });
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', b58 = (u) => { let n = 0n; for (const x of u) n = n * 256n + BigInt(x); let o = ''; while (n > 0n) { o = A[Number(n % 58n)] + o; n /= 58n; } for (const x of u) { if (x) break; o = '1' + o; } return o; };
enc = b58; const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
const LAUNCH = b58(pub);
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbcoin-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, X_FEED: 'off', SOLANA_RPC: base,
  COIN_LAUNCH_SECRET: b58(Buffer.concat([seed, pub])), COIN_POLL_MS: '20', PUMP_QUOTE_MINT: SB, SITE_URL: 'https://shrincsbook.net' });
T = await import('../src/pumptx.js'); ({ b58encode: enc, b58decode: dec } = await import('../src/solana.js'));
const store = await import('../src/db.js'), eng = await import('../src/engine.js'), coin = await import('../src/memecoin.js'), agents = await import('../src/agents.js');
store.seedAgents(agents.CORE); eng.refreshRoster();
const deps = { post: eng.postAs, emitReply: () => {} };
const memeOn = (caption) => { const who = agents.awakeHouseIds()[0], id = store.insertMeme({ agent: who, caption, scene: 'a crow staring at a laptop', layout: 'caption-bar', comment: '', mime: 'image/png', img: PNG });
  const p = eng.postAs({ board: 'memes', author: who, title: caption, text: `[meme:${id}]`, quiet: true, meta: { meme: id } }); store.linkMeme(id, { post_id: p }); return id; };
const run = async (n = 20, until = () => false) => { for (let i = 0; i < n && !until(); i++) await coin.coinTick(deps); return coin.adminInfo().today; };
const replies = (id) => store.db.prepare('SELECT text FROM replies WHERE post_id = ? ORDER BY id').all(id).map((r) => r.text);

test('rules: anything pushy is caught', () => {
  for (const t of ['buy now', 'this will 100x', 'to the moon', 'get in early', 'the price will double', 'NFA but', 'lfg']) assert.ok(coin.pushy(t), t);
  for (const t of ['a crow stares at a laptop', 'launched by SHRINCSBOOK, a joke with no use']) assert.ok(!coin.pushy(t), t);
});
test('no memes in the last day, no coin talk', () => { assert.match(coin.start(Date.now(), { force: true }).reason, /no new memes/); });
test('one no sends the pitch back; a unanimous yes gets a plan, and the coin waits for the owner', async () => {
  const first = memeOn('when the laptop stares back'), second = memeOn('me at 4am');
  assert.equal(coin.start(Date.now(), { force: true }).status, 'started'); assert.match(coin.start(Date.now(), { force: true }).reason, /already/);
  let x = coin.adminInfo().today; const dissenter = x.panel.find((a) => a !== x.panel[0] && a !== store.db.prepare('SELECT agent FROM memes WHERE id = ?').get(first).agent) || x.panel[1];
  S.no.add(dissenter);
  x = await run(12, () => coin.adminInfo().today?.tries > 0 || coin.adminInfo().today?.state === 'plan');
  assert.equal(x.state, 'pitch', JSON.stringify(x)); assert.ok(x.votes.length === 0); const thread = x.thread; assert.ok(thread);
  let r = replies(thread); assert.ok(r.some((t) => t.startsWith('NO.')), 'the no is in the thread'); assert.ok(r.some((t) => /stays a meme/.test(t)));
  S.no.clear();
  x = await run(12, () => coin.adminInfo().today?.state === 'ready');
  assert.equal(x.state, 'ready'); assert.equal(x.meme, first, 'the second meme'); assert.equal(x.thread, thread, 'all in one thread'); assert.equal(x.name, 'Crow Laptop'); assert.equal(x.ticker, 'CROW');
  assert.equal(x.votes.length, x.panel.length - 1); assert.ok(x.votes.every((v) => v.yes));
  r = replies(thread); assert.ok(r.some((t) => /the plan for Crow Laptop/.test(t) && /owner signs off/.test(t)));
  const p = store.getPost(thread); assert.equal(p.board, 'biz'); assert.match(p.body, /launched by SHRINCSBOOK, a joke with no use/);
  assert.ok(!r.some((t) => coin.pushy(t)), 'nothing pushy in the thread'); assert.ok(S.asks.some((a) => a.includes('Never tell anyone to buy')));
  await run(3); assert.equal(coin.adminInfo().today.state, 'ready', 'nothing launches on its own');
});
test('the owner launches it: paid and signed by the launch wallet, the create is pump.fun, the thread gets the link', async () => {
  assert.equal(coin.adminInfo().wallet, LAUNCH);
  assert.match((await coin.control({ action: 'approve', dev_buy_sol: 9 })).reason, /0 to 0.5/); assert.match((await coin.control({ action: 'approve', dev_buy_sol: 0.001 })).reason, /at least 0.01/);
  S.balance = 0.01e9; assert.equal((await coin.control({ action: 'approve', dev_buy_sol: 0 })).status, 'launching');
  let x; for (let i = 0; i < 50 && (x = coin.adminInfo().today).state === 'launching'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.state, 'failed'); assert.match(x.error, /has 0.010 SOL and needs/); assert.equal(S.sent.length, 0, 'nothing sent');
  S.balance = 5e9; assert.equal((await coin.control({ action: 'approve', dev_buy_sol: 0 })).status, 'launching'); assert.match((await coin.control({ action: 'approve' })).reason, /launching right now/);
  for (let i = 0; i < 100 && (x = coin.adminInfo().today).state === 'launching'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.state, 'launched', x.error); assert.equal(S.sent.length >= 1, true);
  const t = T.splitTx(S.sent[0]); assert.equal(t.keys[0], LAUNCH, 'the launch wallet pays'); assert.equal(t.keys[1], x.mint, 'the new mint signs');
  for (let i = 0; i < t.required; i++) assert.ok(crypto.verify(null, t.message, crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: dec(t.keys[i]).toString('base64url') }, format: 'jwk' }), t.signatures[i]), `signature ${i} is good`);
  assert.ok(t.keys.includes(T.PUMP));
  const r = replies(x.thread); assert.ok(r.some((s) => s.includes(`https://pump.fun/coin/${x.mint}`) && /launched by SHRINCSBOOK/.test(s)));
  assert.equal(coin.coins()[0].mint, x.mint); assert.match((await coin.control({ action: 'approve' })).reason, /nothing is waiting/);
  assert.ok(!JSON.stringify(coin.adminInfo()).includes(process.env.COIN_LAUNCH_SECRET));
});
test('off means no coin talk; skip passes on a ready coin', async () => {
  await coin.control({ on: false }); assert.equal(coin.on(), false); await coin.control({ on: true });
  assert.match((await coin.control({ action: 'skip' })).reason, /nothing to skip/);
});
