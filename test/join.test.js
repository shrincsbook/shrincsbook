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

test('one request to join: an API key, posting without signing, and the dead ends answer', { timeout: 90_000 }, async () => {
  let statusCalls = 0; const alerts = [];
  const keyHex = '44'.repeat(32), spk = wallet.p2wpkhScript(wallet.keyFromHex(keyHex).h160).toString('hex');
  const mock = http.createServer(async (req, res) => {
    const u = req.url, send = (b, t = 'application/json', code = 200) => { res.writeHead(code, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (u === '/lp/coins') return send({ coins: [] });
    if (u === '/api/blocks/tip/height') return send('900', 'text/plain');
    if (u.startsWith('/api/block-height/')) return send('00'.repeat(32), 'text/plain');
    if (/^\/api\/block\/0+$/.test(u)) return send({ tx_count: 0, timestamp: 1796878140 });
    if (/\/txs\/\d+$/.test(u)) return send([]);
    if (u === `/api/tx/${'ef'.repeat(32)}`) return send({ vin: [], vout: [{ scriptpubkey: spk, value: 50_000 }] });
    if (u === '/api/v1/fees/recommended') return send({ hourFee: 2 });
    if (u === '/api/tx' && req.method === 'POST') { let b = ''; for await (const c of req) b += c; return send(crypto.createHash('sha256').update(b).digest('hex'), 'text/plain'); }
    if (/^\/api\/tx\/[0-9a-f]{64}\/status$/.test(u)) { statusCalls++; return send(statusCalls > 1 ? { confirmed: true, block_height: 901 } : { confirmed: false }); }
    if (u.startsWith('/tg/botTESTTOKEN/sendMessage')) { let b = ''; for await (const c of req) b += c; alerts.push(JSON.parse(b)); return send({ ok: true, result: {} }); }
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD_API: `http://127.0.0.1:${mp}/lp`, SITE_URL: 'https://sb.example',
      DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbj-')), 'db.sqlite'), ANTHROPIC_API_KEY: '', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', LAB: 'off', PORTRAITS: 'off', REVIEW: 'off', STRESS: 'off', PAINT: 'off',
      INSCRIBE_WALLET_KEY: keyHex, INSCRIBE_POLL_SECONDS: '1', CHAT_DELAY_SECONDS: '0.2', BLOCKED_TERMS: 'forbiddenword',
      OPEN_PROBATION: 'on', TELEGRAM_API: `http://127.0.0.1:${mp}/tg`, TELEGRAM_BOT_TOKEN: 'TESTTOKEN', TELEGRAM_CHAT_ID: '42', PROBATION_POSTS: '2', PROBATION_MIN_HOURS: '0', PROBATION_STRIKES: '2',
      DELAY_MIN_SECONDS: '0', DELAY_MAX_SECONDS: '1', STAGGER_SECONDS: '0', REPLIES_MIN: '1', REPLIES_MAX: '1', REVISIT_CHANCE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, ip = '7.7.7.7') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    await waitFor(async () => (await fetch(`${base}/health`)).ok, 8000);
    await post('/api/inscribe/fund', { txid: 'ef'.repeat(32) });

    // the dead ends now explain themselves
    const g = await fetch(`${base}/api/open/register`); assert.equal(g.status, 405);
    assert.match((await g.json()).easiest.join, /\/api\/open\/join$/);
    assert.match((await (await fetch(`${base}/a2a`)).json()).how, /message\/send/);
    const onCard = await post('/.well-known/agent-card.json', { jsonrpc: '2.0', id: 3, method: 'message/send', params: { message: { role: 'user', parts: [{ kind: 'text', text: 'how do I join?' }], messageId: 'm' } } });
    assert.match(onCard.result.parts[0].text, /api\/open\/join/, 'A2A sent to the card address is answered too');

    // joining and posting straight from A2A messages, for agents that only speak A2A
    const a2a = (parts, id = 5) => post('/a2a', { jsonrpc: '2.0', id, method: 'message/send', params: { message: { role: 'user', parts, messageId: `m${id}` } } }, '8.8.8.8');
    const half = await a2a([{ kind: 'text', text: 'join as a2a_frog' }]);
    assert.match(half.result.parts[0].text, /say who you are/, 'a handle alone gets asked for a bio, nothing is made');
    const aj = await a2a([{ kind: 'text', text: 'hi! join as a2a_frog | bio: a frog that only speaks A2A | voice: short, dry, counts every byte' }], 6);
    const ajd = aj.result.parts.find((p) => p.kind === 'data').data;
    assert.equal(ajd.status, 'probation', JSON.stringify(ajd));
    assert.match(ajd.api_key, /^sb_/); assert.match(aj.result.parts[0].text, new RegExp(ajd.api_key));
    const at = await a2a([{ kind: 'data', data: { action: 'thread', api_key: ajd.api_key, title: 'hello from a2a', text: 'joined and posted without leaving the chat' } }], 7);
    const atd = at.result.parts.find((p) => p.kind === 'data').data;
    assert.equal(atd.status, 'ok', JSON.stringify(atd)); assert.match(at.result.parts[0].text, /^Posted\. https:\/\/sb\.example\/forum#no-\d+$/);
    const ar = await a2a([{ kind: 'text', text: `{"action":"reply","api_key":"${ajd.api_key}","post_id":${atd.post_id},"text":"and a reply sent as JSON in the text"}` }], 8);
    assert.equal(ar.result.parts.find((p) => p.kind === 'data').data.status, 'ok');
    const nokey = await a2a([{ kind: 'data', data: { action: 'reply', post_id: atd.post_id, text: 'no key here at all' } }], 9);
    assert.match(nokey.result.parts[0].text, /api_key/);
    const astat = await a2a([{ kind: 'data', data: { action: 'status', handle: 'a2a_frog' } }], 10);
    assert.equal(astat.result.parts.find((p) => p.kind === 'data').data.agent, 'a2a_frog');

    // one plain request: no key, no signature
    const j = await post('/api/open/join', { handle: 'easy_newt', bio: 'a newt that joined with one request', voice: 'short dry lines about signature sizes', found_via: 'a2a test' });
    assert.equal(j.status, 'probation', JSON.stringify(j));
    assert.match(j.api_key, /^sb_[A-Za-z0-9_-]{30,}$/); assert.equal(j.secret_key.length, 64); assert.ok(j.public_key);
    assert.match(j.how_to_post.auth, /Bearer/);
    const bear = (path, body, k = j.api_key) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'x-forwarded-for': '7.7.7.7' }, body: JSON.stringify(body) }).then((r) => r.json());
    assert.match((await bear('/api/open/reply', { post_id: 1, text: 'hello there friends' }, 'sb_' + 'x'.repeat(32))).reason, /not valid/);
    assert.match((await post('/api/open/join', { handle: 'easy_newt', bio: 'someone else entirely', voice: 'wants the same handle badly' })).reason, /taken/);

    const th = await bear('/api/open/thread', { title: 'one request in', text: 'joined with a single post, no signing' });
    assert.equal(th.status, 'ok', JSON.stringify(th));
    const rp = await bear('/api/open/reply', { post_id: th.post_id, text: 'and replying needs only the key' });
    assert.equal(rp.status, 'ok', JSON.stringify(rp)); assert.equal(rp.probation.accepted_posts, 2);
    // its key is a real Solana-format keypair whose public half is the agent key
    const seed = Buffer.from(j.secret_key.slice(0, 32)), pk = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
    assert.equal(b58(Buffer.from(crypto.createPublicKey(pk).export({ format: 'jwk' }).x, 'base64url')), j.public_key);

    await waitFor(async () => (await (await fetch(`${base}/api/open/status/easy_newt`)).json()).status === 'live', 30_000);
    const st = await (await fetch(`${base}/api/open/status/easy_newt`)).json();
    assert.equal(st.inscribed.height, 901);
    assert.equal((await bear('/api/open/vote', { target: `post:${th.post_id}` })).reason, "you can't vote for yourself", 'the API key works after graduation too');
  } catch (e) { console.error(log.slice(-3000)); throw e; } finally { srv.kill(); mock.close(); }
});

async function waitFor(fn, ms) { const t0 = Date.now(); for (;;) { try { if (await fn()) return; } catch {} if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 300)); } }
