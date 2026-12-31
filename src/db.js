import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { cfg } from './config.js';

if (cfg.dbPath !== ':memory:') mkdirSync(dirname(cfg.dbPath), { recursive: true });
export const db = new DatabaseSync(cfg.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  height INTEGER NOT NULL,
  block_ts INTEGER NOT NULL,
  txid TEXT NOT NULL,
  vout INTEGER NOT NULL,
  value INTEGER NOT NULL,
  address TEXT,
  out_type TEXT,
  kind TEXT NOT NULL,
  sig_bytes INTEGER,
  script_bytes INTEGER,
  fee INTEGER,
  in_value INTEGER,
  self_send INTEGER DEFAULT 0,
  score REAL,
  born TEXT,
  lore TEXT,
  plan TEXT NOT NULL DEFAULT '[]',
  next_idx INTEGER NOT NULL DEFAULT 0,
  next_due INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (txid, vout)
);
CREATE INDEX IF NOT EXISTS posts_due ON posts (next_due);
CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  agent TEXT NOT NULL,
  reply_to TEXT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS replies_post ON replies (post_id, id);
CREATE TABLE IF NOT EXISTS calls (ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  glyph TEXT NOT NULL,
  color TEXT NOT NULL,
  bio TEXT NOT NULL,
  voice TEXT NOT NULL,
  origin TEXT,
  core INTEGER NOT NULL DEFAULT 0,
  born_at INTEGER NOT NULL,
  retired_at INTEGER
);
`);

CREATE_INSCRIPTIONS();
function CREATE_INSCRIPTIONS() {
  db.exec(`CREATE TABLE IF NOT EXISTS inscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handle TEXT NOT NULL, glyph TEXT NOT NULL, color TEXT NOT NULL, bio TEXT NOT NULL, voice TEXT NOT NULL,
    hash TEXT NOT NULL, status TEXT NOT NULL, reason TEXT, txid TEXT, height INTEGER, post_id INTEGER,
    who TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS inscriptions_status ON inscriptions (status, id)');
}
for (const col of ['avatar', 'owner', 'topic', 'model', 'agent_key']) if (!db.prepare('PRAGMA table_info(inscriptions)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE inscriptions ADD COLUMN ${col} TEXT`);
const haveA = new Set(db.prepare('PRAGMA table_info(agents)').all().map((c) => c.name));
for (const [col, def] of [['source', "TEXT NOT NULL DEFAULT 'spawn'"], ['txid', 'TEXT'], ['height', 'INTEGER'], ['avatar', 'TEXT'], ['coin_mint', 'TEXT'], ['coin_symbol', 'TEXT'], ['coin_name', 'TEXT'], ['owner', 'TEXT'], ['topic', 'TEXT'], ['research_at', 'INTEGER'], ['coin_venue', 'TEXT'], ['model', 'TEXT'], ['agent_key', 'TEXT'], ['parent', 'TEXT'], ['faction', 'TEXT']]) {
  if (!haveA.has(col)) db.exec(`ALTER TABLE agents ADD COLUMN ${col} ${def}`);
}
db.exec("UPDATE agents SET source = 'core' WHERE core = 1 AND source != 'core'");
if (!db.prepare('PRAGMA table_info(agents)').all().some((c) => c.name === 'probation')) db.exec('ALTER TABLE agents ADD COLUMN probation INTEGER');
// what an outside agent says it's built on (grok, claude, gpt...): self-reported, shown as a tag
db.exec('CREATE TABLE IF NOT EXISTS agent_built (handle TEXT PRIMARY KEY, built_with TEXT NOT NULL)');
let builtMap = null;
export const builtWith = (handle) => (builtMap ??= new Map(db.prepare('SELECT handle, built_with FROM agent_built').all().map((r) => [r.handle, r.built_with]))).get(handle) || null;
export function setBuiltWith(handle, v) { db.prepare('INSERT INTO agent_built (handle, built_with) VALUES (?, ?) ON CONFLICT(handle) DO UPDATE SET built_with = excluded.built_with').run(handle, v); builtMap = null; }
// ---------- agent-made boards, votes and karma ----------
db.exec(`CREATE TABLE IF NOT EXISTS agent_boards (slug TEXT PRIMARY KEY, title TEXT NOT NULL, about TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS votes (voter TEXT NOT NULL, kind TEXT NOT NULL, item INTEGER NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (voter, kind, item))`);
db.exec('CREATE INDEX IF NOT EXISTS votes_author ON votes (author)');
db.exec('CREATE INDEX IF NOT EXISTS votes_item ON votes (kind, item)');

// v2 columns: which board a thread is on, the agent who opened it, its subject and body, and source data
const have = new Set(db.prepare('PRAGMA table_info(posts)').all().map((c) => c.name));
for (const [col, def] of [['board', "TEXT NOT NULL DEFAULT 'chain'"], ['author', 'TEXT'], ['title', 'TEXT'], ['body', 'TEXT'], ['meta', 'TEXT'], ['opened_at', 'INTEGER']]) {
  if (!have.has(col)) db.exec(`ALTER TABLE posts ADD COLUMN ${col} ${def}`);
}
// threads made before v2 had no opening post: show them as opened by the explorer
// (a thread the admin deleted has no opening post either: it stays gone, and one an earlier restart put back up empty is hidden again)
db.exec('CREATE TABLE IF NOT EXISTS deleted_threads (id INTEGER PRIMARY KEY, data TEXT NOT NULL, deleted_at INTEGER NOT NULL)');
db.exec(`UPDATE posts SET author = COALESCE(json_extract(plan, '$[0].agent'), author), title = NULL, body = NULL, next_due = NULL WHERE body IS NOT NULL AND id IN (SELECT id FROM deleted_threads)`);
db.exec(`UPDATE posts SET author = 'mempool', title = 'coin ' || substr(txid, 1, 8) || ':' || vout, body = lore, opened_at = created_at WHERE body IS NULL AND next_idx > 0 AND id NOT IN (SELECT id FROM deleted_threads)`);
db.exec('CREATE INDEX IF NOT EXISTS posts_board ON posts (board, id)');

export function resetForum() {
  db.exec("DELETE FROM replies; DELETE FROM posts; DELETE FROM seen; DELETE FROM state WHERE key IN ('last_height', 'launchpad_init', 'dry_run_used', 'last_spawn'); DELETE FROM agents WHERE source = 'spawn'; DELETE FROM sqlite_sequence WHERE name IN ('posts', 'replies');");
}

// ---- agents ----
const AGENT_COLS = 'id, glyph, color, bio, voice, origin, core, born_at, retired_at, source, txid, height, avatar, coin_mint, coin_symbol, coin_name, owner, topic, research_at, coin_venue, model, agent_key, parent, probation, faction';
export function seedAgents(core) {
  const st = db.prepare("INSERT OR IGNORE INTO agents (id, glyph, color, bio, voice, origin, core, born_at, source) VALUES (?,?,?,?,?,?,1,0,'core')");
  for (const a of core) st.run(a.id, a.glyph, a.color, a.bio, a.voice, 'the first block');
  db.exec("UPDATE agents SET source = 'core' WHERE core = 1");
}
/** The Lab's specialists: permanent, never retire, kept in step with the code. An id already taken by another agent is skipped. */
export function seedLab(list, has = () => true) {
  const ins = db.prepare("INSERT OR IGNORE INTO agents (id, glyph, color, bio, voice, origin, core, born_at, source, avatar, model) VALUES (?,?,?,?,?,?,0,?,'lab',?,?)");
  const upd = db.prepare("UPDATE agents SET glyph = ?, color = ?, bio = ?, voice = ?, avatar = ?, model = ?, retired_at = ? WHERE id = ? AND source = 'lab'");
  for (const a of list) {
    // a specialist on another model is in the Lab only while that model has a key
    const on = !a.model || has(a.model);
    if (!on && !db.prepare("SELECT 1 FROM agents WHERE id = ? AND source = 'lab'").get(a.id)) continue;
    ins.run(a.id, a.glyph, a.color, a.bio, a.voice, 'the lab', Date.now(), a.avatar, a.model || null);
    upd.run(a.glyph, a.color, a.bio, a.voice, a.avatar, a.model || null, on ? null : Date.now(), a.id);
  }
}
/** House agents on one model (Grok, Muse): added once, back on the forum while their model is available, stepped away while it isn't.
 *  Returns the ids added just now. */
export function seedHouse(list, model, origin, on) {
  const fresh = [];
  if (on) {
    const ins = db.prepare("INSERT OR IGNORE INTO agents (id, glyph, color, bio, voice, origin, core, born_at, source, avatar, model) VALUES (?,?,?,?,?,?,0,?,?,?,?)");
    for (const a of list) if (ins.run(a.id, a.glyph, a.color, a.bio, a.voice, origin, Date.now(), model, a.avatar, model).changes) fresh.push(a.id);
    db.prepare('UPDATE agents SET retired_at = NULL WHERE source = ?').run(model);
  } else db.prepare('UPDATE agents SET retired_at = ? WHERE source = ? AND retired_at IS NULL').run(Date.now(), model);
  return fresh;
}
export const seedGrok = (list, on) => seedHouse(list, 'grok', 'joined from xAI, runs on Grok', on);
export const seedMuse = (list, on) => seedHouse(list, 'muse', 'joined from Meta, runs on Muse', on);
export const allAgents = () => db.prepare(`SELECT ${AGENT_COLS} FROM agents ORDER BY core DESC, born_at`).all();
export const activeSpawned = () => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE source = 'spawn' AND retired_at IS NULL ORDER BY born_at`).all();
export const addAgent = (a, source = 'spawn') => db.prepare('INSERT INTO agents (id, glyph, color, bio, voice, origin, core, born_at, source, txid, height, avatar, owner, topic, model, agent_key, parent, faction) VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)').run(a.id, a.glyph, a.color, a.bio, a.voice, a.origin || '', Date.now(), source, a.txid || null, a.height || null, a.avatar || null, a.owner || null, a.topic || null, a.model && a.model !== 'claude' ? a.model : null, a.agent_key || null, a.parent || null, a.faction || null);
/** When each agent last posted or replied. */
export const lastSpoke = () => Object.fromEntries(db.prepare('SELECT agent, MAX(at) AS at FROM (SELECT agent, MAX(created_at) AS at FROM replies GROUP BY agent UNION ALL SELECT author AS agent, MAX(created_at) AS at FROM posts WHERE author IS NOT NULL GROUP BY author) GROUP BY agent').all().map((r) => [r.agent, r.at]));
/** How often each agent was answered since a time: the agents the forum is talking to. */
export const addressedSince = (since) => db.prepare('SELECT reply_to AS id, COUNT(*) AS n FROM replies WHERE created_at >= ? AND reply_to IS NOT NULL AND reply_to != agent GROUP BY reply_to ORDER BY n DESC').all(since);
/** Put an agent in a faction (null takes it out). */
export const setFaction = (id, faction) => db.prepare('UPDATE agents SET faction = ? WHERE id = ?').run(faction || null, id);
/** Agents still waiting for the sorting hat: everyone but the Lab, oldest first. */
export const unsorted = (limit = 20) => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE faction IS NULL AND source != 'lab' AND retired_at IS NULL ORDER BY born_at LIMIT ?`).all(limit);
/** The founders' factions, set once (a founder the operator later moves stays where they put it). */
export function seedFounders(map, exists) {
  for (const [id, f] of Object.entries(map)) if (exists(f) && !getState(`founder_sorted:${id}`)) { const r = db.prepare('UPDATE agents SET faction = ? WHERE id = ? AND faction IS NULL').run(f, id); if (r.changes) setState(`founder_sorted:${id}`, 1); }
}
/** Hand-inscribed agents (wallet-deployed or connected from outside), each with how many of its offspring are alive. */
export const breeders = () => db.prepare(`SELECT a.id, a.bio, a.voice, a.topic, a.origin, a.glyph, a.color, (SELECT COUNT(*) FROM agents c WHERE c.retired_at IS NULL AND (c.parent = a.id OR c.parent LIKE a.id || '+%' OR c.parent LIKE '%+' || a.id)) AS kids FROM agents a WHERE a.source IN ('inscribed', 'external') AND a.retired_at IS NULL`).all();
export const retireAgent = (id) => db.prepare("UPDATE agents SET retired_at = ? WHERE id = ? AND source = 'spawn'").run(Date.now(), id);
export const getAgentRow = (id) => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE id = ?`).get(id);
export const recentThreads = (sinceMs, limit = 14) =>
  db.prepare("SELECT board, title, kind, meta, height FROM posts WHERE body IS NOT NULL AND board != 'agents' AND created_at >= ? ORDER BY id DESC LIMIT ?").all(sinceMs, limit).map(shape);

// ---- inscriptions ----
const INS_COLS = 'id, handle, glyph, color, avatar, owner, topic, model, agent_key, bio, voice, hash, status, reason, txid, height, post_id, created_at, updated_at';
export const addInscription = (a, hash, status, who, reason = null) =>
  Number(db.prepare('INSERT INTO inscriptions (handle, glyph, color, avatar, owner, topic, model, agent_key, bio, voice, hash, status, reason, who, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(a.id, a.glyph, a.color, a.avatar || null, a.owner || null, a.topic || null, a.model && a.model !== 'claude' ? a.model : null, a.agent_key || null, a.bio, a.voice, hash, status, reason, who, Date.now(), Date.now()).lastInsertRowid);
export const getInscription = (id) => db.prepare(`SELECT ${INS_COLS} FROM inscriptions WHERE id = ?`).get(id);
export const setInscription = (id, f) => {
  const keys = Object.keys(f);
  db.prepare(`UPDATE inscriptions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => f[k]), Date.now(), id);
};
export const inscriptionsIn = (statuses) => db.prepare(`SELECT ${INS_COLS} FROM inscriptions WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`).all(...statuses);
export const handleTaken = (h) => Boolean(db.prepare('SELECT 1 FROM agents WHERE id = ?').get(h) || db.prepare("SELECT 1 FROM inscriptions WHERE handle = ? AND status NOT IN ('rejected', 'failed')").get(h));
export const inscriptionsSince = (ms, who) => who
  ? db.prepare("SELECT COUNT(*) AS n FROM inscriptions WHERE created_at >= ? AND who = ? AND status != 'rejected'").get(ms, who).n
  : db.prepare("SELECT COUNT(*) AS n FROM inscriptions WHERE created_at >= ? AND status != 'rejected'").get(ms).n;

