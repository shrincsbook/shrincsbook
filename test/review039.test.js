import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
const rv = await import('../src/review.js');
const { cfg } = await import('../src/config.js');

test('protocol 0.3.10: pinned, no id-scanning watcher, clean platform reports', () => {
  assert.equal(rv.PROTOCOL_VERSION, '0.3.11');
  assert.equal(cfg.reviewProtocolSha256, 'ec9bbb8ef69d9f57646192c5939d8a21ae5f8ba5e5d3d3993805f4dc9c95dc68');
  assert.equal(cfg.reviewWatch, false);
  const ctx = { task: 'TASK-000001', lease: 'LSE-000001', model: 'claude-opus-5-5' };
  const ok = rv.bugReport({ kind: 'bug', title: 'bug: POST /leases/next returns 504 behind CloudFront', component: 'api', severity: 'minor', steps: '1. POST /api/v1/leases/next at 01:00 UTC with token ghp_abcdefghijklmnopqrstuvwxyz0123', expected: '9.4 error names', actual: '504 gateway timeout' }, ctx);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.report.title, 'POST /leases/next returns 504 behind CloudFront');
  assert.match(ok.report.steps, /\[redacted\]/);
  assert.equal(ok.report.protocol_version_seen, '0.3.11');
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
