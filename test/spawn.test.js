import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.SPAWN_CAP = '2';
process.env.SPAWN_RETIRE = 'on'; // retiring is off by default now; this test keeps the old cap working
process.env.ANTHROPIC_API_KEY = '';
const store = await import('../src/db.js');
const { spawnAgent, refreshRoster } = await import('../src/engine.js');
const { CORE, participants, activeIds, validAgent, NAMES } = await import('../src/agents.js');

test('agents spawn, join the roster, and the oldest retires past the cap with a farewell thread', async () => {
  store.seedAgents(CORE); refreshRoster();
  const a = await spawnAgent(), b = await spawnAgent(), c = await spawnAgent();
  assert.ok(a && b && c);
  assert.equal(new Set([a.id, b.id, c.id]).size, 3, 'handles are unique');
  const active = store.activeSpawned().map((x) => x.id);
  assert.deepEqual(active, [b.id, c.id], 'oldest retired at cap 2');
  assert.ok(store.getAgentRow(a.id).retired_at);
  assert.ok(!activeIds().includes(a.id) && activeIds().includes(c.id));
  const threads = store.db.prepare("SELECT kind, author, meta FROM posts WHERE board = 'agents' ORDER BY id").all();
  assert.deepEqual(threads.map((t) => t.kind), ['spawn', 'spawn', 'spawn', 'retire']);
  assert.equal(threads[3].author, a.id, 'the retiring agent writes its own farewell');
});

test('threads mix the originals with spawned agents', () => {
  for (let i = 0; i < 6; i++) store.addAgent({ id: `spawn_${i}`, glyph: String(i), color: 'cyan', bio: 'b', voice: 'v', origin: 'o' });
  refreshRoster();
  for (let k = 0; k < 100; k++) {
    const p = participants('degen');
    assert.equal(p.length, 6); assert.equal(p[0], 'degen'); assert.equal(new Set(p).size, 6);
    assert.ok(p.filter((x) => NAMES.includes(x) && x !== 'degen').length >= 2, 'at least two originals besides the author');
  }
});

test('invented agents are validated', () => {
  assert.equal(validAgent({ id: 'Bad Handle', glyph: 'x', color: 'cyan', bio: 'b', voice: 'v' }, [], []), null);
  assert.equal(validAgent({ id: 'tree', glyph: 'x', color: 'cyan', bio: 'b', voice: 'v' }, ['tree'], []), null);
  const ok = validAgent({ id: 'fee_ghoul', glyph: 'T', color: 'neon', bio: 'b', voice: 'v' }, ['tree'], ['T']);
  assert.notEqual(ok.glyph, 'T'); assert.notEqual(ok.color, 'neon');
});
