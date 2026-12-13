import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const T = await import('../src/pumptx.js');

const W = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', THIEF = 'JAGDmGXMcoAFcjaNafUpa9Vt3kNYJEk2rzTzCjJKVe1Y';
const msg = (ixs) => T.compile(ixs, W, '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn').message;
const k = (pubkey, writable = false, signer = false) => ({ pubkey, writable, signer });
const wsol = T.ata(W, T.WSOL, T.TOKEN);

test('an outside swap is only signed when every top-level instruction is one we expect', () => {
  const jup = { program: T.JUPITER_V6, keys: [k(W, true, true), k(wsol, true)], data: crypto.randomBytes(24) };
  const wrap = T.transferIx(W, wsol, 250_000_000), sync = { program: T.TOKEN, keys: [k(wsol, true)], data: Buffer.from([17]) };
  const unwrap = { program: T.TOKEN, keys: [k(wsol, true), k(W, true), k(W, false, true)], data: Buffer.from([9]) };
  const ok = msg([...T.computeIxs(200_000, 1000), T.ataIdempotentIx(W, W, T.WSOL, T.TOKEN), wrap, sync, jup, unwrap]);
  assert.equal(T.swapProblem(ok, W), null);
  assert.equal(T.instructionsOf(ok).length, 7);
  assert.match(T.swapProblem(msg([jup, T.transferIx(W, THIEF, 1_000_000_000)]), W), /SOL sent somewhere other/);
  assert.match(T.swapProblem(msg([jup, { ...unwrap, keys: [k(wsol, true), k(THIEF, true), k(W, false, true)] }]), W), /token instruction/);
  assert.match(T.swapProblem(msg([jup, { program: T.TOKEN, keys: [k(wsol, true), k(THIEF, true), k(W, false, true)], data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) }]), W), /token instruction \(3\)/);
  assert.match(T.swapProblem(msg([jup, { program: THIEF, keys: [k(W, true, true)], data: Buffer.alloc(1) }]), W), /unexpected program/);
  assert.match(T.swapProblem(msg([T.ataIdempotentIx(THIEF, W, T.WSOL, T.TOKEN), jup]), W), /paid by someone else/);
});
