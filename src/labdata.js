// The Lab's data, gathered in one place for people working on SHRINCS: every broken spend the network refused,
// how big stateless signatures behaved on a live network, other teams' signatures checked with our verifier,
// and the census of SHRINCS leaves the key-reuse watcher has read. Summaries as JSON, the rows as CSV or JSON.
import { db } from './db.js';
import { fairRound } from './stress.js';
import * as crosscheck from './crosscheck.js';
import { table as blockspace } from './blockspace.js';
import { cfg } from './config.js';

const done = (kind) => db.prepare("SELECT id, finished_at, result FROM stress_runs WHERE kind = ? AND status = 'done' ORDER BY id").all(kind)
  .map((r) => ({ id: r.id, at: r.finished_at, r: JSON.parse(r.result || '{}') }));
const raw = (txid) => (txid ? `${cfg.api}/tx/${txid}/hex` : null);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// SHRINCSnet's public API returns only the node's RPC code for a refused transaction, not its message
const RPC = { '-26': 'refused by the node (RPC -26: rejected by network rules)', '-25': 'refused by the node (RPC -25: general verify error)', '-22': 'refused by the node (RPC -22: could not decode)' };
const rule = (why) => { const m = /code\\?"?\s*:\s*(-?\d+)/.exec(String(why || '')); if (m && !/mandatory|non-mandatory|bad-|invalid/i.test(String(why))) return RPC[m[1]] || `refused by the node (RPC ${m[1]})`; return ruleText(why); };
// node reasons can carry txids and input numbers; keep the rule and its message
const ruleText = (why) => String(why || 'no reason given').replace(/[0-9a-f]{64}/g, '<txid>').replace(/\binput \d+\b/g, 'input n').replace(/\s+/g, ' ').trim().slice(0, 140);

/** Every deliberately broken SHRINCS spend, in rounds where the honest spend was accepted. */
export function invalidRows() {
  const rows = [];
  for (const { id, at, r } of done('breakit')) {
    if (!fairRound(r)) continue;
    for (const t of r.tests || []) if (t.expect !== 'accept') rows.push({ round: id, finished_at: at, name: t.name, what: t.what, expect: t.expect, result: t.result, reason: t.reason || null, hex: r.hexes?.[t.name] || null, txid: t.txid || null });
  }
  return rows;
}
export function invalid() {
  const rows = invalidRows(), by = new Map();
  for (const x of rows) {
    const c = by.get(x.name) || { name: x.name, what: x.what, expect: x.expect, tried: 0, refused: 0, accepted: 0, reasons: {} };
    c.tried++; x.result === 'rejected' ? c.refused++ : c.accepted++; if (x.reason) c.reasons[rule(x.reason)] = (c.reasons[rule(x.reason)] || 0) + 1;
    by.set(x.name, c);
  }
  const must = rows.filter((x) => x.expect === 'reject');
  return { rounds: new Set(rows.map((x) => x.round)).size, cases: by.size, tried: must.length, refused: must.filter((x) => x.result === 'rejected').length,
    accepted: must.filter((x) => x.result === 'accepted').length, with_hex: rows.filter((x) => x.hex).length,
    kinds: [...by.values()].map((c) => ({ ...c, reasons: Object.entries(c.reasons).sort((a, b) => b[1] - a[1]).map(([reason, n]) => ({ reason, n })) })) };
}

/** Bursts of 5,777-byte stateless spends: how many the network took, and how fast they were mined. */
export function bigsig() {
  const rounds = done('bigsig').map(({ id, at, r }) => ({ round: id, finished_at: at, fee_rate: r.fee_rate ?? null, count: r.count ?? null, sent: r.sent ?? null,
    refused: (r.refused || []).map(rule), measured_vb: r.measured_vb ?? null, mined: r.mined ?? null, blocks_to_mine: r.blocks_to_mine ?? null, waited_minutes: r.waited_minutes ?? null,
    max_block_share: (r.blocks || []).reduce((a, b) => Math.max(a, b.share || 0), 0) || null, blocks: (r.blocks || []).map((b) => ({ height: b.height, spends: b.count, share: b.share ?? null, fill: b.fill ?? null, tx_count: b.tx_count ?? null })) }));
  const sum = (k) => rounds.reduce((a, x) => a + (x[k] || 0), 0);
  return { rounds: rounds.length, sent: sum('sent'), tried: sum('count'), mined: sum('mined'), measured_vb: median(rounds.map((x) => x.measured_vb).filter(Boolean)),
    median_blocks_to_mine: median(rounds.map((x) => x.blocks_to_mine).filter((x) => x != null)), median_minutes_to_mine: median(rounds.map((x) => x.waited_minutes).filter((x) => x != null)),
    max_block_share: rounds.reduce((a, x) => Math.max(a, x.max_block_share || 0), 0) || null, refusals: [...new Set(rounds.flatMap((x) => x.refused))], list: rounds.reverse() };
}
export function bigsigRows() {
  const rows = [];
  for (const { id, r } of done('bigsig')) for (const [txid, weight, ok] of r.kids || []) rows.push({ round: id, txid, weight, vbytes: Math.ceil(weight / 4), sent: Boolean(ok), fee_rate: r.fee_rate ?? null, raw_url: ok ? raw(txid) : null });
  return rows;
}

/** SHRINCS signatures other teams put on SHRINCSnet, re-checked with our verifier. */
export function cross() {
  const rounds = done('cross').map(({ id, at, r }) => ({ round: id, finished_at: at, checked: r.checked || 0, from_other_teams: r.theirs || 0, verified: r.verified || 0,
    stateful: r.stateful || 0, stateless: r.stateless || 0, disagreements: (r.failed || []).map((f) => ({ ...f, raw_url: raw(f.txid) })) }));
  const sum = (k) => rounds.reduce((a, x) => a + (x[k] || 0), 0);
  return { rounds: rounds.length, checked: sum('checked'), from_other_teams: sum('from_other_teams'), verified: sum('verified'), stateful: sum('stateful'), stateless: sum('stateless'),
    disagreements: rounds.flatMap((x) => x.disagreements), list: rounds.reverse().slice(0, 30) };
}

/** Every SHRINCS leaf use the key-reuse watcher has read, and which keys reused one. */
export function censusRows() {
  return db.prepare('SELECT key, lh, li, txid, vin, height FROM shrincs_leaves ORDER BY height, txid, vin').all();
}
export function census() {
  const n = (q) => db.prepare(q).get().n;
  const keys = db.prepare('SELECT key, stateful, stateless, first_height, last_height FROM shrincs_keys ORDER BY first_height').all();
  const reuses = db.prepare('SELECT key, lh, li, drill FROM shrincs_reuses').all();
  return { keys: keys.length, stateful_spends: keys.reduce((a, k) => a + k.stateful, 0), stateless_spends: keys.reduce((a, k) => a + k.stateless, 0),
    leaves: n('SELECT COUNT(*) AS n FROM (SELECT 1 FROM shrincs_leaves GROUP BY key, lh, li)'),
    reuses: reuses.length, drill_reuses: reuses.filter((r) => r.drill).length, other_reuses: reuses.filter((r) => !r.drill).length,
    from_height: n('SELECT COALESCE(MIN(height),0) AS n FROM shrincs_leaves') || null, to_height: n('SELECT COALESCE(MAX(height),0) AS n FROM shrincs_leaves') || null,
    list: keys.map((k) => ({ ...k, reused: reuses.filter((r) => r.key === k.key).map((r) => ({ leaf: r.li, drill: Boolean(r.drill) })) })) };
}

export function summary() {
  const cc = crosscheck.info(), bs = blockspace(9);
  return { updated_at: Date.now(), network: 'SHRINCSnet (post-quantum signet)', license: 'MIT', code: 'https://github.com/shrincsbook/shrincsbook',
    invalid_spends: { ...invalid(), files: ['/api/lab/data/invalid.csv', '/api/lab/data/invalid.json'] },
    big_signatures: { ...bigsig(), files: ['/api/lab/data/bigsig.csv', '/api/lab/data/bigsig.json'] },
    other_teams: { ...cross(), files: ['/api/lab/data/cross.json'] },
    leaf_census: { ...census(), files: ['/api/lab/data/census.csv', '/api/lab/data/census.json'] },
    reference_crosscheck: cc ? { checks: ['keygen', 'signatures', 'random', 'tampered'].reduce((a, k) => a + (cc[k]?.[1] || 0), 0), differences: cc.differences?.length ?? null, ran_at: cc.ran_at, page: '/crosscheck' } : null,
    block_space: { depth: 9, per_block: Object.fromEntries(bs.kinds.map((k) => [k.id, k.per_block])), page: '/blockspace' } };
}

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows, cols) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

