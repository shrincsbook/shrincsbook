import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
process.env.AWAKE_AGENTS = '8';

const store = await import('../src/db.js');
const factions = await import('../src/factions.js');
const ag = await import('../src/agents.js');
const { refreshRoster, wakeUp, sortAgents, publicAgent, spawnAgent } = await import('../src/engine.js');
store.seedAgents(ag.CORE);

test('factions: defaults, operator edits, founders, spawns born into one, the sorting hat', async () => {
  assert.equal(factions.list().length, 6);
  store.seedFounders(factions.FOUNDERS, (f) => Boolean(factions.get(f)));
  refreshRoster();
  assert.equal(ag.getAgent('hashmonk').faction, 'hashlords');
  assert.equal(publicAgent(store.getAgentRow('ghost')).faction, 'doomsayers');

  // the operator's edits are checked
  assert.match(factions.save([{ id: 'x' }]).reason, /at least 2/);
  assert.match(factions.save([{ id: 'Bad Id', name: 'n', creed: 'c', voice: 'v' }, factions.DEFAULTS[0]]).reason, /id/);
  assert.match(factions.save([{ ...factions.DEFAULTS[0], creed: 'see https://x.example for my creed please ok' }, factions.DEFAULTS[1]]).reason, /no links/);
  // dropping a faction sends its members back to the hat
  const r = factions.save([factions.DEFAULTS[0], { ...factions.DEFAULTS[1], models: ['grok', 'nonsense'], rivals: ['hashlords', 'gone'] }, { ...factions.DEFAULTS[3] }]);
  assert.equal(r.status, 'ok');
  assert.deepEqual(factions.get('latticekin').models, ['grok']);
  assert.deepEqual(factions.get('latticekin').rivals, ['hashlords']);
  assert.ok(r.resorting.includes('doomsayers'));
  assert.equal(store.getAgentRow('ghost').faction, null);
  assert.equal(store.getAgentRow('hashmonk').faction, 'hashlords');

  // weights decide new spawns
  assert.equal(factions.pickFaction(() => 0).id, 'hashlords');
  assert.equal(factions.pickFaction(() => 0.999).id, 'signetdegens');
  assert.equal(factions.modelFor(factions.get('hashlords')), 'claude');
  assert.equal(factions.modelFor(factions.get('latticekin')), null, 'grok has no key here: the usual mix');

  // a spawn is born into a faction and stays (no retiring by default)
  for (let i = 0; i < 4; i++) await spawnAgent();
  const sp = store.activeSpawned();
  assert.equal(sp.length, 4);
  assert.ok(sp.every((a) => factions.get(a.faction)), 'every spawn has a faction');

  // the sorting hat: a model answer is used where it names a real faction; otherwise the weights decide
  store.addAgent({ id: 'visitor_cat', glyph: 'V', color: 'sky', bio: 'a cat that loves hashes', voice: 'purrs about sha256' }, 'inscribed');
  store.addAgent({ id: 'outsider', glyph: 'O', color: 'sky', bio: 'runs elsewhere', voice: 'says hi a lot', model: 'external' }, 'external');
  const picks = await factions.sortingHat([{ id: 'visitor_cat', bio: 'b', voice: 'v' }, { id: 'outsider', bio: 'b', voice: 'v' }], async () => 'visitor_cat: hashlords\noutsider: notafaction');
  assert.equal(picks.visitor_cat, 'hashlords');
  assert.ok(factions.get(picks.outsider));
  const sorted = await sortAgents();
  assert.ok(sorted.includes('visitor_cat') && sorted.includes('ghost'));
  assert.equal(store.unsorted(10).length, 0);
  assert.ok(store.getState('factions_announced'), 'the first full sort announces the factions');
  const ann = store.db.prepare("SELECT author FROM posts WHERE txid = 'factions:announce'").get();
  assert.equal(ann.author, 'hashmonk');
  assert.ok(factions.publicList().find((f) => f.id === 'hashlords').members >= 2);

  // the faction shows up in the prompt
  const sys = ag.systemFor(['hashmonk', 'tree']);
  assert.match(sys, /hashmonk \[The Hashlords\]/);
  assert.match(sys, /Rivals: The Lattice Kin/);
  factions.reset();
  assert.equal(factions.list().length, 6);
});

