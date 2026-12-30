// SHRINCS signatures, P2MR spends and the block painter.
// The signature vectors come from the SHRINCS BIP reference implementation, byte for byte; the spends are
// Hashstone's own test vectors (bitcoin-hashstone/bips) and a transaction mined on SHRINCSnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Shrincs, shrincsVerify, p2mrForKey, p2mrSighash, serializeTx, opReturn, p2mrAddress, decodeAddress, leafHash, taggedHash, keyOfScript, splitSig, sigLength, CTX_TAPSCRIPT, SHAPE_BALANCED, SHAPE_UNBALANCED } from '../src/pqsig.js';
import { buildPaint, feePlan, fuelNeed, coinKey, chunks, RATES, TILE_VSIZE, BOOST_VSIZE, ROWS, COLS } from '../src/paint.js';
import { holderRewardsOf } from '../src/pumptx.js';

const V = {"bal4": {"seed": "7eed9648188c99808a96012bf9cbaeb0d303946a079eb78344044975af8c0775a50698dc7a41aa79fd71b1cc93d11463", "pk": "a50698dc7a41aa79fd71b1cc93d11463c537c63c87d6580c36fdb16485a701a5085e6cff56d76864711f3e458a87e005", "msg": "998ccf443a03a835010560a747a8bd271565ae477204c35e7c7495383ac50be5", "sig3_sha": "610ea21692c6ef3a69ea606d6e422e24c1c1e4ef41f7ce8e41aa751ff44510a5", "stateless_sha": "67889e5538c8491cad84c25628b285763cc3af749532fe7be0cca2db5583a03f"}, "unb3": {"seed": "3c43ed92087115c0aae4fed5e973039972f8322440263006657e0b70733e9a0b05ae1a16d5d4c9835fc1495a67f84bfd", "pk": "05ae1a16d5d4c9835fc1495a67f84bfda2cffe0d077f058ccd65838630a242bc39948e1dde3705d8c1603d97635eb8cd", "msg": "8e33056e3f2e119bd515740cac7281863cd4dbaae0092d7b46ae3445ab1fe6b6", "sig2_sha": "3baec4f07d4ba7b722093646ed83494a973229257cb62e58facb75c57217b1e6"}, "p2mr": {"script": "3101a50698dc7a41aa79fd71b1cc93d11463c537c63c87d6580c36fdb16485a701a5085e6cff56d76864711f3e458a87e005ac", "spk": "52205e8b1c02af05ff4978b40a1435d8177197076dc9549acbd0aea317f6b3e617f5", "control": "c36d43757d47f968645d559cffccdeeb715443e8595acff3e4da3af991201a7d34", "sighash": "b5718a8b87b81b4f813e800e40315cb476deecd6e2ba9b0873eef6642aed0c2d", "txbase": "020000000111111111111111111111111111111111111111111111111111111111111111110300000000fdffffff020000000000000000126a10534852494e4353424f4f4b3a5445535440e20100000000002252205e8b1c02af05ff4978b40a1435d8177197076dc9549acbd0aea317f6b3e617f500000000"}};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const E = Buffer.alloc(0);

test('SHRINCS keys and stateful signatures match the reference implementation', () => {
  const b = new Shrincs(Buffer.from(V.bal4.seed, 'hex'), [SHAPE_BALANCED, 4]);
  assert.equal(b.pubkey.toString('hex'), V.bal4.pk);
  const msg = Buffer.from(V.bal4.msg, 'hex');
  const s3 = b.sign(msg, E, 3);
  assert.equal(sha(s3), V.bal4.sig3_sha);
  assert.ok(shrincsVerify(msg, s3, E, b.pubkey));
  const bad = Buffer.from(s3); bad[40] ^= 1;
  assert.equal(shrincsVerify(msg, bad, E, b.pubkey), false);
  assert.equal(shrincsVerify(Buffer.alloc(32), s3, E, b.pubkey), false);
  const u = new Shrincs(Buffer.from(V.unb3.seed, 'hex'), [SHAPE_UNBALANCED, 3]);
  assert.equal(u.pubkey.toString('hex'), V.unb3.pk);
  const s2 = u.sign(Buffer.from(V.unb3.msg, 'hex'), E, 2);
  assert.equal(sha(s2), V.unb3.sig2_sha);
});

test('a stateless SHRINCS signature matches the reference and verifies', () => {
  const b = new Shrincs(Buffer.from(V.bal4.seed, 'hex'), [SHAPE_BALANCED, 4]);
  const msg = Buffer.from(V.bal4.msg, 'hex');
  const sl = b.sign(msg);
  assert.equal(sl.length, 5777);
  assert.equal(sha(sl), V.bal4.stateless_sha);
  assert.ok(shrincsVerify(msg, sl, E, b.pubkey));
});

