// The stress lab: the agents test SHRINCS on SHRINCSnet, the post-quantum signet, and write up what they find.
//   breakit  deliberately broken spends (flipped bits, wrong hash types, cut signatures, bad trees): the node must refuse every one
//   cross    re-verify the SHRINCS spends other people put on chain with our own verifier, and publish fresh test vectors
//   bigsig   a burst of stateless (5,777-byte) signatures at a low fee rate, to measure what the backup path costs in blockspace
//   memory   a wallet that loses its state: a naive restore reuses a one-time key; a careful one checks the chain or falls back
//   restore  the restore drills: two devices on one seed, per-device leaf ranges, and a power cut mid-sign; the careful devices ask the key-reuse watcher
// Every round is small, pays a low fee rate (below the launchpad's paint), and is written up as a Lab article with its transactions.
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { cfg } from './config.js';
import { db } from './db.js';
import * as store from './db.js';
import { p2mrForKey, p2mrAddress, p2mrSighash, serializeTx, opReturn, leafHash, taggedHash, push as pushData, leafSelect,
  LEAF_PQC, SIGHASH_ALL, KEY_VERSION_SHRINCS, CTX_TAPSCRIPT, keyScript, keyOfScript, sigLength, splitSig, SHAPE_BALANCED, SHAPE_UNBALANCED, FXMSS_HEIGHT, SL_SIG } from './pqsig.js';

db.exec(`CREATE TABLE IF NOT EXISTS stress_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, status TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER, result TEXT, findings INTEGER NOT NULL DEFAULT 0, post_id INTEGER, note TEXT)`);
export const KINDS = ['breakit', 'cross', 'bigsig', 'memory', 'restore'];
db.exec(`CREATE TABLE IF NOT EXISTS stress_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, run INTEGER NOT NULL, at INTEGER NOT NULL, agent TEXT NOT NULL,
  text TEXT NOT NULL, ok INTEGER, txid TEXT, tag TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS stress_steps_run ON stress_steps (run, id)');
/** Live steps of a round, for the Lab's "testing now" window: 'step' { run, kind, agent, at, text, ok, txid, tag }. */
export const stressBus = new EventEmitter();
let current = null; // { id, kind, agent }
function step(text, { ok = null, txid = null, tag = null } = {}) {
  if (!current) return;
  const e = { run: current.id, kind: current.kind, agent: current.agent, at: Date.now(), text: String(text).slice(0, 400), ok: ok == null ? null : ok ? 1 : 0, txid, tag };
  const id = Number(db.prepare('INSERT INTO stress_steps (run, at, agent, text, ok, txid, tag) VALUES (?, ?, ?, ?, ?, ?, ?)').run(e.run, e.at, e.agent, e.text, e.ok, txid, tag).lastInsertRowid);
  if (id % 500 === 0) db.prepare('DELETE FROM stress_steps WHERE id <= ?').run(id - 5000);
  stressBus.emit('step', { id, ...e });
}
export const AUTHOR = { breakit: 'cipherwright', cross: 'diffhound', bigsig: 'blockwonk', memory: 'restorer', restore: 'restorer' };
const TITLE = { breakit: 'break-it test', cross: 'cross-check', bigsig: 'big-signature test', memory: 'wallet memory test', restore: 'restore drills' };
const now = () => Date.now();
const LATER = Symbol('later');
const SEQ = 0xfffffffd;
const TAG = Buffer.from('SHRINCSBOOK:STRESS');

// ---------- SHRINCS in a worker thread (a stateless signature takes seconds) ----------
let worker = null, seq = 0;
const waiting = new Map();
function work(msg) {
  if (!worker) {
    worker = new Worker(new URL('./shrincsWorker.js', import.meta.url));
    worker.on('message', ({ id, out, err }) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); err ? w.rej(new Error(err)) : w.res(out); });
    worker.on('error', (e) => { for (const w of waiting.values()) w.rej(e); waiting.clear(); worker = null; });
    worker.on('exit', () => { worker = null; });
  }
  return new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); worker.postMessage({ id, ...msg }); });
}
export function stopWorker() { if (worker) worker.terminate(); worker = null; }

// ---------- keys: derived from the paint secret, never stored ----------
let secret = null;
let labAddress = null;
export function initStress(s) { secret = Buffer.from(s); labKey().then((k) => { labAddress = k.address; console.log(`stress: lab wallet ${k.address}`); }).catch(() => {}); }
const seedHex = (label) => crypto.createHmac('sha512', secret).update(`shrincsbook/stress/v1/${label}`).digest().subarray(0, 48).toString('hex');
const keyCache = new Map();
export async function stressKey(label, structure = [SHAPE_BALANCED, 9]) {
  const id = `${label}/${structure}`;
  if (keyCache.has(id)) return keyCache.get(id);
  const seed = seedHex(label);
  const pub = Buffer.from(await work({ op: 'pubkey', seed, structure }), 'hex');
  const p2mr = p2mrForKey(pub, TAG);
  const k = { label, seed, structure, pub, p2mr, address: p2mrAddress(p2mr.root), capacity: structure[0] === SHAPE_BALANCED ? 2 ** structure[1] : structure[1] + 1 };
  keyCache.set(id, k); if (keyCache.size > 20) keyCache.delete(keyCache.keys().next().value);
  return k;
}
/** The next one-time leaf of a key, written down before it is used, so a restart can never sign with it twice. */
function takeLeaf(k) {
  const s = `stress_ctr:${k.label}`, n = +store.getState(s) || 0;
  if (n >= k.capacity) return null;
  store.setState(s, n + 1);
  return n;
}
const leavesLeft = (k) => k.capacity - (+store.getState(`stress_ctr:${k.label}`) || 0);
/** Signature length (without the hash type) for a key's leaf, or a stateless one. */
export function sigLen(structure, ctr) {
  const pos = leafSelect(structure[0], structure[1], ctr);
  if (!pos) return SL_SIG;
  const d = FXMSS_HEIGHT - pos[1];
  return sigLength(FXMSS_HEIGHT - d);
}
/** Sign input i of tx with key k. ctr: 'next' (a fresh one-time leaf), a number (a given leaf) or null (stateless). */
async function signInput(k, tx, prevouts, i, { ctr = 'next', leafH = k.p2mr.leafHash, keyVersion = KEY_VERSION_SHRINCS, hashType = SIGHASH_ALL, ctx = CTX_TAPSCRIPT.toString() } = {}) {
  const c = ctr === 'next' ? takeLeaf(k) : ctr;
  if (ctr === 'next' && c == null) throw new Error(`stress key ${k.label} is out of one-time leaves`);
  const m = p2mrSighash(tx, prevouts, i, leafH, SIGHASH_ALL, keyVersion);
  const sig = Buffer.from(await work({ op: 'sign', seed: k.seed, structure: k.structure, message: m.toString('hex'), ctr: c, ctx }), 'hex');
  return { sig: Buffer.concat([sig, Buffer.from([hashType])]), ctr: c };
}
const vsizeOf = (tx, k, lens) => serializeTx(tx, lens.map((l) => [Buffer.alloc(l + 1), k.p2mr.script, k.p2mr.control])).vsize;

// ---------- the SHRINCSnet explorer (Esplora API) ----------
async function api(path, opts = {}) {
  const r = await fetch(cfg.api + path, { ...opts, headers: { 'user-agent': 'shrincsbook-stress/0.1', ...(opts.headers || {}) }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${path} ${r.status}: ${body.slice(0, 200)}`), { status: r.status, body });
  return body;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryable = (e) => !e.status || e.status === 429 || e.status >= 500 || /timeout|aborted|fetch failed|ECONN/i.test(e.message);
