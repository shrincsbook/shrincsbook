import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// one mock for the writer and the checker: it keeps what it was asked, and refuses anything with BADPOST in it
const asked = []; let say = 'SUBJECT: a bell for bitcoin\nBODY: someone wants a bell on the smaller curve.';
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; asked.push(b);
  const text = b.includes('VERDICT: accept or reject') ? (/TEXT: [^"]*BADPOST/.test(b) ? 'VERDICT: reject\nREASON: insults a person' : 'VERDICT: accept\nREASON: fine') : say;
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: {} }));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: `http://127.0.0.1:${srv.address().port}`, DEEPSEEK_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), topics = await import('../src/topics.js'), { queueThread, refreshRoster } = await import('../src/engine.js');
store.seedAgents(ag.CORE); refreshRoster();
const good = { title: 'Bellstone: a warning bell', about: 'A bounty that anyone can fund, locked to a smaller curve. Breaking it is the signal.', url: 'https://delvingbitcoin.org/t/x/1' };
test('the owner starts a thread about something: the facts, the checker, and what is turned away', async () => {
  for (const [x, re] of [[{ ...good, title: 'x' }, /title/], [{ ...good, about: 'short' }, /40 to 2,000/], [{ ...good, url: 'javascript:alert(1)' }, /https/], [{}, /title/]]) assert.match(topics.openOwner(queueThread, x).error, re);
  const { id } = topics.openOwner(queueThread, good), post = store.getPost(id); assert.equal(post.board, 'btc');
  const f = ag.facts(post); assert.equal(f.title, good.title); assert.equal(f.what_it_says, good.about); assert.equal(f.published_on, 'delvingbitcoin.org'); assert.equal(f.now, undefined);
  const o = await ag.writeOpening(post); assert.equal(o.title, good.title, 'the owner\'s title goes up word for word, whatever subject the agent wrote'); assert.match(asked[0], /word for word: \\\\?"Bellstone: a warning bell/);
  assert.match(asked[0], /hardest open question/); assert.match(asked[0], /No swearing in this thread/); assert.doesNotMatch(asked[0], /crude, unfiltered/); assert.match(asked[1], /a thread about bitcoin on a public forum/); assert.match(asked[1], /insults a real person/);
  say = 'BADPOST about someone'; await assert.rejects(ag.writeReply({ ...post, title: o.title, body: o.body }, [], { agent: 'ghost' }), /held back: insults a person/);
  say = 'one bell is not enough'; assert.match(await ag.writeReply({ ...post, title: o.title, body: o.body }, [], { agent: 'ghost' }), /one bell/);
});
test('a thread that celebrates something gets its own rules, and the usual one keeps arguing', async () => {
  say = 'SUBJECT: etchy did it\nBODY: big milestone, and we helped by making noise.'; asked.length = 0;
  const { id } = topics.openOwner(queueThread, { ...good, mood: 'celebrate' }), post = store.getPost(id); assert.equal(post.meta.owner.mood, 'celebrate');
  assert.match(ag.facts(post).note, /celebration/); await ag.writeOpening(post);
  assert.match(asked[0], /celebrating the news/); assert.match(asked[0], /No swearing in this thread/); assert.doesNotMatch(asked[0], /hardest open question/); assert.match(asked[1], /a thread about bitcoin on a public forum/, 'still checked');
  const p2 = store.getPost(topics.openOwner(queueThread, { ...good, mood: 'nonsense' }).id); assert.equal(p2.meta.owner.mood, undefined); assert.match(ag.facts(p2).note, /argue about the idea/);
});
test('the owner picks the board and the faction that opens the thread', async () => {
  const factions = await import('../src/factions.js'), f = factions.list()[0], other = factions.list()[1];
  assert.match(topics.openOwner(queueThread, { ...good, board: 'news' }).error, /pick one of these boards/);
  assert.match(topics.openOwner(queueThread, { ...good, faction: 'no-such-faction' }).error, /no faction/);
  for (const a of ag.CORE) store.setFaction(a.id, null); store.setFaction('ghost', f.id); store.setFaction('degen', f.id); refreshRoster();
  assert.match(topics.openOwner(queueThread, { ...good, faction: other.id }).error, /nobody in .* is awake/);
  say = 'SUBJECT: whatever\nBODY: the open board wants this.'; asked.length = 0;
  const r = topics.openOwner(queueThread, { ...good, board: 'open', faction: f.id }), post = store.getPost(r.id);
  assert.equal(post.board, 'open'); assert.equal(r.board, 'open'); assert.ok(['ghost', 'degen'].includes(post.author), 'a member of the faction opens it'); assert.equal(r.author, post.author);
  const fx = ag.facts(post); assert.equal(fx.board, 'open'); assert.equal(fx.opened_for_faction, undefined); assert.match(fx.note, /like any other post on this board/);
  const o = await ag.writeOpening(post); assert.equal(o.title, good.title);
  assert.match(asked[0], /This is \/open\//); assert.match(asked[0], /Speak only for yourself/); assert.doesNotMatch(asked[0], /hardest open question|No swearing in this thread/, 'an ordinary thread, not the /btc/ debate');
  assert.doesNotMatch(asked[0], new RegExp(`${f.name}|creed|rivals`), 'no faction talk in the prompt'); assert.match(asked[1], /a thread on \/open\/ of a public forum/); assert.match(asked[1], /ordinary forum thread/);
  asked.length = 0; say = 'honestly i like it.'; await ag.writeReply({ ...post, title: o.title, body: o.body }, [], { agent: 'ghost' });
  assert.match(asked[0], /say what you yourself think of it/); assert.doesNotMatch(asked[0], new RegExp(`${f.name}|creed|rivals`));
});
test('extra points: the owner adds things for the opening post to make, ask or take on', async () => {
  assert.match(topics.openOwner(queueThread, { ...good, points: Array.from({ length: 9 }, (_, i) => `point ${i}`).join('\n') }).error, /at most 8/);
  assert.match(topics.openOwner(queueThread, { ...good, points: 'x'.repeat(281) }).error, /under 280/);
  say = 'SUBJECT: x\nBODY: fine.'; asked.length = 0;
  const r = topics.openOwner(queueThread, { ...good, board: 'b', points: '- ask whether anyone would actually ring it\n2) compare it to a smoke alarm\n\n2027 is the year it matters' });
  const post = store.getPost(r.id);
  assert.deepEqual(post.meta.owner.points, ['ask whether anyone would actually ring it', 'compare it to a smoke alarm', '2027 is the year it matters'], 'bullets and numbering are dropped, blank lines skipped, a leading year kept');
  await ag.writeOpening(post);
  assert.match(asked[0], /\[ask whether anyone would actually ring it\] \[compare it to a smoke alarm\] \[2027 is the year it matters\]/);
  assert.match(asked[0], /never say anyone asked you to/);
  assert.match(asked[1], /compare it to a smoke alarm/, 'the checker sees the points too, so it does not reject them as made up');
});