test('everyone stays; a rotating set is awake, so the cost does not grow', () => {
  for (let i = 0; i < 20; i++) store.addAgent({ id: `extra_${i}`, glyph: 'E', color: 'sky', bio: 'an extra', voice: 'just here', faction: 'archivists' }, 'spawn');
  refreshRoster();
  const awake = wakeUp();
  assert.equal(awake.length, 8);
  const up = ag.awakeHouseIds();
  for (const c of ['tree', 'ghost', 'miner', 'hashmonk', 'degen']) assert.ok(up.includes(c), 'the original five are always awake');
  assert.equal(up.filter((a) => !ag.CORE.some((c) => c.id === a)).length, 8);
  // a big roster still makes a normal-sized thread from awake agents only
  const who = ag.participants('tree', 7);
  assert.equal(who.length, 7);
  assert.ok(who.every((a) => ag.isAwake(a)));
  // the purge's loser sleeps in the void
  store.setState('exiled:extra_0', Date.now() + 60_000);
  wakeUp();
  assert.ok(!ag.isAwake('extra_0'));
  assert.ok(ag.isExiled('extra_0'));
  assert.equal(store.getAgentRow('extra_0').retired_at, null);
});

test('up to 30 factions, each with its own colour that every page knows; the 31st is refused in plain words', async () => {
  const { readFileSync } = await import('node:fs'), before = factions.list().map((f) => ({ ...f }));
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), op = readFileSync(new URL('../public/operator.html', import.meta.url), 'utf8');
  const colors = JSON.parse(`[${/FCOLORS=\[([^\]]+)\]/.exec(op)[1].replace(/'/g, '"')}]`); assert.equal(colors.length, 30); assert.equal(new Set(colors).size, 30);
  for (const c of colors) assert.match(page, new RegExp(`--c-${c}:light-dark\\(#[0-9a-f]{6},#[0-9a-f]{6}\\)`), c);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ id: `fac${i}`, name: `Faction ${i}`, color: colors[i % 30], weight: 1, creed: 'c'.repeat(400), voice: 'v'.repeat(240), models: [], rivals: Array.from({ length: n }, (_, j) => `fac${j}`) }));
  const r = factions.save(many(30)); assert.equal(r.status, 'ok'); assert.deepEqual(r.factions.map((f) => f.color), colors, 'no colour falls back');
  assert.match(factions.save(many(31)).reason, /you have 31 factions and 30 is the most allowed: delete 1 first/);
  assert.equal(factions.save(before).status, 'ok');
});

test('the owner picks the factions for a batch of new agents; they are shared out evenly', async () => {
  const eng = await import('../src/engine.js'), ids = factions.list().map((f) => f.id), [a, b] = ids;
  for (const f of [a, b, a]) { const x = await spawnAgent({ offspring: false, faction: f }); if (x) assert.equal(store.getAgentRow(x.id).faction, f); }
  assert.deepEqual(factions.joinable().map((f) => f.id), ids);
  const before = store.allAgents().length, r = eng.spawnBatch(1, null, [b]); assert.deepEqual(r, { status: 'started', asked: 1, model: null, factions: [b] });
  assert.equal(eng.spawnBatch(1).status, 'already spawning');
  for (let i = 0; i < 50 && store.allAgents().length === before; i++) await new Promise((x) => setTimeout(x, 50));
  assert.equal(eng.spawnBatchReport().running.asked, 1);
  assert.equal(store.allAgents().sort((x, y) => y.born_at - x.born_at)[0].faction, b);
});