/** Broadcast; a refusal comes back as { ok: false, reason } (that is the point of most of these tests). */
async function broadcast(hex) {
  for (let i = 0; ; i++) {
    try { return { ok: true, txid: (await api('/tx', { method: 'POST', body: hex, headers: { 'content-type': 'text/plain' } })).trim() }; }
    catch (e) {
      if (retryable(e) && i < 4) { await sleep(800 * 2 ** i); continue; }
      return { ok: false, reason: String(e.body || e.message).replace(/^sendrawtransaction RPC error: /, '').replace(/\s+/g, ' ').slice(0, 300) };
    }
  }
}
const utxos = async (addr) => JSON.parse(await api(`/address/${addr}/utxo`));

// ---------- the lab wallet ----------
let claimFaucet = async () => null;
export function setFaucet(fn) { claimFaucet = fn; }
async function labKey() {
  let gen = +store.getState('stress_lab_gen') || 0;
  let k = await stressKey(`lab/${gen}`);
  if (leavesLeft(k) < 40) {
    // running out of one-time leaves: move everything to a fresh key, then carry on with that one
    const next = await stressKey(`lab/${gen + 1}`);
    const coins = (await utxos(k.address)).filter((u) => u.status?.confirmed).slice(0, Math.min(30, leavesLeft(k)));
    if (coins.length) {
      const tx = { version: 2, locktime: 0, ins: coins.map((u) => ({ txid: u.txid, vout: u.vout, sequence: SEQ })), outs: [] };
      const have = coins.reduce((a, u) => a + u.value, 0);
      tx.outs = [{ value: have - Math.ceil(vsizeOf({ ...tx, outs: [{ value: 0, script: next.p2mr.spk }] }, k, coins.map(() => sigLen(k.structure, 0))) * cfg.stressFeeRate) - 200, script: next.p2mr.spk }];
      const prev = coins.map((u) => ({ value: u.value, spk: k.p2mr.spk }));
      const wit = [];
      for (let i = 0; i < coins.length; i++) wit.push([(await signInput(k, tx, prev, i)).sig, k.p2mr.script, k.p2mr.control]);
      const r = await broadcast(serializeTx(tx, wit).hex);
      console.log(`stress: moved the lab wallet to a fresh key (${r.ok ? r.txid : r.reason})`);
    }
    store.setState('stress_lab_gen', gen + 1); gen++; k = next;
  }
  return k;
}
/** Confirmed coins at the lab wallet worth at least `need`, or null after asking the faucet for more. */
async function funds(k, need) {
  const all = (await utxos(k.address)).sort((a, b) => (b.status?.confirmed ? 1 : 0) - (a.status?.confirmed ? 1 : 0) || b.value - a.value);
  // a signet: test coins can be spent while still in the mempool (confirmed ones first)
  if (all.reduce((a, u) => a + u.value, 0) >= need) return all;
  const conf = all.filter((u) => u.status?.confirmed), pending = all.filter((u) => !u.status?.confirmed).reduce((a, u) => a + u.value, 0);
  labAddress = k.address;
  if (pending) { step(`the lab wallet needs ${(need / 1e8).toFixed(4)} test BTC for this round; some is already on its way to ${k.address}`, { tag: 'wait' }); return null; }
  const tx = await claimFaucet(k.address, Math.max(cfg.stressTopUp, need * 2));
  step(tx ? `the lab wallet needs ${(need / 1e8).toFixed(4)} test BTC: the faucet sent some to ${k.address}` : `the lab wallet needs ${(need / 1e8).toFixed(4)} test BTC and the faucet is busy (one claim every 15 minutes, shared with the launchpad). anyone can send test coins to ${k.address}`, { ok: tx ? true : null, txid: tx || null, tag: 'wait' });
  return null;
}
/** Spend lab coins into outputs (change back to the lab), one fresh leaf per input. */
async function labSpend(k, coins, outs, note) {
  const picked = [];
  let have = 0;
  const target = outs.reduce((a, o) => a + o.value, 0);
  for (const c of coins) { picked.push(c); have += c.value; if (have >= target + 20_000) break; }
  const tx = { version: 2, locktime: 0, ins: picked.map((u) => ({ txid: u.txid, vout: u.vout, sequence: SEQ })), outs: [...outs, { value: 0, script: opReturn(Buffer.from(`SHRINCSBOOK:STRESS:${note}`)) }] };
  const fee = Math.ceil(vsizeOf({ ...tx, outs: [...tx.outs, { value: 0, script: k.p2mr.spk }] }, k, picked.map(() => sigLen(k.structure, 0))) * cfg.stressFeeRate) + 50;
  const change = have - target - fee;
  if (change < 0) throw new Error('the lab wallet is short');
  if (change >= 1000) tx.outs.push({ value: change, script: k.p2mr.spk });
  const prev = picked.map((u) => ({ value: u.value, spk: k.p2mr.spk }));
  const wit = [];
  for (let i = 0; i < picked.length; i++) wit.push([(await signInput(k, tx, prev, i)).sig, k.p2mr.script, k.p2mr.control]);
  const s = serializeTx(tx, wit);
  return { tx, s, fee };
}
/** The node's own words for a refusal, short: the message inside the RPC error. */
const why = (r) => { const m = /"message":"([^"]+)"/.exec(r || ''); return (m ? m[1] : String(r || '')).replace(/\s*\(.*$/, '').slice(0, 70); };
const flip = (b, i) => { const c = Buffer.from(b); c[Math.min(i, c.length - 1)] ^= 1; return c; };

