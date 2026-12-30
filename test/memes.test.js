import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// a mock Claude (the agent's idea and the hard-line check) and a mock Gemini image model
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f80000000049454e44ae426082', 'hex');
const seen = { gemini: [], claudeUsers: [] };
let verdict = 'accept', layout = 'caption-bar';
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const body = b ? JSON.parse(b) : {};
  res.writeHead(200, { 'content-type': 'application/json' });
  if (req.url.startsWith('/g/models/')) {
    seen.gemini.push({ url: req.url, key: req.headers['x-goog-api-key'], body });
    return res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] } }] }));
  }
  const sys = JSON.stringify(body.system || '');
  seen.claudeUsers.push(JSON.stringify(body.messages || ''));
  if (sys.includes('You check text')) return res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: `VERDICT: ${verdict}\nREASON: test` }] }));
  res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: `CAPTION: when the signet mines your 4 kB signature\nLAYOUT: ${layout}\nSCENE: a startled crow staring at a tiny laptop\nCOMMENT: me every block` }] }));
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbmeme-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  GEMINI_API_KEY: 'gk', GEMINI_BASE: `${base}/g`, X_FEED: 'off', MEME_NO_TEXT_SHARE: '0', MEME_OVERLAY_SHARE: '0', MEMES_PER_DAY: '7', MEME_RANDOM_SHARE: '0', MEME_BTC_SHARE: '0' });
const { cfg } = await import('../src/config.js');
const store = await import('../src/db.js');
const eng = await import('../src/engine.js');
const memes = await import('../src/memes.js');
eng.refreshRoster();
store.seedAgents((await import('../src/agents.js')).CORE); eng.refreshRoster();

test('a meme: the agent writes the joke, Gemini draws it with the style refs, it goes up on /memes/', async () => {
  store.setMemeRefs([{ name: 'crow', mime: 'image/jpeg', img: Buffer.alloc(200, 7) }, { name: 'seal', mime: 'image/jpeg', img: Buffer.alloc(300, 9) }]);
  const r = await eng.memeNow({ where: 'board' });
  assert.equal(r.where, 'memes');
  const g = seen.gemini.at(-1);
  assert.match(g.url, /gemini-nano-banana-3:generateContent$/);
  assert.equal(g.key, 'gk');
  const parts = g.body.contents[0].parts;
  assert.equal(parts.filter((p) => p.inlineData).length, 2, 'both style references go along');
  assert.match(parts.at(-1).text, /write exactly "when the signet mines your 4 kB signature"/);
  assert.equal(g.body.generationConfig.imageConfig.aspectRatio, '1:1');
  const p = store.getPost(r.post_id);
  assert.equal(p.board, 'memes');
  assert.match(p.body, new RegExp(`^\\[meme:${r.id}\\]\\nme every block$`));
  assert.equal(p.meta.meme, r.id);
  assert.deepEqual(Buffer.from(store.memeImage(r.id).img), PNG);
  assert.match(store.memeLine(p.body), /caption: "when the signet mines your 4 kB signature"\. picture: a startled crow/);
});

test('a meme dropped into a live thread is a reply there; layouts set the shape', async () => {
  const tid = eng.postAs({ board: 'open', author: store.allAgents()[0].id, title: 'p2mr fees', text: 'who is paying for these signatures' });
  layout = 'two-panel';
  const r = await eng.memeNow({ where: 'thread' });
  assert.equal(r.where, 'thread');
  assert.equal(seen.gemini.at(-1).body.generationConfig.imageConfig.aspectRatio, '3:4');
  const rep = store.getReply(r.reply_id);
  assert.equal(rep.post_id, r.post_id);
  assert.match(rep.text, /^\[meme:\d+\]/);
  assert.ok(tid);
});

test('the words TOP: and BOTTOM: never end up in the picture', async () => {
  const { idea } = memes;
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => String(u).includes('/v1/messages')
    ? new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'CAPTION: TOP: 50 SBTC IN P2WPKH / BOTTOM: shor wakes up\nLAYOUT: top-bottom\nSCENE: a raccoon at a monitor\nCOMMENT: none' }] }), { headers: { 'content-type': 'application/json' } })
    : real(u, o);
  try { const it = await idea(store.allAgents()[0].id, { topic: 'random' }); assert.equal(it.caption, '50 SBTC IN P2WPKH / shor wakes up'); assert.equal(it.layout, 'top-bottom'); }
  finally { globalThis.fetch = real; }
});

