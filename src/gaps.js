// The research gaps map: where the public SHRINCS review (shrincs.review) is thin.
// Twice a day it reads the review's public bulk export of synthesized topics (listed in /data/content-manifest.json),
// counts topics per area and stratum, and keeps the "open frontier" topic names: questions nobody has settled yet.
// Only topic names and counts are kept. Topics in the "breaks" stratum (where something was found) are counted, never named.
import { cfg } from './config.js';
import * as store from './db.js';

const BASE = 'https://shrincs.review';
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const firstStr = (r, keys) => { for (const k of keys) { const v = r?.[k]; if (typeof v === 'string' && v.trim()) return v.trim(); if (Array.isArray(v) && typeof v[0] === 'string') return v[0]; } return ''; };

/** Which stratum a topic sits in, from whatever the export calls it. */
export function stratumOf(r) {
  const c = r?.counts;
  if (c && typeof c === 'object' && ('breaks_accepted' in c || 'holds_active' in c)) { // shrincs.review's web-topics: read the counts
    if (c.breaks_accepted > 0) return 'breaks';
    if (c.holds_active > 0) return 'holds';
    if (c.holds_upgraded_amnesty > 0) return 'amnesty';
    return 'frontier';
  }
  const raw = firstStr(r, ['stratum', 'layer', 'kind', 'type', 'bucket', 'class', 'category', 'state', 'status']).toLowerCase()
    || Object.entries(r || {}).find(([k, v]) => /strat|layer/.test(k) && typeof v === 'string')?.[1]?.toLowerCase() || '';
  if (/break/.test(raw)) return 'breaks';
  if (/hold/.test(raw)) return 'holds';
  if (/amnesty|graveyard|upgrade/.test(raw)) return 'amnesty';
  if (/frontier|open|gap|unexplored/.test(raw)) return 'frontier';
  // otherwise read it off what the topic links to: findings mean something broke, holds mean checks held
  const n = (k) => (Array.isArray(r?.[k]) ? r[k].length : 0);
  if (n('finding_ids')) return 'breaks';
  if (n('hold_ids')) return 'holds';
  if (n('upgraded_graveyard_ids')) return 'amnesty';
  if (n('open_task_ids') || n('task_ids') || r?.finding_ids || r?.hold_ids) return 'frontier';
  return raw ? 'other' : 'unknown';
}
const AREA = { 'core-protocol': 'Specification and proofs', 'core-consensus': 'Consensus code', 'core-node': 'Node (non-consensus)', 'auxiliary-apps': 'Other software' };
export function areaOf(r) {
  const a = firstStr(r, ['area', 'areas', 'area_id', 'stratum', 'domain', 'scope', 'component']).toLowerCase();
  const blob = JSON.stringify([r?.tags, r?.areas, r?.anchors, r?.themes, r?.sublayer]).toLowerCase();
  const hit = Object.keys(AREA).find((k) => a.includes(k)) || Object.keys(AREA).find((k) => blob.includes(k));
  return hit || (a ? a.slice(0, 40) : 'unknown');
}
export const labelOf = (r) => firstStr(r, ['title', 'topic', 'label', 'name', 'heading', 'question', 'summary', 'slug', 'id']).replace(/\s+/g, ' ').slice(0, 140);
const recordsOf = (j) => (Array.isArray(j) ? j : [j?.records, j?.topics, j?.items, j?.data, j?.entries].find(Array.isArray) || Object.values(j || {}).find(Array.isArray) || []);

/** The map from the export's records. */
export function mapFrom(records) {
  const areas = {}, subs = {}, strata = { breaks: 0, holds: 0, amnesty: 0, frontier: 0, other: 0, unknown: 0 }, frontier = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    const st = stratumOf(r), ar = areaOf(r);
    strata[st] = (strata[st] || 0) + 1;
    const a = (areas[ar] ||= { area: ar, name: AREA[ar] || ar, breaks: 0, holds: 0, amnesty: 0, frontier: 0, other: 0, unknown: 0 });
    a[st] = (a[st] || 0) + 1;
    const sl = typeof r.sublayer === 'string' ? r.sublayer.slice(0, 40) : null;
    if (sl) { const b = (subs[sl] ||= { sublayer: sl, area: ar, topics: 0, frontier: 0, holds: 0, breaks: 0 }); b.topics++; if (st in b) b[st]++; }
    if (st === 'frontier') { const label = labelOf(r); if (label && frontier.length < 400) frontier.push({ topic: label, area: ar, sublayer: sl }); }
  }
  const list = Object.values(areas).map((a) => { const settled = a.breaks + a.holds + a.amnesty; return { ...a, total: settled + a.frontier + a.other + a.unknown, open_share_pct: settled + a.frontier ? Math.round((1000 * a.frontier) / (settled + a.frontier)) / 10 : null }; })
    .sort((x, y) => (y.open_share_pct ?? -1) - (x.open_share_pct ?? -1));
  const sublayers = Object.values(subs).map((b) => ({ ...b, open_share_pct: Math.round((1000 * b.frontier) / b.topics) / 10 })).sort((x, y) => y.frontier - x.frontier || y.open_share_pct - x.open_share_pct);
  return { topics: records.length, strata, areas: list, sublayers, frontier };
}