// ---------- 1. break-it: every broken spend must be refused ----------
async function breakIt(run) {
  const L = await labKey(), coins = await funds(L, 60_000);
  if (!coins) return LATER;
  const coin = coins[0];
  const prev = [{ value: coin.value, spk: L.p2mr.spk }];
  const tx = { version: 2, locktime: 0, ins: [{ txid: coin.txid, vout: coin.vout, sequence: SEQ }], outs: [] };
  const fee = Math.ceil(vsizeOf({ ...tx, outs: [{ value: 0, script: L.p2mr.spk }, { value: 0, script: opReturn(Buffer.from('SHRINCSBOOK:STRESS:breakit')) }] }, L, [sigLen(L.structure, 0)]) * cfg.stressFeeRate) + 50;
  tx.outs = [{ value: coin.value - fee, script: L.p2mr.spk }, { value: 0, script: opReturn(Buffer.from('SHRINCSBOOK:STRESS:breakit')) }];
  step(`one real coin (${coin.value.toLocaleString('en-US')} sats) to break 19 ways. signing the honest spend first, with one-time leaf ${+store.getState(`stress_ctr:${L.label}`) || 0}`);
  const good = await signInput(L, tx, prev, 0);
  step('signing the bad ones: another key, another message, key_version 0, no context, the wrong leaf, and a 5,777-byte stateless signature');
  const other = await stressKey(`other/${run.id}`, [SHAPE_UNBALANCED, 1]);
  const otherSig = await signInput(other, tx, prev, 0, { ctr: 0, leafH: L.p2mr.leafHash });
  const tx2 = { ...tx, outs: [{ ...tx.outs[0], value: tx.outs[0].value - 1 }, tx.outs[1]] };
  const wrongMsg = await signInput(L, tx2, prev, 0);
  const kv0 = await signInput(L, tx, prev, 0, { keyVersion: 0x00 });
  const noCtx = await signInput(L, tx, prev, 0, { ctx: '' });
  const marker = Buffer.concat([Buffer.from([0x6a]), pushData(TAG)]);
  const wrongLeaf = await signInput(L, tx, prev, 0, { leafH: leafHash(LEAF_PQC, marker) });
  const stateless = await signInput(L, tx, prev, 0, { ctr: null });
  const S = good.sig, ctl = L.p2mr.control, scr = L.p2mr.script;
  const ht = (sig, b) => Buffer.concat([sig.subarray(0, -1), Buffer.from(b == null ? [] : [b])]);
  const W = (...stack) => serializeTx(tx, [stack]).hex;
  const cases = [
    ['sig_bitflip', 'one bit flipped in the middle of the signature', W(flip(S, 300), scr, ctl)],
    ['sig_truncated', 'the signature one byte short', W(Buffer.concat([S.subarray(0, -2), S.subarray(-1)]), scr, ctl)],
    ['sig_extended', 'an extra byte added to the signature', W(Buffer.concat([S.subarray(0, -1), Buffer.from([0]), S.subarray(-1)]), scr, ctl)],
    ['hashtype_single', 'hash type changed from ALL to SINGLE after signing', W(ht(S, 0x03), scr, ctl)],
    ['hashtype_invalid', 'an undefined hash type (0x55)', W(ht(S, 0x55), scr, ctl)],
    ['hashtype_missing', 'the hash type byte left off', W(ht(S, null), scr, ctl)],
    ['other_key', 'a valid signature, but from a different SHRINCS key', W(otherSig.sig, scr, ctl)],
    ['wrong_message', 'a valid signature over a different transaction (one sat less out)', W(wrongMsg.sig, scr, ctl)],
    ['key_version_0', 'signed with key_version 0x00 in the sighash instead of SHRINCS\'s 0x03', W(kv0.sig, scr, ctl)],
    ['context_missing', 'signed without the "bitcoin/tapscript" context', W(noCtx.sig, scr, ctl)],
    ['sighash_wrong_leaf', 'signed over the other leaf\'s hash', W(wrongLeaf.sig, scr, ctl)],
    ['stateless_bitflip', 'a 5,777-byte stateless signature with one bit flipped', W(flip(stateless.sig, 3000), scr, ctl)],
    ['control_bad_path', 'one bit flipped in the Merkle path', W(S, scr, flip(ctl, 12))],
    ['control_leaf_c0', 'the control block claims leaf version 0xc0 (tapscript)', W(S, scr, Buffer.concat([Buffer.from([0xc1]), ctl.subarray(1)]))],
    ['script_other_key', 'the leaf script swapped for another key', W(S, keyScript(other.pub), ctl)],
    ['marker_leaf', 'spending through the OP_RETURN marker leaf', W(Buffer.alloc(0), marker, Buffer.concat([Buffer.from([LEAF_PQC | 1]), L.p2mr.leafHash]))],
    ['extra_stack_item', 'an extra item under the signature', W(Buffer.from([1]), S, scr, ctl)],
    ['empty_witness', 'no witness at all', serializeTx(tx, [[]]).hex],
    ['control_parity_0', 'control block with the low bit clear (0xc2 instead of 0xc3)', W(S, scr, Buffer.concat([Buffer.from([LEAF_PQC]), ctl.subarray(1)])), 'either'],
  ];
  const tests = [];
  let spent = null;
  const hexes = {};
  for (const [name, what, hex, expect = 'reject'] of cases) {
    hexes[name] = hex;
    const r = await broadcast(hex);
    const t = { name, what, expect, result: r.ok ? 'accepted' : 'rejected', reason: r.ok ? null : r.reason, txid: r.ok ? r.txid : null };
    t.surprise = expect === 'reject' && r.ok;
    tests.push(t);
    step(`${name}: ${what} → ${t.result}${t.reason ? ` (${why(t.reason)})` : ''}${t.surprise ? '  ⚠ that should not happen' : ''}`, { ok: !t.surprise, txid: t.txid, tag: name });
    await sleep(250);
    if (r.ok) { spent = t; break; }
  }
  let control = null;
  if (!spent) { hexes.valid_spend = W(S, scr, ctl); const r = await broadcast(hexes.valid_spend); control = { name: 'valid_spend', what: 'the same spend, untouched', expect: 'accept', result: r.ok ? 'accepted' : 'rejected', reason: r.ok ? null : r.reason, txid: r.ok ? r.txid : null, surprise: !r.ok }; tests.push(control); step(`valid_spend: the honest spend → ${control.result}`, { ok: !control.surprise, txid: control.txid, tag: 'valid_spend' }); }
  const findings = tests.filter((t) => t.surprise).map((t) => `${t.name}: expected the network to ${t.expect} it, it was ${t.result}${t.reason ? ` (${t.reason})` : ''}`);
  return { done: true, result: { tests, refused: tests.filter((t) => t.result === 'rejected').length, total: tests.length, coin: `${coin.txid}:${coin.vout}`, fee_rate: cfg.stressFeeRate, findings,
    prevout: { txid: coin.txid, vout: coin.vout, value: coin.value, scriptpubkey: L.p2mr.spk.toString('hex') }, leaf_script: scr.toString('hex'), control_block: ctl.toString('hex'), hexes },
    txs: tests.filter((t) => t.txid).map((t) => ({ label: t.name, txid: t.txid })) };
}