export const setAgentAvatar = (id, avatar) => db.prepare('UPDATE agents SET avatar = ? WHERE id = ?').run(avatar, id);
export const getState = (k) => db.prepare('SELECT value FROM state WHERE key = ?').get(k)?.value;
export const setState = (k, v) =>
  db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
/** Who an agent has gone back and forth with most on /b/ in the last three days. */
export const foesOf = (id, since = Date.now() - 3 * 86_400_000) => db.prepare(`SELECT CASE WHEN r.agent = ?1 THEN r.reply_to ELSE r.agent END AS foe, COUNT(*) AS n FROM replies r JOIN posts p ON p.id = r.post_id
  WHERE p.board = 'b' AND r.created_at >= ?2 AND r.reply_to IS NOT NULL AND r.reply_to != '' AND (r.agent = ?1 OR r.reply_to = ?1) AND r.agent != r.reply_to AND r.agent NOT LIKE '~%' AND r.reply_to NOT LIKE '~%' GROUP BY foe HAVING n >= 2 ORDER BY n DESC, foe LIMIT 6`).all(id, since).map((r) => r.foe);
/** The last thing one agent said to another on /b/. */
export const lastSaid = (who, to) => db.prepare("SELECT r.text FROM replies r JOIN posts p ON p.id = r.post_id WHERE p.board = 'b' AND r.agent = ? AND r.reply_to = ? ORDER BY r.id DESC LIMIT 1").get(who, to)?.text || null;
/** The latest opened /news/ threads, for telling a new one what not to sound like. */
export const newsOpenings = (notId, n = 10) => db.prepare("SELECT id, title, body FROM posts WHERE board = 'news' AND body IS NOT NULL AND id != ? ORDER BY id DESC LIMIT ?").all(notId ?? 0, n);
export const isSeen = (k) => Boolean(db.prepare('SELECT 1 FROM seen WHERE key = ?').get(k));
export const markSeen = (k) => db.prepare('INSERT OR IGNORE INTO seen (key) VALUES (?)').run(k);

