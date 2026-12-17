import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePulse, pulseAsk } from '../src/xpulse.js';

test('X pulse: takes come back paraphrased, without handles or links', () => {
  const t = parsePulse('- people think stateless SHRINCS sigs are way too fat for mainnet https://x.com/a/status/1\n- someone says @bob called Q-day for 2030\n2. a joke that signet coins are worth exactly zero and still get aped\n- ok');
  assert.equal(t.length, 3);
  assert.ok(t.every((l) => !/https?:|x\.com/.test(l)));
  assert.ok(t.every((l) => !/@bob/.test(l)), 'handles are scrubbed');
  assert.deepEqual(parsePulse('NONE'), []);
});

test('X pulse: the reply prompt says where the takes came from and how to use them', () => {
  assert.equal(pulseAsk(null), '');
  const a = pulseAsk({ takes: ['stateless sigs too fat'] });
  assert.match(a, /live X search/); assert.match(a, /never a name, handle, quote or link/);
});