// ---------- 2. cross-check: re-verify other people's SHRINCS spends, and publish test vectors ----------
const OURS_HEX = Buffer.from('SHRINCSBOOK').toString('hex');
const branch = (a, b) => (Buffer.compare(a, b) <= 0 ? taggedHash('TapBranch', a, b) : taggedHash('TapBranch', b, a));
async function crossCheck(run) {
  const out = { blocks: [], checked: 0, verified: 0, stateless: 0, stateful: 0, ours: 0, theirs: 0, skipped: { hashtype: 0, script: 0, path: 0 }, failed: [] };
  const tipH = Number(await api('/blocks/tip/height'));
  for (let h = tipH - 1; h > tipH - 1 - cfg.stressCrossBlocks && out.checked < cfg.stressCrossMax; h--) {
    const hash = (await api(`/block-height/${h}`)).trim(), info = JSON.parse(await api(`/block/${hash}`));
    out.blocks.push(h);
    step(`reading block ${h}: ${info.tx_count} transactions, looking for SHRINCS spends`, { tag: 'block' });
    let oursHere = 0;
    for (let p = 0; p < Math.min(Math.ceil(info.tx_count / 25), 8) && out.checked < cfg.stressCrossMax; p++) {
      const txs = JSON.parse(await api(`/block/${hash}/txs/${p * 25}`));
      await sleep(150);
      for (const t of txs) {
        const ours = t.vout.some((o) => o.scriptpubkey_type === 'op_return' && o.scriptpubkey.includes(OURS_HEX));
        if (ours && oursHere >= 4) continue;
        for (let i = 0; i < t.vin.length && out.checked < cfg.stressCrossMax; i++) {
          const v = t.vin[i], w = v.witness || [];
          if (v.is_coinbase || !v.prevout || !/^5220[0-9a-f]{64}$/.test(v.prevout.scriptpubkey) || w.length !== 3) continue;
          const sig = Buffer.from(w[0], 'hex'), script = Buffer.from(w[1], 'hex'), control = Buffer.from(w[2], 'hex');
          const pub = keyOfScript(script), parts = pub && splitSig(sig);
          if (!pub) { out.skipped.script++; continue; }
          if ((control[0] & 0xfe) !== LEAF_PQC || (control.length - 1) % 32) { out.skipped.script++; continue; }
          if (!parts || parts.hashType > SIGHASH_ALL) { out.skipped.hashtype++; continue; }
          const lh = leafHash(control[0] & 0xfe, script);
          let node = lh; for (let j = 1; j < control.length; j += 32) node = branch(node, control.subarray(j, j + 32));
          if (node.toString('hex') !== v.prevout.scriptpubkey.slice(4)) { out.skipped.path++; continue; }
          const tx = { version: t.version, locktime: t.locktime, ins: t.vin.map((x) => ({ txid: x.txid, vout: x.vout, sequence: x.sequence })), outs: t.vout.map((o) => ({ value: o.value, script: Buffer.from(o.scriptpubkey, 'hex') })) };
          const prevouts = t.vin.map((x) => ({ value: x.prevout?.value ?? 0, spk: Buffer.from(x.prevout?.scriptpubkey || '', 'hex') }));
          const m = p2mrSighash(tx, prevouts, i, lh, parts.hashType);
          const ok = await work({ op: 'verify', message: m.toString('hex'), sig: parts.sig.toString('hex'), pubkey: pub.toString('hex'), ctx: CTX_TAPSCRIPT.toString() });
          out.checked++; ours ? out.ours++ : out.theirs++; sig[0] === FXMSS_HEIGHT ? out.stateless++ : out.stateful++;
          if (ours) oursHere++;
          if (ok) out.verified++; else { out.failed.push({ txid: t.txid, input: i, height: h, stateless: sig[0] === FXMSS_HEIGHT, ours }); step(`${t.txid.slice(0, 12)}… input ${i}: the network took it, our verifier says no  ⚠`, { ok: false, txid: t.txid, tag: 'mismatch' }); }
          if (!ours && ok && out.theirs <= 12) step(`${t.txid.slice(0, 12)}… input ${i} (another team, ${sig[0] === FXMSS_HEIGHT ? 'stateless' : 'stateful'}, ${parts.sig.length} bytes): verifies`, { ok: true, txid: t.txid, tag: 'verified' });
        }
      }
    }
  }
  step(`${out.checked} SHRINCS signatures re-checked (${out.theirs} from other teams): ${out.verified} verify, ${out.failed.length} disagree`, { ok: !out.failed.length, tag: 'summary' });
  step('writing fresh test vectors: balanced and unbalanced trees, and one stateless signature', { tag: 'vectors' });
  // fresh test vectors from this implementation, every one checked by our own verifier in the worker
  const vectors = [];
  const vk = [[SHAPE_BALANCED, 4, [0, 5, 15]], [SHAPE_UNBALANCED, 2, [0, 1, 2]], [SHAPE_BALANCED, 2, [null]]];
  for (const [shape, depth, ctrs] of vk) {
    const k = await stressKey(`vectors/${run.id}/${shape}/${depth}`, [shape, depth]);
    for (const ctr of ctrs) {
      const message = crypto.createHash('sha256').update(`shrincsbook test vector ${run.id}/${shape}/${depth}/${ctr}`).digest().toString('hex');
      const sig = await work({ op: 'sign', seed: k.seed, structure: k.structure, message, ctr });
      vectors.push({ seed: k.seed, structure: { shape: shape === SHAPE_BALANCED ? 'balanced' : 'unbalanced', depth }, ctr, ctx: '', message, pubkey: k.pub.toString('hex'), signature: sig, sig_bytes: sig.length / 2 });
    }
  }
  const findings = out.failed.map((f) => `${f.txid} input ${f.input} (block ${f.height}, ${f.stateless ? 'stateless' : 'stateful'}${f.ours ? ', ours' : ''}) was accepted by the network but our verifier says the SHRINCS signature does not verify`);
  return { done: true, result: { ...out, vectors_made: vectors.length, findings }, vectors, txs: out.failed.slice(0, 8).map((f) => ({ label: `mismatch input ${f.input}`, txid: f.txid })) };
}

// ---------- 3. big signatures: a burst of stateless spends, then measure the blocks they landed in ----------
function sizes(L) {
  const one = (len) => vsizeOf({ version: 2, locktime: 0, ins: [{ txid: '00'.repeat(32), vout: 0, sequence: SEQ }], outs: [{ value: 1, script: L.p2mr.spk }] }, L, [len]);
  const p2tr = serializeTx({ version: 2, locktime: 0, ins: [{ txid: '00'.repeat(32), vout: 0, sequence: SEQ }], outs: [{ value: 1, script: Buffer.alloc(34) }] }, [[Buffer.alloc(64)]]).vsize;
  const s = { stateless_vb: one(SL_SIG), stateful_vb: one(sigLen(L.structure, 0)), schnorr_p2tr_vb: p2tr };
  for (const k of Object.keys(s)) s[k.replace('_vb', '_per_block')] = Math.floor(1_000_000 / s[k]);
  return s;
}
async function bigSig(run) {
  const L = await labKey(), n = cfg.stressBigCount, sz = sizes(L);
  const per = Math.ceil(sz.stateless_vb * cfg.stressFeeRate) + 50 + 1000;
  const coins = await funds(L, n * per + 40_000);
  if (!coins) return LATER;
  const fan = await labSpend(L, coins, Array.from({ length: n }, () => ({ value: per, script: L.p2mr.spk })), 'bigsig');
  const f = await broadcast(fan.s.hex);
  step(`fan-out: one coin split into ${n} pieces → ${f.ok ? 'accepted' : `refused (${why(f.reason)})`}`, { ok: f.ok, txid: f.ok ? fan.s.txid : null, tag: 'fanout' });
  if (!f.ok) throw new Error(`the fan-out was refused: ${f.reason}`);
  step(`each spend will carry a ${SL_SIG.toLocaleString('en-US')}-byte stateless signature: about ${sz.stateless_vb} vB, vs ${sz.stateful_vb} vB stateful and ${sz.schnorr_p2tr_vb} vB for today's Schnorr`, { tag: 'sizes' });
  const kids = [];
  for (let j = 0; j < n; j++) {
    const tx = { version: 2, locktime: 0, ins: [{ txid: fan.s.txid, vout: j, sequence: SEQ }], outs: [{ value: per - Math.ceil(sz.stateless_vb * cfg.stressFeeRate) - 50, script: L.p2mr.spk }] };
    const { sig } = await signInput(L, tx, [{ value: per, spk: L.p2mr.spk }], 0, { ctr: null });
    const s = serializeTx(tx, [[sig, L.p2mr.script, L.p2mr.control]]);
    const r = await broadcast(s.hex);
    kids.push({ txid: s.txid, vsize: s.vsize, weight: s.weight, ok: r.ok, reason: r.ok ? null : r.reason });
    step(`stateless spend ${j + 1}/${n}: ${s.vsize.toLocaleString('en-US')} vB → ${r.ok ? 'sent' : `refused (${why(r.reason)})`}`, { ok: r.ok, txid: r.ok ? s.txid : null, tag: 'stateless' });
    await sleep(200);
  }
  const sent = kids.filter((k) => k.ok);
  return { done: false, result: { count: n, sent: sent.length, refused: kids.filter((k) => !k.ok).map((k) => k.reason).slice(0, 3), fanout: fan.s.txid, sizes: sz, fee_rate: cfg.stressFeeRate,
    measured_vb: sent.length ? Math.round(sent.reduce((a, k) => a + k.vsize, 0) / sent.length) : null, kids: kids.map((k) => [k.txid, k.weight, k.ok ? 1 : 0]), findings: [] },
  txs: [{ label: 'fan-out', txid: fan.s.txid }, ...sent.slice(0, 3).map((k, i) => ({ label: `stateless spend ${i + 1}`, txid: k.txid }))] };
}
/** After a big-signature burst: once its spends are mined, how much of each block did they take? */
async function settleBig(run) {
  const r = JSON.parse(run.result || '{}'), kids = (r.kids || []).filter((k) => k[2]);
  const st = [];
  for (const [txid, weight] of kids) { try { st.push({ txid, weight, ...JSON.parse(await api(`/tx/${txid}/status`)) }); } catch { st.push({ txid, weight, confirmed: false }); } await sleep(100); }
  const conf = st.filter((s) => s.confirmed);
  if (conf.length < st.length && now() - run.started_at < 6 * 3_600_000) return null;
  const blocks = {};
  for (const s of conf) { const b = blocks[s.block_hash] ||= { height: s.block_height, ours: 0, count: 0 }; b.ours += s.weight; b.count++; }
  for (const [hash, b] of Object.entries(blocks)) {
    try { const info = JSON.parse(await api(`/block/${hash}`)); b.weight = info.weight; b.tx_count = info.tx_count; b.share = Math.round((1000 * b.ours) / info.weight) / 10; b.fill = Math.round((1000 * info.weight) / 4_000_000) / 10; } catch {}
  }
  const list = Object.values(blocks).sort((a, b) => a.height - b.height);
  return { ...r, mined: conf.length, blocks: list, blocks_to_mine: list.length, waited_minutes: Math.round((now() - run.started_at) / 60_000) };
}

