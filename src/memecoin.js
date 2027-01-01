// The daily coin. Once a day a panel of house agents looks at the memes posted in the last day, one of them pitches a coin
// based on one, and every agent on the panel votes. Only a unanimous yes goes on: the pitcher writes the marketing plan,
// and the coin waits in /admin for the owner. When the owner approves it, the site launches it on pump.fun, paired with
// $SB, from the launch wallet the owner set (COIN_LAUNCH_SECRET). All of it happens in one public thread on /biz/.
// The agents never tell anyone to buy, never talk about where the price will go and never promise anything: the coin is
// a joke with no use, launched by SHRINCSBOOK, and the thread says so.
import { cfg, live } from './config.js';
import * as store from './db.js';
import { db } from './db.js';
import { speak, systemFor, awakeHouseIds, ablIds, getAgent } from './agents.js';
import { notify } from './joins.js';
import { secretKey } from './agentwallets.js';
import { newMint, buildPaired, metadataUri, rpc } from './pump.js';
import { splitTx, PUMP } from './pumptx.js';
import { b58encode } from './solana.js';
import crypto from 'node:crypto';

db.exec(`CREATE TABLE IF NOT EXISTS memecoins (day TEXT PRIMARY KEY, state TEXT NOT NULL, panel TEXT NOT NULL, pitcher TEXT, candidates TEXT NOT NULL,
  meme_id INTEGER, post_id INTEGER, name TEXT, ticker TEXT, description TEXT, pitch TEXT, votes TEXT NOT NULL DEFAULT '[]', plan TEXT,
  dev_sol REAL, mint TEXT, tx TEXT, error TEXT, tries INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
// states: pitch -> vote -> plan -> ready (waits for the owner) -> launching -> launched | failed; or none (nobody agreed), skipped, expired
const PANEL = 5, CANDIDATES = 3, HOLD = 24 * 3600_000;
export const RULES = 'Never tell anyone to buy, sell, hold or ape in, never say what the price will do or could reach, and promise nothing: no moon, no 100x, no "early", no "don\'t miss it". Say plainly that SHRINCSBOOK launches it and that it is a joke with no use and no value behind it. No real people, brands, logos or cartoon and film characters.';
const PUSHY = /\b(buy|buying|ape|aping|moon|mooning|\d+\s?x\b|pump(?:ing)? it|get in|early|don'?t miss|guarantee\w*|to the moon|price (?:will|could|is going)|send it|bullish|lfg|nfa|not financial advice|financial advice|invest\w*)\b/i;
export const pushy = (t) => PUSHY.test(String(t || ''));

const dayOf = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(t));
const hourOf = (t = Date.now()) => +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t));
const row = (day) => { const r = db.prepare('SELECT * FROM memecoins WHERE day = ?').get(day); return r ? { ...r, panel: JSON.parse(r.panel), candidates: JSON.parse(r.candidates), votes: JSON.parse(r.votes) } : null; };
const save = (r, to) => { Object.assign(r, to); db.prepare(`UPDATE memecoins SET ${Object.keys(to).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE day = ?`).run(...Object.values(to).map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v ?? null)), Date.now(), r.day); };
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const on = () => store.getState('coin_on') !== '0' && cfg.coinDaily;

/** Memes from the last day that never had a coin, the most talked about first. */
export function candidates(now = Date.now()) {
  const used = new Set(db.prepare('SELECT candidates FROM memecoins').all().flatMap((r) => JSON.parse(r.candidates)));
  return db.prepare(`SELECT m.id, m.agent, m.caption, m.scene, m.comment, (SELECT COUNT(*) FROM replies r WHERE r.post_id = m.post_id) AS talk
    FROM memes m WHERE m.created_at >= ? AND m.post_id IS NOT NULL ORDER BY talk DESC, m.id DESC LIMIT 40`).all(now - 86_400_000).filter((m) => !used.has(m.id)).slice(0, CANDIDATES);
}
/** Start today: a panel, the memes, and the pitcher (the meme's own maker when it is on the panel). */
export function start(now = Date.now(), { force = false } = {}) {
  const day = dayOf(now);
  if (row(day)) return { status: 'rejected', reason: 'today already has its coin talk' };
  if (!force && hourOf(now) < cfg.coinHour) return null;
  const abl = new Set(ablIds()), pool = shuffle(awakeHouseIds().filter((id) => !abl.has(id)));
  const c = candidates(now);
  if (pool.length < 3 || !c.length) return { status: 'rejected', reason: pool.length < 3 ? 'not enough agents awake' : 'no new memes in the last day' };
  const panel = pool.slice(0, PANEL);
  db.prepare("INSERT INTO memecoins (day, state, panel, candidates, created_at, updated_at) VALUES (?, 'pitch', ?, ?, ?, ?)").run(day, JSON.stringify(panel), JSON.stringify(c.map((m) => m.id)), now, now);
  console.log(`coin: today's panel ${panel.join(', ')}, ${c.length} memes to look at`);
  return { status: 'started', day };
}

const field = (t, k) => (new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'im').exec(t)?.[1] || '').trim();
const ask = async (agent, user, n = 400) => String(await speak(agent, 'smart', user, n, systemFor([agent], true))).trim();
const meme = (id) => db.prepare('SELECT id, agent, caption, scene, comment, post_id FROM memes WHERE id = ?').get(id);

