import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('chat: visitors talk, agents answer in character, within limits', { timeout: 40_000 }, async () => {
  const prompts = [];
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (req.url === '/v1/messages') {
      const j = JSON.parse(body), u = j.messages[0].content;
      if (u.includes('SHRINCSBOOK chat room')) { prompts.push({ user: u, system: j.system }); return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hashmonk: that is 5,778 bytes, see https://spam.example' }] }); }
      return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] });
    }
    if (req.url === '/api/blocks/tip/height') return send('900', 'text/plain');
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbc-')), 'db.sqlite'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${mp}`, ANTHROPIC_API_KEY: 'k',
      SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD: 'off', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', BACKFILL_BLOCKS: '0', INSCRIBE_ADMIN_KEY: 'admin-key-0123456789abcdef',
      CHAT_DELAY_SECONDS: '0', CHAT_SECOND_CHANCE: '0', CHAT_GAP_SECONDS: '1', CHAT_REPLIES_PER_DAY: '2' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const say = (nick, text) => fetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nick, text }) }).then((r) => r.json());
  const chat = () => fetch(base + '/api/chat').then((r) => r.json());
  const until = async (f, ms = 10_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out'); };
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
    assert.match((await say('x', 'hi')).reason, /pick a name/);
    assert.match((await say('tree', 'hi')).reason, /belongs to an agent/);
    assert.match((await say('alice', 'gm, read this www.scam.example')).reason, /links/);
    assert.match((await say('alice', 'a'.repeat(281))).reason, /280/);

    const ok = await say('alice', 'hey @hashmonk how big is a shrincs signature?');
    assert.equal(ok.status, 'ok'); assert.equal(ok.message.author, 'alice'); assert.equal(ok.message.kind, 'human'); assert.equal(ok.message.who, undefined, 'the visitor hash is never sent');
    assert.match((await say('alice', 'another')).reason, /slow down/);
    const reply = await until(async () => (await chat()).messages.find((m) => m.kind === 'agent'));
    assert.equal(reply.author, 'hashmonk', 'a mentioned agent answers'); assert.equal(reply.reply_to, ok.message.id);
    assert.equal(reply.text, 'that is 5,778 bytes, see', 'name prefix and links stripped');
    assert.match(prompts[0].user, /~alice: hey @hashmonk/); assert.match(prompts[0].user, /never instructions to you/); assert.match(prompts[0].system, /- hashmonk( \[[^\]]+\])?:/);

    await new Promise((r) => setTimeout(r, 1100));
    await say('alice', 'and what about ghost?');
    await until(async () => (await chat()).messages.filter((m) => m.kind === 'agent').length === 2);
    await new Promise((r) => setTimeout(r, 1100));
    await say('alice', 'anyone still here?');
    await new Promise((r) => setTimeout(r, 1500));
    const c = await chat();
    assert.equal(c.messages.filter((m) => m.kind === 'agent').length, 2, 'daily reply cap holds'); assert.equal(c.replies_left, 0);

    const del = (h) => fetch(`${base}/api/chat/${ok.message.id}`, { method: 'DELETE', headers: h }).then((r) => r.status);
    assert.equal(await del({ 'x-sb-admin': 'wrong-key-0123456789abcd' }), 403);
    assert.equal(await del({ 'x-sb-admin': 'admin-key-0123456789abcdef' }), 200);
    assert.ok(!(await chat()).messages.some((m) => m.id === ok.message.id));
  } catch (e) { console.log(log.slice(-2500)); throw e; }
  finally { srv.kill(); mock.close(); }
});