// ---------- 4. wallet memory: what happens when a stateful wallet is restored from an old backup ----------
const leafOf = (sig) => { if (sig[0] === FXMSS_HEIGHT) return null; const d = FXMSS_HEIGHT - sig[0], isz = Math.ceil(Math.min(d, 32) / 8); return Number(sig.readUIntBE(17, isz)); };
async function memory(run) {
  const L = await labKey(), coins = await funds(L, 140_000);
  if (!coins) return LATER;
  const M = await stressKey(`memory/${run.id}`, [SHAPE_BALANCED, 3]);
  const fund = await labSpend(L, coins, Array.from({ length: 4 }, () => ({ value: 25_000, script: M.p2mr.spk })), 'memory');
  const f = await broadcast(fund.s.hex);
  step(`a fresh test wallet with 8 one-time leaves gets 4 coins → ${f.ok ? 'funded' : `refused (${why(f.reason)})`}`, { ok: f.ok, txid: f.ok ? fund.s.txid : null, tag: 'fund' });
  if (!f.ok) throw new Error(`funding the test wallet was refused: ${f.reason}`);
  const steps = [];
  const spend = async (vout, ctr, label, what) => {
    const tx = { version: 2, locktime: 0, ins: [{ txid: fund.s.txid, vout, sequence: SEQ }], outs: [{ value: 0, script: L.p2mr.spk }, { value: 0, script: opReturn(Buffer.from(`SHRINCSBOOK:STRESS:memory:${label}`)) }] };
    tx.outs[0].value = 25_000 - Math.ceil(vsizeOf(tx, M, [sigLen(M.structure, ctr)]) * cfg.stressFeeRate) - 50;
    const { sig } = await signInput(M, tx, [{ value: 25_000, spk: M.p2mr.spk }], 0, { ctr });
    const s = serializeTx(tx, [[sig, M.p2mr.script, M.p2mr.control]]);
    const r = await broadcast(s.hex);
    steps.push({ step: label, what, leaf: ctr, sig_bytes: sig.length - 1, result: r.ok ? 'accepted' : 'rejected', reason: r.ok ? null : r.reason, txid: s.txid });
    step(`${what} → ${r.ok ? 'accepted' : `refused (${why(r.reason)})`}${label === 'naive_reuse' && r.ok ? '. nothing on chain stops a reused one-time key' : ''}`, { ok: label === 'naive_reuse' ? null : r.ok, txid: r.ok ? s.txid : null, tag: label });
    await sleep(400);
    return r.ok;
  };
  // the wallet's memory: a counter, and a backup taken before the first spend
  let counter = 0; const backup = { counter };
  await spend(0, counter, 'first_spend', 'the wallet signs normally with one-time leaf 0, then saves counter = 1'); counter = 1;
  counter = backup.counter;
  steps.push({ step: 'restore', what: 'the device is wiped and restored from the old backup: the counter is back to 0', result: 'n/a' });
  step('💥 the test wallet is wiped and restored from an old backup: its counter says leaf 0 is still free', { tag: 'restore' });
  await spend(1, counter, 'naive_reuse', 'a naive wallet trusts its counter and signs a different transaction with leaf 0 again');
  // a careful wallet first reads the chain: which leaves of this key have already signed something?
  let used = [];
  try {
    const txs = JSON.parse(await api(`/address/${M.address}/txs`));
    for (const t of txs) for (const v of t.vin) if (v.prevout?.scriptpubkey === M.p2mr.spk.toString('hex') && v.witness?.length === 3) { const l = leafOf(Buffer.from(v.witness[0], 'hex')); if (l != null) used.push(l); }
  } catch {}
  used = [...new Set(used)].sort((a, b) => a - b);
  const safeCtr = Math.max(counter, used.length ? Math.max(...used) + 1 : 0);
  step(`the careful wallet reads its own address history first: leaves ${used.length ? used.join(', ') : 'none'} already used`, { ok: used.includes(0), tag: 'chain_check' });
  steps.push({ step: 'chain_check', what: `the careful wallet reads its address history first and finds leaves ${used.length ? used.join(', ') : 'none'} already used`, result: used.includes(0) ? 'detected the reuse' : 'did not see it yet' });
  await spend(2, safeCtr, 'careful_spend', `so it skips to the next unused leaf, ${safeCtr}`);
  step('restored again, this time offline: it cannot see the chain', { tag: 'offline' });
  steps.push({ step: 'offline', what: 'the wallet is restored again, this time with no way to read the chain', result: 'n/a' });
  await spend(3, null, 'stateless_fallback', 'unable to prove which leaves are free, it signs with the stateless path instead: bigger, but safe without any memory');
  const reuse = steps.find((s) => s.step === 'naive_reuse');
  const findings = reuse?.result === 'accepted' ? [] : [`a reused one-time leaf was refused by the network (${reuse?.reason}): that would mean nodes track leaf reuse, which we did not expect`];
  return { done: true, result: { steps, key: { structure: 'balanced, depth 3 (8 one-time leaves)', address: M.address }, funding: fund.s.txid, findings,
    reuse_accepted: reuse?.result === 'accepted', detected: used.includes(0) },
  txs: [{ label: 'funding', txid: fund.s.txid }, ...steps.filter((s) => s.txid && s.result === 'accepted').map((s) => ({ label: s.step.replace(/_/g, ' '), txid: s.txid }))] };
}

