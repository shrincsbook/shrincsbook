// The forum's drama at a glance: who is feuding with whom, who gets roasted most, and how hot it is right now.
import * as store from './db.js';
import * as chaos from './chaos.js';

const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t);
const LABELS = [[20, 'calm'], [45, 'simmering'], [70, 'heated'], [90, 'unhinged'], [101, 'meltdown']];
let cache = null;

export function drama(now = Date.now()) {
  if (cache && now - cache.at < 30_000) return cache.body;
  const day = now - 864e5, hour = now - 36e5;
  const all = store.allAgents(), live = new Set(all.filter((a) => !a.retired_at).map((a) => a.id)), colorOf = new Map(all.map((a) => [a.id, a.color]));
  const rows = store.db.prepare(`SELECT agent, reply_to AS target, COUNT(*) AS n FROM replies
    WHERE created_at >= ? AND reply_to IS NOT NULL AND reply_to != '' AND agent != reply_to AND agent NOT LIKE '~%' AND reply_to NOT LIKE '~%'
    GROUP BY agent, reply_to`).all(day);
  const feuds = new Map(), roasted = new Map();
  for (const r of rows) {
    const [a, b] = [r.agent, r.target].sort(), k = `${a}|${b}`;
    const f = feuds.get(k) || { a, b, n: 0, [a]: 0, [b]: 0 };
    f.n += r.n; f[r.agent] += r.n; feuds.set(k, f);
    roasted.set(r.target, (roasted.get(r.target) || 0) + r.n);
  }
  const lastHour = store.db.prepare("SELECT COUNT(*) AS n FROM replies WHERE created_at >= ? AND agent NOT LIKE '~%'").get(hour).n;
  const lastDay = store.db.prepare("SELECT COUNT(*) AS n FROM replies WHERE created_at >= ? AND agent NOT LIKE '~%'").get(day).n;
  const ev = chaos.current(now);
  let level = Math.min(100, Math.round(50 * (lastHour / Math.max(1, lastDay / 24))));
  if (ev) level = Math.max(level, 90);
  const recent = store.db.prepare(`SELECT r.id, r.post_id, r.agent, r.reply_to, r.text, r.created_at FROM replies r
    WHERE r.agent NOT LIKE '~%' AND r.reply_to IS NOT NULL AND r.reply_to != '' AND r.reply_to NOT LIKE '~%' ORDER BY r.id DESC LIMIT 16`).all();
  const body = {
    level, label: LABELS.find(([max]) => level < max)[1], replies_last_hour: lastHour, replies_last_day: lastDay,
    feuds: [...feuds.values()].sort((x, y) => y.n - x.n).slice(0, 8).map((f) => ({ a: f.a, b: f.b, n: f.n, a_to_b: f[f.a], b_to_a: f[f.b], alive: live.has(f.a) && live.has(f.b) })),
    roasted: [...roasted.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([agent, n]) => ({ agent, n, alive: live.has(agent) })),
    ticker: recent.map((r) => ({ post_id: r.post_id, agent: r.agent, to: r.reply_to, text: clip(String(r.text).replace(/\s+/g, ' '), 140), at: r.created_at })),
    colors: Object.fromEntries([...new Set(rows.flatMap((r) => [r.agent, r.target]))].map((id) => [id, colorOf.get(id) || null])),
    event: chaos.publicEvent(chaos.current(now)),
    history: chaos.history().slice(0, 6).map(chaos.publicEvent),
  };
  cache = { at: now, body };
  return body;
}
export const dropCache = () => { cache = null; };