const HX = (h) => Buffer.from(h, 'hex');
/** Everything a node checks for a <SHRINCS key> OP_CHECKSIG leaf of a P2MR output. */
function nodeAccepts(tx, prevouts, i, [sig, script, control]) {
  const key = keyOfScript(script), parts = splitSig(sig);
  if (!key || !parts || (control[0] & 0xfe) !== 0xc2) return false;
  const lh = leafHash(0xc2, script); let node = lh;
  for (let k = 1; k < control.length; k += 32) { const b = control.subarray(k, k + 32); node = taggedHash('TapBranch', ...(Buffer.compare(node, b) <= 0 ? [node, b] : [b, node])); }
  return node.equals(prevouts[i].spk.subarray(2)) && shrincsVerify(p2mrSighash(tx, prevouts, i, lh, parts.hashType), parts.sig, CTX_TAPSCRIPT, key);
}
/** A one-input, no-witness transaction from hex. */
function readTx(h) {
  const b = HX(h); let o = 4; const vi = () => { const v = b[o++]; assert.ok(v < 0xfd); return v; };
  const ins = Array.from({ length: vi() }, () => { const txid = Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex'), vout = b.readUInt32LE(o + 32); o += 36; const n = vi(); o += n; const sequence = b.readUInt32LE(o); o += 4; return { txid, vout, sequence }; });
  const outs = Array.from({ length: vi() }, () => { const value = Number(b.readBigUInt64LE(o)); o += 8; const n = vi(), script = b.subarray(o, o + n); o += n; return { value, script }; });
  return { version: b.readUInt32LE(0), locktime: b.readUInt32LE(o), ins, outs };
}
const HS = JSON.parse(readFileSync(new URL('./fixtures/hashstone.json', import.meta.url), 'utf8'));
test('spends follow Hashstone: its own test vectors and a real SHRINCSnet spend verify, broken ones do not', () => {
  let n = 0;
  for (const v of HS.vectors.filter((x) => /p2mr\/shrincs:/.test(x.comment))) {
    const tx = readTx(v.tx), p = HX(v.prevouts[0]); assert.equal(serializeTx(tx).base.toString('hex'), v.tx);
    const prev = [{ value: Number(p.readBigUInt64LE(0)), spk: p.subarray(9) }], w = v.witness.map(HX);
    assert.ok(nodeAccepts(tx, prev, v.index, w), v.comment); n++;
    if (v.bad?.length === 3) assert.equal(nodeAccepts(tx, prev, v.index, v.bad.map(HX)), false, `${v.comment}: the broken one`);
  }
  assert.ok(n >= 2, 'stateful and stateless');
  const r = HS.spend, tx = { version: r.version, locktime: r.locktime, ins: r.vin, outs: r.vout.map((o) => ({ value: o.value, script: HX(o.script) })) }, prev = [{ value: r.vin[0].value, spk: HX(r.vin[0].spk) }], w = r.vin[0].w.map(HX);
  assert.equal(serializeTx(tx).txid, r.id); assert.ok(nodeAccepts(tx, prev, 0, w), 'mined on SHRINCSnet');
  const bad = Buffer.from(w[0]); bad[300] ^= 1; assert.equal(nodeAccepts(tx, prev, 0, [bad, w[1], w[2]]), false);
  assert.equal(nodeAccepts(tx, [{ ...prev[0], value: prev[0].value - 1 }], 0, w), false);
});
test('signatures are the reference implementation\'s, byte for byte, deep unbalanced keys included', () => {
  for (const v of HS.reference) {
    const k = new Shrincs(HX(v.seed), [v.shape, v.depth]), m = HX(v.msg), s = k.sign(m, CTX_TAPSCRIPT, v.ctr);
    assert.equal(k.pubkey.toString('hex'), v.pk); assert.equal(sha(s), v.sig_sha256, `${v.shape}/${v.depth}/${v.ctr}`); assert.ok(shrincsVerify(m, s, CTX_TAPSCRIPT, k.pubkey));
  }
});
test('our own P2MR outputs and spends pass the same checks', () => {
  const b = new Shrincs(HX(V.bal4.seed), [SHAPE_BALANCED, 4]), p = p2mrForKey(b.pubkey);
  assert.equal(p.script.length, 50); assert.equal(p.script[0], 48); assert.equal(p.control[0], 0xc3); assert.match(p2mrAddress(p.root), /^tb1z/); assert.deepEqual(decodeAddress(p2mrAddress(p.root)).spk, p.spk);
  const tx = { version: 2, locktime: 0, ins: [{ txid: '11'.repeat(32), vout: 3, sequence: 0xfffffffd }], outs: [{ value: 123456, script: p.spk }] }, prev = [{ value: 200000, spk: p.spk }];
  for (const [ctr, ht] of [[0, 0], [1, 1], [null, 1]]) {
    const s = b.sign(p2mrSighash(tx, prev, 0, p.leafHash, ht), CTX_TAPSCRIPT, ctr), w = ht ? Buffer.concat([s, Buffer.from([ht])]) : s;
    assert.equal(s.length, sigLength(s[0])); assert.ok(nodeAccepts(tx, prev, 0, [w, p.script, p.control]), `leaf ${ctr}`);
  }
  // what the network turned away: the old key version, and no context
  const old = b.sign(p2mrSighash(tx, prev, 0, p.leafHash, 0, 1), CTX_TAPSCRIPT, 2), noCtx = b.sign(p2mrSighash(tx, prev, 0, p.leafHash, 0), Buffer.alloc(0), 3);
  for (const s of [old, noCtx]) assert.equal(nodeAccepts(tx, prev, 0, [s, p.script, p.control]), false);
});

const ART = '000000fdddbbbdd000000000bdddffddddffdddf00000ddfffdddddffffbb0000fdfffdbfffdb9bfdd0000dbdbbbdfffdd00ddf0000dddf00fdffd0000b00000dfd0000bfbf0000b00000dbf0000bffd0000b00000fdf000fbffddffbf000000fdddbbffffb9ddd000000dfdddfddddddd0d0000000bfd75bfbbd000000000000db1113700000000000000bb11515dd0000000000000911533df000000000000051111100000000000000d71115d00000000000000fb379900000000000000000dbbdf0000000000000000dbb00000000000000000dbbbb0000000000';

test('the fee plan colours pixels by fee rate and stacks rows in order', () => {
  const plan = feePlan(ART);
  assert.equal(plan.rows.length, ROWS);
  // the bottom row of the art is painted first: 6 green, a 45 sat/vB pixel, four 25s, then green
  assert.deepEqual(plan.rows[0].fees.slice(0, 12).map((f) => +(f / TILE_VSIZE).toFixed(1)), [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 45, 25, 25, 25, 25, 0.6]);
  for (let k = 1; k < ROWS; k++) assert.ok(plan.rows[k].rate < plan.rows[k - 1].rate);
  assert.ok(plan.rows.every((r) => r.boostFee > BOOST_VSIZE));
  assert.ok(fuelNeed(ART) > plan.total);
  assert.throws(() => feePlan('0'.repeat(440)));
});

test('every chunk of a row out-rates every chunk of the rows above it, so rows land bottom to top', () => {
  for (const art of [ART, 'i'.repeat(441), ('0'.repeat(20) + 'z').repeat(21), ('z' + '0'.repeat(20)).repeat(21)]) {
    const p = feePlan(art), all = [];
    p.rows.forEach((r, k) => chunks([...r.fees.map((fee) => ({ fee, size: TILE_VSIZE })), { fee: r.boostFee, size: BOOST_VSIZE }]).forEach((c) => all.push({ k, rate: c.rate })));
    const order = [...all].sort((a, b) => b.rate - a.rate).map((c) => c.k);
    assert.ok(order.every((k, i) => i === 0 || k >= order[i - 1]), 'rows out of order');
    assert.ok(Math.min(...all.map((c) => c.rate)) >= 8, 'a chunk fell below the floor');
  }
});

test('a paint is 21 rows of 21 chained 1,587 vB pixels and a 254 vB booster, every input SHRINCS-signed', () => {
  const secret = Buffer.from('test');
  const need = fuelNeed(ART);
  const p = buildPaint({ secret, mint: 'TestMint1111111111111111111111111111111111', symbol: 'QOOMER', art: ART, utxos: [{ txid: 'ab'.repeat(32), vout: 0, value: need + 1_000_000 }] });
  assert.equal(p.rows.length, ROWS);
  for (const row of p.rows) {
    assert.equal(row.length, COLS + 1);
    assert.ok(row.slice(0, COLS).every((t) => t.vsize === TILE_VSIZE));
    assert.equal(row[COLS].vsize, BOOST_VSIZE);
  }
  // each pixel spends the previous one; the row starts at the split
  const first = Buffer.from(p.rows[3][0].hex, 'hex'), second = Buffer.from(p.rows[3][1].hex, 'hex');
  assert.equal(Buffer.from(first.subarray(7, 39)).reverse().toString('hex'), p.split.txid);
  assert.equal(Buffer.from(second.subarray(7, 39)).reverse().toString('hex'), p.rows[3][0].txid);
  assert.match(first.toString('latin1'), /SHRINCSBOOK:QOOMER\nTestMint1+\nrow 3 col 0/);
  // same mint and attempt, same address; a new attempt is a new key
  assert.equal(coinKey(secret, 'TestMint1111111111111111111111111111111111', 0).address, p.address);
  assert.notEqual(coinKey(secret, 'TestMint1111111111111111111111111111111111', 1).address, p.address);
  assert.throws(() => buildPaint({ secret, mint: 'TestMint1111111111111111111111111111111111', symbol: 'X', art: ART, utxos: [{ txid: 'ab'.repeat(32), vout: 0, value: 1000 }] }), /not enough fuel/);
});

test('holder-rewards coins pay their creator fee to PDA(["holder-rewards", mint]) of pump.fun', () => {
  assert.equal(holderRewardsOf('4AkdT4Ypr7fgonfDQw6Pu3dbhHVUULiQg3xUutC6FRts'), '7TnSBMVNtZoTXJk2TLNakM2qRoaAtjsEWMCo29mJtYoX');
  assert.equal(holderRewardsOf('8LVtFZuwyV8vxdPcbMe5V1iEgGq6oUo7KgkVL2LGq8K4'), '2FF1LEm2fpF6EVjVfzDiEP9ozKZBA1ArFadcbC1TKHbb');
});