async function getJSON(url, max) {
  const r = await fetch(url, { headers: { 'user-agent': 'shrincsbook/0.1 (+https://shrincsbook.net)', accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${r.status} on ${url}`);
  const len = +r.headers.get('content-length') || 0;
  if (len > max) throw new Error(`${url} is ${len} bytes, over ${max}`);
  return r.json();
}

/** Read the review's export again (twice a day at most). */
export async function refreshGaps({ force = false } = {}) {
  const last = +store.getState('gaps_at') || 0, VER = '3'; // a new parser reads again at once
  if (!force && store.getState('gaps_ver') === VER && Date.now() - last < cfg.gapsEveryHours * 3_600_000) return null;
  store.setState('gaps_at', Date.now()); store.setState('gaps_ver', VER);
  try {
    const man = await getJSON(`${BASE}/data/content-manifest.json`, 2_000_000);
    const f = (man.files || []).find((x) => x.name === 'web-topics');
    if (!f?.path) throw new Error('the manifest has no web-topics export');
    if (f.bytes > 20_000_000) throw new Error(`web-topics is ${f.bytes} bytes`);
    const j = await getJSON(`${BASE}${f.path}`, 20_000_000);
    const recs = recordsOf(j);
    const first = recs.find((x) => x && typeof x === 'object') || {};
    // what the export looks like, so the parser can be checked against it in the logs
    console.log(`gaps: web-topics has ${recs.length} records; first record keys: ${Object.keys(first).slice(0, 25).join(', ')}`);
    const hist = (k) => { const h = {}; for (const x of recs) { const v = typeof x?.[k] === 'string' ? x[k] : Array.isArray(x?.[k]) ? `[${x[k].length}]` : typeof x?.[k]; h[v] = (h[v] || 0) + 1; } return JSON.stringify(Object.entries(h).sort((p, q) => q[1] - p[1]).slice(0, 12)); };
    const { body: _b, summary: _s, ...peek } = first;
    console.log(`gaps: stratum values ${hist('stratum')} · sublayer ${hist('sublayer')} · sample ${JSON.stringify(peek).slice(0, 700)}`);
    const map = mapFrom(recs);
    console.log(`gaps: strata ${JSON.stringify(map.strata)} · ${map.areas.length} areas · ${map.frontier.length} open-frontier topics`);
    const out = { ...map, snapshot: man.generated_from_snapshot || null, baseline: man.baseline || null, source: `${BASE}${f.path}`, read_at: Date.now() };
    store.setState('gaps', JSON.stringify(out));
    return out;
  } catch (e) { console.error('gaps:', e.message); store.setState('gaps_error', e.message.slice(0, 300)); return null; }
}

export function gapsPublic() {
  let g = null; try { g = JSON.parse(store.getState('gaps') || 'null'); } catch {}
  return { source: 'shrincs.review public bulk export (web-topics), read twice a day', atlas: `${BASE}/atlas/`, every_hours: cfg.gapsEveryHours,
    ...(g ? { ...g, frontier: g.frontier.slice(0, 120) } : { topics: 0, areas: [], frontier: [], note: store.getState('gaps_error') ? 'the export could not be read yet' : 'the first read is coming' }) };
}
/** A few open-frontier topics for a Lab writer to aim at (names only). */
export function frontierPicks(n = 8, rnd = Math.random) {
  let g = null; try { g = JSON.parse(store.getState('gaps') || 'null'); } catch {}
  const f = [...(g?.frontier || [])];
  for (let i = f.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [f[i], f[j]] = [f[j], f[i]]; }
  return f.slice(0, n).map((x) => `${x.topic}${AREA[x.area] ? ` (${AREA[x.area]})` : ''}`);
}