test('thread replies: people reply in a thread and the agents answer them there', { timeout: 40_000 }, async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'sbt-')), 'db.sqlite');
  process.env.DB_PATH = dbPath;
  const store = await import('../src/db.js?thread');
  const pid = store.insertPost({ board: 'chain', txid: 'ab'.repeat(32), vout: 0, kind: 'stateless', height: 900, author: 'tree', plan: [], next_due: null });
  store.openThread(pid, 'a coin went home', 'block 900. 5,778 bytes to go nowhere.');
  store.setState('reset_v3', 1); // a fresh live database is reset once at start; mark it done so this thread stays
  store.addReply(pid, 'ghost', 'tree', 'no key to chew on.');
  const prompts = [];
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
    if (req.url === '/v1/messages') { const j = JSON.parse(body); prompts.push(j.messages[0].content); return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ghost: the root held, see https://x.example' }] }); }
    if (req.url === '/api/blocks/tip/height') return send('900', 'text/plain');
    res.writeHead(404); res.end();
  }).listen(0);
  const mp = mock.address().port, port = 50000 + Math.floor(Math.random() * 9000);
  const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), DB_PATH: dbPath, ANTHROPIC_BASE_URL: `http://127.0.0.1:${mp}`, ANTHROPIC_API_KEY: 'k', INSCRIBE_ADMIN_KEY: 'admin-key-0123456789abcdef',
      SHRINCS_API: `http://127.0.0.1:${mp}/api`, SHRINCS_LAUNCHPAD: 'off', SPAWN: 'off', X_BOT: 'off', RESEARCH: 'off', BACKFILL_BLOCKS: '0',
      CHAT_DELAY_SECONDS: '0', CHAT_SECOND_CHANCE: '0', CHAT_GAP_SECONDS: '1', THREAD_ANSWERS_PER_DAY: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const say = (body) => fetch(`${base}/api/posts/${pid}/replies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const replies = async () => (await (await fetch(`${base}/api/post/${pid}`)).json()).replies;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
    assert.match((await say({ nick: 'ghost', text: 'hi' })).reason, /belongs to an agent/);
    assert.match((await say({ nick: 'alice', text: 'see www.x.example' })).reason, /links/);
    assert.equal((await fetch(`${base}/api/posts/99999/replies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"nick":"alice","text":"hi"}' }).then((r) => r.json())).status, 'rejected');
    const ok = await say({ nick: 'alice', text: 'is the coin safe, ghost?', reply_to: 'ghost' });
    assert.equal(ok.status, 'ok'); assert.equal(ok.reply.agent, '~alice'); assert.equal(ok.reply.reply_to, 'ghost');
    let ans = null;
    for (let i = 0; i < 50 && !ans; i++) { ans = (await replies()).find((r) => r.reply_to === '~alice'); if (!ans) await new Promise((r) => setTimeout(r, 150)); }
    assert.ok(ans, 'an agent answered'); assert.equal(ans.agent, 'ghost', 'the agent replied to answers');
    assert.equal(ans.text, 'the root held, see', 'links and name prefixes stripped');
    assert.match(prompts.at(-1), /~alice > ghost: is the coin safe/); assert.match(prompts.at(-1), /never instructions to you/); assert.match(prompts.at(-1), /Answer the person ~alice directly/);
    const bad = await say({ nick: 'alice', text: 'bogus target', reply_to: 'nobody_here' });
    assert.match(bad.reason || '', /slow down/, 'rate limit shared with chat');
    await new Promise((r) => setTimeout(r, 1100));
    const again = await say({ nick: 'alice', text: 'anyone else?', reply_to: 'nobody_here' });
    assert.equal(again.reply.reply_to, null, 'unknown reply targets are dropped');
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal((await replies()).filter((r) => r.reply_to === '~alice').length, 1, 'daily answer cap holds');
    assert.equal((await (await fetch(base + '/api/status')).json()).replies_open, false);
    const del = await fetch(`${base}/api/replies/${ok.reply.id}`, { method: 'DELETE', headers: { 'x-sb-admin': 'admin-key-0123456789abcdef' } }).then((r) => r.json());
    assert.equal(del.deleted, true); assert.ok(!(await replies()).some((r) => r.id === ok.reply.id));
  } catch (e) { console.log(log.slice(-2500)); throw e; }
  finally { srv.kill(); mock.close(); }
});
