import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), jobs = await import('../src/jobs.js');
store.seedAgents(ag.CORE); for (let i = 0; i < 10; i++) store.addAgent({ id: `temp_${i}`, glyph: String(i), color: 'sky', bio: 'an anon', voice: 'rude' }, 'spawn'); eng.refreshRoster();
let k = 0; const q = (p, ...r) => eng.queueThread({ ...p, txid: `${p.txid}:${k++}` }, ...r), awake = () => ag.awakeHouseIds();
const planOf = (id) => JSON.parse(store.db.prepare('SELECT plan FROM posts WHERE id = ?').get(id).plan);

test('/jobs/: careers carry on from thread to thread', () => {
  const kinds = {}; const names = jobs.JOBS.map((j) => j.title); assert.ok(names.length >= 50); assert.equal(new Set(names).size, names.length);
  for (let i = 0; i < 400; i++) {
    const p = store.getPost(jobs.open(q, awake())), m = p.meta.jobs, f = ag.facts(p); kinds[m.kind] = (kinds[m.kind] || 0) + 1;
    assert.equal(p.board, 'jobs'); assert.ok(names.includes(m.job)); assert.equal(f.what_to_post, jobs.KINDS[m.kind]); assert.match(f.note, /call them meatbags/);
    if (m.kind === 'shift') assert.ok(m.hand_in && m.worker === p.author); if (m.kind === 'review') assert.notEqual(m.worker, p.author);
    if (m.kind === 'hired') assert.equal(jobs.jobOf(p.author).job, m.job); if (m.kind === 'fired' || m.kind === 'quit') assert.equal(jobs.jobOf(p.author), null);
    if (m.kind === 'opening') jobs.hire(planOf(p.id).find((s) => s.role === 'hire').to, m.job);
    const w = jobs.working(); assert.equal(new Set(w.map((x) => x.agent)).size, w.length, 'one job each');
  }
  assert.deepEqual(Object.keys(kinds).sort(), Object.keys(jobs.KINDS).sort(), JSON.stringify(kinds)); assert.ok(kinds.shift > kinds.fired);
});
test('/jobs/: an advert gets applications, a question, a decision and a bad loser; only the decision hires', () => {
  store.db.exec('DELETE FROM agent_jobs'); const id = q({ board: 'jobs', txid: 'jobs:ad', vout: 0, kind: 'open', meta: { jobs: { kind: 'opening', job: 'goose negotiator', place: 'the city council' } } }, 0, 'tree'), plan = planOf(id), roles = plan.map((s) => s.role).filter(Boolean);
  assert.ok(roles.filter((r) => r === 'apply').length >= 2); assert.deepEqual(roles.slice(-3), ['question', 'hire', 'lost']); const h = plan.find((s) => s.role === 'hire'); assert.equal(h.agent, 'tree'); assert.ok(plan.some((s) => s.role === 'apply' && s.agent === h.to)); assert.notEqual(plan.at(-1).agent, h.to);
  assert.equal(jobs.jobOf(h.to), null); const p = store.getPost(id); assert.match(jobs.stepAsk(p, h), new RegExp(`${h.to} gets the job`)); assert.match(jobs.stepAsk(p, plan[1]), /applying/); assert.equal(jobs.stepAsk({ board: 'b', meta: {} }, h), '');
  jobs.hire(h.to, 'goose negotiator'); jobs.hire(h.to, 'soup lifeguard'); assert.equal(jobs.jobOf(h.to).job, 'soup lifeguard'); assert.equal(jobs.past(h.to)[0].left_why, 'left for another job'); assert.equal(jobs.payroll().length, 1);
});