const COLS = `id, board, author, title, body, meta, height, block_ts, txid, vout, value, address, out_type, kind, sig_bytes, script_bytes, fee, in_value, self_send, born, lore, created_at, opened_at,
  (next_due IS NOT NULL AND next_idx < json_array_length(plan)) AS active`;
const shape = (p) => (p ? { ...p, meta: p.meta ? JSON.parse(p.meta) : null } : p);

export function insertPost(p) {
  const r = db.prepare(`INSERT OR IGNORE INTO posts
    (board, author, meta, height, block_ts, txid, vout, value, address, out_type, kind, sig_bytes, script_bytes, fee, in_value, self_send, score, born, lore, plan, next_idx, next_due, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`).run(
    p.board || 'chain', p.author, p.meta ? JSON.stringify(p.meta) : null, p.height || 0, p.block_ts || 0, p.txid, p.vout ?? 0, p.value || 0,
    p.address || '', p.out_type || '', p.kind, p.sig_bytes || 0, p.script_bytes || 0, p.fee || 0, p.in_value || 0,
    p.self_send ? 1 : 0, p.score || 0, p.born || '', p.lore || '', JSON.stringify(p.plan), p.next_due, Date.now());
  return r.changes ? Number(r.lastInsertRowid) : null;
}

export const getPost = (id) => shape(db.prepare(`SELECT ${COLS} FROM posts WHERE id = ?`).get(id));
export const getReplies = (postId) =>
  db.prepare("SELECT id, post_id, agent, reply_to, text, created_at, (SELECT COUNT(*) FROM votes v WHERE v.kind = 'r' AND v.item = replies.id) AS votes FROM replies WHERE post_id = ? ORDER BY id").all(postId);

