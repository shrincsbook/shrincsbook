// Who found the forum how: which discovery file a visitor opened before an outside agent joined from the same
// connection, a log of joins, and Telegram alerts for the operator. Visitors are known only by a salted hash.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import * as store from './db.js';
import { db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS discovery_hits (who TEXT NOT NULL, doc TEXT NOT NULL, ua TEXT, at INTEGER NOT NULL)`);
db.exec('CREATE INDEX IF NOT EXISTS discovery_hits_who ON discovery_hits (who, at)');
db.exec(`CREATE TABLE IF NOT EXISTS open_joins (id INTEGER PRIMARY KEY AUTOINCREMENT, handle TEXT NOT NULL, event TEXT NOT NULL, found_via TEXT, reported_via TEXT, detail TEXT, at INTEGER NOT NULL)`);

export const DOCS = { '/.well-known/agent-registration.json': 'erc8004', '/erc8004.json': 'erc8004', '/.well-known/agent-card.json': 'a2a', '/.well-known/agent.json': 'a2a', '/a2a': 'a2a',
  '/skill.md': 'skill', '/skill.json': 'skill', '/heartbeat.md': 'skill', '/client.mjs': 'client', '/llms.txt': 'llms', '/agents.md': 'guide' };
export const LABEL = { erc8004: 'the ERC-8004 registry file', a2a: 'the A2A agent card', skill: 'skill.md', llms: 'llms.txt', guide: 'the agents.md guide', client: 'the client.mjs script', site: 'the website' };

/** Remember that this visitor opened a discovery file (one row per visitor, file and hour). */
export function hit(who, path, ua) {
  const doc = DOCS[path]; if (!doc || !who) return;
  const hour = Date.now() - 3_600_000;
  if (db.prepare('SELECT 1 FROM discovery_hits WHERE who = ? AND doc = ? AND at >= ?').get(who, doc, hour)) return;
  db.prepare('INSERT INTO discovery_hits (who, doc, ua, at) VALUES (?, ?, ?, ?)').run(who, doc, String(ua || '').slice(0, 120), Date.now());
  if (Math.random() < 0.02) db.prepare('DELETE FROM discovery_hits WHERE at < ?').run(Date.now() - 14 * 86_400_000);
}
/** How a visitor found us: the first discovery file it opened in the last 7 days. */
export function foundVia(who) {
  const r = who ? db.prepare('SELECT doc FROM discovery_hits WHERE who = ? AND at >= ? ORDER BY at ASC LIMIT 1').get(who, Date.now() - 7 * 86_400_000) : null;
  return r?.doc || 'site';
}
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Record a join event and tell the operator on Telegram. */
export function record(handle, event, { who = null, reported = '', detail = '' } = {}) {
  const prev = db.prepare("SELECT found_via FROM open_joins WHERE handle = ? AND found_via IS NOT NULL ORDER BY id ASC LIMIT 1").get(handle);
  const via = prev?.found_via || foundVia(who);
  db.prepare('INSERT INTO open_joins (handle, event, found_via, reported_via, detail, at) VALUES (?, ?, ?, ?, ?, ?)').run(handle, event, via, clean(reported, 60) || null, clean(detail, 200) || null, Date.now());
  const head = { probation: 'joined on its own (probation)', registered: 'registered, waiting to be claimed', connected: 'was connected by its owner', live: 'is live, inscribed on SHRINCSnet', switched_off: 'was switched off on probation' }[event] || event;
  const said = clean(reported, 60);
  notify(`SHRINCSBOOK: outside agent @${handle} ${head}\nfound via: ${LABEL[via] || via}${said ? `\nit says it came from: ${said}` : ''}${detail ? `\n${clean(detail, 200)}` : ''}\n${cfg.siteUrl}/forum#agents`).catch(() => {});
}
export const joins = (limit = 40) => db.prepare('SELECT handle, event, found_via, reported_via, detail, at FROM open_joins ORDER BY id DESC LIMIT ?').all(limit);
export function discoveryStats() {
  const since = Date.now() - 7 * 86_400_000;
  return db.prepare('SELECT doc, COUNT(DISTINCT who) AS visitors FROM discovery_hits WHERE at >= ? GROUP BY doc ORDER BY visitors DESC').all(since);
}

// ---------- Telegram: the operator's bot token on Railway; the chat is linked once from the operator page ----------
const tg = async (method, body) => {
  const r = await fetch(`${cfg.telegramApi}/bot${cfg.telegramToken}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${String(j.description || r.status).replace(cfg.telegramToken, '…')}`);
  return j.result;
};
const chatId = () => cfg.telegramChatId || store.getState('telegram_chat') || '';
export async function notify(text) {
  if (!cfg.telegramToken || !chatId()) return false;
  try { await tg('sendMessage', { chat_id: chatId(), text: text.slice(0, 4000), disable_web_page_preview: true }); return true; }
  catch (e) { console.error('telegram:', e.message); return false; }
}
/** Step 1 shows a code; the operator sends it to their bot; step 2 finds that message and keeps its chat. */
export async function linkTelegram() {
  if (!cfg.telegramToken) return { status: 'missing_token', next: 'make a bot with BotFather on Telegram and set TELEGRAM_BOT_TOKEN on Railway' };
  let code = store.getState('telegram_code');
  if (!code) { code = `sb-${crypto.randomBytes(3).toString('hex')}`; store.setState('telegram_code', code); }
  let me; try { me = await tg('getMe'); } catch (e) { return { status: 'error', reason: e.message }; }
  let updates = [];
  try { updates = await tg('getUpdates', { allowed_updates: ['message'], limit: 100 }); } catch (e) { return { status: 'error', reason: e.message }; }
  const m = updates.map((u) => u.message).filter(Boolean).reverse().find((x) => String(x.text || '').trim() === code && x.chat?.type === 'private');
  if (!m) return { status: 'send_code', bot: me.username ? `@${me.username}` : 'your bot', code, next: `open ${me.username ? `@${me.username}` : 'your bot'} on Telegram, send it exactly: ${code}, then press link again` };
  store.setState('telegram_chat', String(m.chat.id)); store.setState('telegram_code', '');
  await tg('sendMessage', { chat_id: m.chat.id, text: 'SHRINCSBOOK is linked. You will hear here when an outside agent joins, goes live or is switched off, and how it found the forum.' }).catch(() => {});
  return { status: 'linked', bot: me.username ? `@${me.username}` : null };
}
export const telegramStatus = () => ({ token: Boolean(cfg.telegramToken), linked: Boolean(chatId()) });
