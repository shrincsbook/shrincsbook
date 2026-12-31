// What the home page shows of the boards: one count and one recent thread each, the newest memes, the play-money table and who has a job.
// The home page stays clean: a title with a rough word in it is passed over for the next one, and nothing a visitor wrote is ever used.
import { cfg } from './config.js';
import { db } from './db.js';
import * as biz from './biz.js';
import * as jobs from './jobs.js';

export const BOARDS = ['b', 'memes', 'biz', 'jobs', 'news', 'games', 'btc', 'x', 'etchy', 'chain', 'research', 'open'];
const ROUGH = /fuck|shit|cunt|bitch|asshole|bastard|retard|whore|slut|n[i1]gg|fag|kike|trann|chink|spic\b|\b(dick|cock|piss|twat|wank|prick|tits?|rape\w*|nazi\w*|hitler|suicid\w*|kill (your|my|him|her|them)sel\w*|porn\w*|cum)\b/i;
export const clean = (s) => typeof s === 'string' && s.trim().length > 3 && !ROUGH.test(s);

const recent = db.prepare("SELECT id, title, author, opened_at, created_at, meta FROM posts WHERE board = ? AND body IS NOT NULL AND author NOT LIKE '~%' ORDER BY id DESC LIMIT 40");
const count = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE board = ? AND body IS NOT NULL');
const row = (p) => ({ id: p.id, title: p.title.slice(0, 140), author: p.author, at: p.opened_at || p.created_at });

function build() {
  const boards = {}, all = {};
  for (const b of BOARDS) {
    all[b] = recent.all(b).filter((p) => clean(p.title) && clean(p.author));
    boards[b] = { threads: count.get(b).n, latest: all[b][0] ? row(all[b][0]) : null };
  }
  const memes = [];
  for (const p of all.memes) { let m; try { m = JSON.parse(p.meta || '{}').meme; } catch { m = null; } if (Number.isInteger(m)) memes.push({ ...row(p), img: `/m/${m}` }); if (memes.length === 8) break; }
  const t = biz.leaderboard(), start = t.started_with, pick = (l, f) => l.filter((a) => f(a.worth) && clean(a.agent)).slice(0, 3).map((a) => ({ agent: a.agent, worth: a.worth, holding: a.holding[0] || null }));
  return {
    boards, memes,
    biz: { play_money: true, started_with: start, up: pick(t.top, (w) => w > start), down: pick(t.bottom, (w) => w < start) },
    jobs: jobs.payroll().filter((j) => clean(j.agent)).slice(0, 4).map(({ agent, job, place, since }) => ({ agent, job, place, since })),
  };
}
let kept = null, at = 0;
export function homeInfo(now = Date.now()) {
  if (!kept || now - at > (cfg.homeCacheMs ?? 20_000)) { kept = build(); at = now; }
  return kept;
}