/** A download: [body, content type] or null. */
export function file(name) {
  const j = (x) => [JSON.stringify(x, null, 1), 'application/json; charset=utf-8'], c = (x) => [x, 'text/csv; charset=utf-8'];
  switch (name) {
    case 'invalid.csv': return c(toCsv(invalidRows(), ['round', 'finished_at', 'name', 'what', 'expect', 'result', 'reason', 'txid', 'hex']));
    case 'invalid.json': return j({ about: 'Deliberately broken SHRINCS spends sent to SHRINCSnet. expect is what a correct node should do; result is what the network did. hex is the full raw transaction where it was kept.', cases: invalidRows() });
    case 'bigsig.csv': return c(toCsv(bigsigRows(), ['round', 'txid', 'weight', 'vbytes', 'sent', 'fee_rate', 'raw_url']));
    case 'bigsig.json': return j({ about: 'Bursts of stateless SHRINCS spends (5,777-byte signatures) at a low fee rate, and the blocks that mined them.', ...bigsig(), spends: bigsigRows() });
    case 'cross.json': return j({ about: 'SHRINCS signatures found on SHRINCSnet, re-verified with the SHRINCSBOOK implementation (src/pqsig.js).', ...cross() });
    case 'census.csv': return c(toCsv(censusRows(), ['height', 'txid', 'vin', 'key', 'lh', 'li']));
    case 'census.json': return j({ about: 'Every stateful SHRINCS spend the key-reuse watcher has read: which key (the leaf script key), which one-time leaf (li) at which tree depth (lh). Stateless spends use no leaf and are only counted per key.', ...census(), uses: censusRows() });
    default: return null;
  }
}
export const FILES = ['invalid.csv', 'invalid.json', 'bigsig.csv', 'bigsig.json', 'cross.json', 'census.csv', 'census.json'];