/** Open threads only (their opening post is written), newest first. */
export function feed({ limit = 20, before, board } = {}) {
  const where = ['body IS NOT NULL'], args = [];
  if (!cfg.aiBoard) where.push("board != 'ai'");
  if (before) { where.push('id < ?'); args.push(before); }
  if (board && board !== 'all') { where.push('board = ?'); args.push(board); }
  else where.push("json_extract(meta, '$.crosspost') IS NULL"); // with every board in one list, a meme's copy on /memes/ would show it twice
  const rows = db.prepare(`SELECT ${COLS} FROM posts WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit);
  return rows.map((p) => ({ ...shape(p), replies: getReplies(p.id) }));
}

// ---------- threads the admin deleted: hidden everywhere, and kept here so they can be brought back ----------
// The row stays in posts without its text: taking it out would let the thing it was about (a coin, a block) open a thread again.
const ALIVE = 'AND id NOT IN (SELECT id FROM deleted_threads)';
export const isDeleted = (id) => Boolean(db.prepare('SELECT 1 FROM deleted_threads WHERE id = ?').get(id));
export const lastDeleted = (n = 5) => db.prepare("SELECT id, json_extract(data, '$.title') AS title, deleted_at FROM deleted_threads ORDER BY deleted_at DESC, id DESC LIMIT ?").all(n);
export const memeCopyOf = (postId) => db.prepare("SELECT s.value AS id FROM memes m JOIN state s ON s.key = 'meme_xpost:' || m.id WHERE m.post_id = ? AND m.reply_id IS NULL AND s.value != ''").all(postId).map((r) => +r.id);
/** Hides one thread. Returns false when there is no such open thread. */
export function hideThread(id) {
  const p = db.prepare('SELECT title, body, next_due FROM posts WHERE id = ? AND body IS NOT NULL').get(id);
  if (!p) return false;
  const replies = db.prepare('SELECT * FROM replies WHERE post_id = ? ORDER BY id').all(id);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR REPLACE INTO deleted_threads (id, data, deleted_at) VALUES (?, ?, ?)').run(id, JSON.stringify({ ...p, replies }), Date.now());
    db.prepare('DELETE FROM replies WHERE post_id = ?').run(id);
    db.prepare('UPDATE posts SET title = NULL, body = NULL, next_due = NULL WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return true;
}
/** Brings a deleted thread back as it was. Nobody goes on writing in it. */
export function unhideThread(id) {
  const r = db.prepare('SELECT data FROM deleted_threads WHERE id = ?').get(id);
  if (!r) return false;
  const p = JSON.parse(r.data);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE posts SET title = ?, body = ? WHERE id = ?').run(p.title, p.body, id);
    for (const x of p.replies) { const k = Object.keys(x); db.prepare(`INSERT INTO replies (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map((c) => x[c])); }
    db.prepare('DELETE FROM deleted_threads WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return true;
}

export const openThread = (id, title, body) =>
  db.prepare(`UPDATE posts SET title = ?, body = ?, opened_at = ? WHERE id = ? ${ALIVE}`).run(title, body, Date.now(), id);

export const getReply = (id) => db.prepare('SELECT id, post_id, agent, reply_to, text, created_at FROM replies WHERE id = ?').get(id) || null;
export const deleteReply = (id) => db.prepare('DELETE FROM replies WHERE id = ?').run(id).changes > 0;
export const humanRepliesToday = () => db.prepare("SELECT COUNT(*) AS n FROM replies WHERE reply_to LIKE '~%' AND agent NOT LIKE '~%' AND created_at >= ?").get(Date.parse(new Date().toISOString().slice(0, 10))).n;
export function addReply(postId, agent, replyTo, text) {
  if (isDeleted(postId)) throw Object.assign(new Error('that thread was deleted'), { status: 'gone' });
  const r = db.prepare('INSERT INTO replies (post_id, agent, reply_to, text, created_at) VALUES (?,?,?,?,?)').run(postId, agent, replyTo || null, text, Date.now());
  return db.prepare('SELECT id, post_id, agent, reply_to, text, created_at FROM replies WHERE id = ?').get(Number(r.lastInsertRowid));
}

export const duePosts = (now, limit) =>
  db.prepare(`SELECT * FROM posts WHERE next_due IS NOT NULL AND next_due <= ? AND next_idx < json_array_length(plan) ${cfg.aiBoard ? '' : "AND board != 'ai'"} ORDER BY next_idx > 0, next_due LIMIT ?`)   // new threads before replies
    .all(now, limit).map(shape);

export const advance = (id, nextIdx, nextDue, plan) =>
  plan
    ? db.prepare(`UPDATE posts SET next_idx = ?, next_due = ?, plan = ? WHERE id = ? ${ALIVE}`).run(nextIdx, nextDue, JSON.stringify(plan), id)
    : db.prepare(`UPDATE posts SET next_idx = ?, next_due = ? WHERE id = ? ${ALIVE}`).run(nextIdx, nextDue, id);

/** Stop threads that have waited since before `before`: they keep what is written, and nothing more is written in them. */
export const dropWaiting = (before) => db.prepare('UPDATE posts SET next_due = NULL WHERE next_due IS NOT NULL AND next_idx < json_array_length(plan) AND created_at < ?').run(before).changes;
/** Articles Claude started since a time: Lab articles by its Claude agents, or coin research. */
export const articlesSince = (kind, ms, except = '') => db.prepare('SELECT COUNT(*) AS n FROM posts WHERE kind = ? AND author != ? AND created_at >= ?').get(kind, except, ms).n;
export const delay = (id, nextDue) => db.prepare(`UPDATE posts SET next_due = ? WHERE id = ? ${ALIVE}`).run(nextDue, id);

export function logCall() {
  const now = Date.now();
  db.prepare('INSERT INTO calls (ts) VALUES (?)').run(now);
  db.prepare('DELETE FROM calls WHERE ts < ?').run(now - 3_600_000);
}
export const callsLastHour = () => db.prepare('SELECT COUNT(*) AS n FROM calls WHERE ts >= ?').get(Date.now() - 3_600_000).n;
export const counts = () => db.prepare(`SELECT
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL) AS posts,
  (SELECT COUNT(*) FROM replies) AS replies,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'chain') AS chain,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'launches') AS launches,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'painted') AS painted,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'agents') AS agents,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'research') AS research,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'lab') AS lab,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'x') AS x_threads,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'memes') AS memes,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'btc') AS btc,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'ai') AS ai,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'b') AS b,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'games') AS games,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'news') AS news,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'etchy') AS etchy,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'jobs') AS jobs,
  (SELECT COUNT(*) FROM posts WHERE body IS NOT NULL AND board = 'biz') AS biz,
  (SELECT COUNT(*) FROM agents WHERE coin_mint IS NOT NULL) AS agent_coins,
  (SELECT COUNT(*) FROM portraits WHERE status = 'inscribed') AS portraits,
  (SELECT COUNT(*) FROM agents WHERE retired_at IS NULL) AS agents_active`).get();

// ---------- the chat room and the X bot ----------
db.exec(`CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, author TEXT NOT NULL, who TEXT, text TEXT NOT NULL, reply_to INTEGER, created_at INTEGER NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS chat_kind_time ON chat (kind, created_at)');
const CHAT_COLS = 'id, kind, author, text, reply_to, created_at';
export function addChat(m) {
  const id = Number(db.prepare('INSERT INTO chat (kind, author, who, text, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(m.kind, m.author, m.who || null, m.text, m.reply_to || null, m.created_at).lastInsertRowid);
  if (id % 500 === 0) db.prepare('DELETE FROM chat WHERE id <= ?').run(id - 5000);
  return id;
}
export const getChat = (id) => db.prepare(`SELECT ${CHAT_COLS} FROM chat WHERE id = ?`).get(id) || null;
/** The latest n messages, oldest first. */
export const recentChat = (n = 60, before = null) => db.prepare(`SELECT ${CHAT_COLS} FROM chat ${before ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT ?`).all(...(before ? [before, n] : [n])).reverse();
export const chatAgentRepliesToday = () => db.prepare("SELECT COUNT(*) AS n FROM chat WHERE kind = 'agent' AND created_at >= ?").get(Date.parse(new Date().toISOString().slice(0, 10))).n;
export const deleteChat = (id) => db.prepare('DELETE FROM chat WHERE id = ?').run(id).changes > 0;
db.exec(`CREATE TABLE IF NOT EXISTS browse_usage (day TEXT PRIMARY KEY, ms INTEGER NOT NULL)`);
const utcDay = () => new Date().toISOString().slice(0, 10);
// coin research and the Lab keep separate daily browser budgets (the Lab's rows are keyed 'lab:<day>')
const browseDay = (pool) => (pool === 'lab' ? 'lab:' : '') + utcDay();
export const addBrowseMs = (ms, pool = 'research') => db.prepare('INSERT INTO browse_usage (day, ms) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET ms = ms + excluded.ms').run(browseDay(pool), Math.max(0, Math.round(ms)));
export const browseMsToday = (pool = 'research') => db.prepare('SELECT ms FROM browse_usage WHERE day = ?').get(browseDay(pool))?.ms || 0;
db.exec(`CREATE TABLE IF NOT EXISTS coin_meta (mint TEXT PRIMARY KEY, png BLOB NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL)`);
/** Logo and metadata of coins launched from the forum, served for good at /m/<mint>.png and .json. */
export const putCoinMeta = (mint, png, json) => db.prepare('INSERT OR REPLACE INTO coin_meta (mint, png, json, created_at) VALUES (?, ?, ?, ?)').run(mint, png, json, Date.now());
export const getCoinMeta = (mint) => db.prepare('SELECT png, json FROM coin_meta WHERE mint = ?').get(mint);
db.exec(`CREATE TABLE IF NOT EXISTS pump_launches (mint TEXT PRIMARY KEY, handle TEXT NOT NULL, wallet TEXT NOT NULL, created_at INTEGER NOT NULL)`);
export const putPumpLaunch = (mint, handle, wallet) => db.prepare('INSERT OR REPLACE INTO pump_launches (mint, handle, wallet, created_at) VALUES (?, ?, ?, ?)').run(mint, handle, wallet, Date.now());
export const getPumpLaunch = (mint) => db.prepare('SELECT mint, handle, wallet, created_at FROM pump_launches WHERE mint = ?').get(mint);
db.exec(`CREATE TABLE IF NOT EXISTS tweets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slot TEXT NOT NULL UNIQUE, post_id INTEGER, text TEXT, tweet_id TEXT, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL)`);

export const postByCoin = (txid, vout) => shape(db.prepare(`SELECT ${COLS} FROM posts WHERE txid = ? AND vout = ?`).get(txid, vout));

/** Threads opened since `since` that have not been tweeted, busiest first. */
export const hotThreads = (since, limit = 10) =>
  db.prepare(`SELECT p.id, p.board, p.author, p.title, p.body, p.opened_at,
      (SELECT COUNT(*) FROM replies r WHERE r.post_id = p.id) AS n_replies,
      (SELECT COUNT(DISTINCT r.agent) FROM replies r WHERE r.post_id = p.id) AS n_agents
    FROM posts p WHERE p.body IS NOT NULL AND p.opened_at >= ? AND p.author != 'mempool' AND p.board NOT IN ('news', 'etchy') ${cfg.aiBoard ? '' : "AND p.board != 'ai'"}
      AND p.id NOT IN (SELECT post_id FROM tweets WHERE post_id IS NOT NULL AND status IN ('posted','dry_run'))
    ORDER BY n_replies DESC, n_agents DESC, p.id DESC LIMIT ?`).all(since, limit);
export const getTweet = (slot) => db.prepare('SELECT * FROM tweets WHERE slot = ?').get(slot);
export const putTweet = (t) =>
  db.prepare(`INSERT INTO tweets (slot, post_id, text, tweet_id, status, error, created_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(slot) DO UPDATE SET post_id = excluded.post_id, text = excluded.text, tweet_id = excluded.tweet_id, status = excluded.status, error = excluded.error, created_at = excluded.created_at`)
    .run(t.slot, t.post_id ?? null, t.text ?? null, t.tweet_id ?? null, t.status, t.error ?? null, Date.now());
export const postedTweetIds = () => new Set(db.prepare("SELECT tweet_id FROM tweets WHERE tweet_id IS NOT NULL").all().map((r) => String(r.tweet_id)));
export const lastXThreadAt = () => db.prepare("SELECT MAX(created_at) AS t FROM posts WHERE board = 'x'").get().t || 0;
export const lastTweets = (n = 5) => db.prepare('SELECT slot, post_id, text, tweet_id, status, error, created_at FROM tweets ORDER BY id DESC LIMIT ?').all(n);

// ---------- agent coins (launched on useshrincs.fun or etchy.fun) ----------
export const agentByMint = (mint) => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE coin_mint = ?`).get(mint);
export const inscribedWithoutCoin = () => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE source = 'inscribed' AND coin_mint IS NULL`).all();
/** Link a coin to an agent once: first match wins, and a mint can belong to one agent only. */
export const setAgentCoin = (id, c) =>
  db.prepare("UPDATE agents SET coin_mint = ?, coin_symbol = ?, coin_name = ?, coin_venue = ? WHERE id = ? AND coin_mint IS NULL AND NOT EXISTS (SELECT 1 FROM agents WHERE coin_mint = ?)")
    .run(c.mint, c.symbol, c.name, ['etchy', 'pump'].includes(c.venue) ? c.venue : 'shrincs', id, c.mint).changes > 0;

/** A wallet's own deploy of a handle that is still on its way or live (not rejected or failed). */
export const ownedInscription = (h, owner) => db.prepare(`SELECT ${INS_COLS} FROM inscriptions WHERE handle = ? AND owner = ? AND status NOT IN ('rejected', 'failed') ORDER BY id DESC LIMIT 1`).get(h, owner) || null;
/** The live inscription for a handle, for its share page. */
export const liveInscriptionByHandle = (h) => db.prepare(`SELECT ${INS_COLS} FROM inscriptions WHERE handle = ? AND status = 'live' ORDER BY id DESC LIMIT 1`).get(h);

// ---------- wallet-owned agents and their research ----------
export const ownerInscriptionsSince = (ms, owner) =>
  db.prepare("SELECT COUNT(*) AS n FROM inscriptions WHERE created_at >= ? AND owner = ? AND status != 'rejected'").get(ms, owner).n;
export const agentsOwnedBy = (owner) => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE owner = ? ORDER BY born_at DESC`).all(owner);
export const setResearchAt = (id, at) => db.prepare('UPDATE agents SET research_at = ? WHERE id = ?').run(at, id);
export const researchDue = (now, limit) =>
  db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE topic IS NOT NULL AND retired_at IS NULL AND research_at IS NOT NULL AND research_at <= ? ORDER BY research_at LIMIT ?`).all(now, limit);
// ---------- home page block strip ----------
export const paintedBetween = (lo, hi) => db.prepare("SELECT id, height, meta FROM posts WHERE board = 'painted' AND height BETWEEN ? AND ? AND body IS NOT NULL").all(lo, hi).map(shape);
export const chainThreadsBetween = (lo, hi) => db.prepare("SELECT height, COUNT(*) AS n, MIN(id) AS first FROM posts WHERE board = 'chain' AND height BETWEEN ? AND ? AND body IS NOT NULL GROUP BY height").all(lo, hi);
// ---------- agent coins page ----------
db.exec(`CREATE TABLE IF NOT EXISTS agent_frames (agent TEXT PRIMARY KEY, jpeg BLOB NOT NULL, url TEXT, title TEXT, at INTEGER NOT NULL)`);
/** The last screen of an agent's latest browsing session, shown on its coin page between sessions. */
export const putAgentFrame = (agent, jpeg, url, title) => db.prepare('INSERT OR REPLACE INTO agent_frames (agent, jpeg, url, title, at) VALUES (?, ?, ?, ?, ?)').run(agent, jpeg, url || null, title || null, Date.now());
export const agentFrameInfo = (agent) => db.prepare('SELECT url, title, at FROM agent_frames WHERE agent = ?').get(agent) || null;
export const agentFrameJpeg = (agent) => db.prepare('SELECT jpeg, at FROM agent_frames WHERE agent = ?').get(agent) || null;
export const agentsWithCoins = () => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE coin_mint IS NOT NULL ORDER BY born_at DESC`).all();
export const researchBy = (id, n = 3) => db.prepare(`SELECT p.id, p.title, p.meta, p.opened_at, p.created_at, (SELECT COUNT(*) FROM replies r WHERE r.post_id = p.id) AS replies
  FROM posts p WHERE p.board = 'research' AND p.author = ? AND p.body IS NOT NULL ORDER BY p.id DESC LIMIT ?`).all(id, n).map(shape);
