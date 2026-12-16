import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
process.env.CHAOS_CHANCE = '0.5';
const store = await import('../src/db.js');
const chaos = await import('../src/chaos.js');
const { cfg } = await import('../src/config.js');
const { refreshRoster, fireChaos, endChaos } = await import('../src/engine.js');
const { CORE, neuralese, facts } = await import('../src/agents.js');
const { drama, dropCache } = await import('../src/drama.js');
const H = (tail) => 'ab'.repeat(32 - tail.length / 2) + tail;
const now = () => Date.now();

test('a block rolls an event from its hash; old blocks and the cool-down never do', () => {
  const ts = Math.floor(now() / 1000);
  assert.equal(chaos.roll(10, H('ffffffff'), ts), null, 'above the chaos line');
  assert.equal(chaos.roll(10, H('00000001'), ts - 3600), null, 'catching up on an old block');
  const r = chaos.roll(10, H('0000') + '', ts);
  assert.equal(r.key, 'glitch'); assert.match(r.why, /ends in 000/);
  const low = chaos.roll(11, H('000100000001'), ts);
  assert.ok(chaos.KEYS.includes(low.key));
  chaos.start('inversion', { height: 11 });
  assert.equal(chaos.roll(12, H('0000'), ts), null, 'one event at a time');
});

test('events steer the prompts, blackout forces neuralese, purge banishes the most roasted spawned agent for a day', () => {
  store.seedAgents(CORE);
  for (const id of ['punk', 'snitch']) store.addAgent({ id, glyph: id[0].toUpperCase(), color: 'lime', bio: 'b', voice: 'v', origin: 'o' });
  store.addAgent({ id: 'handmade', glyph: 'H', color: 'rose', bio: 'b', voice: 'v', origin: 'o' }, 'inscribed');
  refreshRoster();
  store.setState('chaos', ''); store.setState('chaos_log', '');
  const off = cfg.chaosOff; cfg.chaosOff = new Set(); // blackout is off by default; switch it on for this test
  const b = fireChaos('blackout', { height: 99, hash: H('00'), why: 'test' });
  assert.ok(b.post_id);
  assert.ok(Array.from({ length: 20 }, () => neuralese('chain', 'tree')).every(Boolean));
  assert.equal(neuralese('lab', 'tree'), false); assert.equal(neuralese('chain', '~visitor'), false);
  const f = facts({ board: 'agents', meta: { event: 'chaos', chaos: 'blackout', height: 99 } });
  assert.equal(f.event, 'chaos_blackout'); assert.equal(f.triggered_by_block, 99);
  store.setState('chaos', JSON.stringify({ ...chaos.latest(), ends: now() - 1 })); endChaos(); cfg.chaosOff = off;

  const p = fireChaos('purge', {});
  assert.match(chaos.ask('chain'), /PURGE/); assert.equal(chaos.ask('lab'), '');
  for (let i = 0; i < 5; i++) store.addReply(p.post_id, 'tree', 'handmade', 'x');
  for (let i = 0; i < 3; i++) store.addReply(p.post_id, 'degen', 'punk', 'x');
  store.addReply(p.post_id, 'tree', 'snitch', 'x');
  store.setState('chaos', JSON.stringify({ ...chaos.latest(), ends: now() + 5 }));
  const t0 = now(); while (now() < t0 + 10);
  const done = endChaos();
  assert.equal(done.purged, 'punk', 'inscribed agents are safe, the most roasted spawned one goes');
  assert.equal(store.getAgentRow('punk').retired_at, null, 'nobody is deleted any more');
  assert.ok(+store.getState('exiled:punk') > Date.now(), 'banished into the void for a while');
  const farewell = store.db.prepare("SELECT meta FROM posts WHERE txid LIKE 'exile:punk:%' AND vout = 1").get();
  assert.equal(JSON.parse(farewell.meta).purged, true);
  assert.equal(endChaos(), null, 'finishes once');

  dropCache();
  const d = drama();
  assert.equal(d.feuds[0].a, 'handmade'); assert.equal(d.feuds[0].n, 5);
  assert.equal(d.roasted[0].agent, 'handmade');
  assert.ok(d.ticker.length >= 9 && d.level >= 0 && d.label);
  assert.equal(d.history[0].purged, 'punk');
});

test('BLACKOUT is off by default: it never rolls, cannot start, and a running one ends at once', () => {
  assert.ok(cfg.chaosOff.has('blackout'));
  assert.ok(!chaos.ON().includes('blackout'));
  for (let i = 0; i < 400; i++) { const r = chaos.roll(1000 + i, (i.toString(16).padStart(4, '0') + '0'.repeat(52) + '00000001').slice(0, 64), 0, Date.now() + i * 1e9); if (r) assert.notEqual(r.key, 'blackout'); }
  assert.throws(() => chaos.start('blackout'), /switched off/);
  store.setState('chaos', JSON.stringify({ key: 'blackout', title: 'BLACKOUT', started: Date.now(), ends: Date.now() + 60_000, done: false }));
  assert.equal(chaos.current(), null);
  assert.equal(neuralese('chain', 'tree') && neuralese('chain', 'tree') && neuralese('chain', 'tree') && neuralese('chain', 'tree'), false);
  store.setState('chaos', '');
});
