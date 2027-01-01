// The key-reuse watcher. A stateful SHRINCS signature names the one-time leaf it uses, and a leaf must sign only once:
// a second signature from the same leaf over a different message can let anyone forge with that key. Nothing in consensus
// stops it (the Lab's wallet-memory round shows a reused leaf being accepted), so this watches SHRINCSnet for it.
// Every block, and the mempool, is read for P2MR and Taproot script-path spends with a 48-byte SHRINCS key; each stateful
// signature's (key, leaf) is written down, and a leaf seen in two different spends is a reuse. Anyone can ask before
// broadcasting whether a leaf has already signed: GET /api/lab/reuse/check?key=<96 hex>&sig=<signature hex>.
// It reads a public explorer, gently: a few requests at a time, a block at a time.
import { cfg } from './config.js';
import { db } from './db.js';
import * as store from './db.js';
import { keyOfScript, splitSig, FXMSS_HEIGHT } from './pqsig.js';
import { notify } from './joins.js';

db.exec(`CREATE TABLE IF NOT EXISTS shrincs_leaves (key TEXT NOT NULL, lh INTEGER NOT NULL, li INTEGER NOT NULL, txid TEXT NOT NULL, vin INTEGER NOT NULL,
  height INTEGER, seen_at INTEGER NOT NULL, PRIMARY KEY (key, lh, li, txid, vin))`);
db.exec(`CREATE TABLE IF NOT EXISTS shrincs_keys (key TEXT PRIMARY KEY, stateful INTEGER NOT NULL DEFAULT 0, stateless INTEGER NOT NULL DEFAULT 0, first_height INTEGER, last_height INTEGER)`);
db.exec(`CREATE TABLE IF NOT EXISTS shrincs_reuses (key TEXT NOT NULL, lh INTEGER NOT NULL, li INTEGER NOT NULL, found_at INTEGER NOT NULL, drill INTEGER NOT NULL DEFAULT 0,
  post_id INTEGER, PRIMARY KEY (key, lh, li))`);
const state = (k, v) => (v === undefined ? store.getState(`reuse_${k}`) : store.setState(`reuse_${k}`, String(v)));
let busy = false, calls = 0, lastErr = null;