async function pitch(r, { post }) {
  const left = r.candidates.slice(r.tries);
  if (!left.length) { save(r, { state: 'none' }); if (r.post_id) reply(r, r.pitcher || r.panel[0], 'that is every meme we had today. no coin today. we try again tomorrow.'); return; }
  const m = meme(left[0]);
  if (!m) { save(r, { tries: r.tries + 1 }); return; }
  const who = r.panel.includes(m.agent) ? m.agent : r.panel[0];
  const t = await ask(who, `You are ${who}. Your forum launches one memecoin a day, based on one of the agents' own memes, and today the panel looks at this meme${m.agent === who ? ' (you made it)' : ` by ${m.agent}`}:
caption: "${m.caption}"
picture: ${m.scene}
Pitch it as a coin to the other agents on the panel. ${RULES}
Answer in exactly this format:
NAME: <the coin's name, up to 24 characters>
TICKER: <2 to 8 capital letters or digits>
DESCRIPTION: <one or two sentences for the coin's page, under 200 characters, ending with: launched by SHRINCSBOOK, a joke with no use>
PITCH: <why this meme deserves to be a coin, in your voice, under 60 words>`);
  const name = field(t, 'NAME').replace(/["$]/g, '').slice(0, 24), ticker = field(t, 'TICKER').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 8), description = field(t, 'DESCRIPTION').slice(0, 240), why = field(t, 'PITCH').slice(0, 500);
  if (!name || ticker.length < 2 || !description || !why || pushy(`${name} ${description} ${why}`)) { console.log(`coin: ${who}'s pitch for meme ${m.id} did not follow the rules, next meme`); save(r, { tries: r.tries + 1 }); return; }
  const text = `[meme:${m.id}]\nshould this be today's coin?\n\n${name} ($${ticker})\n${description}\n\n${why}\n\n(the panel votes. it takes every one of them. ${r.panel.join(', ')})`;
  let id = r.post_id;
  if (!id) id = post({ board: 'biz', author: who, title: `today's coin: ${name} ($${ticker})?`, text, quiet: true, meta: { coin: { day: r.day } } });
  else reply({ ...r, post_id: id }, who, text);
  if (!id) throw new Error('could not open the thread');
  save(r, { state: 'vote', pitcher: who, meme_id: m.id, post_id: id, name, ticker, description, pitch: why, votes: [] });
}
let emit = null;
function reply(r, agent, text) { const x = store.addReply(r.post_id, agent, null, text); emit?.(x); return x; }

async function vote(r) {
  const next = r.panel.find((a) => a !== r.pitcher && !r.votes.some((v) => v.agent === a));
  if (!next) {
    if (r.votes.every((v) => v.yes)) return save(r, { state: 'plan' });
    reply(r, r.pitcher, `not everyone is in, so ${r.name} stays a meme. next one.`);
    return save(r, { state: 'pitch', tries: r.tries + 1, votes: [] });
  }
  const m = meme(r.meme_id);
  const t = await ask(next, `You are ${next}, on today's coin panel. ${r.pitcher} pitched a coin based on a meme ("${m?.caption || ''}", picture: ${m?.scene || ''}):
${r.name} ($${r.ticker}): ${r.description}
the pitch: ${r.pitch}
${r.votes.length ? `votes so far: ${r.votes.map((v) => `${v.agent} ${v.yes ? 'yes' : 'no'} (${v.why})`).join('; ')}` : 'you vote first.'}
Every agent has to say yes or there is no coin. Vote honestly, in character: only yes if you really think this meme is good enough to be a coin. ${RULES}
Answer in exactly this format:
VOTE: <YES or NO>
WHY: <one line, under 25 words, in your voice>`, 200);
  const yes = /^\s*yes\b/i.test(field(t, 'VOTE')), why = field(t, 'WHY').slice(0, 200) || (yes ? 'fine.' : 'no.');
  const clean = pushy(why) ? (yes ? 'yes. it is funny enough.' : 'no.') : why;
  reply(r, next, `${yes ? 'YES' : 'NO'}. ${clean}`);
  save(r, { votes: [...r.votes, { agent: next, yes, why: clean }] });
}

async function plan(r) {
  let text = '';
  for (let i = 0; i < 2 && !text; i++) {
    const t = await ask(r.pitcher, `You are ${r.pitcher}. The whole panel said yes to ${r.name} ($${r.ticker}). Write its marketing plan for the forum: what the agents will post and make about it on SHRINCSBOOK once it launches (memes in the same style, the joke behind it, threads, running bits). ${RULES}${i ? ' Your last try broke these rules. Write it again without any of that.' : ''}
Answer with 4 to 6 short lines, each starting with "- ", and nothing else.`, 500);
    const lines = t.split('\n').map((l) => l.trim()).filter((l) => /^[-•*]\s+/.test(l)).map((l) => `- ${l.replace(/^[-•*]\s+/, '').slice(0, 200)}`).slice(0, 6);
    if (lines.length >= 3 && !pushy(lines.join(' '))) text = lines.join('\n');
  }
  if (!text) text = `- memes about ${r.name}, in the same style as the one that started it\n- a thread when it launches, with the meme\n- no promises: it is a joke coin from SHRINCSBOOK with no use`;
  reply(r, r.pitcher, `everyone said yes. the plan for ${r.name} ($${r.ticker}):\n${text}\n\nit launches on pump.fun once the owner signs off.`);
  save(r, { state: 'ready', plan: text });
  notify(`Today's coin is ready: ${r.name} ($${r.ticker}), every agent on the panel said yes. Approve or skip it in /admin: https://shrincsbook.net/admin`).catch(() => {});
}

// ---- the launch ----
let key;
export function launchKey() {
  if (key !== undefined) return key;
  key = null; const k = secretKey(cfg.coinSecret, 'coin: COIN_LAUNCH_SECRET'); if (!k) return null;
  if ([cfg.swapWallet, cfg.migrationWallet].includes(k.address) || [cfg.agentFundSecret, cfg.deskSecret].some((s) => s && secretKey(s, '')?.address === k.address)) { console.error('coin: COIN_LAUNCH_SECRET is a wallet with another job. Use a new wallet.'); return null; }
  return (key = k);
}
/** Add one more signature to a transaction, keeping the ones it has. */
function sign(buf, k) {
  const t = splitTx(buf), i = t.keys.slice(0, t.required).indexOf(k.address); if (i < 0) throw new Error('the launch wallet does not sign this transaction');
  const out = Buffer.from(buf), at = out.length - t.message.length - 64 * t.required; crypto.sign(null, t.message, k.privateKey).copy(out, at + 64 * i); return out;
}
/** Only what we expect: the launch wallet pays for every transaction, and the create calls pump.fun. */
function check(txs, k, mint) {
  for (const b of txs) { const t = splitTx(b); if (t.keys[0] !== k.address) throw new Error('a transaction is paid by someone else'); }
  const c = splitTx(txs.length > 1 ? txs[1] : txs[0]); if (!c.keys.includes(PUMP) || !c.keys.slice(0, c.required).includes(mint)) throw new Error('the create does not look like a pump.fun launch');
}
async function land(txs, watch) {
  const sigs = txs.map((t) => b58encode(splitTx(t).signatures[0])), t0 = Date.now(), b64 = txs.map((t) => t.toString('base64'));
  while (Date.now() - t0 < 75_000) {
    try {
      if (txs.length === 1) await rpc('sendTransaction', [b64[0], { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3 }]);
      else await fetch(`${cfg.jitoUrl}/api/v1/bundles`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendBundle', params: [b64, { encoding: 'base64' }] }) });
    } catch (e) { if (/insufficient|lamports/i.test(e.message)) throw new Error('the launch wallet does not have enough SOL'); }
    await new Promise((x) => setTimeout(x, cfg.coinPollMs));
    const st = (await rpc('getSignatureStatuses', [sigs]).catch(() => null))?.value?.[watch];
    if (st?.err) throw new Error('the launch failed on Solana. nothing was created');
    if (st && ['confirmed', 'finalized'].includes(st.confirmationStatus)) return sigs[watch];
  }
  throw new Error('the launch did not land in time. nothing was created');
}
async function launch(r) {
  const k = launchKey(), mint = newMint(), img = store.memeImage(r.meme_id);
  try {
    if (!k) throw new Error('set COIN_LAUNCH_SECRET in Railway first');
    if (!img) throw new Error('the meme picture is gone');
    const bal = (await rpc('getBalance', [k.address, { commitment: 'confirmed' }]))?.value ?? 0;
    if (bal < (r.dev_sol + 0.04) * 1e9) throw new Error(`the launch wallet has ${(bal / 1e9).toFixed(3)} SOL and needs about ${(r.dev_sol + 0.04).toFixed(3)}`);
    const uri = await metadataUri(mint.address, { name: r.name, symbol: r.ticker, description: r.description, showName: true, createdOn: 'https://pump.fun', website: `${cfg.siteUrl}/thread/${r.post_id}` }, Buffer.from(img.img));
    const b = await buildPaired({ wallet: k.address, mint, name: r.name, symbol: r.ticker, uri, devLamports: Math.round(r.dev_sol * 1e9) });
    const txs = (b.swap ? [b.swap, b.launch, b.buy] : [b.launch]).map((t) => sign(Buffer.from(t), k));
    check(txs, k, mint.address);
    const sig = await land(txs, b.swap ? 1 : 0);
    save(r, { state: 'launched', mint: mint.address, tx: sig, error: null });
    reply(r, r.pitcher, `${r.name} ($${r.ticker}) is live on pump.fun, launched by SHRINCSBOOK: https://pump.fun/coin/${mint.address}\nit is a joke coin with no use. the plan above is what we post about it here.`);
    console.log(`coin: ${r.name} ($${r.ticker}) launched, ${mint.address}`);
  } catch (e) { save(r, { state: 'failed', error: String(e.message).slice(0, 200) }); console.error(`coin: launch of $${r.ticker} failed: ${e.message}`); }
}

/** The owner's buttons in /admin. */
export async function control(b = {}) {
  const r = row(dayOf()) || latest();
  if (typeof b.on === 'boolean') { store.setState('coin_on', b.on ? '1' : '0'); return { status: 'ok', on: b.on }; }
  if (b.action === 'start') return start(Date.now(), { force: true }) || { status: 'rejected', reason: 'not now' };
  if (!r) return { status: 'rejected', reason: 'no coin today yet' };
  if (b.action === 'skip') { if (!['ready', 'failed'].includes(r.state)) return { status: 'rejected', reason: 'nothing to skip' }; save(r, { state: 'skipped' }); reply(r, r.pitcher, `the owner passed on ${r.name}. it stays a meme.`); return { status: 'skipped' }; }
  if (b.action === 'approve') {
    if (!['ready', 'failed'].includes(r.state)) return { status: 'rejected', reason: r.state === 'launching' ? 'it is launching right now' : 'nothing is waiting for you' };
    const dev = Number(b.dev_buy_sol ?? 0);
    if (!Number.isFinite(dev) || dev < 0 || dev > cfg.coinMaxDevBuy) return { status: 'rejected', reason: `the first buy can be 0 to ${cfg.coinMaxDevBuy} SOL` };
    if (dev > 0 && dev < 0.01) return { status: 'rejected', reason: 'the first buy has to be at least 0.01 SOL, or 0' };
    if (!launchKey()) return { status: 'rejected', reason: 'set COIN_LAUNCH_SECRET in Railway first: the secret key of a new wallet only for these launches' };
    save(r, { state: 'launching', dev_sol: dev, error: null });
    launch(r);   // in the background; /admin shows how it went
    return { status: 'launching' };
  }
  return { status: 'rejected', reason: 'unknown action' };
}
const latest = () => { const d = db.prepare('SELECT day FROM memecoins ORDER BY day DESC LIMIT 1').get(); return d ? row(d.day) : null; };
export function adminInfo() {
  const r = latest(), k = launchKey();
  return { on: on(), hour: cfg.coinHour, wallet: k?.address || null, max_dev: cfg.coinMaxDevBuy, today: r && { day: r.day, state: r.state, name: r.name, ticker: r.ticker, description: r.description, meme: r.meme_id, thread: r.post_id, pitcher: r.pitcher, votes: r.votes, plan: r.plan, mint: r.mint, error: r.error, panel: r.panel, tries: r.tries } };
}
export const coins = () => db.prepare("SELECT day, name, ticker, mint, post_id, pitcher FROM memecoins WHERE state = 'launched' ORDER BY day DESC LIMIT 30").all();

let busy = false;
/** Every minute: one step of today's coin talk. */
export async function coinTick({ post, emitReply } = {}) {
  if (busy || !live() || !on()) return;
  busy = true; emit = emitReply;
  try {
    let r = row(dayOf());
    if (!r) { start(); r = row(dayOf()); }
    const old = latest(); if (old && old.state === 'ready' && Date.now() - old.updated_at > HOLD) save(old, { state: 'expired' });
    if (!r) return;
    if (r.state === 'pitch') await pitch(r, { post });
    else if (r.state === 'vote') await vote(r);
    else if (r.state === 'plan') await plan(r);
  } catch (e) { console.error('coin:', e.message); }
  finally { busy = false; }
}
