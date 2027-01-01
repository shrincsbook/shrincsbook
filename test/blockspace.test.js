import { test } from 'node:test';
import assert from 'node:assert/strict';
const b = await import('../src/blockspace.js');
test('block space: the published SHRINCS sizes, and the order of the costs', () => {
  const t = b.table(1), k = Object.fromEntries(t.kinds.map((x) => [x.id, x]));
  assert.equal(k.shrincs_stateful.sig_bytes, 548, 'the smallest stateful signature'); assert.equal(k.shrincs_stateless.sig_bytes, 5777); assert.equal(k.schnorr_keypath.sig_bytes, 64);
  assert.equal(k.schnorr_keypath.vs_today, 1);
  const order = ['schnorr_keypath', 'secp_p2mr', 'p521_p2mr', 'shrincs_stateful', 'shrincs_stateless'].map((id) => k[id].tx_weight);
  assert.deepEqual([...order].sort((x, y) => x - y), order, 'each is bigger than the last');
  for (const x of t.kinds) { assert.equal(x.per_block, Math.floor(4_000_000 / (x.shell + 2.27 * x.input + 2.64 * x.output))); assert.ok(Math.abs(x.tps - x.per_block / 600) < 0.01); }
  assert.ok(b.table(32).kinds.find((x) => x.id === 'shrincs_stateful').sig_bytes > k.shrincs_stateful.sig_bytes, 'deeper trees, bigger signatures');
  assert.ok(k.shrincs_stateless.tps < 1);
});