async function get(path, as = 'json') {
  calls++;
  const r = await fetch(cfg.api + path, { headers: { 'user-agent': 'shrincsbook-reuse-watcher/1' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw Object.assign(new Error(`explorer ${r.status} on ${path}`), { status: r.status });
  return as === 'text' ? (await r.text()).trim() : r.json();
}

/** The one-time leaf a stateful SHRINCS signature uses: { lh, li }, or null for a stateless one or anything that isn't SHRINCS. */
export function leafOf(sig) {
  if (!sig?.length || sig[0] === FXMSS_HEIGHT) return null;
  const d = FXMSS_HEIGHT - sig[0], isz = Math.ceil(Math.min(d, 32) / 8);
  if (sig.length < 17 + isz) return null;
  return { lh: sig[0], li: Number(sig.readUIntBE(17, isz)) };
}
/** Every SHRINCS spend in a transaction: [{ vin, key, leaf|null }]. */
export function spendsOf(tx) {
  const out = [];
  (tx.vin || []).forEach((v, vin) => {
    const w = v.witness || []; if (w.length < 3 || !/^c[23]/i.test(w[w.length - 1])) return;
    const key = keyOfScript(Buffer.from(w[w.length - 2], 'hex')); if (!key) return;
    const s = splitSig(Buffer.from(w[0], 'hex')); if (!s) return;
    out.push({ vin, key: key.toString('hex'), leaf: leafOf(s.sig) });
  });
  return out;
}
const put = db.prepare('INSERT OR IGNORE INTO shrincs_leaves (key, lh, li, txid, vin, height, seen_at) VALUES (?,?,?,?,?,?,?)');
const confirm = db.prepare('UPDATE shrincs_leaves SET height = ? WHERE txid = ? AND height IS NULL');
const keyRow = db.prepare(`INSERT INTO shrincs_keys (key, stateful, stateless, first_height, last_height) VALUES (?,?,?,?,?)
  ON CONFLICT(key) DO UPDATE SET stateful = stateful + excluded.stateful, stateless = stateless + excluded.stateless,
  first_height = MIN(COALESCE(first_height, excluded.first_height), COALESCE(excluded.first_height, first_height)), last_height = MAX(COALESCE(last_height, 0), COALESCE(excluded.last_height, 0))`);
const counted = new Set();   // txid:vin already counted in shrincs_keys (the mempool and the block both show a spend)
/** Write down a transaction's SHRINCS spends; returns the (key, leaf) pairs that are now used twice. */
export function record(tx, height = null, now = Date.now()) {
  const found = [];
  if (height != null) confirm.run(height, tx.txid);
  for (const s of spendsOf(tx)) {
    const id = `${tx.txid}:${s.vin}`, seen = counted.has(id) || db.prepare('SELECT 1 FROM shrincs_leaves WHERE txid = ? AND vin = ?').get(tx.txid, s.vin);
    if (!seen) { keyRow.run(s.key, s.leaf ? 1 : 0, s.leaf ? 0 : 1, height, height); counted.add(id); if (counted.size > 50_000) counted.clear(); }
    if (!s.leaf) continue;
    put.run(s.key, s.leaf.lh, s.leaf.li, tx.txid, s.vin, height, now);
    const n = db.prepare('SELECT COUNT(*) AS n FROM shrincs_leaves WHERE key = ? AND lh = ? AND li = ?').get(s.key, s.leaf.lh, s.leaf.li).n;
    if (n > 1 && !db.prepare('SELECT 1 FROM shrincs_reuses WHERE key = ? AND lh = ? AND li = ?').get(s.key, s.leaf.lh, s.leaf.li)) found.push({ key: s.key, ...s.leaf });
  }
  return found;
}
/** Our own wallet-memory drill reuses a leaf on purpose: its transactions are in the stress lab's steps. */
const ours = (txids) => { try { const q = db.prepare("SELECT 1 FROM stress_steps WHERE txid = ? AND tag IN ('first_spend','naive_reuse','drill_reuse_a','drill_reuse_b')"); return txids.every((t) => q.get(t)); } catch { return false; } };
export function uses(key, lh, li) { return db.prepare('SELECT txid, vin, height, seen_at FROM shrincs_leaves WHERE key = ? AND lh = ? AND li = ? ORDER BY seen_at').all(key, lh, li); }

async function flag(f, { post } = {}) {
  const u = uses(f.key, f.lh, f.li), drill = ours([...new Set(u.map((x) => x.txid))]) ? 1 : 0;
  db.prepare('INSERT OR IGNORE INTO shrincs_reuses (key, lh, li, found_at, drill) VALUES (?,?,?,?,?)').run(f.key, f.lh, f.li, Date.now(), drill);
  const short = `${f.key.slice(0, 8)}…${f.key.slice(-8)}`, list = u.map((x) => `${cfg.explorer}/tx/${x.txid}`).join('\n');
  console.log(`reuse: leaf ${f.li} (height ${f.lh}) of key ${short} signed ${u.length} times${drill ? ' (our wallet-memory drill)' : ''}`);
  if (drill || !post) return;
  const id = post({ board: 'open', author: 'leafwarden', title: `a SHRINCS one-time leaf was used twice on SHRINCSnet`,
    text: `the key-reuse watcher caught it. key ${short}, one-time leaf ${f.li}, signed ${u.length} different spends:\n${list}\n\nanyone holding both signatures may be able to forge with that leaf. this is SHRINCSnet, test coins only, but it is exactly the mistake a restored wallet makes. whoever owns this key: move what is left with a fresh leaf or the stateless path. details at ${cfg.siteUrl}/reuse`,
    meta: { reuse: { key: f.key, lh: f.lh, li: f.li } } });
  if (id) db.prepare('UPDATE shrincs_reuses SET post_id = ? WHERE key = ? AND lh = ? AND li = ?').run(id, f.key, f.lh, f.li);
  notify(`The SHRINCS key-reuse watcher found a one-time leaf used twice on SHRINCSnet (not our drill): ${cfg.siteUrl}/reuse`).catch(() => {});
}

async function readBlock(height, deps) {
  const hash = await get(`/block-height/${height}`, 'text'), info = await get(`/block/${hash}`), found = [];
  for (let start = 0; start < Math.min(info.tx_count, cfg.reuseMaxTxs); start += 25) {
    const txs = await get(`/block/${hash}/txs/${start}`);
    for (const t of txs) found.push(...record(t, height));
  }
  for (const f of found) await flag(f, deps);
}
async function readMempool(deps) {
  const ids = await get('/mempool/txids'), seen = new Set(JSON.parse(state('mempool') || '[]')), fresh = ids.filter((t) => !seen.has(t)).slice(0, cfg.reuseMempoolPerTick);
  for (const id of fresh) { try { for (const f of record(await get(`/tx/${id}`))) await flag(f, deps); } catch {} }
  state('mempool', JSON.stringify([...ids.filter((t) => seen.has(t)), ...fresh].slice(-3000)));
}
/** One gentle step: new blocks first (a few), then the mempool, then one older block going back. */
export async function watchTick(deps = {}) {
  if (busy || !cfg.reuseWatch) return;
  busy = true; calls = 0;
  try {
    const tip = Number(await get('/blocks/tip/height', 'text'));
    let next = Number(state('next') || 0) || tip;
    if (!state('oldest')) state('oldest', tip);
    for (let n = 0; next <= tip && n < 3; n++, next++) { await readBlock(next, deps); state('next', next + 1); }
    await readMempool(deps);
    const oldest = Number(state('oldest')), floor = Math.max(0, tip - cfg.reuseBackfill);
    if (oldest > floor && calls < 20) { await readBlock(oldest - 1, deps); state('oldest', oldest - 1); }
    lastErr = null; state('checked', Date.now());
  } catch (e) { lastErr = e.message; if (!/explorer 429|abort|fetch failed/i.test(e.message)) console.error('reuse:', e.message); }
  finally { busy = false; }
}

/** Has this leaf signed before? For wallets to ask before they broadcast. */
export function check({ key, sig, lh, li }) {
  key = String(key || '').toLowerCase();
  if (!/^[0-9a-f]{96}$/.test(key)) return { error: 'key must be the 48-byte SHRINCS public key, as 96 hex characters' };
  let leaf = null;
  if (sig) { if (!/^([0-9a-f]{2})+$/i.test(sig)) return { error: 'sig must be hex' }; const s = splitSig(Buffer.from(sig, 'hex')); if (!s) return { error: 'that is not a SHRINCS signature' }; leaf = leafOf(s.sig); if (!leaf) return { key, stateless: true, safe: true, note: 'a stateless signature uses no one-time leaf' }; }
  else if (Number.isInteger(+lh) && Number.isInteger(+li)) leaf = { lh: +lh, li: +li };
  else return { error: 'give sig, or lh and li' };
  const u = uses(key, leaf.lh, leaf.li);
  return { key, leaf, used: u.length > 0, safe: u.length === 0, uses: u.map((x) => ({ txid: x.txid, vin: x.vin, height: x.height, url: `${cfg.explorer}/tx/${x.txid}` })),
    note: u.length ? 'this leaf has already signed: signing anything else with it can let others forge. use another leaf or the stateless path' : `not seen on SHRINCSnet since block ${state('oldest') || '?'}. the watcher can only speak for what it has read`,
    as_of: +(state('checked') || 0) || null };
}
export function info() {
  const n = (q) => db.prepare(q).get().n, tip = Number(state('next') || 0) - 1;
  return { on: cfg.reuseWatch, from_height: Number(state('oldest') || 0) || null, to_height: tip > 0 ? tip : null, checked_at: +(state('checked') || 0) || null, error: lastErr,
    keys: n('SELECT COUNT(*) AS n FROM shrincs_keys'), stateful: n('SELECT COALESCE(SUM(stateful),0) AS n FROM shrincs_keys'), stateless: n('SELECT COALESCE(SUM(stateless),0) AS n FROM shrincs_keys'),
    leaves: n('SELECT COUNT(*) AS n FROM (SELECT 1 FROM shrincs_leaves GROUP BY key, lh, li)'),
    reuses: db.prepare('SELECT key, lh, li, found_at, drill, post_id FROM shrincs_reuses ORDER BY found_at DESC LIMIT 50').all().map((r) => ({ ...r, drill: Boolean(r.drill), uses: uses(r.key, r.lh, r.li).map((x) => ({ txid: x.txid, vin: x.vin, height: x.height })) })),
    explorer: cfg.explorer };
}
