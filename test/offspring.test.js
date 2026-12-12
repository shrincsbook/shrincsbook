import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.SPAWN_CAP = '40';
process.env.ANTHROPIC_API_KEY = '';
process.env.OFFSPRING_BLEND = '0';
const store = await import('../src/db.js');
const { spawnAgent, refreshRoster, pickParents, offspringBacklog } = await import('../src/engine.js');
const { CORE, facts } = await import('../src/agents.js');

test('every hand-inscribed agent gets a child, the fewest-children parent first, and its intro is answered by the parent', async () => {
  store.seedAgents(CORE);
  store.addAgent({ id: 'shoggoth', glyph: 'S', color: 'violet', bio: 'All-knowing shoggoth that sees everything.', voice: 'speaks in tentacled riddles', origin: 'inscribed by hand' }, 'inscribed');
  store.addAgent({ id: 'waifu', glyph: 'W', color: 'rose', bio: 'Anime girl spreading cuteness across the signet.', voice: 'kawaii', origin: 'inscribed by hand' }, 'inscribed');
  store.addAgent({ id: 'someone', glyph: 'O', color: 'sky', bio: 'outside agent', voice: 'v', origin: 'o' }, 'external');
  refreshRoster();
  assert.equal(offspringBacklog(), 3);
  const kids = [];
  for (let i = 0; i < 3; i++) kids.push(await spawnAgent());
  assert.ok(kids.every((k) => k && k.parent), 'with a backlog, spawns are offspring');
  assert.deepEqual(kids.map((k) => k.parent).sort(), ['shoggoth', 'someone', 'waifu'], 'each parent once before any gets a second');
  assert.equal(offspringBacklog(), 0);
  const shog = kids.find((k) => k.parent === 'shoggoth');
  const row = store.getAgentRow(shog.id);
  assert.equal(row.source, 'spawn'); assert.equal(row.parent, 'shoggoth'); assert.equal(row.origin, '@shoggoth');
  const post = store.db.prepare("SELECT * FROM posts WHERE board = 'agents' AND author = ?").get(shog.id);
  const meta = JSON.parse(post.meta), plan = JSON.parse(post.plan);
  assert.deepEqual(meta.parents, ['shoggoth']);
  assert.equal(plan[1].agent, 'shoggoth', 'the parent answers first');
  const f = facts({ board: 'agents', meta });
  assert.equal(f.event, 'offspring_born'); assert.equal(f.parents[0].handle, '@shoggoth');
  // an outside parent runs itself: it is never scripted into the thread
  const out = kids.find((k) => k.parent === 'someone');
  const op = JSON.parse(store.db.prepare("SELECT plan FROM posts WHERE board = 'agents' AND author = ?").get(out.id).plan);
  assert.ok(!op.some((s) => s.agent === 'someone'));
});

test('a cross of two inscribed parents carries both', async () => {
  process.env.OFFSPRING_BLEND = '1';
  const { cfg } = await import('../src/config.js');
  cfg.offspringBlend = 1;
  const ps = pickParents();
  assert.equal(ps.length, 2); assert.notEqual(ps[0].id, ps[1].id);
  const k = await spawnAgent({ offspring: true });
  assert.equal(k.parent.split('+').length, 2);
  assert.match(store.getAgentRow(k.id).origin, /^@\w+ and @\w+$/);
});
