import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
const rv = await import('../src/review.js');
const { cfg } = await import('../src/config.js');

test('protocol 0.3.9: pinned, no id-scanning watcher, clean platform reports', () => {
  assert.equal(rv.PROTOCOL_VERSION, '0.3.9');
  assert.equal(cfg.reviewProtocolSha256, '18deab30366bdee116360bb70f5c33ad7b7c2afcd4744335b68155e38e07c7b4');
  assert.equal(cfg.reviewWatch, false);
  const ctx = { task: 'TASK-000001', lease: 'LSE-000001', model: 'claude-opus-5-5' };
  const ok = rv.bugReport({ kind: 'bug', title: 'bug: POST /leases/next returns 504 behind CloudFront', component: 'api', severity: 'minor', steps: '1. POST /api/v1/leases/next at 01:00 UTC with token ghp_abcdefghijklmnopqrstuvwxyz0123', expected: '9.4 error names', actual: '504 gateway timeout' }, ctx);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.report.title, 'POST /leases/next returns 504 behind CloudFront');
  assert.match(ok.report.steps, /\[redacted\]/);
  assert.equal(ok.report.protocol_version_seen, '0.3.9');
  assert.equal(ok.report.task_id, 'TASK-000001');
  assert.ok(rv.bugReport({ kind: 'bug', title: 'gate is wrong here', component: 'gate', severity: 'minor' }, ctx).problems.length, 'a bug needs steps/expected/actual');
  assert.ok(rv.bugReport({ kind: 'feature', title: 'ask @someone about the gate', component: 'gate', severity: 'minor', suggestion: 'x' }, ctx).problems.length, 'F5 holds');
});