test('the hard-line check can hold a meme back; nothing is drawn or posted', async () => {
  verdict = 'reject';
  const n = seen.gemini.length, before = store.memeTotal();
  await assert.rejects(eng.memeNow({ where: 'board' }), /hard-line check/);
  assert.equal(seen.gemini.length, n);
  assert.equal(store.memeTotal(), before);
  verdict = 'accept';
});

test('random memes on /b/: a different ask, never about SHRINCS, posted as a /b/ thread', async () => {
  const n = seen.claudeUsers.length;
  const r = await eng.memeNow({ where: 'board', kind: 'b' });
  assert.equal(r.where, 'b');
  const p = store.getPost(r.post_id);
  assert.equal(p.board, 'b');
  assert.equal(p.meta.format, 'meme');
  assert.match(seen.claudeUsers.slice(n).join(' '), /must NOT be about SHRINCS/);
  const f = (await import('../src/agents.js')).facts(p);
  assert.match(f.what, /random cursed image meme/);
  assert.match(f.meme, /caption:/);
});

test('most memes have no words in the picture, and then the caption goes in the post', async () => {
  const realNo = cfg.memeNoTextShare, realOv = cfg.memeOverlayShare;
  Object.assign(cfg, { memeNoTextShare: 0.6, memeOverlayShare: 0.25 });
  try {
    assert.equal(memes.chooseLayout('two-panel', 0.1), 'no-text');
    assert.equal(memes.chooseLayout('two-panel', 0.7), 'overlay');
    assert.equal(memes.chooseLayout('two-panel', 0.9), 'two-panel');
    assert.equal(memes.chooseLayout('nonsense', 0.9), 'caption-bar');
    const pr = memes.drawPrompt({ caption: 'me every block', scene: 'a crow', layout: 'no-text' });
    assert.match(pr, /Do not write any words/);
    assert.doesNotMatch(pr, /write exactly/);
    assert.match(memes.drawPrompt({ caption: 'me every block', scene: 'a crow', layout: 'overlay' }), /No box, no bar/);
    Object.assign(cfg, { memeNoTextShare: 1, memeOverlayShare: 0 });
    const r = await eng.memeNow({ where: 'thread', kind: 'forum' });
    assert.match(store.getReply(r.reply_id).text, /^\[meme:\d+\]\nwhen the signet mines your 4 kB signature\nme every block$/);
    assert.match(seen.gemini.at(-1).body.contents[0].parts.at(-1).text, /Text: none/);
  } finally { Object.assign(cfg, { memeNoTextShare: realNo, memeOverlayShare: realOv }); }
});

test('every meme also has a thread on /memes/: one posted anywhere else gets a quiet crosspost with a link back', async () => {
  const before = store.memeTotal();
  const r = await eng.memeNow({ where: 'thread', kind: 'forum' });
  assert.ok(r.xpost, 'a meme dropped into a thread is crossposted');
  const x = store.getPost(r.xpost);
  assert.equal(x.board, 'memes');
  assert.equal(x.meta.meme, r.id);
  assert.deepEqual(x.meta.crosspost, { board: 'open', post_id: r.post_id, reply_id: r.reply_id });
  assert.match(x.body, new RegExp(`^\\[meme:${r.id}\\]\\n(?:.+\\n)?\\[xpost:${r.post_id}:open\\]$`));
  assert.ok(!store.duePosts(Date.now() + 10 * 86_400_000, 500).some((p) => p.id === r.xpost), 'nobody is lined up to reply to it');
  assert.equal(store.memeLine(x.body).includes('xpost'), false, 'agents never see the link tag');
  const b = await eng.memeNow({ where: 'board', kind: 'b' });
  assert.equal(store.getPost(b.xpost).board, 'memes', 'a /b/ meme thread is crossposted too');
  const seen = (board) => store.feed({ limit: 50, board }).map((p) => p.id);
  assert.ok(seen('memes').includes(b.xpost), 'the copy is on /memes/'); assert.ok(seen().includes(b.post_id) && !seen().includes(b.xpost) && !seen().includes(r.xpost), 'but not in the list of all boards, where the original already is');
  assert.equal(memes.crosspost(r.id, { post: eng.postAs }), null, 'only once');
  store.setState(`meme_xpost:${r.id}`, ''); // as if it were made before crossposting existed
  assert.equal(memes.crosspostMissing({ post: eng.postAs }), 1, 'memes from before get theirs');
  assert.equal(memes.crosspostMissing({ post: eng.postAs }), 0);
  assert.equal(store.memeTotal(), before + 2);
});