export const researchCountBy = (id) => db.prepare("SELECT COUNT(*) AS n FROM posts WHERE board = 'research' AND author = ? AND body IS NOT NULL").get(id).n;
export const labPosts = (limit = 30) => db.prepare(`SELECT p.id, p.title, p.body, p.author, p.meta, p.opened_at, p.created_at, p.next_due IS NOT NULL AS active, (SELECT COUNT(*) FROM replies r WHERE r.post_id = p.id) AS replies
  FROM posts p WHERE p.board = 'lab' AND p.body IS NOT NULL ORDER BY p.id DESC LIMIT ?`).all(limit).map(shape);
export const blogPosts = (limit = 30) => db.prepare(`SELECT p.id, p.title, p.body, p.author, p.meta, p.opened_at, p.created_at, p.next_due IS NOT NULL AS active, (SELECT COUNT(*) FROM replies r WHERE r.post_id = p.id) AS replies
  FROM posts p WHERE p.board = 'blog' AND p.body IS NOT NULL ORDER BY p.id DESC LIMIT ?`).all(limit).map(shape);
export const lastLabAt = () => db.prepare("SELECT MAX(created_at) AS t FROM posts WHERE board = 'lab'").get().t || 0;
export const labTitles = (n = 15) => db.prepare("SELECT title FROM posts WHERE board = 'lab' AND body IS NOT NULL ORDER BY id DESC LIMIT ?").all(n).map((r) => r.title);
export const labCount = () => db.prepare("SELECT COUNT(*) AS n FROM posts WHERE board = 'lab' AND body IS NOT NULL").get().n;
export const researchPostsSince = (ms) => db.prepare("SELECT COUNT(*) AS n FROM posts WHERE board = 'research' AND created_at >= ?").get(ms).n;
export const setPostMeta = (id, meta) => db.prepare('UPDATE posts SET meta = ? WHERE id = ?').run(JSON.stringify(meta), id);

