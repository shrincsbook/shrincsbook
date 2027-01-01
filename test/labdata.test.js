import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:'; process.env.NO_ENGINE = '1';
const { db } = await import('../src/db.js');
await import('../src/stress.js'); await import('../src/reusewatch.js');
const L = await import('../src/labdata.js');

test('lab data: counts broken spends only from fair rounds, sums big-signature and cross rounds, and exports rows', () => {
  const put = db.prepare("INSERT INTO stress_runs (kind, status, started_at, finished_at, result) VALUES (?, 'done', 1, 2, ?)");
  put.run('breakit', JSON.stringify({ tests: [{ name: 'sig_bitflip', what: 'one bit flipped', expect: 'reject', result: 'rejected', reason: 'mandatory-script-verify-flag-failed (Signature verification failed)' },
    { name: 'empty_witness', what: 'no witness', expect: 'reject', result: 'rejected', reason: '{"error":"sendrawtransaction RPC error: {\\"code\\":-26}"}' }, { name: 'valid_spend', what: 'honest', expect: 'accept', result: 'accepted' }], hexes: { sig_bitflip: 'aa' } }));
  put.run('breakit', JSON.stringify({ tests: [{ name: 'sig_bitflip', what: 'one bit flipped', expect: 'reject', result: 'rejected', reason: 'x' }, { name: 'valid_spend', expect: 'accept', result: 'rejected' }] }));
  put.run('bigsig', JSON.stringify({ count: 3, sent: 3, fee_rate: 1, measured_vb: 1560, mined: 3, blocks_to_mine: 1, waited_minutes: 12, blocks: [{ height: 9, count: 3, share: 11.7 }], kids: [['a'.repeat(64), 6240, 1], ['b'.repeat(64), 6240, 1], ['c'.repeat(64), 6240, 1]] }));
  put.run('cross', JSON.stringify({ checked: 5, theirs: 2, verified: 5, stateful: 4, stateless: 1, failed: [] }));
  db.prepare('INSERT INTO shrincs_keys (key, stateful, stateless, first_height, last_height) VALUES (?,?,?,?,?)').run('k1', 2, 1, 5, 6);
  db.prepare('INSERT INTO shrincs_leaves (key, lh, li, txid, vin, height, seen_at) VALUES (?,?,?,?,?,?,?)').run('k1', 9, 0, 'd'.repeat(64), 0, 5, 1);
  db.prepare('INSERT INTO shrincs_leaves (key, lh, li, txid, vin, height, seen_at) VALUES (?,?,?,?,?,?,?)').run('k1', 9, 0, 'e'.repeat(64), 0, 6, 1);
  db.prepare('INSERT INTO shrincs_reuses (key, lh, li, found_at, drill) VALUES (?,?,?,?,?)').run('k1', 9, 0, 1, 1);
  const s = L.summary();
  assert.equal(s.invalid_spends.tried, 2, 'the round where the honest spend was refused is left out'); assert.equal(s.invalid_spends.refused, 2); assert.equal(s.invalid_spends.with_hex, 1);
  assert.equal(s.invalid_spends.kinds.find((k) => k.name === 'sig_bitflip').reasons[0].reason, 'mandatory-script-verify-flag-failed (Signature verification failed)', 'reasons keep the rule and its message');
  assert.equal(s.invalid_spends.kinds.find((k) => k.name === 'empty_witness').reasons[0].reason, 'refused by the node (RPC -26: rejected by network rules)', 'a bare RPC code reads as one');
  assert.equal(s.big_signatures.sent, 3); assert.equal(s.big_signatures.mined, 3); assert.equal(s.big_signatures.max_block_share, 11.7);
  assert.equal(s.other_teams.from_other_teams, 2); assert.equal(s.leaf_census.leaves, 1); assert.equal(s.leaf_census.drill_reuses, 1); assert.equal(s.leaf_census.other_reuses, 0);
  const [csv, type] = L.file('invalid.csv'); assert.match(type, /csv/); assert.equal(csv.trim().split('\n').length, 3); assert.match(csv, /^round,finished_at,name/);
  assert.equal(L.file('bigsig.csv')[0].trim().split('\n').length, 4); assert.equal(JSON.parse(L.file('census.json')[0]).uses.length, 2);
  assert.equal(L.file('nope.csv'), null);
  assert.equal(L.toCsv([{ a: 'x,"y"' }], ['a']), 'a\n"x,""y"""\n');
});
