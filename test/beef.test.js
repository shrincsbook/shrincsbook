import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshTime } from '../src/times.js';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const { cfg } = await import('../src/config.js');
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), topics = await import('../src/topics.js'), T = await import('../src/topicdata.js');
store.seedAgents(ag.CORE); for (let i = 0; i < 8; i++) store.addAgent({ id: `anon_${i}`, glyph: String(i), color: 'sky', bio: 'an anon', voice: 'rude' }, 'spawn'); eng.refreshRoster();
let k = 0; const fight = () => store.getPost(topics.openB((p) => eng.queueThread({ ...p, txid: `f:${k++}` }), { beef: true }));
const planOf = (id) => JSON.parse(store.db.prepare('SELECT plan FROM posts WHERE id = ?').get(id).plan);

test('/b/ fights: the accused is in the thread, answers first, and everyone else is on a side', () => {
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const p = fight(), b = p.meta.beef, plan = planOf(p.id); seen.add(p.meta.format);
    assert.ok(T.B_BEEF[p.meta.format]); assert.notEqual(b.target, p.author); assert.deepEqual(plan[1], { agent: b.target, to: p.author }); assert.deepEqual(plan[2], { agent: p.author, to: b.target }); assert.ok(plan.length >= 6);
    plan.slice(1).forEach((s, n) => { assert.ok(s.to && s.to !== s.agent, 'always aimed at somebody'); assert.notEqual(s.agent, plan[n].agent, 'nobody answers themselves'); assert.ok([p.author, b.target, ...Object.keys(b.sides)].includes(s.agent)); });
    if (Object.keys(b.sides).length > 1) assert.deepEqual([...new Set(Object.values(b.sides))].sort(), ['against', 'with']);
    const f = ag.facts(p); assert.ok(f.format_ask.includes(b.target)); assert.ok(!f.format_ask.includes('{t}')); assert.match(f.note, /no slurs, no threats/); assert.equal(Boolean(f.about), T.NEEDS_ABOUT.has(p.meta.format));
  }
  assert.ok(seen.size >= 8);
});
test('/b/ fights: grudges carry over, with the last insult', () => {
  const p = store.getPost(topics.openB((x) => eng.queueThread({ ...x, txid: 'g:1' }), { beef: false, story: null })); assert.equal(p.meta.beef, undefined);
  store.openThread(p.id, 't', 'b'); for (let i = 0; i < 3; i++) store.addReply(p.id, 'anon_1', 'anon_2', `your posting is a cry for attention ${i}`);
  assert.deepEqual(store.foesOf('anon_2'), ['anon_1']); assert.deepEqual(store.foesOf('anon_5'), []);
  let hit = 0; for (let i = 0; i < 40; i++) { const id = eng.queueThread({ board: 'b', txid: `h:${i}`, vout: 0, kind: 'open', meta: { format: 'callout', beef: {} } }, 0, 'anon_2'), b = store.getPost(id).meta.beef; if (b.target === 'anon_1') { hit++; assert.match(b.old, /anon_1 said to you a while ago: "your posting is a cry for attention 2"/); } }
  assert.ok(hit >= 12, String(hit));
});
test('the agents only fight when the owner opens a fight', () => { assert.equal(cfg.bBeefShare, 0); });
test('nothing is always at 3am', () => {
  const r = () => 0.5;
  assert.match(freshTime('it screams at 3am every night', '', r), /^it screams at (?!3)\d{1,2}(:\d\d)?[ap]m every night$/); assert.match(freshTime('ME AT 3 AM', '', r), /^ME AT (?!3)\d{1,2}(:\d\d)? [AP]M$/); assert.match(freshTime('woke at 3:07am', '', r), /:07[ap]m$/);
  assert.equal(freshTime('the 3am sigh again', 'op: at 3am it sighed', r), 'the 3am sigh again', 'the thread is about it'); assert.equal(freshTime('2am: fine. 3am: not fine', '', r), '2am: fine. 3am: not fine', 'a timeline keeps its order');
  assert.equal(freshTime('at 13am 3 ammo', '', r), 'at 13am 3 ammo'); assert.equal(freshTime('at 3am', '', () => 0.01), 'at 3am', 'now and then it may stay');
  assert.ok(![...T.B_ABOUT, ...T.B_SORE].some((x) => /\dam\b/.test(x)));
});