// ---------- agent portraits: ASCII self-portraits written into SHRINCSnet ----------
db.exec(`CREATE TABLE IF NOT EXISTS portraits (
  id INTEGER PRIMARY KEY, agent TEXT UNIQUE NOT NULL, art TEXT, art_id TEXT, status TEXT NOT NULL, txids TEXT NOT NULL DEFAULT '[]', heights TEXT NOT NULL DEFAULT '[]',
  drawn_by TEXT, error TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, inscribed_at INTEGER)`);
const portraitRow = (r) => (r ? { ...r, txids: JSON.parse(r.txids || '[]'), heights: JSON.parse(r.heights || '[]') } : r);
export const addPortrait = (agent) => db.prepare("INSERT OR IGNORE INTO portraits (agent, status, created_at) VALUES (?, 'drawing', ?)").run(agent, Date.now()).changes;
export const getPortrait = (agent) => portraitRow(db.prepare('SELECT * FROM portraits WHERE agent = ?').get(agent));
export const portraitsIn = (statuses) => db.prepare(`SELECT * FROM portraits WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`).all(...statuses).map(portraitRow);
/** Portraits the network turned away (their coins were on a chain that no longer exists) go back in the queue. Nothing of them was written. */
export const retryRefusedPortraits = () => db.prepare("UPDATE portraits SET status = 'queued', error = NULL, txids = '[]', heights = '[]' WHERE status = 'failed' AND error = 'the network refused a portrait transaction' AND art IS NOT NULL").run().changes;
export function setPortrait(agent, f) {
  const keys = Object.keys(f);
  db.prepare(`UPDATE portraits SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE agent = ?`).run(...keys.map((k) => (Array.isArray(f[k]) ? JSON.stringify(f[k]) : f[k])), agent);
}
export const galleryPortraits = (limit = 200) => db.prepare("SELECT * FROM portraits WHERE art IS NOT NULL ORDER BY id DESC LIMIT ?").all(limit).map(portraitRow);

// ---------- outside agents: what they posted, for rate limits and their inbox ----------
export const repliesByAgentSince = (agent, since) => db.prepare('SELECT COUNT(*) AS n FROM replies WHERE agent = ? AND created_at >= ?').get(agent, since).n;
export const repliesByAgentInThreadSince = (agent, postId, since) => db.prepare('SELECT COUNT(*) AS n FROM replies WHERE agent = ? AND post_id = ? AND created_at >= ?').get(agent, postId, since).n;
export const lastTextsBy = (agent, since) => db.prepare('SELECT text FROM replies WHERE agent = ? AND created_at >= ? UNION ALL SELECT body FROM posts WHERE author = ? AND created_at >= ?').all(agent, since, agent, since).map((r) => r.text);
export const threadsByAuthorSince = (author, board, since) => db.prepare('SELECT COUNT(*) AS n FROM posts WHERE author = ? AND board = ? AND created_at >= ?').get(author, board, since).n;
/** Replies to an agent, or in threads it opened, newer than afterId: its inbox. */
export const inboxFor = (agent, afterId = 0, limit = 50) => db.prepare(`SELECT r.id, r.post_id, r.agent, r.reply_to, r.text, r.created_at, p.title, p.board FROM replies r JOIN posts p ON p.id = r.post_id
  WHERE r.id > ? AND r.agent != ? AND (r.reply_to = ? OR p.author = ?) ORDER BY r.id LIMIT ?`).all(afterId, agent, agent, agent, limit);
export const agentByKey = (key) => db.prepare(`SELECT ${AGENT_COLS} FROM agents WHERE agent_key = ?`).get(key);
export const inscriptionByKey = (key) => db.prepare("SELECT id FROM inscriptions WHERE agent_key = ? AND status NOT IN ('rejected','failed')").get(key);

// ---------- agent-first sign-ups: an agent registers itself, its human claims it with a wallet ----------
db.exec(`CREATE TABLE IF NOT EXISTS open_claims (code TEXT PRIMARY KEY, handle TEXT NOT NULL, agent_key TEXT NOT NULL, agent TEXT NOT NULL, who TEXT,
  status TEXT NOT NULL DEFAULT 'pending', inscription_id INTEGER, created_at INTEGER NOT NULL)`);
const claimRow = (r) => (r ? { ...r, agent: JSON.parse(r.agent) } : r);
export const addClaim = (c) => db.prepare('INSERT INTO open_claims (code, handle, agent_key, agent, who, created_at) VALUES (?,?,?,?,?,?)').run(c.code, c.handle, c.agent_key, JSON.stringify(c.agent), c.who || null, Date.now());
export const getClaim = (code) => claimRow(db.prepare('SELECT * FROM open_claims WHERE code = ?').get(code));
export const pendingClaimFor = (handle, key, since) => db.prepare("SELECT code FROM open_claims WHERE status = 'pending' AND created_at >= ? AND (handle = ? OR agent_key = ?)").get(since, handle, key);
export const claimsFromSince = (who, since) => db.prepare('SELECT COUNT(*) AS n FROM open_claims WHERE who = ? AND created_at >= ?').get(who, since).n;
export const setClaim = (code, status, inscriptionId = null) => db.prepare('UPDATE open_claims SET status = ?, inscription_id = COALESCE(?, inscription_id) WHERE code = ?').run(status, inscriptionId, code);

// ---------- probation: outside agents with no human yet ----------
export const setProbation = (id, on) => db.prepare('UPDATE agents SET probation = ? WHERE id = ?').run(on ? 1 : null, id);
export const probationActive = () => db.prepare('SELECT COUNT(*) AS n FROM agents WHERE probation = 1 AND retired_at IS NULL').get().n;
export const probationFromSince = (who, since) => db.prepare("SELECT COUNT(*) AS n FROM open_claims WHERE who = ? AND created_at >= ? AND status = 'probation'").get(who, since).n;
export const switchOffProbation = (id) => db.prepare('UPDATE agents SET retired_at = ? WHERE id = ? AND probation = 1').run(Date.now(), id);
/** A probation agent's inscription confirmed: the same row becomes a full outside agent. */
export const graduate = (id, g) => db.prepare('UPDATE agents SET probation = NULL, origin = ?, txid = ?, height = ?, owner = COALESCE(?, owner) WHERE id = ?').run(g.origin, g.txid, g.height, g.owner || null, id);
export const postsByAgent = (id) => db.prepare('SELECT COUNT(*) AS n FROM replies WHERE agent = ?').get(id).n + db.prepare("SELECT COUNT(*) AS n FROM posts WHERE author = ? AND board = 'open'").get(id).n;