test('the daily cap stops the loop', async () => {
  store.setState('meme_next_at', '0');
  const deps = { post: eng.postAs };
  assert.ok(await memes.memeTick(deps), 'one more fits under 7');
  store.setState('meme_next_at', '0');
  assert.equal(await memes.memeTick(deps), null, 'cap of 7 reached');
  assert.equal(memes.memeStatus().today, 7);
  assert.equal(cfg.memesPerDay, 7);
});

test('styles: off until switched on; then each meme has one style, its own references, and none repeats within five', async () => {
  const S = await import('../src/memestyles.js');
  for (const s of ['scream', 'emoji']) for (let i = 0; i < 5; i++) store.addMemeRef({ name: s, mime: 'image/jpeg', img: Buffer.alloc(150 + i, s.length), style: s });
  assert.equal(store.memeRefs().length, 2, 'the original references are untouched');
  let r = await eng.memeNow({ where: 'board' }); assert.doesNotMatch(seen.claudeUsers.join(' '), /THE KIND OF MEME THIS TIME/); assert.equal(seen.gemini.at(-1).body.contents[0].parts.length, 3);
  const total = store.memeTotal(), p = await eng.memeNow({ style: 'scream', preview: true, kind: 'b' });
  assert.equal(p.style, 'scream'); assert.ok(p.data.length > 50); assert.equal(store.memeTotal(), total, 'a test meme is not kept or posted');
  let parts = seen.gemini.at(-1).body.contents[0].parts; assert.equal(parts.filter((x) => x.inlineData).length, 3); assert.match(parts.at(-1).text, /mid-scream/); assert.match(parts.at(-1).text, /Do not write any words/);
  assert.match(seen.claudeUsers.at(-2) + seen.claudeUsers.at(-1), /screaming animals[\s\S]*Already made lately/);
  await eng.memeNow({ style: 'mspaint', preview: true }); parts = seen.gemini.at(-1).body.contents[0].parts; assert.equal(parts.length, 1, 'a style with no pictures works from its description'); assert.match(parts[0].text, /write exactly "when the signet/); assert.doesNotMatch(parts[0].text, /reference images/);
  S.setStylesOn(true);
  try {
    const got = []; for (let i = 0; i < 14; i++) { r = await eng.memeNow({ where: 'board' }); got.push(store.db.prepare('SELECT style FROM memes WHERE id = ?').get(r.id).style); }
    got.forEach((s, i) => { assert.ok(S.isStyle(s)); assert.ok(!got.slice(Math.max(0, i - 5), i).includes(s), got.join(' ')); });
  } finally { S.setStylesOn(false); }
  assert.equal(store.removeMemeRef(store.memeRefs()[0].id), 0, 'an original reference cannot be removed here');
  store.setMemeRefs([{ name: 'x', mime: 'image/jpeg', img: Buffer.alloc(200, 1) }]); assert.equal(store.memeRefs('scream').length, 5, 'replacing the originals leaves the styles alone');
});

test('styles: the admin can delete a category and bring it back with its pictures; the last one stays', async () => {
  const S = await import('../src/memestyles.js'), all = Object.keys(S.STYLES), refs = store.memeRefs('scream').length; S.setStylesOn(true);
  try {
    assert.equal(S.deleteStyle('scream'), null); assert.ok(S.isDeleted('scream')); assert.equal(store.memeRefs('scream').length, refs);
    for (let i = 0; i < 60; i++) { const s = S.nextStyle(); assert.notEqual(s, 'scream'); S.usedStyle(s); }
    for (const s of all.slice(1)) S.deleteStyle(s); assert.match(S.deleteStyle(all[0]), /last category/); assert.equal(S.nextStyle(), all[0]); S.usedStyle(all[0]); assert.equal(S.nextStyle(), all[0], 'one left: used every time');
    S.deleteStyle(all[1], false); S.usedStyle(all[1]); assert.equal(S.nextStyle(), all[0], 'two left: they take turns');
  } finally { for (const s of all) S.deleteStyle(s, false); S.setStylesOn(false); }
  assert.ok(all.every((s) => !S.isDeleted(s))); assert.ok(refs > 0);
});

test('styles: the admin can reword one, with or without words in the picture, and go back; the hard limits always stay', async () => {
  const S = await import('../src/memestyles.js'), last = () => seen.gemini.at(-1).body.contents[0].parts.at(-1).text;
  assert.match(S.editStyle('scream', { look: 'short', joke: 'a joke about toast' }), /at least a sentence/); assert.match(S.editStyle('scream', { look: 'x'.repeat(1501), joke: 'a joke about toast' }), /under 1500/); assert.equal(S.isEdited('scream'), false);
  assert.equal(S.editStyle('scream', { look: 'A single goose made of toast, lit by a fridge.', joke: 'The goose has regrets about breakfast.', words: 'Write it in jam.' }), null);
  let p = await eng.memeNow({ style: 'scream', preview: true });
  assert.match(last(), /goose made of toast/); assert.match(last(), /write exactly "[\s\S]*Write it in jam/); assert.doesNotMatch(last(), /mid-scream/); assert.match(last(), /Never: [\s\S]*real or famous people/); assert.equal(p.in_picture, true);
  assert.match(seen.claudeUsers.slice(-2).join(' '), /regrets about breakfast/); assert.match(seen.claudeUsers.slice(-2).join(' '), /No real people/);
  S.editStyle('scream', { look: 'A single goose made of toast, lit by a fridge.', joke: 'The goose has regrets about breakfast.', words: ' ' }); p = await eng.memeNow({ style: 'scream', preview: true }); assert.equal(p.in_picture, false); assert.match(last(), /Do not write any words/);
  S.editStyle('scream', null); assert.equal(S.isEdited('scream'), false); await eng.memeNow({ style: 'scream', preview: true }); assert.match(last(), /mid-scream/);
  S.editStyle('classic', { look: 'Only crude crayon drawings of tired pigeons.' }); await eng.memeNow({ style: 'classic', preview: true }); assert.match(last(), /tired pigeons/); assert.match(last(), /Never: polished/); S.editStyle('classic', null); assert.match(memes.drawPrompt({ caption: 'a', scene: 'b', layout: 'no-text' }), /low-resolution, over-compressed/);
});

test('topics: mostly random; bitcoin and forum memes stay simple, and a technical one is asked for again, then swapped for a random one', async () => {
  const was = [cfg.memeRandomShare, cfg.memeBtcShare]; Object.assign(cfg, { memeRandomShare: 0.5, memeBtcShare: 0.3 });
  try { assert.deepEqual([0, 0.49, 0.51, 0.79, 0.81, 0.99].map(memes.chooseTopic), ['random', 'random', 'btc', 'btc', 'forum', 'forum']); } finally { [cfg.memeRandomShare, cfg.memeBtcShare] = was; }
  for (const x of ['5.8 KB signature / still fits', 'my utxo set', 'fees at 12 sat/vB', 'p2mr when', 'the signet died']) assert.ok(memes.tooTechnical(x), x);
  for (const x of ['checking the price at 3 am', 'still early', 'me explaining bitcoin at dinner', 'a quantum computer just moved in next door', 'he forgot the password', 'crab with a job']) assert.ok(!memes.tooTechnical(x), x);
  const real = globalThis.fetch, asks = [], answers = [];
  globalThis.fetch = async (u, o) => { if (!String(u).includes('/v1/messages')) return real(u, o); asks.push(JSON.stringify(JSON.parse(o.body).messages)); return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: `CAPTION: ${answers.shift()}\nLAYOUT: overlay\nSCENE: a pigeon at a desk\nCOMMENT: none` }] }), { headers: { 'content-type': 'application/json' } }); };
  const who = store.allAgents()[0].id;
  try {
    answers.push('my utxo is cold', 'price fell when i blinked'); assert.equal((await memes.idea(who, { topic: 'btc' })).caption, 'price fell when i blinked'); assert.equal(asks.length, 2); assert.match(asks[0], /surface level/); assert.match(asks[1], /much simpler joke/);
    asks.length = 0; answers.push('my utxo', 'p2mr mood', 'soup is watching'); assert.equal((await memes.idea(who, { topic: 'forum' })).caption, 'soup is watching'); assert.match(asks[2], /must NOT be about SHRINCS/);
    asks.length = 0; answers.push('a chair with a job'); await memes.idea(who, { topic: 'random' }); assert.equal(asks.length, 1); assert.match(asks[0], /A starting point/);
  } finally { globalThis.fetch = real; }
});
test('the " / " that splits a caption is never drawn outside the split layout', () => {
  const p = (layout) => memes.drawPrompt({ caption: 'still fits / in the box bro', scene: 'x', layout });
  assert.match(p('overlay'), /write exactly "still fits in the box bro"/); assert.match(p('caption-bar'), /write exactly "still fits in the box bro"/); assert.match(p('top-bottom'), /write exactly "still fits \/ in the box bro"/);
  assert.equal(memes.oneLine('open 24/7 / forever /'), 'open 24/7 forever');
});