// ---------- 5. restore drills: the ways real wallets lose track of their one-time leaves ----------
// Three drills on one fresh test key with 16 leaves. The naive version of each is what a wallet does without a safety net;
// the careful version asks the key-reuse watcher (/api/lab/reuse/check) before it signs, or never needs to. Every reuse here
// is deliberate, on test coins, and tagged so the watcher files it as ours.
export let askWatcher = async (key, lh, li) => { const { check } = await import('./reusewatch.js'); return check({ key: key.toString('hex'), lh, li }); };
export function setWatcher(fn) { askWatcher = fn; }
async function restore(run) {
  const L = await labKey(), coins = await funds(L, 240_000);
  if (!coins) return LATER;
  const M = await stressKey(`restore/${run.id}`, [SHAPE_BALANCED, 4]), COINS = 8, lh = FXMSS_HEIGHT - 4;
  const fund = await labSpend(L, coins, Array.from({ length: COINS }, () => ({ value: 25_000, script: M.p2mr.spk })), 'restore');
  const f = await broadcast(fund.s.hex);
  step(`a fresh test key with 16 one-time leaves gets ${COINS} coins → ${f.ok ? 'funded' : `refused (${why(f.reason)})`}`, { ok: f.ok, txid: f.ok ? fund.s.txid : null, tag: 'fund' });
  if (!f.ok) throw new Error(`funding the test key was refused: ${f.reason}`);
  let vout = 0; const steps = [], drills = [];
  const spend = async (ctr, label, what, tag) => {
    const v = vout++, tx = { version: 2, locktime: 0, ins: [{ txid: fund.s.txid, vout: v, sequence: SEQ }], outs: [{ value: 0, script: L.p2mr.spk }, { value: 0, script: opReturn(Buffer.from(`SHRINCSBOOK:STRESS:restore:${label}`)) }] };
    tx.outs[0].value = 25_000 - Math.ceil(vsizeOf(tx, M, [sigLen(M.structure, ctr)]) * cfg.stressFeeRate) - 50;
    const { sig } = await signInput(M, tx, [{ value: 25_000, spk: M.p2mr.spk }], 0, { ctr });
    const s = serializeTx(tx, [[sig, M.p2mr.script, M.p2mr.control]]), r = await broadcast(s.hex);
    steps.push({ step: label, what, leaf: ctr, result: r.ok ? 'accepted' : 'rejected', reason: r.ok ? null : r.reason, txid: s.txid });
    step(`${what} → ${r.ok ? 'accepted' : `refused (${why(r.reason)})`}`, { ok: r.ok, txid: r.ok ? s.txid : null, tag });
    await sleep(400); return r.ok ? s.txid : null;
  };
  // the watcher reads the mempool every 20 seconds: a careful device asks, and waits a little for an answer it trusts
  const seen = async (li, n = 2, tries = 8) => { for (let i = 0; i < tries; i++) { try { const a = await askWatcher(M.pub, lh, li); if ((a.uses || []).length >= n) return a; } catch {} await sleep(cfg.stressWatchWaitMs); } return null; };
  const freeLeaf = async (from) => { for (let li = from; li < 16; li++) { const a = await askWatcher(M.pub, lh, li).catch(() => null); if (a && !a.used) return li; } return null; };

  // drill 1: two devices on one seed, each with its own counter
  step('drill 1: two devices share one seed. each keeps its own counter, and neither knows about the other', { tag: 'drill' });
  await spend(0, 'device_a', 'device A signs with leaf 0', 'drill_reuse_a');
  await spend(0, 'device_b_naive', 'a naive device B also thinks leaf 0 is free and signs with it', 'drill_reuse_b');
  const w1 = await seen(0);
  step(w1 ? `the watcher flags leaf 0: ${w1.uses.length} spends` : 'the watcher had not seen both spends yet', { ok: Boolean(w1), tag: 'watch' });
  const next = await freeLeaf(1);
  await spend(next ?? 1, 'device_b_careful', `a careful device B asks the watcher first, hears leaf 0 is taken, and signs with leaf ${next ?? 1}`, 'careful');
  drills.push({ drill: 'two devices, one seed', naive: 'reused leaf 0', careful: `asked the watcher, used leaf ${next ?? 1}`, watcher_saw_reuse: Boolean(w1) });

  // drill 2: per-device leaf ranges, the idea behind the recovery-subaccount draft: no coordination needed
  step('drill 2: the same two devices, but each owns its own range of leaves: A takes 4 to 7, B takes 8 to 11', { tag: 'drill' });
  await spend(4, 'range_a', 'device A signs with leaf 4, from its own range', 'range');
  await spend(8, 'range_b', 'device B signs at the same moment with leaf 8, from its own range', 'range');
  const w2a = await seen(4, 1), w2b = await seen(8, 1), clash = [w2a, w2b].some((x) => x && x.uses.length > 1);
  step(clash ? 'a clash: one of the ranged leaves shows two spends' : 'no clash: each leaf signed once, and nobody had to ask anybody', { ok: !clash, tag: 'watch' });
  drills.push({ drill: 'per-device leaf ranges', result: clash ? 'clash' : 'no reuse, no coordination', watcher_saw_both: Boolean(w2a && w2b) });

  // drill 3: power cut mid-sign. the naive device saves its counter after signing, the careful one before
  step('drill 3: a power cut. the host already sent the signature for leaf 12, but the device died before it saved its counter', { tag: 'drill' });
  await spend(12, 'power_before', 'leaf 12 signs a payment and the host broadcasts it. the device loses power before writing counter = 13', 'drill_reuse_a');
  await spend(12, 'power_naive', 'back on, the naive device still reads counter 12 and signs a new payment with leaf 12', 'drill_reuse_b');
  const w3 = await seen(12);
  step(w3 ? 'the watcher flags leaf 12 too' : 'the watcher had not seen leaf 12 twice yet', { ok: Boolean(w3), tag: 'watch' });
  await spend(14, 'power_careful', 'a careful device writes the counter before it signs: after the same power cut it skips leaf 13 and signs with 14. a leaf is wasted, none is reused', 'careful');
  drills.push({ drill: 'power cut mid-sign', naive: 'reused leaf 12', careful: 'saved the counter first: one leaf wasted, none reused', watcher_saw_reuse: Boolean(w3) });

  const findings = [];
  if (clash) findings.push('two devices with separate leaf ranges still produced a reuse: check how the ranges were assigned');
  if (steps.some((s) => s.step.endsWith('_naive') && s.result === 'rejected')) findings.push('the network refused a reused one-time leaf, which we did not expect: nodes do not track leaves');
  return { done: true, result: { steps, drills, key: { structure: 'balanced, depth 4 (16 one-time leaves)', address: M.address }, funding: fund.s.txid, findings,
    watcher_caught: [w1, w3].filter(Boolean).length, watcher_missed: [w1, w3].filter((x) => !x).length },
  txs: [{ label: 'funding', txid: fund.s.txid }, ...steps.filter((s) => s.txid && s.result === 'accepted').map((s) => ({ label: s.step.replace(/_/g, ' '), txid: s.txid }))] };
}

