// The cross-check: the Lab's SHRINCS code (pqsig.js) against the SHRINCS BIP reference code, on the reference's own
// test vectors and on 40 random cases the reference produced (vectors/shrincs-ref). Same public keys, same signature
// bytes, same verdict on tampered signatures. It runs in a worker thread, once after a start and then daily, because
// building the trees takes a minute or two of CPU.
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import * as store from './db.js';

const DIR = new URL('../vectors/shrincs-ref/', import.meta.url);
export const FILES = ['keygen.csv', 'signatures_valid.csv', 'random.csv', 'random.py', 'README.md'];
export const file = (name) => (FILES.includes(name) ? readFileSync(new URL(name, DIR)) : null);
const csv = (name) => { const [h, ...rows] = readFileSync(new URL(name, DIR), 'utf8').trim().split(/\r?\n/); const k = h.split(','); return rows.map((r) => Object.fromEntries(r.split(',').map((v, i) => [k[i], v]))); };

/** The check itself (also what the worker runs). limit: only the first n random cases. */
export async function compare({ limit = Infinity } = {}) {
  const { Shrincs, shrincsVerify } = await import('./pqsig.js');
  const H = (x) => Buffer.from(x || '', 'hex'), out = { keygen: [0, 0], signatures: [0, 0], random: [0, 0], tampered: [0, 0], differences: [] };
  const add = (k, ok, what) => { out[k][1]++; if (ok) out[k][0]++; else out.differences.push(what); };
  for (const v of csv('keygen.csv')) { const s = H(v.structure); let K = null; try { K = new Shrincs(H(v.seed), [s[0], s[1]]); } catch {} add('keygen', K && K.pubkey.equals(H(v.pubkey)) && K.seckey.equals(H(v.seckey)), `keygen, structure ${v.structure}`); }
  const keys = new Map();
  for (const [i, v] of csv('signatures_valid.csv').entries()) {
    const sk = H(v.seckey); let ok = false;
    try { if (!keys.has(v.seckey)) keys.set(v.seckey, new Shrincs(sk.subarray(0, 48), [sk[64], sk[65]])); const sig = keys.get(v.seckey).sign(H(v.message), H(v.ctx), v.state_ctr === '' ? null : +v.state_ctr, v.opt_rand ? H(v.opt_rand) : null);
      ok = sig.equals(H(v.signature)) && shrincsVerify(H(v.message), H(v.signature), H(v.ctx), H(v.pubkey)); } catch {}
    add('signatures', ok, `reference signature ${i + 1}`);
  }
  for (const [i, v] of csv('random.csv').slice(0, limit).entries()) {
    const s = H(v.structure); let ok = false, tam = false;
    try { const K = new Shrincs(H(v.seed), [s[0], s[1]]), sig = K.sign(H(v.message), H(v.ctx), v.state_ctr === '' ? null : +v.state_ctr, v.opt_rand ? H(v.opt_rand) : null);
      ok = K.pubkey.equals(H(v.pubkey)) && sig.equals(H(v.signature)) && shrincsVerify(H(v.message), H(v.signature), H(v.ctx), H(v.pubkey));
      tam = shrincsVerify(H(v.message), H(v.tampered), H(v.ctx), H(v.pubkey)) === (v.tampered_verifies === '1'); } catch {}
    add('random', ok, `random case ${i + 1} (structure ${v.structure}, leaf ${v.state_ctr || 'stateless'})`); add('tampered', tam, `tampered case ${i + 1}: verifiers disagree`);
  }
  return { ...out, matches: out.differences.length === 0, reference: 'github.com/SHRINCS/shrincs-bip, commit 996038b (CC0-1.0 OR MIT)', ours: 'src/pqsig.js' };
}
let running = false;
/** Run it in a worker and keep the result. */
export function run() {
  if (running) return; running = true;
  const w = new Worker(`import('${new URL('./crosscheck.js', import.meta.url).href}').then(async (m) => { const r = await m.compare(); (await import('node:worker_threads')).parentPort.postMessage(r); });`, { eval: true, env: { ...process.env, DB_PATH: ':memory:' } });
  w.once('message', (r) => { store.setState('crosscheck', JSON.stringify({ ...r, ran_at: Date.now() })); console.log(`crosscheck: ${r.matches ? 'matches the reference on every case' : `${r.differences.length} differences from the reference`}`); });
  w.once('error', (e) => console.error('crosscheck:', e.message));
  w.once('exit', () => { running = false; });
}
export function info() { try { return JSON.parse(store.getState('crosscheck') || 'null'); } catch { return null; } }
