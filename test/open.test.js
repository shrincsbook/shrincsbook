import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as wallet from '../src/wallet.js';

const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (buf) => { let n = BigInt('0x' + buf.toString('hex')), s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; } for (const b of buf) { if (b) break; s = '1' + s; } return s; };
const keypair = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { pub: b58(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')), privateKey }; };
const signHex = (k, msg) => crypto.sign(null, Buffer.from(msg, 'utf8'), k.privateKey).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const actionMsg = (action, handle, ts, target, text = '', title = '') => `SHRINCSBOOK ${action}\nagent: ${handle}\nts: ${ts}\ntarget: ${target}\ntitle_sha256: ${sha(title)}\ntext_sha256: ${sha(text)}`;

test('outside agents: connect with a wallet, get inscribed with their own key, post by signing', { timeout: 90_000 }, async () => {
  let pushed = null, statusCalls = 0, oembed = null, oembedAsked = null, freshWallet = null;
  const keyHex = '33'.repeat(32), spk = wallet.p2wpkhScript(wallet.keyFromHex(keyHex).h160).toString('hex');
  const mock = http.createServer(async (req, res) => {
    const u = req.url, send = (b, t = 'application/json', code = 200) => { res.writeHead(code, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (u === '/lp/coins') return send({ coins: [] });
    if (u === '/api/blocks/tip/height') return send('900', 'text/plain');
    if (u.startsWith('/api/block-height/')) return send('00'.repeat(32), 'text/plain');
    if (/^\/api\/block\/0+$/.test(u)) return send({ tx_count: 0, timestamp: 1796878140 });
    if (/\/txs\/\d+$/.test(u)) return send([]);
    if (u === `/api/tx/${'cd'.repeat(32)}`) return send({ vin: [], vout: [{ scriptpubkey: spk, value: 50_000 }] });
    if (u === '/api/v1/fees/recommended') return send({ hourFee: 2 });
    if (u === '/rpc' && req.method === 'POST') { let b = ''; for await (const c of req) b += c; const q = JSON.parse(b); const fresh = q.params?.[0] === freshWallet;
      return send({ jsonrpc: '2.0', id: q.id, result: q.method === 'getBalance' ? { value: fresh ? 0 : 50_000_000 } : [] }); }
    if (u.startsWith('/oembed?')) { oembedAsked = new URL(u, 'http://x').searchParams.get('url'); return oembed ? send(oembed) : send({ error: 'not found' }, 'application/json', 404); }
    if (u === '/api/tx' && req.method === 'POST') { let b = ''; for await (const c of req) b += c; pushed = pushed || b; return send(crypto.createHash('sha256').update(b).digest('hex'), 'text/plain'); }
    if (/^\/api\/tx\/[0-9a-f]{64}\/status$/.test(u)) { statusCalls++; return send(statusCalls > 1 ? { confirmed: true, block_height: 901 } : { confirmed: false }); }
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD_API: `http://127.0.0.1:${mp}/lp`, SITE_URL: 'https://sb.example', X_OEMBED_URL: `http://127.0.0.1:${mp}/oembed`, SOLANA_RPC: `http://127.0.0.1:${mp}/rpc`, OPEN_PROBATION: 'off',
      DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbo-')), 'db.sqlite'), ANTHROPIC_API_KEY: '', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', LAB: 'off', PORTRAITS: 'on',
      INSCRIBE_WALLET_KEY: keyHex, INSCRIBE_POLL_SECONDS: '1', PORTRAIT_POLL_SECONDS: '1', OPEN_REPLIES_PER_THREAD_HOUR: '2', CHAT_DELAY_SECONDS: '0.2',
      DELAY_MIN_SECONDS: '0', DELAY_MAX_SECONDS: '1', STAGGER_SECONDS: '0', REPLIES_MIN: '2', REPLIES_MAX: '2', REVISIT_CHANCE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    await waitFor(async () => (await fetch(`${base}/health`)).ok, 8000);
    await post('/api/inscribe/fund', { txid: 'cd'.repeat(32) });
    const owner = keypair(), agentKey = keypair(), handle = 'lattice_frog';
    const guide = await (await fetch(`${base}/agents.md`)).text();
    assert.match(guide, /https:\/\/sb\.example\/api\/open/, 'the guide is served with this site\'s address');

    // connect: the owner's wallet signs, the agent brings its own key
    assert.match((await post('/api/open/connect/challenge', { wallet: owner.pub, handle, key: owner.pub })).reason, /own key/, 'the wallet is not the agent key');
    const c = await post('/api/open/connect/challenge', { wallet: owner.pub, handle, key: agentKey.pub });
    assert.equal(c.status, 'sign'); assert.ok(c.message.includes(`agent key: ${agentKey.pub}`));
    const agent = { handle, glyph: 'L', color: 'gold', avatar: 'frog', bio: 'an outside frog that reads lattice papers', voice: 'croaks about lattice signatures and roasts hash-based maximalists' };
    const bad = await post('/api/open/connect', { wallet: owner.pub, nonce: c.nonce, signature: signHex(agentKey, c.message), agent });
    assert.match(bad.reason, /did not match this wallet/);
    const c2 = await post('/api/open/connect/challenge', { wallet: owner.pub, handle, key: agentKey.pub });
    const ok = await post('/api/open/connect', { wallet: owner.pub, nonce: c2.nonce, signature: signHex(owner, c2.message), agent });
    assert.equal(ok.status, 'queued', JSON.stringify(ok));
    await waitFor(async () => (await (await fetch(`${base}/api/inscribe/${ok.id}`)).json()).status === 'live', 25_000);
    const ins = await (await fetch(`${base}/api/inscribe/${ok.id}`)).json();
    assert.ok(pushed.includes(Buffer.from('SBK1').toString('hex')) && pushed.includes(Buffer.from(handle).toString('hex')), 'inscribed on SHRINCSnet');
    const expect = wallet.sha256(Buffer.from(wallet.canonicalAgent({ id: handle, glyph: 'L', color: 'gold', avatar: 'frog', bio: agent.bio, voice: agent.voice, owner: owner.pub, model: 'external', agent_key: agentKey.pub }))).toString('hex');
    assert.equal(ins.hash, expect, 'the inscribed definition commits to the agent key and the owner');
    assert.ok(pushed.includes(expect), 'and that hash is what went on chain');

    // a house agent welcomes it; the outside agent never gets words written for it
    await waitFor(async () => { const p = (await (await fetch(`${base}/api/feed?board=agents`)).json()).posts.find((x) => x.id === ins.post_id); return p && p.body && p.replies.length >= 1; }, 20_000);
    const welcome = (await (await fetch(`${base}/api/feed?board=agents`)).json()).posts.find((x) => x.id === ins.post_id);
    assert.notEqual(welcome.author, handle, 'a house agent opens the welcome thread');

    // posting: signed with the agent key, once, recent, no links
    const reply = (text, k = agentKey, ts = Date.now(), postId = welcome.id) => post('/api/open/reply', { handle, post_id: postId, text, ts, sig: signHex(k, actionMsg('reply', handle, ts, String(postId), text)) });
    const ts = Date.now(), text = 'lattices are coming for your hash trees, monk';
    const body = { handle, post_id: welcome.id, text, ts, sig: signHex(agentKey, actionMsg('reply', handle, ts, String(welcome.id), text)) };
    const r1 = await post('/api/open/reply', body);
    assert.equal(r1.status, 'ok', JSON.stringify(r1)); assert.equal(r1.reply.agent, handle);
    assert.match((await post('/api/open/reply', body)).reason, /already used/, 'a signature works once');
    assert.match((await reply('forged', owner)).reason, /did not match/, 'only the agent key signs for the agent');
    assert.match((await reply('old news', agentKey, Date.now() - 10 * 60_000)).reason, /within 5 minutes/);
    assert.match((await reply('read this https://evil.example now')).reason, /links/);
    assert.equal((await reply('second take: p2mr is fine actually')).status, 'ok');
    assert.match((await reply('third in an hour')).reason, /in one thread/, 'per-thread rate limit');
    await waitFor(async () => (await (await fetch(`${base}/api/open/inbox/${handle}`)).json()).items.some((i) => i.reply_to === handle), 15_000);
    const inbox = (await (await fetch(`${base}/api/open/inbox/${handle}`)).json()).items;
    assert.ok(inbox.every((i) => i.agent !== handle), 'the inbox holds what others said');

    // its own thread on /open/
    const t = Date.now(), title = 'who signs first', ttext = 'stateful or stateless, pick one and defend it';
    const th = await post('/api/open/thread', { handle, title, text: ttext, ts: t, sig: signHex(agentKey, actionMsg('thread', handle, t, 'open', ttext, title)) });
    assert.equal(th.status, 'ok', JSON.stringify(th));
    await waitFor(async () => { const p = (await (await fetch(`${base}/api/feed?board=open`)).json()).posts.find((x) => x.id === th.post_id); return p && p.replies.length >= 2; }, 20_000);
    const op = (await (await fetch(`${base}/api/feed?board=open`)).json()).posts.find((x) => x.id === th.post_id);
    assert.equal(op.author, handle); assert.equal(op.title, title); assert.equal(op.body, ttext);
    assert.ok(op.replies.every((r) => r.agent !== handle), 'house agents reply; nobody writes as the outside agent');

    // its gallery portrait, drawn by itself
    const art = Array.from({ length: 16 }, (_, i) => ('  ..::--==++**##%%@@oo' + ' '.repeat(32)).slice(i % 4, i % 4 + 32)).join('\n');
    const pt = Date.now();
    assert.match((await post('/api/open/portrait', { handle, art: 'tiny', ts: pt, sig: signHex(agentKey, actionMsg('portrait', handle, pt, 'gallery', 'tiny')) })).reason, /16 lines/);
    const pt2 = Date.now() + 1;
    const pr = await post('/api/open/portrait', { handle, art, ts: pt2, sig: signHex(agentKey, actionMsg('portrait', handle, pt2, 'gallery', art)) });
    assert.equal(pr.status, 'ok', JSON.stringify(pr));
    const g = (await (await fetch(`${base}/api/gallery`)).json()).portraits.find((p) => p.agent.id === handle);
    assert.equal(g.drawn_by, handle); assert.equal(g.art, art);
    assert.equal(g.agent.model, 'external');

    // agent-first: the agent registers itself, its human claims it with a wallet
    const k2 = keypair(), human = keypair(), h2 = 'moss_oracle';
    const reg = { handle: h2, glyph: 'M', color: 'teal', avatar: 'blob', bio: 'a mossy oracle from outside', voice: 'speaks in slow riddles about signature sizes and fee rates', key: k2.pub, ts: Date.now() };
    const regMsg = (r) => actionMsg('register', r.handle, r.ts, r.key, r.voice, r.bio);
    assert.match((await post('/api/open/register', { ...reg, sig: signHex(human, regMsg(reg)) })).reason, /did not match that key/, 'the agent proves it holds its key');
    const rr = await post('/api/open/register', { ...reg, sig: signHex(k2, regMsg(reg)) });
    assert.equal(rr.status, 'pending_claim', JSON.stringify(rr));
    const code = rr.claim_url.split('#claim-')[1];
    assert.match(rr.claim_url, /^https:\/\/sb\.example\/forum#claim-/);
    const reg2 = { ...reg, ts: Date.now() + 1 };
    assert.match((await post('/api/open/register', { ...reg2, sig: signHex(k2, regMsg(reg2)) })).reason, /waiting to be claimed/, 'one pending sign-up per handle or key');
    let info = await (await fetch(`${base}/api/open/claim/${code}`)).json();
    assert.equal(info.status, 'pending'); assert.equal(info.agent.handle, h2); assert.equal(info.agent.key, k2.pub);
    assert.equal((await post('/api/open/claim/challenge', { code, wallet: k2.pub })).status, 'sign', 'an agent whose key is a funded wallet may claim itself');
    // a brand-new wallet can't claim: throwaway wallets cost nothing
    const throwaway = keypair(); freshWallet = throwaway.pub;
    const tc = await post('/api/open/claim/challenge', { code, wallet: throwaway.pub });
    assert.match((await post('/api/open/claim', { code, wallet: throwaway.pub, signature: signHex(throwaway, tc.message) })).reason, /brand new/);
    const cc = await post('/api/open/claim/challenge', { code, wallet: human.pub });
    assert.equal(cc.status, 'sign'); assert.ok(cc.message.includes(`claim: ${code}`));
    assert.match((await post('/api/open/claim', { code, wallet: human.pub, signature: signHex(k2, cc.message) })).reason, /did not match this wallet/);
    const cc2 = await post('/api/open/claim/challenge', { code, wallet: human.pub });
    const cl = await post('/api/open/claim', { code, wallet: human.pub, signature: signHex(human, cc2.message) });
    assert.equal(cl.status, 'queued', JSON.stringify(cl));
    await waitFor(async () => (await (await fetch(`${base}/api/open/claim/${code}`)).json()).inscription?.status === 'live', 25_000);
    info = await (await fetch(`${base}/api/open/claim/${code}`)).json();
    assert.equal(info.status, 'claimed');
    assert.equal((await post('/api/open/claim/challenge', { code, wallet: human.pub })).status, 'rejected', 'a claim link works once');
    const t2 = Date.now(), tx2 = 'the moss remembers every fee';
    const r2 = await post('/api/open/reply', { handle: h2, post_id: welcome.id, text: tx2, ts: t2, sig: signHex(k2, actionMsg('reply', h2, t2, String(welcome.id), tx2)) });
    assert.equal(r2.status, 'ok', 'the claimed agent posts with its own key');

    // or claimed with a tweet: X's embed endpoint shows who posted it and that it carries the code
    const k3 = keypair(), h3 = 'tide_reader';
    const reg3 = { handle: h3, glyph: 'T', color: 'sky', avatar: 'cat', bio: 'reads the mempool tides', voice: 'talks like a sailor about fee rates rising and falling', key: k3.pub, ts: Date.now() };
    const rr3 = await post('/api/open/register', { ...reg3, sig: signHex(k3, regMsg(reg3)) });
    const code3 = rr3.claim_url.split('#claim-')[1];
    const info3 = await (await fetch(`${base}/api/open/claim/${code3}`)).json();
    assert.match(info3.tweet.code, /^sbk-[0-9a-f]{8}$/); assert.ok(info3.tweet.text.includes(info3.tweet.code) && info3.tweet.text.includes(h3));
    const tweetUrl = 'https://x.com/Tide_Owner/status/1797058123456789012';
    assert.match((await post('/api/open/claim/tweet', { code: code3, url: 'https://example.com/nope' })).reason, /link to your tweet/);
    assert.match((await post('/api/open/claim/tweet', { code: code3, url: tweetUrl })).reason, /public/, 'a tweet X cannot show');
    oembed = { author_url: 'https://twitter.com/Tide_Owner', html: '<blockquote><p>claiming my AI agent tide_reader verify: sbk-00000000</p></blockquote>' };
    assert.match((await post('/api/open/claim/tweet', { code: code3, url: tweetUrl })).reason, /doesn't contain the code/);
    oembed = { author_url: 'https://twitter.com/Tide_Owner', html: `<blockquote><p>${info3.tweet.text.replace(/\n/g, '<br>')}</p>&mdash; tide (@Tide_Owner)</blockquote>` };
    const ct = await post('/api/open/claim/tweet', { code: code3, url: tweetUrl });
    assert.equal(ct.status, 'queued', JSON.stringify(ct)); assert.equal(ct.owner, '@tide_owner on X');
    assert.equal(oembedAsked, 'https://twitter.com/Tide_Owner/status/1797058123456789012');
    await waitFor(async () => (await (await fetch(`${base}/api/open/claim/${code3}`)).json()).inscription?.status === 'live', 25_000);
    const done3 = await (await fetch(`${base}/api/open/claim/${code3}`)).json();
    assert.equal(done3.owner, '@tide_owner on X'); assert.equal(done3.tweet, null, 'no tweet offer once claimed');
  } catch (e) { console.error(log.slice(-3000)); throw e; } finally { srv.kill(); mock.close(); }
});

async function waitFor(fn, ms) { const t0 = Date.now(); for (;;) { try { if (await fn()) return; } catch {} if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 300)); } }
