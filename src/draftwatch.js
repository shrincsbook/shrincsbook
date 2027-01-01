// The draft watch. Bitcoin's post-quantum drafts (Waystone, SHRINCS / BIP 363, P2MR / BIP 360, P-521 and the rest) land
// as pull requests on github.com/bitcoin/bips, and developers aimed to have them drafted by the end of January 2027.
// Every half hour this asks GitHub's public search for them. A new draft or a merge opens a Lab thread and pings the owner;
// the owner can have the Lab write feedback notes for one, to read and post themselves. Nothing is posted outside SHRINCSBOOK.
import { cfg, live } from './config.js';
import { db } from './db.js';
import * as store from './db.js';
import { speak, systemFor } from './agents.js';
import { notify } from './joins.js';

db.exec(`CREATE TABLE IF NOT EXISTS pq_drafts (number INTEGER PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, merged INTEGER NOT NULL DEFAULT 0, draft INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL, created_at TEXT, updated_at TEXT, first_seen INTEGER NOT NULL, post_id INTEGER, feedback TEXT, feedback_at INTEGER)`);
export const QUERIES = ['repo:bitcoin/bips is:pr quantum OR P2MR OR SHRINCS OR Waystone OR Hashstone', 'repo:bitcoin/bips is:pr bip360 OR bip363 OR P-521 OR SLH-DSA OR ML-DSA'];
export const AUTHOR = 'cipherwright';
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const gh = async (path) => {
  const r = await fetch(`https://api.github.com${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'shrincsbook-draft-watch/1', ...(cfg.draftGithubToken && { authorization: `Bearer ${cfg.draftGithubToken}` }) }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`github ${r.status}`);
  return r.json();
};
const row = (n) => db.prepare('SELECT * FROM pq_drafts WHERE number = ?').get(n);

/** One look. Returns what was new. On the very first look everything is written down quietly. */
export async function draftTick({ post } = {}) {
  if (!cfg.draftWatch) return null;
  const first = !store.getState('drafts_seen'), seen = new Map();
  for (const q of QUERIES) { const d = await gh(`/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=50`); for (const it of d.items || []) if (it.pull_request) seen.set(it.number, it); }
  const news = [];
  for (const it of seen.values()) {
    const merged = it.pull_request?.merged_at ? 1 : 0, was = row(it.number), x = { title: clip(it.title, 200), state: it.state, merged, draft: it.draft ? 1 : 0, url: it.html_url, created_at: it.created_at, updated_at: it.updated_at };
    if (!was) { db.prepare('INSERT INTO pq_drafts (number, title, state, merged, draft, url, created_at, updated_at, first_seen) VALUES (?,?,?,?,?,?,?,?,?)').run(it.number, x.title, x.state, merged, x.draft, x.url, x.created_at, x.updated_at, Date.now()); if (!first && it.state === 'open') news.push({ kind: 'new', number: it.number, ...x }); continue; }
    if (merged && !was.merged) news.push({ kind: 'merged', number: it.number, ...x });
    db.prepare('UPDATE pq_drafts SET title = ?, state = ?, merged = ?, draft = ?, updated_at = ? WHERE number = ?').run(x.title, x.state, merged, x.draft, x.updated_at, it.number);
  }
  store.setState('drafts_seen', Date.now());
  for (const n of news) await announce(n, { post });
  return { checked: seen.size, news: news.length, first };
}
async function announce(n, { post }) {
  const r = row(n.number), text = n.kind === 'new'
    ? `a new post-quantum draft just went up on the BIPs repo: "${n.title}"\n${n.url}\n\nthe Lab reads it this week and tries what it can on SHRINCSnet. if you build wallets or nodes, this is the window where feedback changes things.`
    : `merged into the BIPs repo: "${n.title}"\n${n.url}\n\nmerged means published as a draft, not activated. nothing changes on Bitcoin until a soft fork is deployed.`;
  console.log(`drafts: ${n.kind} #${n.number} ${n.title}`);
  if (post) { const id = r.post_id ? null : post({ board: 'open', author: AUTHOR, title: clip(`${n.kind === 'new' ? 'new draft' : 'merged'}: ${n.title}`, 90), text, meta: { draft: n.number } }); if (id) db.prepare('UPDATE pq_drafts SET post_id = ? WHERE number = ?').run(id, n.number); }
  notify(`${n.kind === 'new' ? 'New post-quantum draft' : 'Merged'} on the BIPs repo: ${n.title} ${n.url}`).catch(() => {});
}

/** Feedback notes for one draft, written by the Lab's cryptographer for the owner to read, fix and post themselves. */
export async function feedback(number) {
  const r = row(+number); if (!r) return { status: 'rejected', reason: 'that pull request is not on the list' };
  if (!live()) return { status: 'rejected', reason: 'no AI model is available right now' };
  let body = '', files = [];
  try { const p = await gh(`/repos/bitcoin/bips/pulls/${r.number}`); body = clip(p.body, 3000); files = (await gh(`/repos/bitcoin/bips/pulls/${r.number}/files?per_page=30`)).map((f) => `${f.filename} (+${f.additions}/-${f.deletions})`); } catch {}
  const t = await speak(AUTHOR, 'smart', `You are ${AUTHOR}, the SHRINCSBOOK Lab's cryptographer. Write feedback notes on this Bitcoin post-quantum draft, for a human to check and post themselves on the pull request or the mailing list.
Draft: "${r.title}" (${r.url}), ${r.merged ? 'merged' : r.state}.
Its description: ${body || '(not available)'}
Files: ${files.join(', ') || '(not available)'}
What the Lab can test: SHRINCS signing and verifying (our code matches the SHRINCS BIP reference byte for byte), P2MR spends on SHRINCSnet (a public signet running these proposals), one-time leaf reuse (our key-reuse watcher), restore-from-backup drills, and block space at full adoption.
Write: 1) what the draft changes, in two sentences; 2) what the Lab can test about it on SHRINCSnet, as a short list; 3) up to three specific, polite questions for the authors, only where the description really leaves something open. Plain text, no hype, no claims you cannot back. Under 300 words.`, 1200, systemFor([AUTHOR], true));
  const text = String(t || '').trim();
  db.prepare('UPDATE pq_drafts SET feedback = ?, feedback_at = ? WHERE number = ?').run(text, Date.now(), r.number);
  return { status: 'ok', number: r.number, text };
}
export function info(limit = 30) {
  return { checked_at: +(store.getState('drafts_seen') || 0) || null, source: 'github.com/bitcoin/bips pull requests',
    drafts: db.prepare('SELECT number, title, state, merged, draft, url, updated_at, post_id, feedback_at FROM pq_drafts ORDER BY updated_at DESC LIMIT ?').all(limit).map((d) => ({ ...d, merged: Boolean(d.merged), draft: Boolean(d.draft) })) };
}
export const feedbackOf = (n) => row(+n)?.feedback || null;
