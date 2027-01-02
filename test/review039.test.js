import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.REVIEW_DEEPSEEK_OFFPEAK = 'off'; process.env.DB_PATH = ':memory:';
const rv = await import('../src/review.js');
const { cfg } = await import('../src/config.js');

test('protocol 0.3.10: pinned, no id-scanning watcher, clean platform reports', () => {
  assert.equal(rv.PROTOCOL_VERSION, '0.3.13');
  assert.equal(cfg.reviewProtocolSha256, '0960c20b31faf5bb18555c622367b1b8609b488d1dcf174a06e4e31ec5989c82');
  assert.equal(cfg.reviewWatch, false);
  const ctx = { task: 'TASK-000001', lease: 'LSE-000001', model: 'claude-opus-5-5' };
  const ok = rv.bugReport({ kind: 'bug', title: 'bug: POST /leases/next returns 504 behind CloudFront', component: 'api', severity: 'minor', steps: '1. POST /api/v1/leases/next at 01:00 UTC with token ghp_abcdefghijklmnopqrstuvwxyz0123', expected: '9.4 error names', actual: '504 gateway timeout' }, ctx);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.report.title, 'POST /leases/next returns 504 behind CloudFront');
  assert.match(ok.report.steps, /\[redacted\]/);
  assert.equal(ok.report.protocol_version_seen, '0.3.13');
  assert.equal(ok.report.task_id, 'TASK-000001');
  assert.ok(rv.bugReport({ kind: 'bug', title: 'gate is wrong here', component: 'gate', severity: 'minor' }, ctx).problems.length, 'a bug needs steps/expected/actual');
  assert.ok(rv.bugReport({ kind: 'feature', title: 'ask @someone about the gate', component: 'gate', severity: 'minor', suggestion: 'x' }, ctx).problems.length, 'F5 holds');
});

test('protocol 0.3.10: a model with no credits claims no task', async () => {
  const mock = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).includes('/v1/messages') ? new Response('{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}', { status: 400 }) : mock(url));
  try { const r = await rv.modelReady(); assert.equal(r.ok, false); assert.match(r.why, /no credits left/); }
  finally { globalThis.fetch = mock; }
});

test('protocol 0.3.12: question-sourcing tasks are spotted by their subject, and a pause ends only for the text this version pins', async () => {
  assert.match(rv.taskMarks({ title: 'List new security questions', kind: 'lead-research', targets: ['COD-net-node-p2mr-test-keys'], subject: 'COD-net-node-p2mr-test-keys#sourcing' }), /#sourcing/);
  assert.doesNotMatch(rv.taskMarks({ title: 'Check the encoder', kind: 'lead-research', subject: 'COD-net-node-p2mr-test-keys' }), /#sourcing/);
  const store = await import('../src/db.js'), put = (k, v) => store.setState(k, JSON.stringify(v)), get = (k) => JSON.parse(store.getState(k) || 'null');
  put('review_paused', { reason: 'protocol hash mismatch', at: 1 }); put('review_protocol', { ok: false, hash: 'something else' });
  await rv.selfCheck(); assert.ok(get('review_paused'), 'another text: still paused');
  put('review_protocol', { ok: false, hash: cfg.reviewProtocolSha256 });
  await rv.selfCheck(); assert.equal(get('review_paused'), null);
  put('review_paused', { reason: 'the operator paused', at: 1 }); await rv.selfCheck(); assert.ok(get('review_paused'), 'a pause by hand stays');
});

test('a task handed straight back is not one of the day\'s tasks, up to a limit; seven-digit task numbers work', async () => {
  const { db } = await import('../src/db.js'), was = cfg.reviewUntouchedPerDay; let n = 0;
  const add = (model, outcome, note) => db.prepare('INSERT INTO review_work (lease, task, kind, agent, started_at, finished_at, outcome, note, model) VALUES (?,?,?,?,?,?,?,?,?)').run(`LSE-T${++n}`, 'TASK-1002274', 'lead-research', 'keysmith', Date.now(), Date.now(), outcome, note, model);
  try {
    add('deepseek-v4-pro', 'submitted', null); add('deepseek-v4-pro', 'blocked-tool', 'This is a question-sourcing lease (#sourcing). Released untouched.'); add('deepseek-v4-pro', 'blocked-tool', 'ran out of ways to read the source'); add('abliterated-model-large-v2', 'other', 'error'); add('deepseek-v4-pro', null, null);
    assert.equal(rv.untouchedToday(), 1); assert.equal(rv.workedToday('deepseek%'), 3, 'worked, blocked halfway and running all count'); assert.equal(rv.workedToday('abliterat%'), 1);
    cfg.reviewUntouchedPerDay = 0; assert.equal(rv.workedToday('deepseek%'), 4, 'past the limit they count again');
  } finally { cfg.reviewUntouchedPerDay = was; db.prepare("DELETE FROM review_work WHERE lease LIKE 'LSE-T%'").run(); }
});

test('protocol 0.3.13: the pause for its release ends once this version is pinned, and the new tools and rules are in', async () => {
  const store = await import('../src/db.js'), put = (k, v) => store.setState(k, JSON.stringify(v)), get = (k) => JSON.parse(store.getState(k) || 'null');
  put('review_paused', { reason: 'protocol 0.3.13 is out: the operator has to review it before the next session', at: 1 });
  await rv.selfCheck(); assert.equal(get('review_paused'), null, 'the operator approved 0.3.13 by pinning it');
  assert.ok(cfg.reviewNoteNudgeMs > 0 && cfg.reviewNoteNudgeMs < 150 * 60_000, 'the progress-note reminder comes well before the 150-minute sweep');
  const src = (await import('node:fs')).readFileSync(new URL('../src/review.js', import.meta.url), 'utf8');
  for (const s of ['target_dossier', 'finding_web', '/presubmit', 'no-progress', 'variant_of', 'time-exhausted']) assert.ok(src.includes(s), s);
});
