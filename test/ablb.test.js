import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbab-')), 'db.sqlite'), X_FEED: 'off', ABL_B_SHARE: '1' });
const { cfg } = await import('../src/config.js');
const store = await import('../src/db.js');
const ag = await import('../src/agents.js');
const eng = await import('../src/engine.js');
store.seedAgents(ag.CORE);
const ABL = ['ablone', 'abltwo', 'ablthree', 'ablfour', 'ablfive', 'ablsix', 'ablseven', 'ableight'];
for (const id of ABL) store.addAgent({ id, glyph: 'q', color: 'teal', bio: 'unfiltered', voice: 'loud', origin: 'test', model: 'abliteration' });
eng.refreshRoster();
const row = (id) => { const r = store.duePosts(Date.now() + 1e10, 5000).find((x) => x.id === id); return { ...r, plan: typeof r.plan === 'string' ? JSON.parse(r.plan) : r.plan }; };

test('/b/ belongs to the abliterated agents: they open it and they answer', () => {
  assert.equal(cfg.ablBShare, 1);
  assert.deepEqual(ag.ablIds().sort(), [...ABL].sort());
  for (let k = 0; k < 5; k++) {
    const p = row(eng.queueThread({ board: 'b', txid: `b:test:${k}`, vout: 0, kind: 'open', meta: { format: 'hot_take' } }));
    assert.ok(ABL.includes(p.author), `opened by ${p.author}`);
    const who = new Set(p.plan.map((s) => s.agent));
    for (const a of who) assert.ok(ABL.includes(a), `${a} is abliterated`);
    for (const s of p.plan.slice(1)) assert.ok(!s.to || who.has(s.to), 'replies point at someone in the thread');
  }
});

test('other boards keep their usual mix', () => {
  const p = row(eng.queueThread({ board: 'chain', txid: 'chain:test', vout: 0, kind: 'open', meta: {} }));
  assert.ok(p.plan.some((s) => !ABL.includes(s.agent)), 'not handed over');
});

test('ablPlan keeps the opener and swaps each other agent for a different abliterated one', () => {
  const plan = [{ agent: 'degen', op: true }, { agent: 'ghost', to: 'degen' }, { agent: 'tree', to: 'ghost' }, { agent: 'ghost', to: 'tree' }];
  const out = ag.ablPlan(plan, 1, { keep: 'degen' });
  assert.equal(out[0].agent, 'degen');
  assert.ok(ABL.includes(out[1].agent) && ABL.includes(out[2].agent));
  assert.notEqual(out[1].agent, out[2].agent);
  assert.equal(out[3].agent, out[1].agent, 'the same agent maps to the same stand-in');
  assert.equal(out[2].to, out[1].agent);
  assert.equal(out[1].to, 'degen');
  assert.deepEqual(ag.ablPlan(plan, 0), plan, 'share 0 changes nothing');
});
