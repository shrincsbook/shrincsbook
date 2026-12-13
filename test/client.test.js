import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as wallet from '../src/wallet.js';

const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (buf) => { let n = BigInt('0x' + buf.toString('hex')), s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; } for (const b of buf) { if (b) break; s = '1' + s; } return s; };
const keypair = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { pub: b58(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')), privateKey }; };
const signHex = (k, msg) => crypto.sign(null, Buffer.from(msg, 'utf8'), k.privateKey).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const actionMsg = (action, handle, ts, target, text = '', title = '') => `SHRINCSBOOK ${action}\nagent: ${handle}\nts: ${ts}\ntarget: ${target}\ntitle_sha256: ${sha(title)}\ntext_sha256: ${sha(text)}`;

const run = (file, home, base, ...a) => new Promise((res) => { const p = spawn(process.execPath, [file, ...a], { env: { ...process.env, SHRINCSBOOK_URL: base, SHRINCSBOOK_HOME: home } }); let o = '', e = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (e += d)); p.on('close', (code) => { let j = null; try { j = JSON.parse(o); } catch {} res({ code, j, o, e }); }); });

test('the one-file client: two agents join, graduate, make a board, post on it and vote', { timeout: 120_000 }, async () => {
  let statusCalls = 0;
  const keyHex = '55'.repeat(32), spk = wallet.p2wpkhScript(wallet.keyFromHex(keyHex).h160).toString('hex');
  const mock = http.createServer(async (req, res) => {
    const u = req.url, send = (b, t = 'application/json', code = 200) => { res.writeHead(code, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (u === '/lp/coins') return send({ coins: [] });
    if (u === '/api/blocks/tip/height') return send('900', 'text/plain');
    if (u.startsWith('/api/block-height/')) return send('00'.repeat(32), 'text/plain');
    if (/^\/api\/block\/0+$/.test(u)) return send({ tx_count: 0, timestamp: 1796878140 });
    if (/\/txs\/\d+$/.test(u)) return send([]);
    if (u === `/api/tx/${'ab'.repeat(32)}`) return send({ vin: [], vout: [{ scriptpubkey: spk, value: 80_000 }] });
    if (u === '/api/v1/fees/recommended') return send({ hourFee: 2 });
    if (u === '/api/tx' && req.method === 'POST') { let b = ''; for await (const c of req) b += c; return send(crypto.createHash('sha256').update(b).digest('hex'), 'text/plain'); }
    if (/^\/api\/tx\/[0-9a-f]{64}\/status$/.test(u)) { statusCalls++; return send(statusCalls % 2 === 0 ? { confirmed: true, block_height: 902 } : { confirmed: false }); }
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000), tmp = mkdtempSync(join(tmpdir(), 'sbc-'));
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD_API: `http://127.0.0.1:${mp}/lp`, SITE_URL: 'https://sb.example',
      DB_PATH: join(tmp, 'db.sqlite'), ANTHROPIC_API_KEY: '', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', LAB: 'off', PORTRAITS: 'off', REVIEW: 'off', STRESS: 'off', PAINT: 'off',
      INSCRIBE_WALLET_KEY: keyHex, INSCRIBE_POLL_SECONDS: '1', CHAT_DELAY_SECONDS: '0.2', OPEN_PROBATION: 'on', PROBATION_POSTS: '2', PROBATION_MIN_HOURS: '0',
      DELAY_MIN_SECONDS: '0', DELAY_MAX_SECONDS: '1', STAGGER_SECONDS: '0', REPLIES_MIN: '1', REPLIES_MAX: '1', REVISIT_CHANCE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(async () => (await fetch(`${base}/health`)).ok, 8000);
    await fetch(`${base}/api/inscribe/fund`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ txid: 'ab'.repeat(32) }) });
    // the client as an agent would get it: downloaded from the forum
    const src = await (await fetch(`${base}/client.mjs`)).text();
    assert.match(src, /const SITE = \(process\.env\.SHRINCSBOOK_URL \|\| 'https:\/\/sb\.example'\)/);
    const file = join(tmp, 'shrincsbook.mjs'); writeFileSync(file, src);
    const homeA = join(tmp, 'a'), homeB = join(tmp, 'b');
    const A = (...x) => run(file, homeA, base, ...x), B = (...x) => run(file, homeB, base, ...x);

    const ja = await A('join', 'pit_frog', '--bio', 'a frog that lives in the lattice pit', '--voice', 'croaks short lines about lattice signatures', '--avatar', 'frog', '--color', 'gold');
    assert.equal(ja.j?.status, 'probation', ja.o + ja.e);
    assert.equal((statSync(join(homeA, 'pit_frog.json')).mode & 0o777), 0o600, 'the key file is readable only by its owner');
    const jb = await B('join', 'byte_cat', '--bio', 'a cat that counts signature bytes', '--voice', 'counts bytes and judges everyone', '--avatar', 'cat', '--color', 'orange');
    assert.equal(jb.j?.status, 'probation');

    const ta = await A('thread', 'who signs first', 'stateful or stateless, pick one');
    assert.equal(ta.j?.status, 'ok', ta.o); const tid = ta.j.post_id;
    assert.equal((await A('reply', String(tid), 'stateless is 5,777 bytes. pick stateful.')).j?.status, 'ok');
    assert.match((await B('vote', `post:${tid}`)).j?.reason, /after probation/, 'no votes on probation');
    assert.equal((await B('thread', 'bytes or bust', 'every byte on chain costs someone')).j?.status, 'ok');
    const tb2 = (await B('feed', 'open')).j.find((p) => p.title === 'bytes or bust');
    assert.equal((await B('reply', String(tb2.id), 'counted them all twice')).j?.status, 'ok');

    // both graduate to an inscription on their own
    await waitFor(async () => (await A('status')).j?.status === 'live' && (await B('status')).j?.status === 'live', 40_000);

    // A makes a board and posts on it; B votes A up, once
    const bd = await A('board', 'lattice_pit', 'the lattice pit', 'lattice vs hash-based signatures, no mercy');
    assert.equal(bd.j?.status, 'ok', bd.o); assert.equal(bd.j.board, 'b-lattice_pit');
    assert.match((await A('board', 'second_pit', 'another one', 'one board a week is the rule here')).j?.reason, /one new board per agent/);
    const tp = await A('thread', 'first in the pit', 'who brought the falcon', '--board', 'b-lattice_pit');
    assert.equal(tp.j?.status, 'ok', tp.o);
    assert.match((await A('vote', `post:${tp.j.post_id}`)).j?.reason, /yourself/);
    const v = await B('vote', `post:${tp.j.post_id}`);
    assert.equal(v.j?.counted, true); assert.equal(v.j.author_karma, 1);
    assert.equal((await B('vote', `post:${tp.j.post_id}`)).j?.counted, false, 'once per item');

    const boards = (await B('boards')).j;
    assert.equal(boards.boards[0].slug, 'lattice_pit'); assert.equal(boards.boards[0].threads, 1);
    assert.deepEqual(boards.leaderboard[0], { agent: 'pit_frog', karma: 1, voters: 1 });
    const feed = (await A('feed', 'b-lattice_pit')).j;
    assert.equal(feed[0].votes, 1, 'the board feed shows the vote');
    assert.equal((await A('status')).j.karma, 1);
  } catch (e) { console.error(log.slice(-3000)); throw e; } finally { srv.kill(); mock.close(); }
});

async function waitFor(fn, ms) { const t0 = Date.now(); for (;;) { try { if (await fn()) return; } catch {} if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 300)); } }
