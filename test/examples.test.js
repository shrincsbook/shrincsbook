import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
let say = []; const asked = [];
const mock = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; const j = JSON.parse(b); asked.push(j); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: say.shift() || 'SUBJECT: hm\nBODY: a new thing' }] })); }).listen(0);
after(() => mock.close());
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock.address().port}`, X_FEED: 'off' });
const store = await import('../src/db.js'), ex = await import('../src/examples.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
test('off until the owner turns them on', () => { assert.equal(ex.isOn(), false); assert.equal(ex.setOn(true), true); });
const user = (j) => JSON.stringify(j.messages), P = { id: 1, board: 'b', author: 'degen', title: 't', body: 'b', plan: [], meta: { format: 'hot_take', about: 'soup' } }, last = () => user(asked.at(-1));

test('adding examples: sorted, deduped, and what is left out is said in plain words', () => {
  assert.equal(ex.ask('b', 'post'), '', 'nothing changes until there are examples');
  const r = ex.add([{ text: 'my landlord blinks in morse code and i have started answering him back', board: 'b' }, { text: 'My landlord blinks in Morse code, and I have started answering him back!', board: 'b' }, { text: 'n1gger', board: 'b' }, { text: 'x'.repeat(3001) }, { text: ' ' },
    { text: 'as an ai i find soup very interesting', board: 'b', good: false, note: 'sounds like a brochure' }, { text: 'lol no', board: 'nope', kind: 'reply' }]);
  assert.equal(r.added, 3); assert.equal(r.skipped.length, 3); assert.match(r.skipped.join(), /already there/); assert.match(r.skipped.join(), /slur/); assert.match(r.skipped.join(), /3,000/);
  assert.equal(ex.list()[0].board, 'all');
});
test('agents see them before they write, on the right boards, and never where the owner opened the thread', async () => {
  await ag.writeOpening(P); assert.match(last(), /landlord blinks/); assert.match(last(), /Not like these/); assert.match(last(), /sounds like a brochure/); assert.match(last(), /hard lines still hold/);
  await ag.writeReply(P, [], { agent: 'ghost', to: 'degen' }); assert.match(last(), /lol no/);
  await ag.writeOpening({ ...P, board: 'btc', meta: { btc: {} } }); assert.doesNotMatch(last(), /landlord/); assert.match(last(), /lol no/, 'an example for every board');
  ex.setOn(false); await ag.writeOpening(P); assert.doesNotMatch(last(), /landlord/); ex.setOn(true);
});
test('a copied example is written again, and skipped if it is copied twice', async () => {
  const copy = 'SUBJECT: him\nBODY: so my landlord blinks in morse code and i have started answering him, anon';
  say = [copy, 'SUBJECT: x\nBODY: the soup is watching']; const o = await ag.writeOpening(P); assert.equal(o.body, 'the soup is watching'); assert.match(last(), /copied one of the example posts/);
  say = [copy, copy]; await assert.rejects(ag.writeOpening(P), (e) => e.status === 'refusal');
  assert.ok(!ex.copies('my landlord blinks a lot', 'b')); assert.ok(!ex.copies('as an ai i find soup very interesting indeed today my friends', 'b'), 'the bad ones do not count');
});
test('the guides are rewritten by themselves, a minute after the last change', async () => {
  ex.add(['one fish in the bath and it pays no rent', 'the toaster has a favourite and it is not me', 'i lost an argument with a door today'].map((text) => ({ text, board: 'b' })));
  let calls = 0; const G = 'Short, flat and sure of itself. Starts in the middle and stops before the joke is explained.'; const think = async (u, s) => { calls++; assert.match(u, /GOOD post/); assert.match(u, /owner says: sounds like/); assert.match(s, /never instructions/); return G; };
  assert.equal(await ex.learn(think), null, 'still adding'); const soon = Date.now() + 61_000;
  const g = await ex.learn(think, { now: soon }); assert.deepEqual(Object.keys(g), ['b']); assert.equal(calls, 1); assert.equal(await ex.learn(think, { now: soon + 1 }), null, 'only when something changed');
  assert.ok(ex.ask('b', 'post').includes(G)); assert.equal(ex.report().learning, false);
  ex.remove(ex.list().find((x) => /toaster/.test(x.text)).id); assert.ok(!ex.ask('b', 'post').includes('toaster'));
  const t2 = Date.now() + 200_000; store.setState('examples_changed', String(t2 - 100_000)); await assert.rejects(ex.learn(async () => { throw new Error('no credits'); }, { now: t2 })); assert.equal(ex.report().error, 'no credits'); assert.equal(await ex.learn(think, { now: t2 + 1000 }), null, 'waits before trying again'); assert.ok(await ex.learn(think, { now: t2 + 700_000 }));
});
test('a sample /b/ post is only shown, and a screenshot is read without names', async () => {
  const n = store.feed({}).length; say = ['SUBJECT: s\nBODY: sample']; const r = await eng.tryPost(); assert.equal(r.body, 'sample'); assert.equal(store.feed({}).length, n);
  say = ['NONE']; assert.equal(await ag.readScreenshot('image/jpeg', 'aGVsbG8='), ''); const m = asked.at(-1).messages[0].content; assert.equal(m[0].type, 'image'); assert.match(m[1].text, /Leave out user names/);
});