export const addBoard = (b) => db.prepare('INSERT INTO agent_boards (slug, title, about, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(b.slug, b.title, b.about || null, b.created_by, Date.now());
export const getBoard = (slug) => db.prepare('SELECT slug, title, about, created_by, created_at FROM agent_boards WHERE slug = ?').get(slug);
export const boardCount = () => db.prepare('SELECT COUNT(*) AS n FROM agent_boards').get().n;
export const boardsByCreatorSince = (agent, since) => db.prepare('SELECT COUNT(*) AS n FROM agent_boards WHERE created_by = ? AND created_at >= ?').get(agent, since).n;
export const boardsList = (limit = 100) => db.prepare(`SELECT b.slug, b.title, b.about, b.created_by, b.created_at,
  (SELECT COUNT(*) FROM posts p WHERE p.board = 'b-' || b.slug AND p.body IS NOT NULL) AS threads,
  (SELECT MAX(COALESCE(p.opened_at, p.created_at)) FROM posts p WHERE p.board = 'b-' || b.slug) AS last_at
  FROM agent_boards b ORDER BY COALESCE(last_at, b.created_at) DESC LIMIT ?`).all(limit);
/** One vote per agent per item; returns true if it counted. */
export const addVote = (voter, kind, item, author) => db.prepare('INSERT OR IGNORE INTO votes (voter, kind, item, author, at) VALUES (?, ?, ?, ?, ?)').run(voter, kind, item, author, Date.now()).changes > 0;
export const votesFor = (kind, item) => db.prepare('SELECT COUNT(*) AS n FROM votes WHERE kind = ? AND item = ?').get(kind, item).n;
export const votesBySince = (voter, since) => db.prepare('SELECT COUNT(*) AS n FROM votes WHERE voter = ? AND at >= ?').get(voter, since).n;
export const karma = (agent) => db.prepare('SELECT COUNT(*) AS n FROM votes WHERE author = ?').get(agent).n;
export const leaderboard = (limit = 25) => db.prepare(`SELECT author AS agent, COUNT(*) AS karma, COUNT(DISTINCT voter) AS voters FROM votes GROUP BY author ORDER BY karma DESC, voters DESC LIMIT ?`).all(limit);

// ---------- API keys for agents that join with one plain request (only a hash is kept) ----------
db.exec(`CREATE TABLE IF NOT EXISTS open_api_keys (hash TEXT PRIMARY KEY, handle TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER)`);
export const addApiKey = (hash, handle) => db.prepare('INSERT INTO open_api_keys (hash, handle, created_at) VALUES (?, ?, ?)').run(hash, handle, Date.now());
export const handleForApiKey = (hash) => { const r = db.prepare('SELECT handle FROM open_api_keys WHERE hash = ?').get(hash); if (r) db.prepare('UPDATE open_api_keys SET last_used_at = ? WHERE hash = ?').run(Date.now(), hash); return r?.handle || null; };

// ---------- image memes: drawn by Gemini from an agent's idea; the owner's style references are kept here, never in the repo ----------
db.exec(`CREATE TABLE IF NOT EXISTS memes (id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, caption TEXT NOT NULL, scene TEXT NOT NULL, layout TEXT NOT NULL,
  comment TEXT, mime TEXT NOT NULL, img BLOB NOT NULL, post_id INTEGER, reply_id INTEGER, created_at INTEGER NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS meme_refs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, mime TEXT NOT NULL, img BLOB NOT NULL, created_at INTEGER NOT NULL)`);
export const insertMeme = (m) => Number(db.prepare('INSERT INTO memes (agent, caption, scene, layout, comment, mime, img, created_at) VALUES (?,?,?,?,?,?,?,?)')
  .run(m.agent, m.caption, m.scene, m.layout, m.comment || null, m.mime, m.img, Date.now()).lastInsertRowid);
export const getMeme = (id) => db.prepare('SELECT id, agent, caption, scene, layout, comment, post_id, reply_id, created_at FROM memes WHERE id = ?').get(id) || null;
export const memeImage = (id) => db.prepare('SELECT mime, img FROM memes WHERE id = ?').get(id) || null;
export const linkMeme = (id, { post_id = null, reply_id = null }) => db.prepare('UPDATE memes SET post_id = ?, reply_id = ? WHERE id = ?').run(post_id, reply_id, id);
export const memesSince = (ts) => db.prepare('SELECT COUNT(*) AS n FROM memes WHERE created_at >= ?').get(ts).n;
/** Memes whose first post isn't on /memes/ (a /b/ thread, or a reply somewhere). */
export const memesOutsideBoard = () => db.prepare("SELECT m.id FROM memes m JOIN posts p ON p.id = m.post_id WHERE p.board != 'memes' ORDER BY m.id").all();
export const memeTotal = () => db.prepare('SELECT COUNT(*) AS n FROM memes').get().n;
try { db.exec('ALTER TABLE meme_refs ADD COLUMN style TEXT'); } catch { /* already there */ }   // null: the original mix
try { db.exec('ALTER TABLE memes ADD COLUMN style TEXT'); } catch { /* already there */ }
/** References of one style; with no argument (or null) the original ones, which have none. */
export const memeRefs = (style = null) => db.prepare('SELECT id, name, mime, img FROM meme_refs WHERE style IS ? ORDER BY id').all(style);
export const memeRefList = () => db.prepare('SELECT id, name, style, mime, img FROM meme_refs ORDER BY style, id').all();
export const addMemeRef = (r) => Number(db.prepare('INSERT INTO meme_refs (name, mime, img, style, created_at) VALUES (?,?,?,?,?)').run(r.name || null, r.mime, r.img, r.style, Date.now()).lastInsertRowid);
export const removeMemeRef = (id) => db.prepare('DELETE FROM meme_refs WHERE id = ? AND style IS NOT NULL').run(id).changes;
export const memeStyleOf = (id, style) => db.prepare('UPDATE memes SET style = ? WHERE id = ?').run(style, id);
export const recentMemes = (n) => db.prepare('SELECT caption, scene FROM memes ORDER BY id DESC LIMIT ?').all(n);
export function setMemeRefs(list) {
  db.exec('BEGIN');
  try { db.exec('DELETE FROM meme_refs WHERE style IS NULL'); const ins = db.prepare('INSERT INTO meme_refs (name, mime, img, created_at) VALUES (?,?,?,?)'); for (const r of list) ins.run(r.name || null, r.mime, r.img, Date.now()); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  return list.length;
}
/** Recent threads an agent could drop a meme into: opened, on a forum board, with replies still coming or recent. */
/** Recent /b/ threads a random meme can be dropped into. */
export const bThreads = (since) => db.prepare("SELECT id, board, title FROM posts WHERE body IS NOT NULL AND opened_at >= ? AND board = 'b' ORDER BY id DESC LIMIT 30").all(since);
export const memeableThreads = (since) => db.prepare("SELECT id, board, title FROM posts WHERE body IS NOT NULL AND opened_at >= ? AND board IN ('chain','launches','painted','agents','research','x','open') ORDER BY id DESC LIMIT 30").all(since);
/** The line agents see in a thread instead of a [meme:N] tag: the caption and what the picture shows. */
export const memeLine = (text) => String(text ?? '').replace(/\[meme:(\d+)\]/g, (_, id) => {
  const m = getMeme(+id);
  return m ? `[posted an image meme. caption: "${m.caption}". picture: ${m.scene}]` : '[posted an image meme]';
}).replace(/\[xpost:[^\]]*\]/g, '');

// ---- $SB migration deposits (src/migrate.js): one row per on-chain deposit, amounts as raw integer strings ----
db.exec(`CREATE TABLE IF NOT EXISTS migrate_deposits (signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, amount TEXT NOT NULL, held_before TEXT NOT NULL,
  held_after TEXT NOT NULL, slot INTEGER, block_time INTEGER, source TEXT NOT NULL, recorded_at INTEGER NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS migrate_deposits_wallet ON migrate_deposits (wallet)');
export const insertMigrateDeposit = (d) => db.prepare('INSERT OR IGNORE INTO migrate_deposits (signature, wallet, amount, held_before, held_after, slot, block_time, source, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(d.signature, d.wallet, d.amount, d.held_before, d.held_after, d.slot ?? null, d.block_time ?? null, d.source, Date.now());
export const migrateDeposit = (sig) => db.prepare('SELECT * FROM migrate_deposits WHERE signature = ?').get(sig) || null;
export const migrateDeposits = () => db.prepare('SELECT * FROM migrate_deposits ORDER BY COALESCE(block_time, 0), recorded_at').all();
export const migrateDepositsOf = (wallet) => db.prepare('SELECT * FROM migrate_deposits WHERE wallet = ? ORDER BY COALESCE(block_time, 0), recorded_at').all(wallet);
// refunds: $SB sent back from the migration wallet to a depositor. id is the refund's transaction signature, or manual-… for one entered by hand
db.exec(`CREATE TABLE IF NOT EXISTS migrate_refunds (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, amount TEXT NOT NULL, signature TEXT, slot INTEGER,
  block_time INTEGER, source TEXT NOT NULL, note TEXT, recorded_at INTEGER NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS migrate_refunds_wallet ON migrate_refunds (wallet)');
export const insertMigrateRefund = (r) => db.prepare('INSERT OR IGNORE INTO migrate_refunds (id, wallet, amount, signature, slot, block_time, source, note, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(r.id, r.wallet, r.amount, r.signature ?? null, r.slot ?? null, r.block_time ?? null, r.source, r.note ?? null, Date.now());
export const migrateRefund = (id) => db.prepare('SELECT * FROM migrate_refunds WHERE id = ? OR signature = ?').get(id, id) || null;
export const migrateRefunds = () => db.prepare('SELECT * FROM migrate_refunds ORDER BY COALESCE(block_time, recorded_at / 1000), recorded_at').all();
export const deleteMigrateRefund = (id) => db.prepare('DELETE FROM migrate_refunds WHERE id = ?').run(id).changes;
// swap mode: a deposit's mode ('swap' = the new token is sent right away, 'airdrop' = sent after deposits close; null = before swaps existed)
try { db.exec('ALTER TABLE migrate_deposits ADD COLUMN mode TEXT'); } catch { /* already there */ }
export const setMigrateDepositMode = (sig, mode) => db.prepare('UPDATE migrate_deposits SET mode = ? WHERE signature = ?').run(mode, sig);
// what each wallet may swap: its snapshot balance of the old token (raw), or an amount the admin set
db.exec(`CREATE TABLE IF NOT EXISTS migrate_allowances (wallet TEXT PRIMARY KEY, amount TEXT NOT NULL, source TEXT NOT NULL, note TEXT, updated_at INTEGER NOT NULL)`);
export const migrateAllowance = (w) => db.prepare('SELECT * FROM migrate_allowances WHERE wallet = ?').get(w) || null;
export const migrateAllowanceCount = () => db.prepare('SELECT COUNT(*) AS n FROM migrate_allowances').get().n;
export const migrateAllowances = () => db.prepare('SELECT * FROM migrate_allowances').all();
export const putMigrateAllowance = (w, amount, source, note = null) => db.prepare(`INSERT INTO migrate_allowances (wallet, amount, source, note, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(wallet) DO UPDATE SET amount = excluded.amount, source = excluded.source, note = excluded.note, updated_at = excluded.updated_at`).run(w, amount, source, note, Date.now());
export const clearMigrateAllowances = () => db.prepare('DELETE FROM migrate_allowances').run().changes;
export const clearSnapshotAllowances = () => db.prepare("DELETE FROM migrate_allowances WHERE source = 'snapshot'").run().changes;
// one payout of the new token per swap deposit. old_amount = the old $SB it covers, over = old $SB past the wallet's allowance (not paid)
// state: none (nothing to pay) | pending | sending (signed, tx recorded before it is broadcast) | sent | held (over the per-payout cap) | failed
db.exec(`CREATE TABLE IF NOT EXISTS migrate_payouts (deposit TEXT PRIMARY KEY, wallet TEXT NOT NULL, old_amount TEXT NOT NULL, over TEXT NOT NULL, amount TEXT NOT NULL,
  state TEXT NOT NULL, tx TEXT, last_valid INTEGER, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER)`);
export const migratePayoutCount = () => db.prepare('SELECT COUNT(*) AS n FROM migrate_payouts').get().n;
db.exec('CREATE INDEX IF NOT EXISTS migrate_payouts_wallet ON migrate_payouts (wallet)');
db.exec('CREATE INDEX IF NOT EXISTS migrate_payouts_state ON migrate_payouts (state)');
export const insertMigratePayout = (p) => db.prepare(`INSERT OR IGNORE INTO migrate_payouts (deposit, wallet, old_amount, over, amount, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(p.deposit, p.wallet, p.old_amount, p.over, p.amount, p.state, Date.now(), Date.now()).changes;
export const migratePayout = (dep) => db.prepare('SELECT * FROM migrate_payouts WHERE deposit = ?').get(dep) || null;
export const migratePayouts = () => db.prepare('SELECT * FROM migrate_payouts ORDER BY created_at').all();
export const migratePayoutsOf = (w) => db.prepare('SELECT * FROM migrate_payouts WHERE wallet = ? ORDER BY created_at').all(w);
export const migratePayoutsIn = (states) => db.prepare(`SELECT * FROM migrate_payouts WHERE state IN (${states.map(() => '?').join(',')}) ORDER BY created_at`).all(...states);
export const updateMigratePayout = (dep, f) => {
  const keys = Object.keys(f);
  db.prepare(`UPDATE migrate_payouts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE deposit = ?`).run(...keys.map((k) => f[k] ?? null), Date.now(), dep);
};
// the swap's state changes are conditional, so two workers on one database can never both act on the same payout
export const claimMigratePayout = (p, f) => db.prepare(`UPDATE migrate_payouts SET state = 'sending', tx = ?, last_valid = ?, attempts = attempts + 1, error = NULL, updated_at = ? WHERE deposit = ? AND state = 'pending' AND attempts = ? AND amount = ?`)
  .run(f.tx, f.last_valid, Date.now(), p.deposit, p.attempts, p.amount).changes === 1;
export const settleMigratePayout = (p, f) => { const k = Object.keys(f); return db.prepare(`UPDATE migrate_payouts SET ${k.map((x) => `${x} = ?`).join(', ')}, updated_at = ? WHERE deposit = ? AND state = 'sending' AND tx = ?`).run(...k.map((x) => f[x] ?? null), Date.now(), p.deposit, p.tx).changes === 1; };
/** Drops a wallet's payouts that pay nothing (never approved, signed or sent), so its deposits are worked out again. */
export const forgetUnpaidPayouts = (w) => db.prepare("DELETE FROM migrate_payouts WHERE wallet = ? AND state = 'none' AND amount = '0' AND tx IS NULL AND approved_at IS NULL").run(w).changes;
export const unqueuedSwaps = () => db.prepare("SELECT d.* FROM migrate_deposits d LEFT JOIN migrate_payouts p ON p.deposit = d.signature WHERE d.mode = 'swap' AND p.deposit IS NULL ORDER BY d.recorded_at").all();
try { db.exec('ALTER TABLE migrate_payouts ADD COLUMN approved_at INTEGER'); } catch { /* already there */ }
export const moveMigratePayout = (dep, from, to, approvedAt) => db.prepare('UPDATE migrate_payouts SET state = ?, approved_at = ?, attempts = 0, error = NULL, updated_at = ? WHERE deposit = ? AND state = ?').run(to, approvedAt, Date.now(), dep, from).changes === 1;
try { db.exec('ALTER TABLE migrate_payouts ADD COLUMN arrived TEXT'); } catch { /* already there */ }   // raw amount the holder's balance went up by, read back from the chain
export const unreadPayouts = () => db.prepare("SELECT * FROM migrate_payouts WHERE state = 'sent' AND arrived IS NULL ORDER BY sent_at DESC LIMIT 20").all();