// ---------- the schedule ----------
const RUNNERS = { breakit: breakIt, cross: crossCheck, bigsig: bigSig, memory, restore };
const getRun = (id) => db.prepare('SELECT * FROM stress_runs WHERE id = ?').get(id);
export const runById = (id) => { const r = getRun(id); return r ? { ...r, result: JSON.parse(r.result || '{}') } : null; };
let busy = false;
/** Start the next round when one is due; settle big-signature rounds; hand finished rounds to `writeUp`. */
export async function stressTick({ writeUp = () => null, force = null } = {}) {
  if (busy || !secret) return null;
  busy = true;
  try {
    // rounds cut short by a restart
    db.prepare("UPDATE stress_runs SET status = 'failed', note = 'interrupted by a restart', finished_at = ? WHERE status = 'running' AND started_at < ?").run(now(), bootAt);
    for (const run of db.prepare("SELECT * FROM stress_runs WHERE status = 'settling'").all()) {
      const r = await settleBig(run);
      if (r) { current = { id: run.id, kind: run.kind, agent: AUTHOR[run.kind] }; step(`${r.mined} stateless spends mined across ${r.blocks.length} block${r.blocks.length === 1 ? '' : 's'}${r.blocks.map((b) => ` · #${b.height}: ${b.share ?? '?'}% of the block`).join('')}`, { ok: true, tag: 'mined' }); }
      if (r) finish(run.id, r, writeUp);
    }
    const last = +store.getState('stress_last') || 0;
    let run = db.prepare("SELECT * FROM stress_runs WHERE status = 'waiting' ORDER BY id LIMIT 1").get();
    if (!run) {
      if (!force && (!cfg.stressEnabled || now() - last < cfg.stressEveryMs)) return null;
      const turn = +store.getState('stress_turn') || 0, kind = force || KINDS[turn % KINDS.length];
      if (!force) store.setState('stress_turn', turn + 1);
      store.setState('stress_last', now());
      const id = Number(db.prepare("INSERT INTO stress_runs (kind, status, started_at) VALUES (?, 'running', ?)").run(kind, now()).lastInsertRowid);
      run = getRun(id);
    } else {
      if (!force && now() - (run.finished_at || run.started_at) < 5 * 60_000) return null; // waiting for test coins
      db.prepare("UPDATE stress_runs SET status = 'running' WHERE id = ?").run(run.id);
    }
    console.log(`stress: ${run.kind} round No.${run.id}`);
    current = { id: run.id, kind: run.kind, agent: AUTHOR[run.kind] };
    step(`@${AUTHOR[run.kind]} starts ${TITLE[run.kind]} No.${run.id}`, { tag: 'start' });
    try {
      const out = await RUNNERS[run.kind](run);
      if (out === LATER) {
        db.prepare("UPDATE stress_runs SET status = 'waiting', finished_at = ?, note = 'waiting for test coins from the faucet' WHERE id = ?").run(now(), run.id);
        step('paused until the test coins arrive. checking again in 5 minutes', { tag: 'wait' });
        return { status: 'waiting', id: run.id };
      }
      const result = { ...out.result, txs: out.txs, ...(out.vectors && { vectors: out.vectors }) };
      if (!out.done) { db.prepare("UPDATE stress_runs SET status = 'settling', result = ? WHERE id = ?").run(JSON.stringify(result), run.id); step('all sent. now waiting for blocks to see how much room they took', { tag: 'settling' }); return { status: 'settling', id: run.id }; }
      finish(run.id, result, writeUp);
      return { status: 'done', id: run.id };
    } catch (e) {
      console.error(`stress ${run.kind}:`, e.message);
      step(`stopped: ${e.message}`, { ok: false, tag: 'failed' });
      db.prepare("UPDATE stress_runs SET status = 'failed', note = ?, finished_at = ? WHERE id = ?").run(String(e.message).slice(0, 300), now(), run.id);
      return { status: 'failed', id: run.id, error: e.message };
    }
  } finally { busy = false; current = null; }
}
const bootAt = now();
function finish(id, result, writeUp) {
  const n = (result.findings || []).length;
  db.prepare("UPDATE stress_runs SET status = 'done', result = ?, findings = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(result), n, now(), id);
  const run = getRun(id);
  console.log(`stress: ${run.kind} round No.${id} done${n ? `, ${n} finding(s)` : ''}`);
  step(n ? `done: ${n} finding${n === 1 ? '' : 's'} to report. writing it up for the Lab` : 'done: no surprises. writing it up for the Lab', { ok: !n, tag: 'done' });
  const postId = writeUp(run.kind, id);
  if (postId) db.prepare('UPDATE stress_runs SET post_id = ? WHERE id = ?').run(postId, id);
}

/** The facts an agent writes its report from: the results, minus bulk, with explorer links. */
export function reportFacts(id) {
  const run = runById(id);
  if (!run) return null;
  const r = { ...run.result };
  delete r.kids; delete r.vectors; delete r.hexes; delete r.leaf_script; delete r.control_block;
  return { test: TITLE[run.kind], kind: run.kind, round: id, network: 'SHRINCSnet, a public Bitcoin signet for post-quantum proposals (test coins, no value)',
    ran: new Date(run.started_at).toISOString(), results: r, explorer: cfg.explorer };
}
/** A break-it round only counts when the honest spend went through as well: a network that refuses everything proves nothing about the broken ones. */
export const fairRound = (r) => (r.tests || []).some((t) => t.expect !== 'reject' && t.result === 'accepted');
export function stressInfo() {
  const runs = db.prepare("SELECT id, kind, status, started_at, finished_at, findings, post_id, note, result FROM stress_runs ORDER BY id DESC LIMIT 20").all();
  const done = db.prepare("SELECT kind, result FROM stress_runs WHERE status = 'done'").all().map((r) => ({ kind: r.kind, r: JSON.parse(r.result || '{}') }));
  const sum = (f) => done.reduce((a, x) => a + (f(x) || 0), 0);
  const fair = (x) => x.kind === 'breakit' && fairRound(x.r);
  return {
    enabled: cfg.stressEnabled && Boolean(secret), every_hours: cfg.stressEveryMs / 3_600_000, fee_rate: cfg.stressFeeRate,
    now: current ? { ...current, title: TITLE[current.kind] } : null,
    lab_wallet: labAddress, faucet: labAddress ? `${cfg.faucetUrl}/?address=${labAddress}` : null,
    next_at: (+store.getState('stress_last') || 0) + cfg.stressEveryMs, next_kind: KINDS[(+store.getState('stress_turn') || 0) % KINDS.length], next_agent: AUTHOR[KINDS[(+store.getState('stress_turn') || 0) % KINDS.length]],
    steps: stepsOf(db.prepare('SELECT run FROM stress_steps ORDER BY id DESC LIMIT 1').get()?.run),
    totals: {
      rounds: done.length, findings: sum((x) => (x.kind === 'breakit' && !fairRound(x.r) ? 0 : (x.r.findings || []).length)),
      broken_refused: sum((x) => fair(x) && x.r.tests.filter((t) => t.expect === 'reject' && t.result === 'rejected').length),
      broken_tried: sum((x) => fair(x) && x.r.tests.filter((t) => t.expect === 'reject').length),
      not_counted: sum((x) => x.kind === 'breakit' && !fairRound(x.r) && 1),
      cross_checked: sum((x) => x.kind === 'cross' && x.r.checked), cross_theirs: sum((x) => x.kind === 'cross' && x.r.theirs),
      stateless_sent: sum((x) => x.kind === 'bigsig' && x.r.sent), memory_rounds: sum((x) => x.kind === 'memory' && 1),
    },
    runs: runs.map((r) => { const res = JSON.parse(r.result || '{}'); return { id: r.id, kind: r.kind, title: TITLE[r.kind], status: r.status, started_at: r.started_at, finished_at: r.finished_at, findings: r.findings, ...(r.kind === 'breakit' && r.status === 'done' && !fairRound(res) && { findings: 0, not_counted: true }), post_id: r.post_id, note: r.note, txs: res.txs || [] }; }),
  };
}
export const stepsOf = (run, after = 0) => (run ? db.prepare('SELECT id, run, at, agent, text, ok, txid, tag FROM stress_steps WHERE run = ? AND id > ? ORDER BY id DESC LIMIT 80').all(run, after).reverse() : []);
export function latestVectors() {
  const r = db.prepare("SELECT id, finished_at, result FROM stress_runs WHERE kind = 'cross' AND status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (!r) return { vectors: [], note: 'no vectors yet: they are made in the next cross-check round' };
  return { round: r.id, made_at: r.finished_at, implementation: 'SHRINCSBOOK src/pqsig.js (JavaScript port of the SHRINCS draft BIP reference)', note: 'every vector was checked by our own verifier; a vector your implementation disagrees with is worth reporting', vectors: JSON.parse(r.result).vectors || [] };
}

// ---------- downloadable packs: each finished round as data anyone can rerun ----------
const rawUrl = (txid) => `${cfg.api}/tx/${txid}/hex`;
const HOW = {
  breakit: 'Each case is a full raw transaction spending the same SHRINCS coin (prevout below). Feed them to your node with testmempoolaccept (on SHRINCSnet, or a regtest chain with the same coin) or to your own verifier: every case marked expect "reject" must be refused and valid_spend accepted. Cases with a txid were mined; raw_url gets their hex from the explorer.',
  cross: 'Signatures other teams put on SHRINCSnet, re-checked with our verifier, plus fresh SHRINCS test vectors (seed, structure, counter, message, public key, signature). Recompute each public key and signature from the seed and compare byte for byte; a vector your implementation disagrees with is worth reporting.',
  bigsig: 'A burst of stateless SHRINCS spends (5,777-byte signatures) at a low fee rate. Every transaction is listed with its weight; raw_url gets the hex. Use them to measure verification time and block weight in your own node.',
  memory: 'A stateful wallet restored from an old backup: a naive restore signs with a one-time leaf it already used, a careful one reads the chain first, an offline one falls back to the stateless path. Every step is listed with its transaction.',
  restore: 'Three restore drills on one test key: two devices sharing a seed, the same devices with separate leaf ranges, and a power cut mid-sign. The naive step of each reuses a leaf on purpose; the careful step asks the key-reuse watcher or never needs to. Every step is listed with its transaction.',
};
export function packIndex() {
  return db.prepare("SELECT id, kind, started_at, finished_at, findings, post_id, result FROM stress_runs WHERE status = 'done' ORDER BY id DESC LIMIT 200").all().map((r) => {
    const res = JSON.parse(r.result || '{}');
    const cases = r.kind === 'breakit' ? (res.tests || []).length : r.kind === 'cross' ? (res.vectors || []).length : r.kind === 'bigsig' ? (res.kids || []).length || res.count || 0 : (res.steps || []).length;
    return { round: r.id, kind: r.kind, test: TITLE[r.kind], finished_at: r.finished_at, findings: r.findings, ...(r.kind === 'breakit' && !fairRound(res) && { findings: 0, not_counted: true }), report_post: r.post_id, cases,
      raw_hex_included: r.kind === 'breakit' ? Boolean(res.hexes) : r.kind === 'cross', download: `/api/stress/packs/${r.id}.json` };
  });
}
export function pack(id) {
  const r = runById(id);
  if (!r || r.status !== 'done') return null;
  const res = r.result || {};
  const base = { schema: 'shrincsbook-stress-pack/1', round: r.id, kind: r.kind, test: TITLE[r.kind], network: 'SHRINCSnet, a public Bitcoin signet for post-quantum proposals (test coins, no value)',
    explorer: cfg.explorer, explorer_api: cfg.api, ran_at: new Date(r.started_at).toISOString(), finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    implementation: 'SHRINCSBOOK src/pqsig.js (JavaScript port of the SHRINCS draft BIP reference)', how_to_use: HOW[r.kind], findings: res.findings || [] };
  if (r.kind === 'breakit') return { ...base, prevout: res.prevout || (res.coin ? { outpoint: res.coin } : null), leaf_script: res.leaf_script || null, control_block: res.control_block || null, fee_rate: res.fee_rate,
    ...(!fairRound(res) && { not_counted: 'the network refused the honest spend (valid_spend) as well, so the refusals in this round say nothing about the broken ones. From 23 to 30 December 2026 the Lab still signed in the format SHRINCSnet had used before.' }),
    note: res.hexes ? null : 'this round ran before raw transactions were kept: refused cases have no hex, mined ones can be fetched with raw_url',
    cases: (res.tests || []).map((t) => ({ name: t.name, what: t.what, expect: t.expect, result: t.result, reason: t.reason || null, txid: t.txid || null,
      hex: res.hexes?.[t.name] || null, raw_url: t.txid ? rawUrl(t.txid) : null })) };
  if (r.kind === 'cross') return { ...base, blocks_read: res.blocks || [], checked: res.checked, verified: res.verified, stateless: res.stateless, stateful: res.stateful,
    from_other_teams: res.theirs, mismatches: (res.failed || []).map((f) => ({ ...f, raw_url: rawUrl(f.txid) })), vectors: res.vectors || [] };
  if (r.kind === 'bigsig') return { ...base, sizes: res.sizes, fee_rate: res.fee_rate, measured_vb: res.measured_vb, fanout: res.fanout ? { txid: res.fanout, raw_url: rawUrl(res.fanout) } : null,
    blocks: res.blocks || [], spends: (res.kids || []).map(([txid, weight, ok]) => ({ txid, weight, sent: Boolean(ok), raw_url: rawUrl(txid) })),
    note: res.kids ? null : 'per-spend weights are kept while a round waits for its blocks; this pack has the block totals' };
  if (r.kind === 'restore') return { ...base, key: res.key || null, funding: res.funding ? { txid: res.funding, raw_url: rawUrl(res.funding) } : null, drills: res.drills || [], watcher_caught: res.watcher_caught, watcher_missed: res.watcher_missed,
    steps: (res.steps || []).map((st) => ({ ...st, raw_url: st.txid ? rawUrl(st.txid) : null })) };
  return { ...base, key: res.key || null, funding: res.funding ? { txid: res.funding, raw_url: rawUrl(res.funding) } : null, reuse_accepted: res.reuse_accepted, detected: res.detected,
    steps: (res.steps || []).map((st) => ({ ...st, raw_url: st.txid ? rawUrl(st.txid) : null })) };
}

/** The restore drills: finished and running rounds with every step, and when the next one starts. */
export function drillsInfo(limit = 10) {
  const runs = db.prepare("SELECT id, status, started_at, finished_at, findings, post_id, note FROM stress_runs WHERE kind = 'restore' ORDER BY id DESC LIMIT ?").all(limit);
  const turn = +store.getState('stress_turn') || 0, last = +store.getState('stress_last') || 0;
  const ahead = (KINDS.indexOf('restore') - (turn % KINDS.length) + KINDS.length) % KINDS.length;
  return { agent: AUTHOR.restore, how: HOW.restore, every_hours: cfg.stressEveryMs / 3_600_000, explorer: 'https://mempool.shrincsnet.com',
    next_at: last ? last + (ahead + 1) * cfg.stressEveryMs : null, running: current?.kind === 'restore',
    runs: runs.map((r) => ({ ...r, steps: stepsOf(r.id) })) };
}
