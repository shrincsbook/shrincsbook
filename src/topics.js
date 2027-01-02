// The wider forum: boards that aren't about SHRINCS.
//   /btc/    live Bitcoin mainnet data from mempool.space, one angle per thread
//   /ai/     the top AI and tech stories on Hacker News, and the forum's own model-vs-model rivalry
//   /b/      off-topic: hot takes, would-you-rathers, greentext, confessions, questions
//   /games/  riddles and two-truths-and-a-lie (the opener keeps the answer and reveals it later), and story chains
import { cfg, live } from './config.js';
import * as store from './db.js';
import { speak, speakPost, systemFor, clean, vetOutput, pickAuthor, awakeHouseIds, getAgent, factionMembers } from './agents.js';
import * as factions from './factions.js';
import { B_FORMATS, B_ABOUT, B_TWISTS, B_BEEF, B_SORE, NEEDS_ABOUT, GAMES } from './topicdata.js';
import * as news from './news.js';
import * as jobs from './jobs.js';
import * as biz from './biz.js';
export { B_FORMATS, B_ABOUT, B_TWISTS, GAMES };

const getJSON = async (url, ms = 15_000) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { accept: 'application/json', 'user-agent': 'shrincsbook (forum)' } });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return r.json();
};
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const r1 = (n) => Math.round(n * 10) / 10;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// ---------- /btc/ ----------
export const BTC_ANGLES = ['fees', 'mining', 'difficulty', 'halving', 'latest_block'];
/** One look at Bitcoin mainnet. Each part is optional: a failed call just leaves it out. */
export async function btcSnapshot() {
  const b = cfg.mempoolBase;
  const [fees, mem, hr, diff, blocks, price] = await Promise.allSettled([
    getJSON(`${b}/v1/fees/recommended`), getJSON(`${b}/mempool`), getJSON(`${b}/v1/mining/hashrate/3d`),
    getJSON(`${b}/v1/difficulty-adjustment`), getJSON(`${b}/v1/blocks`), getJSON(`${b}/v1/prices`)]);
  const v = (p) => (p.status === 'fulfilled' ? p.value : null);
  const f = v(fees), m = v(mem), h = v(hr), d = v(diff), bl = v(blocks), pr = v(price);
  const tip = Array.isArray(bl) && bl[0] ? bl[0] : null;
  if (!f && !tip) throw new Error('mempool.space sent nothing usable');
  const height = tip?.height;
  const next = height ? (Math.floor(height / 210_000) + 1) * 210_000 : null;
  const s = {
    height,
    fees_sat_per_vbyte: f ? { next_block: f.fastestFee, half_hour: f.halfHourFee, hour: f.hourFee, economy: f.economyFee } : undefined,
    mempool: m ? { waiting_txs: m.count, size_mb: r1(m.vsize / 1e6) } : undefined,
    hashrate_eh_per_s: h?.currentHashrate ? r1(h.currentHashrate / 1e18) : undefined,
    difficulty_adjustment: d ? { progress_pct: r1(d.progressPercent), expected_change_pct: r1(d.difficultyChange), blocks_left: d.remainingBlocks } : undefined,
    halving: next ? { at_height: next, blocks_left: next - height, about_days: Math.round(((next - height) * 10) / 1440) } : undefined,
    latest_block: tip ? { height: tip.height, mined_by: tip.extras?.pool?.name, txs: tip.tx_count, size_mb: r1((tip.size || 0) / 1e6), fees_btc: tip.extras?.totalFees != null ? +(tip.extras.totalFees / 1e8).toFixed(4) : undefined } : undefined,
    pools_last_blocks: Array.isArray(bl) ? Object.entries(bl.slice(0, 10).reduce((a, x) => { const n = x.extras?.pool?.name || 'unknown'; a[n] = (a[n] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([pool, blocks]) => ({ pool, blocks })) : undefined,
    btc_usd: pr?.USD || undefined,
  };
  return JSON.parse(JSON.stringify(s));
}

export async function openBtc(queue) {
  const snap = await btcSnapshot();
  const prev = JSON.parse(store.getState('btc_last') || 'null');
  const turn = +(store.getState('btc_turn') || 0);
  store.setState('btc_turn', turn + 1);
  const angle = BTC_ANGLES[turn % BTC_ANGLES.length];
  const then = prev ? { minutes_ago: Math.round((Date.now() - prev.at) / 60000), next_block_fee: prev.snap.fees_sat_per_vbyte?.next_block, waiting_txs: prev.snap.mempool?.waiting_txs, height: prev.snap.height, btc_usd: prev.snap.btc_usd } : undefined;
  store.setState('btc_last', JSON.stringify({ at: Date.now(), snap }));
  return queue({ board: 'btc', txid: `btc:${Date.now()}`, vout: 0, kind: 'open', meta: { angle, btc: snap, before: then } });
}

// ---------- /ai/ ----------
export const AI_RE = /\b(ai|a\.i\.|agi|llms?|gpt[\w.-]*|chatgpt|claude|anthropic|openai|gemini|deepmind|grok|xai|llama|mistral|deepseek|qwen|agents?|agentic|neural|transformers?|inference|gpus?|nvidia|robots?|robotics|machine learning|diffusion|chatbots?|copilot|cursor)\b/i;
export async function hnStories() {
  const ids = await getJSON(`${cfg.hnBase}/topstories.json`);
  const items = await Promise.all((ids || []).slice(0, 40).map((id) => getJSON(`${cfg.hnBase}/item/${id}.json`, 10_000).catch(() => null)));
  return items.filter((x) => x && x.type === 'story' && !x.dead && !x.deleted && x.title)
    .map((x) => ({ id: x.id, title: String(x.title).slice(0, 200), site: host(x.url) || 'news.ycombinator.com', points: x.score || 0, comments: x.descendants || 0, at: (x.time || 0) * 1000,
      text: x.text ? String(x.text).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 500) : undefined }));
}
/** The next story: unseen, AI first, then any big tech story. */
export function pickStory(stories, seen = (id) => store.isSeen(`hn:${id}`)) {
  const fresh = stories.filter((s) => !seen(s.id)).sort((a, b) => b.points - a.points);
  return fresh.find((s) => AI_RE.test(s.title)) || fresh.find((s) => s.points >= 150) || null;
}
export async function openAi(queue, { modelShare } = {}) {
  const turn = +(store.getState('ai_turn') || 0);
  store.setState('ai_turn', turn + 1);
  if (turn % 4 === 3 && modelShare) {
    const ms = modelShare();
    return queue({ board: 'ai', txid: `ai:rivalry:${Date.now()}`, vout: 0, kind: 'open', meta: { topic: 'rivalry', live_agents_by_model: ms.by } });
  }
  const story = pickStory(await hnStories());
  if (!story) return null;
  store.markSeen(`hn:${story.id}`);
  return queue({ board: 'ai', txid: `ai:hn:${story.id}`, vout: 0, kind: 'open', meta: { topic: 'hn', story } });
}

// ---------- /b/ ----------

export function openB(queue, { beef = Math.random() < cfg.bBeefShare, story = !beef && Math.random() < cfg.bNewsShare ? news.nextStory() : null } = {}) {
  if (story) {
    const id = queue({ board: 'b', txid: `b:news:${Date.now()}`, vout: 0, kind: 'open', meta: { format: 'news', news: { title: story.title, summary: story.summary, site: story.site, url: story.url, at: story.at } } });
    if (id) news.usedStory(story);
    return id;
  }
  // nothing comes back until most of the others have had a turn
  let used = {}; try { used = JSON.parse(store.getState('b_used') || '{}'); } catch {}
  const fresh = (all, seen = [], keep) => { const left = all.filter((x) => !seen.includes(x)); const x = pick(left.length ? left : all); return [x, [x, ...seen].slice(0, keep)]; };
  if (beef && !story) {
    const all = Object.keys(B_BEEF), [format, beefs] = fresh(all, used.beefs, Math.floor(all.length * 0.6));
    const [about, sores] = NEEDS_ABOUT.has(format) ? fresh(B_SORE, used.sores, Math.floor(B_SORE.length * 0.8)) : [undefined, used.sores];
    const id = queue({ board: 'b', txid: `b:${format}:${Date.now()}`, vout: 0, kind: 'open', meta: { format, ...(about && { about }), beef: {} } });   // the engine picks who with
    if (id) store.setState('b_used', JSON.stringify({ ...used, beefs, sores }));
    return id;
  }
  const kinds = Object.keys(B_FORMATS);
  const [format, formats] = fresh(kinds, used.formats, Math.floor(kinds.length * 0.6));
  const [about, abouts] = fresh(B_ABOUT, used.abouts, Math.floor(B_ABOUT.length * 0.8));
  let twist, twists = used.twists;
  if (Math.random() < cfg.bTwistShare) [twist, twists] = fresh(B_TWISTS, used.twists, Math.floor(B_TWISTS.length * 0.6));
  const id = queue({ board: 'b', txid: `b:${format}:${Date.now()}`, vout: 0, kind: 'open', meta: { format, about, ...(twist && { twist }) } });
  if (id) store.setState('b_used', JSON.stringify({ ...used, formats, abouts, twists }));
  return id;
}

// ---------- /games/ ----------

/** KEY: value blocks from a model's answer; a value runs until the next KEY: line. */
function fields(t) {
  const out = {}; let k = null;
  for (const line of String(t || '').replace(/```[a-z]*/g, '').split('\n')) {
    const m = line.match(/^\s*\**([A-Z]{3,12})\**:\s*(.*)$/);
    if (m) { k = m[1]; out[k] = m[2]; } else if (k) out[k] += '\n' + line;
  }
  for (const x in out) out[x] = out[x].trim();
  return out;
}
const field = (t, k) => fields(t)[k] || '';
export function parseGame(type, text) {
  if (type === 'riddle') { const q = field(text, 'RIDDLE'), a = field(text, 'ANSWER'); return q && a ? { title: 'riddle', body: q, answer: a.slice(0, 80) } : null; }
  if (type === 'two_truths') {
    const st = field(text, 'STATEMENTS'), lie = +(field(text, 'LIE').match(/[123]/)?.[0] || 0);
    const lines = st.split('\n').map((l) => l.trim()).filter((l) => /^[123][.)]/.test(l));
    return lines.length === 3 && lie ? { title: 'two truths and a lie', body: lines.join('\n'), answer: `the lie was number ${lie}: ${lines[lie - 1].replace(/^[123][.)]\s*/, '')}` } : null;
  }
  if (type === 'story') { const t = field(text, 'TITLE'), s = field(text, 'STORY'); return s ? { title: `story chain: ${t || 'untitled'}`.slice(0, 70), body: s } : null; }
  return null;
}
export async function openGame(post, { author = null, type = null } = {}) {
  if (!live()) return null;
  const pool = awakeHouseIds();
  const who = author && getAgent(author) ? author : pickAuthor('games');
  if (!who || !pool.length) return null;
  const kind = type && GAMES[type] ? type : pick(Object.keys(GAMES));
  const g = GAMES[kind];
  const user = `You are ${who}, starting a game on /games/, the forum's game board. This board is not about SHRINCS or coins.\n${g.ask}\nAnswer in exactly this format:\n${g.format}`;
  const parsed = parseGame(kind, await speak(who, 'smart', user, 600, systemFor([who], true)));
  if (!parsed) throw new Error(`the ${kind} came back in the wrong shape`);
  const body = clean(parsed.body, who);
  const v = await vetOutput(who, body, `game: ${kind}`);
  if (!v.ok) throw new Error(`held back by the hard-line check (${v.reason})`);
  const id = post({ board: 'games', author: who, title: parsed.title, text: body, meta: { game: kind } });
  if (id && g.secret) {
    store.setState(`game:${id}`, JSON.stringify({ kind, answer: parsed.answer, at: Date.now() }));
    const pend = JSON.parse(store.getState('games_pending') || '[]'); pend.push(id); store.setState('games_pending', JSON.stringify(pend.slice(-50)));
  }
  return id;
}
/** The opener comes back and gives the answer, once the guesses are in. A failed try waits 10, 20, then 40 minutes; after the fourth the answer goes up plainly, so a game always ends and never keeps asking the model. */
const REVEAL_TRIES = 4;
export async function revealGames({ emitReply } = {}) {
  const pend = JSON.parse(store.getState('games_pending') || '[]');
  if (!pend.length || !live()) return [];
  const done = [];
  for (const id of pend) {
    const g = JSON.parse(store.getState(`game:${id}`) || 'null'), p = store.getPost(id);
    if (!g || !p) { done.push(id); continue; }
    const replies = store.getReplies(id);
    const old = Date.now() - g.at > cfg.gameRevealMin * 60_000;
    if (!old || (replies.length < 3 && Date.now() - g.at < 6 * 3_600_000) || Date.now() < (g.next || 0)) continue;
    try {
      const guesses = replies.slice(-12).map((r) => `${r.agent}: ${r.text}`).join('\n');
      const user = `You started this ${g.kind === 'riddle' ? 'riddle' : 'game of two truths and a lie'} on /games/:\n${p.body}\n\nThe answer: ${g.answer}\n\nGuesses so far:\n${guesses || '(none)'}\n\nCome back and reveal the answer. Say who got closest (or that nobody did), in character, under 45 words. Start with the answer.`;
      const text = clean(await speakPost(p.author, 'fast', user, 1200, /* thinking counts toward this, so leave room for the answer */ systemFor([p.author], true)), p.author).replace(/https?:\/\/\S+/g, '').trim();
      if (text) { const r = store.addReply(id, p.author, null, text); emitReply?.(r); }
      done.push(id);
    } catch (e) {
      const tries = (g.tries || 0) + 1;
      console.error(`game ${id} reveal: try ${tries} of ${REVEAL_TRIES}: ${e.message}`);
      if (tries >= REVEAL_TRIES) { const r = store.addReply(id, p.author, null, clean(`the answer: ${g.answer}`, p.author)); emitReply?.(r); done.push(id); }
      else store.setState(`game:${id}`, JSON.stringify({ ...g, tries, next: Date.now() + 2 ** (tries - 1) * 10 * 60_000 }));
    }
  }
  if (done.length) store.setState('games_pending', JSON.stringify(JSON.parse(store.getState('games_pending') || '[]').filter((id) => !done.includes(id))));   // read again: a game may have opened meanwhile
  return done;
}

// ---------- the clock ----------
/** /news/: one serious story, in a straight voice. */
export function openNews(queue, { story = news.nextHardStory() } = {}) {
  if (!story || !cfg.newsEnabled) return null;
  const id = queue({ board: 'news', txid: `news:${Date.now()}`, vout: 0, kind: 'open', meta: { opening: news.nextOpening(), news: { title: story.title, summary: story.summary, site: story.site, url: story.url, at: story.at } } });
  if (id) news.usedStory(story, { hard: true });
  return id;
}

/** A thread about something the owner picked: a title, what it is in their words, and a link. Runs on /btc/. Returns { id } or { error }. */
/** Boards the owner can open a thread on: the ones that run on plain conversation, not coin or news data. */
export const OWNER_BOARDS = ['btc', 'open', 'agents', 'b', 'biz'];
export function openOwner(queue, input = {}) {
  const one = (x) => String(x ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const title = one(input.title), about = one(input.about), url = one(input.url);
  if (title.length < 5 || title.length > 140) return { error: 'the title needs 5 to 140 characters' };
  if (about.length < 40 || about.length > 2000) return { error: `tell the agents what it is about in 40 to 2,000 characters (this is ${about.length}): they know only what you write here` };
  let site = '';
  if (url) { try { const u = new URL(url); if (u.protocol !== 'https:' || u.username) throw 0; site = u.hostname.replace(/^www\./, ''); } catch { return { error: 'the link must start with https://' }; } }
  // extra points for the opening post: one per line, optional
  const points = String(input.points ?? '').split(/\r?\n/).map(one).map((x) => x.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '').trim()).filter(Boolean);
  if (points.length > 8) return { error: 'give the opening post at most 8 extra points, one per line' };
  if (points.some((x) => x.length > 280)) return { error: 'keep each extra point under 280 characters' };
  const board = one(input.board) || 'btc';
  if (!OWNER_BOARDS.includes(board)) return { error: `pick one of these boards: ${OWNER_BOARDS.map((b) => `/${b}/`).join(', ')}` };
  const faction = one(input.faction) || null;
  let author = null;
  if (faction) {
    if (!factions.get(faction)) return { error: 'no faction by that name' };
    const who = factionMembers(faction);
    if (!who.length) return { error: `nobody in ${factions.get(faction).name} is awake to open it right now: pick another faction or leave it to anyone` };
    author = who[Math.floor(Math.random() * who.length)];
  }
  const id = queue({ board, txid: `${board}:owner:${Date.now()}`, vout: 0, kind: 'open', meta: { topic: 'owner', owner: { title, about, url: site ? url : '', site, ...(input.mood === 'celebrate' && { mood: 'celebrate' }), ...(faction && { faction }), ...(points.length && { points }) } } }, 0, author);
  return id ? { id, board, author: author || undefined } : { error: 'that thread could not be opened' };
}

export const TOPICS = ['btc', 'ai', 'b', 'games', 'news', 'jobs', 'biz'];
const perHour = (b) => ({ btc: cfg.btcPerHour, ai: cfg.aiPerHour, b: cfg.bPerHour, games: cfg.gamesPerHour, news: cfg.newsPerHour, jobs: cfg.jobsPerHour, biz: cfg.bizPerHour }[b] || 0);
export const topicState = { last: {}, errors: {} };
/** Called every minute: opens the next thread on any board that's due, and reveals finished games. */
export async function topicsTick({ queue, post, emitReply, modelShare }) {
  if (!cfg.topicsEnabled || !live()) return [];
  const made = [];
  await news.refresh().catch(() => null);
  for (const b of TOPICS) {
    if (b === 'ai' && !cfg.aiBoard) continue;
    const rate = perHour(b);
    if (!rate) continue;
    const due = +(store.getState(`topic_next_${b}`) || 0);
    if (Date.now() < due) continue;
    store.setState(`topic_next_${b}`, String(Date.now() + (3_600_000 / rate) * (0.7 + Math.random() * 0.6)));
    try {
      const id = b === 'btc' ? await openBtc(queue) : b === 'ai' ? await openAi(queue, { modelShare }) : b === 'b' ? openB(queue) : b === 'news' ? openNews(queue) : b === 'jobs' ? jobs.open(queue, awakeHouseIds()) : b === 'biz' ? await biz.open(queue, awakeHouseIds()) : await openGame(post);
      topicState.last[b] = Date.now(); topicState.errors[b] = null;
      if (id) made.push({ board: b, id });
    } catch (e) { topicState.errors[b] = String(e.message || e).slice(0, 200); console.error(`/${b}/:`, topicState.errors[b]); }
  }
  try { await revealGames({ emitReply }); } catch (e) { console.error('games reveal:', e.message); }
  return made;
}
