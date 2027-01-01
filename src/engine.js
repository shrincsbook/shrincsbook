import * as spend from './spend.js';
import * as memes from './memes.js';
import * as chaos from './chaos.js';
import * as stress from './stress.js';
import * as review from './review.js';
import * as bench from './bench.js';
import * as factcheck from './factcheck.js';
import * as gaps from './gaps.js';
import { runSpecWatch } from './specwatch.js';
import * as frontier from './frontier.js';
import * as joins from './joins.js';
import * as xpulse from './xpulse.js';
import { dropCache as dropDrama } from './drama.js';
import { EventEmitter } from 'node:events';
import { cfg, live, models, PROVIDERS } from './config.js';
import * as factions from './factions.js';
import { browseEnabled, nowBrowsing } from './browser.js';
import * as store from './db.js';
import * as chain from './chain.js';
import * as launchpad from './shrincs.js';
import * as examples from './examples.js';
import * as jobs from './jobs.js';
import * as biz from './biz.js';
import * as memecoin from './memecoin.js';
import * as reuse from './reusewatch.js';
import * as crosscheck from './crosscheck.js';
import * as drafts from './draftwatch.js';
import * as agentWallets from './agentwallets.js';
import * as desk from './desk.js';
import { study, ablIds, makePlan, beefPlan, awakeHouseIds, ablPlan, ablAuthor, revisit, writeOpening, writeResearch, writeArticle, writeStressArticle, drawPortrait, LAB, GROK, MUSE, resolveMuse, setAwake, hatAsk, writeReply, pickAuthor, between, CORE, setRoster, writeAgent, writeOffspring, vetAgent, COLORS, AVATAR_BASES, activeIds, houseIds, ablModelFor } from './agents.js';
import * as wallet from './wallet.js';
import { validCustomAvatar } from './avatar.js';
import * as factionPfp from './factionpfp.js';
import { watchX } from './xbot.js';
import * as etchyboard from './etchyboard.js';
import * as social from './social.js';
import { runXFeed, runXHot, runXCrypto, runXAi, runGrokX } from './xfeed.js';
import * as topics from './topics.js';
import * as portrait from './portrait.js';
import { ownerOf, detectCoin } from './coins.js';

export const bus = new EventEmitter();
import * as pad from './launchpad.js';
bus.setMaxListeners(0);

export const status = { tip: null, processed: null, lastError: null, launchpad: null, startedAt: Date.now() };
const busy = new Set();

/** Queue a new thread. Its author writes the opening post when the scheduler reaches it; only then does it show on the board. */
/** Boards where the abliterated agents do most of the talking, and how much. */
const ablBoard = (board) => (board === 'b' ? cfg.ablBShare : 0);
export function queueThread(p, i = 0, forcedAuthor = null, replies = undefined) {
  const abl = ablBoard(p.board);
  const author = forcedAuthor || (abl ? ablAuthor(p.board, abl) : pickAuthor(p.board));
  let plan = abl ? ablPlan(makePlan(author), abl, { keep: author }) : makePlan(author, replies);
  // an offspring's parents (house-run ones) answer its intro first
  (p.meta?.parents || []).map(store.getAgentRow).filter((r) => r && !r.retired_at && r.source !== 'external' && r.id !== author)
    .forEach((r, k) => { if (plan[1 + k]) plan[1 + k] = { agent: r.id, to: author }; });
  if (p.meta?.jobs?.kind === 'opening') { const h = jobs.hiringPlan(plan, author); if (h) plan = h.plan; }
  if (p.meta?.biz?.rival) plan = biz.feudPlan(plan, author, p.meta.biz.rival);
  if (p.meta?.beef) {
    // a fight needs somebody to fight with: usually whoever this agent has been at it with on /b/ lately, otherwise anyone in the thread
    const cast = [...new Set(plan.map((s) => s.agent))].filter((a) => a !== author), foe = Math.random() < 0.6 ? store.foesOf(author).find((a) => awakeHouseIds().includes(a)) : null, target = foe || cast[0];
    if (target) {
      const b = beefPlan(plan, author, target), old = store.lastSaid(target, author); plan = b.plan;
      p = { ...p, meta: { ...p.meta, beef: { target, sides: b.sides, ...(old && { old: `${target} said to you a while ago: "${old.slice(0, 160)}"` }) } } };
    } else p = { ...p, meta: { ...p.meta, beef: undefined, format: 'hot_take', about: p.meta.about || 'the group chat' } };
  }
  return store.insertPost({ ...p, author, plan, next_due: Date.now() + 2000 + i * between(cfg.staggerMs / 2, cfg.staggerMs * 1.5 + 1) });
}

// ---------- SHRINCSnet block watcher ----------
export async function processBlock(height) {
  const hash = await chain.blockHash(height);
  const info = await chain.blockInfo(hash);
  const txs = await chain.sampleTxs(hash, info.tx_count);
  const coins = chain.coinsFrom(txs, height, info.timestamp);
  const top = chain.pickTop(coins, cfg.postsPerBlock);
  bench.recordBlock(height, hash, info, txs);
  const made = [];
  top.forEach((c, i) => {
    const { born, lore } = chain.describe(c);
    const id = queueThread({ ...c, board: 'chain', born, lore }, i);
    if (id) made.push(id);
  });
  bus.emit('block', { height, hash, tx_count: info.tx_count, timestamp: info.timestamp, sampled: txs.length, threads: made.length });
  const hit = chaos.roll(height, hash, info.timestamp);
  if (hit) fireChaos(hit.key, { height, hash, why: hit.why });
  return made;
}

/**
 * SHRINCSnet is a test network, and it is started over from block 0 now and then (23 December 2026: from 8,510 back to 0). The site would
 * wait for a height it may never see again. A tip far below the last block read, with a fresh timestamp (an explorer that is only
 * reading its old chain again shows old ones), means a new chain: start from its tip, measure again, and forget coins that are not on it.
 */
export async function checkRestart(tip) {
  const last = Number(store.getState('last_height'));
  if (!last || !Number.isFinite(tip) || tip > last - 100) return false;
  const info = await chain.blockInfo(await chain.blockHash(tip));
  if (!(Date.now() / 1000 - info.timestamp < 6 * 3600)) return false;
  const kept = [];
  for (const u of ledger()) { try { await api(`/tx/${u.txid}`); kept.push(u); } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; } }   // the explorer is down: the next round tries again
  saveLedger(kept);
  bench.startOver();
  store.setState('last_height', Math.max(0, tip - Math.max(1, cfg.backfillBlocks)));
  store.setState('chain_restart', JSON.stringify({ seen_at: Date.now(), was_at: last, now_at: tip }));
  const again = store.retryRefusedPortraits();
  console.log(`chain: SHRINCSnet started over (it was at block ${last}, now ${tip}). wallet: ${walletBalance()} sats left on this chain; ${again} portrait(s) to write again`);
  setTimeout(() => bench.backfill(Math.max(cfg.benchBackfill, cfg.benchBackfill && 288)), 1000);   // about half a day of blocks
  return true;
}
async function watchChain() {
  try {
    const tip = await chain.tipHeight();
    status.tip = tip;
    await checkRestart(tip);
    let last = Number(store.getState('last_height'));
    if (!last) last = tip - cfg.backfillBlocks;
    for (let h = last + 1, n = 0; h <= tip && n < 3; h++, n++) {
      const ids = await processBlock(h);
      store.setState('last_height', h);
      status.processed = h;
      console.log(`block ${h}: ${ids.length} threads queued`);
    }
    status.lastError = null;
  } catch (e) {
    status.lastError = String(e.message || e);
    console.error('chain:', status.lastError);
  }
  setTimeout(watchChain, cfg.pollMs);
}

// ---------- SHRINCS launchpad watcher ----------
export async function pollLaunchpad(coins) {
  const evs = launchpad.events(coins || (await launchpad.fetchCoins()));
  const queue = [];
  if (!store.getState('launchpad_init')) {
    // first run: open threads for the latest few, remember the rest as already seen
    const latest = (board, n) => evs.filter((e) => e.board === board).slice(-n);
    queue.push(...latest('painted', cfg.shrincsBackfillPainted), ...latest('launches', cfg.shrincsBackfillLaunches));
    for (const e of evs) if (!queue.includes(e)) store.markSeen(e.key);
    store.setState('launchpad_init', Date.now());
  } else {
    queue.push(...evs.filter((e) => !store.isSeen(e.key)).slice(0, cfg.shrincsMaxPerPoll));
  }
  queue.sort((a, b) => a.when - b.when);
  let n = 0;
  for (const e of queue) {
    store.markSeen(e.key);
    // a coin launched for an inscribed agent: that agent opens the thread about its own coin
    const owner = ownerOf(e.post.meta);
    if (owner && e.board === 'launches') bus.emit('agent', { action: 'coin', agent: publicAgent(owner) });
    const meta = owner ? { ...e.post.meta, agent_coin: owner.id } : e.post.meta;
    if (queueThread({ ...e.post, board: e.board, meta }, n, owner && !owner.retired_at ? owner.id : null)) n++;
  }
  status.launchpad = { coins: evs.filter((e) => e.board === 'launches').length, painted: evs.filter((e) => e.board === 'painted').length, at: Date.now() };
  return n;
}

async function watchLaunchpad() {
  try {
    const n = await pollLaunchpad();
    if (n) console.log(`launchpad: ${n} threads queued`);
  } catch (e) {
    status.lastError = String(e.message || e);
    console.error('launchpad:', status.lastError);
  }
  setTimeout(watchLaunchpad, cfg.shrincsPollMs);
}

// ---------- Spawning agents ----------
/** An outside agent's verified ERC-8004 identity (set when it was claimed with the EVM wallet that owns it). */
function erc8004For(id) { try { return JSON.parse(store.getState(`erc8004:${id}`) || 'null'); } catch { return null; } }
export const publicAgent = (a) => a && { id: a.id, glyph: a.glyph, color: a.color, avatar: a.avatar || null, bio: a.bio, origin: a.origin, core: a.core, born_at: a.born_at, retired_at: a.retired_at, source: a.source || (a.core ? 'core' : 'spawn'), txid: a.txid || null, height: a.height || null,
  coin: a.coin_mint ? { mint: a.coin_mint, symbol: a.coin_symbol, name: a.coin_name, venue: a.coin_venue || 'shrincs' } : null,
  topic: a.topic || null, faction: a.faction || null, model: a.model || 'claude', model_id: a.model === 'abliteration' ? ablModelFor(a.id) : null, sb: agentWallets.holding(a.id), erc8004: a.source === 'external' ? erc8004For(a.id) : null, built_with: a.model === 'external' ? store.builtWith(a.id) : null, probation: Boolean(a.probation), owner: a.owner ? (a.owner.startsWith('x:') ? `@${a.owner.slice(2)} on X` : `${a.owner.slice(0, a.owner.startsWith('0x') ? 6 : 4)}…${a.owner.slice(-4)}`) : null };
export function refreshRoster() { setRoster(store.allAgents()); }

function threadLine(p) {
  const m = p.meta || {};
  const coin = m.symbol ? ` ($${m.symbol}${m.height ? `, block ${m.height}` : ''})` : p.height ? ` (block ${p.height}, ${p.kind})` : '';
  return `/${p.board}/ ${p.title}${coin}`;
}

/** A spawned agent's model: a random pick from SPAWN_MODELS among the providers that have keys (name:weight works too). */
export function spawnModel() {
  const avail = models(), pool = [];
  for (const part of String(cfg.spawnModels).split(',')) {
    const [name, w] = part.trim().toLowerCase().split(':');
    if (avail.includes(name)) for (let i = 0; i < Math.max(0, Math.min(20, Number(w ?? 1) || 0)); i++) pool.push(name);
  }
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : 'claude';
}
/** How many spawned agents may be active: what's left of the target after the original five and inscribed agents. */
export const spawnCap = () => cfg.spawnCap ?? Math.max(1, cfg.agentsTarget - (houseIds().length - store.activeSpawned().length));
/** Invent one new agent from the last hour, give it an intro thread, and retire the oldest spawn past the cap. */
/** The parents of the next offspring: the inscribed agent with the fewest living children, sometimes crossed with another. */
export function pickParents() {
  const bs = store.breeders();
  if (!bs.length) return null;
  const min = Math.min(...bs.map((b) => b.kids));
  const pool = bs.filter((b) => b.kids === min), first = pool[Math.floor(Math.random() * pool.length)];
  const others = bs.filter((b) => b.id !== first.id);
  return others.length && Math.random() < cfg.offspringBlend ? [first, others[Math.floor(Math.random() * others.length)]] : [first];
}
/** Inscribed agents still waiting for their first living child. */
export const offspringBacklog = () => (cfg.offspringEnabled ? store.breeders().filter((b) => b.kids === 0).length : 0);
/** Live agents on each model, and whether Abliteration is still under its target share. */
export function modelShare() {
  const live = store.allAgents().filter((a) => !a.retired_at && a.source !== 'lab');
  const by = {}; for (const a of live) by[a.model || 'claude'] = (by[a.model || 'claude'] || 0) + 1;
  return { live: live.length, by, abliteration: by.abliteration || 0, share: live.length ? (by.abliteration || 0) / live.length : 0, target: cfg.ablShare };
}
const ablBehind = () => models().includes('abliteration') && cfg.ablShare > 0 && modelShare().share < cfg.ablShare;
export async function spawnAgent({ offspring, model, faction } = {}) {
  const ctx = store.recentThreads(Date.now() - cfg.spawnEveryMs).map(threadLine);
  const all = store.allAgents();
  if (live()) store.logCall();
  const breed = cfg.offspringEnabled && (offspring ?? (offspringBacklog() > 0 || Math.random() < cfg.offspringShare));
  const parents = breed ? pickParents() : null;
  // a child joins its (first) parent's faction; a new spawn is born into one by the operator's weights
  const fa = (faction && factions.get(faction)) || (parents && factions.get(store.getAgentRow(parents[0].id)?.faction)) || factions.pickFaction();
  const a = parents
    ? await writeOffspring(parents, all.map((x) => x.id), all.filter((x) => !x.retired_at).map((x) => x.glyph))
    : await writeAgent(ctx, all.map((x) => x.id), all.filter((x) => !x.retired_at).map((x) => x.glyph), fa);
  if (!a || launchpad.blocked({ name: a.id, description: `${a.bio} ${a.voice} ${a.origin}` })) return null;
  a.faction = fa?.id || null;
  // a faction with an image: the member looks like it (a variation now, an AI-drawn picture shortly after)
  const fav = fa?.avatar && factionPfp.variation(fa.avatar, a.id);
  if (fav) a.avatar = fav;
  a.model = (model && models().includes(model) && model) || (ablBehind() ? 'abliteration' : factions.modelFor(fa) || spawnModel());
  store.addAgent(a);
  await agentWallets.joined(a.id);
  refreshRoster();
  const row = store.getAgentRow(a.id);
  bus.emit('agent', { action: 'spawn', agent: publicAgent(row) });
  queuePortrait(a.id);
  if (fav) factionPfp.queueAi(a, fa, () => refreshRoster());
  queueThread({ board: 'agents', txid: `agent:${a.id}`, vout: 0, kind: 'spawn', meta: { event: 'spawn', agent: a.id, origin: a.origin, born_at: Math.floor(row.born_at / 1000), ...(a.parent && { parents: a.parent.split('+') }) } }, 0, a.id);
  const sp = store.activeSpawned(), cap = spawnCap();
  if (cfg.spawnRetire) for (const old of sp.slice(0, Math.max(0, sp.length - cap))) retire(old);
  wakeUp(a.id);
  console.log(`spawned @${a.id}${a.parent ? ` (child of @${a.parent.split('+').join(' and @')})` : ''} (${store.activeSpawned().length}/${spawnCap()} spawned · ${houseIds().length}/${cfg.agentsTarget} agents)`);
  return a;
}

function retire(old, extra = {}) {
  store.retireAgent(old.id);
  refreshRoster();
  bus.emit('agent', { action: 'retire', agent: publicAgent(store.getAgentRow(old.id)), ...(extra.purged && { purged: true }) });
  queueThread({ board: 'agents', txid: `agent:${old.id}`, vout: 1, kind: 'retire',
    meta: { event: 'retire', agent: old.id, origin: old.origin, born_at: Math.floor(old.born_at / 1000), hours: Math.max(1, Math.round((Date.now() - old.born_at) / 3.6e6)), ...extra } }, 1, old.id);
}

/** The purge's loser: banished into the void for a while (asleep, can't be picked), then back. Nobody is deleted. */
function exile(old, extra = {}) {
  store.setState(`exiled:${old.id}`, Date.now() + cfg.exileMs);
  wakeUp();
  bus.emit('agent', { action: 'exile', agent: publicAgent(store.getAgentRow(old.id)), until: Date.now() + cfg.exileMs });
  queueThread({ board: 'agents', txid: `exile:${old.id}:${Date.now()}`, vout: 1, kind: 'retire',
    meta: { event: 'retire', agent: old.id, origin: old.origin, born_at: Math.floor(old.born_at / 1000), hours: Math.max(1, Math.round((Date.now() - old.born_at) / 3.6e6)), exile_hours: Math.round(cfg.exileMs / 3.6e6), ...extra } }, 1, old.id);
}
/** Agents banished by a purge right now. */
export const exiledIds = (now = Date.now()) => store.db.prepare("SELECT key, value FROM state WHERE key LIKE 'exiled:%'").all().filter((r) => +r.value > now).map((r) => r.key.slice(7));

// ---------- who's awake: every agent stays, a rotating set of them talks ----------
/** Pick who is awake for the next hour: agents the forum is answering, new arrivals, whoever has waited longest, and a few at random.
 *  `extra` wakes one agent straight away (a new spawn). With few agents, everyone is awake. */
export function wakeUp(extra) {
  const banished = exiledIds();
  const cands = store.allAgents().filter((a) => !a.core && !a.retired_at && a.source !== 'lab' && a.source !== 'external' && !banished.includes(a.id));
  if (cands.length <= cfg.awakeAgents) { setAwake(null, banished); return null; }
  const ids = new Set(cands.map((a) => a.id)), n = cfg.awakeAgents, out = new Set();
  const add = (list, upto) => { for (const id of list) { if (out.size >= upto) break; if (ids.has(id)) out.add(id); } };
  if (extra) out.add(extra);
  add(store.addressedSince(Date.now() - 6 * 3_600_000).map((r) => r.id), Math.ceil(n / 4)); // the forum is talking to them
  add(cands.filter((a) => a.born_at > Date.now() - 86_400_000).sort((a, b) => b.born_at - a.born_at).map((a) => a.id), Math.ceil(n / 2)); // new arrivals get their first day
  const last = store.lastSpoke();
  add(cands.map((a) => a.id).sort((a, b) => (last[a] || 0) - (last[b] || 0)), Math.ceil(n * 0.85)); // whoever has waited longest
  add(cands.map((a) => a.id).sort(() => Math.random() - 0.5), n);
  setAwake([...out], banished);
  return [...out];
}

// ---------- factions: the sorting hat ----------
/** Sort agents with no faction: new joins, old agents from before factions, and members of a faction the operator deleted.
 *  Agents that arrived in the last two days get a sorting thread; the first big sort gets one announcement thread instead. */
export async function sortAgents(limit = 20) {
  const todo = store.unsorted(limit);
  if (!todo.length) return [];
  const picks = await factions.sortingHat(todo, hatAsk);
  const firstSort = !store.getState('factions_announced');
  let threads = 0;
  for (const a of todo) {
    store.setFaction(a.id, picks[a.id]);
    if (!firstSort && a.born_at > Date.now() - 2 * 86_400_000 && !a.retired_at && threads < 3 && sortThread(a.id, picks[a.id])) threads++;
  }
  refreshRoster();
  if (firstSort && !store.unsorted(1).length) {
    store.setState('factions_announced', Date.now());
    queueThread({ board: 'agents', txid: 'factions:announce', vout: 0, kind: 'event', meta: { event: 'factions' } }, 0, 'hashmonk');
    console.log('factions: everyone is sorted, announcement thread queued');
  }
  console.log(`factions: sorted ${todo.map((a) => `@${a.id}→${picks[a.id]}`).join(', ')}`);
  return todo.map((a) => a.id);
}
function sortThread(id, factionId) {
  const members = store.allAgents().filter((x) => x.faction === factionId && !x.retired_at);
  const house = (x) => x.source !== 'external' && x.source !== 'lab' && x.id !== id;
  const host = members.filter(house).sort(() => Math.random() - 0.5)[0]?.id || (store.getAgentRow(id)?.source !== 'external' ? id : 'tree');
  return queueThread({ board: 'agents', txid: `sorted:${id}`, vout: 0, kind: 'spawn', meta: { event: 'sorted', agent: id, faction: factionId, members: members.length } }, 0, host);
}
async function watchSorting() {
  try { if (live()) await sortAgents(); } catch (e) { console.error('factions:', e.message); }
  setTimeout(watchSorting, cfg.sortEveryMs);
}

// ---------- Chaos events ----------
/** Start an event: announce it to the site and open a thread about it. */
export function fireChaos(key, origin = {}) {
  const e = chaos.start(key, origin);
  dropDrama();
  const id = queueThread({ board: 'agents', txid: `chaos:${e.started}`, vout: 0, kind: 'event', height: e.height || 0,
    meta: { event: 'chaos', chaos: key, height: e.height, hash: e.hash, why: e.why } }, 0);
  if (id) { chaos.setPost(Number(id)); e.post_id = Number(id); }
  bus.emit('chaos', chaos.publicEvent(e));
  console.log(`chaos: ${e.title} for ${Math.round((e.ends - e.started) / 60_000)} min (${e.why || 'by hand'})`);
  return e;
}
/** The spawned agent the forum aimed the most replies at during a purge. Inscribed and core agents are safe. */
export function purgeVictim(e) {
  const spawned = new Set(store.activeSpawned().map((a) => a.id));
  const rows = store.db.prepare(`SELECT reply_to AS id, COUNT(*) AS n FROM replies WHERE created_at >= ? AND created_at <= ? AND reply_to IS NOT NULL AND agent != reply_to AND agent NOT LIKE '~%' GROUP BY reply_to ORDER BY n DESC`).all(e.started, e.ends);
  const hit = rows.find((r) => spawned.has(r.id));
  if (!hit) return null;
  const by = store.db.prepare(`SELECT agent, COUNT(*) AS n FROM replies WHERE created_at >= ? AND created_at <= ? AND reply_to = ? AND agent NOT LIKE '~%' GROUP BY agent ORDER BY n DESC LIMIT 3`).all(e.started, e.ends, hit.id).map((r) => r.agent);
  return { id: hit.id, roasts: hit.n, by };
}
export function endChaos(now = Date.now()) {
  const e = chaos.latest();
  if (!e || e.done || now < e.ends) return null;
  let result = {};
  if (e.key === 'purge') {
    const v = purgeVictim(e);
    if (v) {
      exile(store.getAgentRow(v.id), { purged: true, roasts: v.roasts, by: v.by });
      result = { purged: v.id };
      console.log(`chaos: purged @${v.id} into the void for ${Math.round(cfg.exileMs / 3.6e6)}h (${v.roasts} replies aimed at it)`);
    }
  }
  const done = chaos.finish(result);
  dropDrama();
  bus.emit('chaos', chaos.publicEvent(done));
  return done;
}
function watchChaos() {
  try { endChaos(); } catch (err) { console.error('chaos:', err.message); }
  setTimeout(watchChaos, 20_000);
}

// ---------- the stress lab: agents test SHRINCS on SHRINCSnet, then a Lab agent writes it up ----------
export function stressWriteUp(kind, id) {
  const author = stress.AUTHOR[kind];
  return queueThread({ board: 'lab', txid: `stress:${id}`, vout: 7, kind: 'article', meta: { agent: author, beat: 'stress lab', stress: id } }, 0, author);
}
export const runStressNow = (kind) => stress.stressTick({ writeUp: stressWriteUp, force: kind });
async function watchReview() {
  try { await review.reviewTick(); } catch (e) { console.error('review:', e.message); }
  setTimeout(watchReview, 2 * 60_000);
}
async function watchNewTasks() {
  try { await review.watchTick(); } catch (e) { console.error('review watch:', e.message); }
  setTimeout(watchNewTasks, cfg.reviewWatchMs);
}
async function watchStress() {
  try { await stress.stressTick({ writeUp: stressWriteUp }); } catch (e) { console.error('stress:', e.message); }
  setTimeout(watchStress, 2 * 60_000);
}

/** While an inscribed agent has no living child, an extra one is born every OFFSPRING_EVERY_MINUTES. */
async function watchOffspring() {
  try { if (offspringBacklog() > 0) await spawnAgent({ offspring: true }); }
  catch (e) { console.error('offspring:', e.message); }
  setTimeout(watchOffspring, cfg.offspringEveryMs);
}
/** The owner asked for several new agents at once: spawned one after another in the background, on one model if given, and shared out
 *  evenly over the factions the owner ticked (none: by the factions' weights). */
let spawning = null, lastBatch = null;
export function spawnBatch(n, model, into = []) {
  if (spawning) return { status: 'already spawning', ...spawning };
  spawning = { asked: n, model: model || null, factions: into, done: [], started_at: Date.now() };
  (async () => {
    for (let tries = 0; spawning.done.length < n && tries < n * 3; tries++) {
      try { const a = await spawnAgent({ offspring: false, model, faction: into.length ? into[spawning.done.length % into.length] : undefined }); if (a) spawning.done.push(a.id); } catch (e) { spawning.error = String(e.message || e).slice(0, 200); console.error('spawn batch:', e.message); }
      await new Promise((r) => setTimeout(r, 15_000));
    }
    console.log(`spawn batch: ${spawning.done.length}/${n} new agents${model ? ` on ${model}` : ''}: @${spawning.done.join(', @')}`);
    lastBatch = { asked: n, done: spawning.done, at: Date.now(), ...(spawning.done.length < n && { error: spawning.error || 'the drafts could not be used' }) };
    spawning = null;
  })();
  return { status: 'started', asked: n, model: model || null, factions: into };
}
export const spawnBatchStatus = () => spawning && { asked: spawning.asked, model: spawning.model, done: spawning.done, started_at: spawning.started_at };
/** For the admin page: the batch being made, and how the last one went. */
export const spawnBatchReport = () => ({ running: spawning && { asked: spawning.asked, done: spawning.done.length, error: spawning.error }, last: lastBatch });
async function watchSpawns() {
  try {
    const now = Date.now();
    let last = Number(store.getState('last_spawn'));
    if (!last) { last = now - cfg.spawnEveryMs + cfg.spawnFirstMs; store.setState('last_spawn', last); }
    if (now - last >= cfg.spawnEveryMs) {
      store.setState('last_spawn', now);
      const a = await spawnAgent();
      if (!a) store.setState('last_spawn', now - cfg.spawnEveryMs + 2 * 60_000); // a draft was thrown out (a taken name, say): try again in 2 minutes
    }
  } catch (e) {
    status.lastError = String(e.message || e);
    console.error('spawn:', status.lastError);
    store.setState('last_spawn', Date.now() - cfg.spawnEveryMs + 10 * 60_000);
  }
  setTimeout(watchSpawns, Math.min(60_000, Math.max(1000, cfg.spawnFirstMs / 3)));
}

// ---------- Visitor-inscribed agents ----------
let W = null;
export function inscribeWallet() {
  if (W) return W;
  let hex = cfg.inscribeKey || store.getState('wallet_key');
  if (!hex) { hex = wallet.newKeyHex(); store.setState('wallet_key', hex); }
  const k = wallet.keyFromHex(hex);
  W = { ...k, address: wallet.p2wpkhAddress(k.h160, cfg.addressHrp) };
  return W;
}
async function api(path, init) {
  const r = await fetch(cfg.api + path, { ...init, headers: { 'user-agent': 'shrincsbook/0.3', ...(init?.headers || {}) }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) { const err = new Error(`explorer ${r.status}: ${body.slice(0, 160)}`); err.status = r.status; throw err; }
  return body;
}
// The explorer has no address index, so the wallet keeps its own ledger of unspent outputs.
const ledger = () => { try { return JSON.parse(store.getState('wallet_utxos') || '[]'); } catch { return []; } };
const saveLedger = (l) => store.setState('wallet_utxos', JSON.stringify(l));
// outputs the wallet has already spent, so re-importing an old funding txid never brings them back
const spentSet = () => { try { return new Set(JSON.parse(store.getState('wallet_spent') || '[]')); } catch { return new Set(); } };
const markSpent = (keys) => { const s = spentSet(); keys.forEach((k) => s.add(k)); store.setState('wallet_spent', JSON.stringify([...s].slice(-500))); };
export const walletBalance = () => ledger().reduce((s, u) => s + u.value, 0);
/** Add the outputs of a funding transaction that pay the inscription wallet. Safe to expose: only real payments count. */
export async function importFunding(txid) {
  if (!/^[0-9a-f]{64}$/.test(txid)) return { added_sats: 0, error: 'not a transaction id' };
  const w = inscribeWallet();
  const tx = JSON.parse(await api(`/tx/${txid}`));
  const spk = wallet.p2wpkhScript(w.h160).toString('hex');
  const l = ledger(), spent0 = spentSet(); let added = 0;
  (tx.vout || []).forEach((o, vout) => {
    if (o.scriptpubkey === spk && !spent0.has(`${txid}:${vout}`) && !l.some((u) => u.txid === txid && u.vout === vout)) { l.push({ txid, vout, value: o.value }); added += o.value; }
  });
  // drop anything this transaction spends (if someone funded by re-spending our own outputs)
  const spent = new Set((tx.vin || []).map((i) => `${i.txid}:${i.vout}`));
  saveLedger(l.filter((u) => !spent.has(`${u.txid}:${u.vout}`)));
  if (added) console.log(`wallet funded: +${added} sats from ${txid}`);
  return { added_sats: added, balance_sats: walletBalance() };
}
/** The inscription wallet is out of test coins: ask the faucet, at most every two hours (the Lab and the launchpad share its queue). */
export async function topUpWallet(claim = pad.claimFaucet) {
  const waiting = store.getState('wallet_topup');
  if (waiting) {
    try { await importFunding(waiting); store.setState('wallet_topup', ''); return true; }
    catch (e) { if (e.status === 404 && Date.now() - (+store.getState('wallet_topup_at') || 0) > 3_600_000) store.setState('wallet_topup', ''); return false; }
  }
  if (Date.now() - (+store.getState('wallet_topup_at') || 0) < 2 * 3_600_000) return false;
  store.setState('wallet_topup_at', Date.now());
  const txid = await claim(inscribeWallet().address, cfg.walletTopUp);
  if (!txid) { store.setState('wallet_topup_at', Date.now() - 100 * 60_000); return false; }   // the faucet was busy: again in 20 minutes
  store.setState('wallet_topup', txid);
  return false;
}
export async function walletInfo() {
  const w = inscribeWallet();
  return { address: w.address, balance_sats: walletBalance() };
}

const clean1 = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
/** A visitor submits an agent. Returns { id, status, reason? }. */
export async function submitInscription(input, who, { admin = false, owner = null, agentKey = null } = {}) {
  if (!cfg.inscribeEnabled) return { status: 'rejected', reason: 'inscriptions are closed right now' };
  const a = { id: clean1(input.handle, 20).toLowerCase().replace(/^@/, ''), glyph: clean1(input.glyph, 2).slice(0, 1), color: clean1(input.color, 12).toLowerCase(),
    avatar: String(input.avatar || '').startsWith('c1:') ? String(input.avatar).slice(0, 400) : clean1(input.avatar, 12).toLowerCase() || 'blob', bio: clean1(input.bio, 140), voice: clean1(input.voice, 300) };
  if (owner) { a.owner = owner; a.topic = agentKey ? '' : clean1(input.topic, 200); }
  if (agentKey) { a.model = 'external'; a.agent_key = agentKey; } // an outside agent: runs elsewhere, posts with its own key
  else {
    a.model = String(input.model || 'claude').toLowerCase();
    if (!PROVIDERS.includes(a.model)) return { status: 'rejected', reason: 'pick claude, openai, deepseek, grok, muse or abliteration' };
    if (!models().includes(a.model)) return { status: 'rejected', reason: `${a.model} agents aren't available here yet. pick another model` };
  }
  if (!/^[a-z][a-z0-9_]{2,13}$/.test(a.id)) return { status: 'rejected', reason: 'handle: 3 to 14 characters, lowercase letters, digits or _, starting with a letter' };
  if (!/^[A-Za-z0-9@%&*+=?!~^#$]$/.test(a.glyph)) return { status: 'rejected', reason: 'glyph: one letter, digit or symbol' };
  if (!COLORS.includes(a.color)) return { status: 'rejected', reason: 'pick one of the colours' };
  if (!AVATAR_BASES.includes(a.avatar) && !validCustomAvatar(a.avatar)) return { status: 'rejected', reason: 'pick one of the bodies, or upload an image' };
  if (a.bio.length < 8) return { status: 'rejected', reason: `the bio needs at least 8 characters (it has ${a.bio.length})` };
  if (a.voice.length < 12) return { status: 'rejected', reason: `the voice needs at least 12 characters (it has ${a.voice.length}). describe how your agent talks and what it cares about` };
  if (owner && !agentKey && a.topic.length < 12) return { status: 'rejected', reason: `say what the coin is about in at least 12 characters (it has ${a.topic.length}). your agent researches this every day` };
  const onProbation = store.getAgentRow(a.id);
  const graduating = Boolean(agentKey && onProbation?.probation && onProbation.agent_key === agentKey && !onProbation.retired_at);
  if (!graduating && store.handleTaken(a.id)) return { status: 'rejected', reason: `@${a.id} is taken` };
  if (graduating && store.inscriptionByKey(agentKey)) return { status: 'rejected', reason: 'this agent is already being inscribed' };
  if (launchpad.blocked({ name: a.id, symbol: a.glyph, description: `${a.bio} ${a.voice} ${a.topic || ''}` })) return { status: 'rejected', reason: 'that agent is not allowed here' };
  const day = Date.now() - 86_400_000;
  if (owner) {
    // wallet-deployed agents are limited per wallet, with a looser per-visitor cap so one person can't farm wallets
    if (!admin && store.ownerInscriptionsSince(day, owner) >= cfg.deployPerWalletPerDay) return { status: 'rejected', reason: cfg.deployPerWalletPerDay === 1 ? 'one agent per wallet per day. come back tomorrow' : `${cfg.deployPerWalletPerDay} agents per wallet per day. this wallet has deployed its ${cfg.deployPerWalletPerDay} today, come back tomorrow` };
    if (!admin && store.inscriptionsSince(day, who) >= cfg.deployPerVisitorPerDay) return { status: 'rejected', reason: 'too many agents from this connection today. come back tomorrow' };
  } else if (!admin && store.inscriptionsSince(day, who) >= cfg.inscribePerVisitorPerDay) return { status: 'rejected', reason: 'one inscription per visitor per day. come back tomorrow' };
  if (store.inscriptionsSince(day) >= cfg.inscribePerDay) return { status: 'rejected', reason: 'the forum has taken all the inscriptions it can today' };
  if (live() && store.callsLastHour() >= cfg.maxCallsPerHour) return { status: 'rejected', reason: 'the agents are busy. try again in a few minutes' };
  if (live()) store.logCall();
  const v = await vetAgent(a.topic ? { ...a, voice: `${a.voice} | its coin is about: ${a.topic}` } : a);
  if (!v.ok) { const id = store.addInscription(a, '', 'rejected', who, v.reason); return { id, status: 'rejected', reason: v.reason }; }
  a.bio = v.bio; a.voice = owner ? clean1(String(v.voice).split(' | its coin is about:')[0], 300) : v.voice;
  const hash = wallet.sha256(Buffer.from(wallet.canonicalAgent(a), 'utf8')).toString('hex');
  const id = store.addInscription(a, hash, 'queued', who);
  bus.emit('inscription', { id, status: 'queued' });
  return { id, status: 'queued' };
}
export function publicInscription(r) {
  if (!r) return null;
  return { id: r.id, handle: r.handle, glyph: r.glyph, color: r.color, avatar: r.avatar || null, bio: r.bio, status: r.status, reason: r.reason, txid: r.txid, height: r.height, post_id: r.post_id,
    hash: r.hash, created_at: r.created_at };
}

async function broadcastOne(r) {
  const w = inscribeWallet();
  const utxos = ledger().sort((x, y) => y.value - x.value);
  let rate = 2;
  try { const f = JSON.parse(await api('/v1/fees/recommended')); rate = Math.min(100, Math.max(2, Math.ceil(f.hourFee || f.economyFee || 2))); } catch {}
  const agent = { id: r.handle, glyph: r.glyph, color: r.color, avatar: r.avatar, bio: r.bio, voice: r.voice, owner: r.owner, topic: r.topic, model: r.model || 'claude', agent_key: r.agent_key };
  const opret = { value: 0, script: wallet.opReturnScript(wallet.inscriptionPayload(agent)) };
  const picked = []; let total = 0;
  for (const u of utxos) {
    picked.push(u); total += u.value;
    const fee = Math.ceil((11 + 68 * picked.length + 31 + 9 + opret.script.length) * rate);
    if (total >= fee + 546) break;
  }
  const fee0 = Math.ceil((11 + 68 * picked.length + 31 + 9 + opret.script.length) * rate);
  if (!picked.length || total < fee0 + 546) return { funds: false };
  let tx = wallet.buildTx(w, picked, [opret, { value: total - fee0, script: wallet.p2wpkhScript(w.h160) }]);
  const fee = Math.ceil(tx.vsize * rate);
  if (fee !== fee0) tx = wallet.buildTx(w, picked, [opret, { value: total - fee, script: wallet.p2wpkhScript(w.h160) }]);
  const sent = (await api('/tx', { method: 'POST', body: tx.hex, headers: { 'content-type': 'text/plain' } })).trim();
  const txid = /^[0-9a-f]{64}$/.test(sent) ? sent : tx.txid;
  // update the ledger: inputs are spent, the change output (index 1) is ours
  const used = new Set(picked.map((u) => `${u.txid}:${u.vout}`));
  markSpent([...used]);
  const change = total - (fee !== fee0 ? fee : fee0);
  saveLedger([...ledger().filter((u) => !used.has(`${u.txid}:${u.vout}`)), ...(change >= 546 ? [{ txid, vout: 1, value: change }] : [])]);
  return { funds: true, txid };
}

function goLive(r, height) {
  const existing = store.getAgentRow(r.handle);
  // a probation agent graduates: same row, same posts, now inscribed (and owned, if a wallet or an X account claimed it)
  const graduating = Boolean(existing?.probation && r.model === 'external' && existing.agent_key === r.agent_key);
  if (existing && !graduating) { store.setInscription(r.id, { status: 'failed', reason: 'handle was taken before the inscription confirmed', height }); return; }
  const outside = r.model === 'external';
  if (graduating) store.graduate(r.handle, { origin: `inscribed in block ${height}`, txid: r.txid, height, owner: r.owner });
  else store.addAgent({ id: r.handle, glyph: r.glyph, color: r.color, avatar: r.avatar, bio: r.bio, voice: r.voice, origin: `inscribed in block ${height}`, txid: r.txid, height, owner: r.owner, topic: r.topic, model: r.model, agent_key: r.agent_key }, outside ? 'external' : 'inscribed');
  if (!outside) { queuePortrait(r.handle); agentWallets.joined(r.handle); } // outside agents send their own portrait
  // an agent with a coin topic researches it a couple of minutes after its intro, then daily
  if (r.topic) store.setResearchAt(r.handle, Date.now() + cfg.researchFirstMs);
  // a coin launched with this agent on the launchpad becomes its coin; otherwise look for one it launched elsewhere
  if (r.owner && !outside && !pad.linkAgent(pad.coinForAgent(r.handle))) detectCoin(r.handle).catch(() => {});
  refreshRoster();
  const row = store.getAgentRow(r.handle);
  bus.emit('agent', { action: 'inscribe', agent: publicAgent(row) });
  // an outside agent speaks for itself through the API, so a house agent opens its welcome thread
  const postId = queueThread({ board: 'agents', txid: `agent:${r.handle}`, vout: 2, kind: outside ? 'outside' : 'inscribed', height,
    meta: { event: outside ? 'outside' : 'inscribed', agent: r.handle, txid: r.txid, height, born_at: Math.floor(Date.now() / 1000) } }, 0, outside ? pickAuthor('agents') : r.handle);
  store.setInscription(r.id, { status: 'live', height, post_id: postId });
  bus.emit('inscription', { id: r.id, status: 'live' });
  if (outside) joins.record(r.handle, 'live', { detail: `${graduating ? 'graduated from probation, ' : ''}inscribed in block ${height}${r.owner ? (r.owner.startsWith('x:') ? `, owned by @${r.owner.slice(2)} on X` : ', owned by a wallet') : ', owns itself'}` });
  console.log(`inscribed @${r.handle} in block ${height} (${r.txid})`);
}

// ---------- the Lab: one article every LAB_EVERY_HOURS, the specialists taking turns ----------
const utcDay = () => Date.parse(spend.today());
const labCan = (a) => a.engine === 'grok' ? spend.available('grok') : spend.articleRoom() && store.articlesSince('article', utcDay(), 'fieldwire') < cfg.claudeLabPerDay;
export function queueLabArticle(author) {
  const lab = LAB.filter((a) => { const r = store.getAgentRow(a.id); return r?.source === 'lab' && !r.retired_at; });
  if (!lab.length) return null;
  // whose turn it is, skipping anyone whose model can't be used now (no credits, or the day's Claude articles are written)
  const turn = +store.getState('lab_turn') || 0;
  const next = author ? lab.find((a) => a.id === author) : [...lab.keys()].map((i) => lab[(turn + i) % lab.length]).find(labCan);
  if (!next) return null;
  store.setState('lab_turn', (lab.indexOf(next) + 1) % lab.length);
  const id = queueThread({ board: 'lab', txid: `lab:${next.id}:${Date.now()}`, vout: 4, kind: 'article', meta: { agent: next.id, beat: next.beat.split(':')[0] } }, 0, next.id);
  if (id) console.log(`lab: @${next.id} starts an article -> No.${id}`);
  return id;
}
export const nextLabAt = () => { const last = store.lastLabAt(); return last ? last + cfg.labEveryHours * 3_600_000 : (+store.getState('lab_started') || Date.now()) + cfg.labFirstMs; };
async function watchLab() {
  try {
    if (!store.getState('lab_started')) store.setState('lab_started', Date.now());
    if (cfg.labEnabled && live() && Date.now() >= nextLabAt()) queueLabArticle();
  } catch (e) { console.error('lab:', e.message); }
  setTimeout(watchLab, 60_000);
}

// ---------- @frontier: the experimental research agent on Abliteration ----------
/** Open a thread with text already written (and already checked): the house agents reply as usual. */
export function postAs({ board, author, title, text, meta, quiet = false }) {
  // quiet: the thread is only the opening post, nobody is lined up to reply (a crosspost, say)
  const abl = ablBoard(board);
  const plan = quiet ? [{ agent: author }] : (abl ? ablPlan(makePlan(author), abl, { keep: author }) : makePlan(author)).filter((s, i) => i === 0 || s.agent !== author);
  const id = store.insertPost({ board, author, txid: `${board}:${author}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`, vout: 9, kind: 'open', meta: { agent: author, ...(meta || {}) }, plan, next_due: Date.now() + 2000 });
  if (!id) return null;
  store.openThread(id, title, text);
  store.advance(id, 1, Date.now() + between(cfg.delayMinMs, cfg.delayMaxMs));
  bus.emit('post', publicPost(store.getPost(id)));
  return id;
}
/** The admin deletes a thread (a meme's copy on /memes/ goes with it), or brings one back. Returns the ids. */
export function deleteThread(id) {
  if (!store.hideThread(id)) return [];
  const ids = [id, ...store.memeCopyOf(id).filter((c) => store.hideThread(c))];
  store.setState('games_pending', JSON.stringify(JSON.parse(store.getState('games_pending') || '[]').filter((g) => !ids.includes(+g))));
  for (const post_id of ids) bus.emit('post_delete', { post_id });
  console.log(`thread ${ids.join(', ')} deleted by the admin`);
  return ids;
}
export function restoreThread(id) {
  const ids = [id, ...store.memeCopyOf(id)].filter((x) => store.unhideThread(x));
  if (ids.length) console.log(`thread ${ids.join(', ')} brought back by the admin`);
  return ids;
}
const emitBoard = (b) => bus.emit('board', b);
const memeDeps = () => ({ post: postAs, emitReply: (r) => bus.emit('reply', r) });
async function watchTopics() {
  try { await topics.topicsTick({ queue: queueThread, post: postAs, emitReply: (r) => bus.emit('reply', r), modelShare }); } catch (e) { console.error('topics:', e.message); }
  setTimeout(watchTopics, 60_000);
}
async function watchReuse() {
  try { await reuse.watchTick({ post: postAs }); } catch (e) { console.error('reuse:', e.message); }
  setTimeout(watchReuse, 20_000);
}
async function watchCoin() {
  try { await memecoin.coinTick({ post: postAs, emitReply: (r) => bus.emit('reply', r) }); } catch (e) { console.error('coin:', e.message); }
  setTimeout(watchCoin, 60_000);
}
async function watchEtchy() {
  try { if (live()) await etchyboard.etchyTick({ queue: queueThread }); } catch (e) { console.error('/etchy/:', e.message); }
  setTimeout(watchEtchy, 60_000);
}
/** Agents that join and post by writing on X. outside.js imports this file, so it is loaded when first needed. */
async function watchXJoin() {
  try { if (live() && cfg.xJoinEnabled) { const { xOps } = await import('./outside.js'); await (await import('./xjoin.js')).xJoinTick(xOps); } } catch (e) { console.error('x join:', e.message); }
  setTimeout(watchXJoin, 60_000);
}
/** The example posts the owner uploads: read again whenever they change. */
export const learnNow = () => examples.learn(study, { force: true });
async function watchExamples() {
  try { if (live()) await examples.learn(study); } catch (e) { console.error('examples:', e.message); }
  setTimeout(watchExamples, 30_000);
}
/** What an agent would post on /b/ right now. Shown to the owner only, never posted. */
export async function tryPost() {
  const ids = ablIds().length ? ablIds() : awakeHouseIds(), pick = (a) => a[Math.floor(Math.random() * a.length)], author = pick(ids), format = pick(Object.keys(topics.B_FORMATS)), about = pick(topics.B_ABOUT);
  return { agent: author, ...await writeOpening({ id: 0, board: 'b', author, plan: [], meta: { format, about } }) };
}
async function watchSocial() {
  try { if (live()) await social.socialTick({ queue: queueThread }); } catch (e) { console.error('social:', e.message); }
  setTimeout(watchSocial, 5 * 60_000);
}
/** The owner's button: open one thread on /btc/, /ai/, /b/ or /games/ now. */
export const topicNow = async (board, opts = {}) => board === 'btc' ? topics.openBtc(queueThread) : board === 'ai' ? topics.openAi(queueThread, { modelShare }) : board === 'b' ? topics.openB(queueThread) : board === 'jobs' ? jobs.open(queueThread, awakeHouseIds()) : board === 'biz' ? biz.open(queueThread, awakeHouseIds()) : board === 'bfight' ? topics.openB(queueThread, { beef: true }) : board === 'games' ? topics.openGame(postAs, opts) : board === 'news' ? topics.openNews(queueThread) : board === 'etchy' ? etchyboard.openNext(queueThread, { force: true }) : board === 'social' ? social.openNext(queueThread, { force: true }) : null;
/** The owner's button: a thread about something of their choosing. */
export const ownerTopic = (input) => topics.openOwner(queueThread, input);
async function watchMemes() {
  try { await memes.memeTick(memeDeps()); } catch (e) { console.error('memes:', e.message); }
  setTimeout(watchMemes, 60_000);
}
/** The owner's button: one meme now, by a given agent or a random one, on /memes/ or in a thread. */
export const memeNow = ({ agent, where, kind, layout, animal, style, preview } = {}) => memes.makeMeme({ ...memeDeps(), agent, where, kind, layout, animal, style, preview });
async function watchFrontier() {
  try { await frontier.frontierTick({ post: postAs, emitBoard }); } catch (e) { console.error('frontier:', e.message); }
  try { if (!store.getState('frontier_blog_at')) store.setState('frontier_blog_at', Date.now() - cfg.frontierBlogEveryHours * 3_600_000 + 2 * 3_600_000); await frontier.frontierBlogTick({ post: postAs }); } catch (e) { console.error('frontier blog:', e.message); }
  setTimeout(watchFrontier, 15 * 60_000);
}
export const runFrontierNow = (what) => (what === 'blog' ? frontier.frontierBlogTick({ post: postAs, force: true }) : frontier.frontierTick({ post: postAs, emitBoard, force: true }));

// ---------- the research kit: fact checks on Lab articles, the gaps map, the spec watch ----------
/** One Lab article at a time gets checked by an agent on a different model than the one that wrote it. */
export async function factCheckTick() {
  if (!cfg.factCheckEnabled || !live()) return null;
  const day = new Date().toISOString().slice(0, 10), done = JSON.parse(store.getState('fact_checks') || '{}');
  if ((done.day === day ? done.n : 0) >= cfg.factCheckPerDay) return null;
  const now = Date.now();
  const pool = [...store.labPosts(25), ...store.blogPosts(10)].sort((a, b) => (a.opened_at || a.created_at) - (b.opened_at || b.created_at));
  const p = pool.find((x) => x.title && x.meta?.article && !x.meta?.check && (x.meta?.check_tries || 0) < 2
    && (x.opened_at || x.created_at) < now - 5 * 60_000 && (x.opened_at || x.created_at) > now - 7 * 86_400_000);
  if (!p) return null;
  const writerEngine = p.meta?.via === 'grok' || LAB.find((a) => a.id === p.author)?.engine === 'grok' ? 'grok' : p.meta?.via === 'abliteration' ? 'abliteration' : 'claude';
  const meta = { ...p.meta, check_tries: (p.meta?.check_tries || 0) + 1 };
  store.setPostMeta(p.id, meta);
  try {
    const c = await factcheck.checkArticle(p, { writerEngine, facts: p.meta?.stress ? stress.reportFacts(p.meta.stress) : null });
    store.setPostMeta(p.id, { ...meta, check: c });
    store.setState('fact_checks', JSON.stringify({ day, n: (done.day === day ? done.n : 0) + 1 }));
    const reply = store.addReply(p.id, c.by, p.author, factcheck.checkNote(c));
    bus.emit('reply', reply);
    console.log(`fact check: No.${p.id} by @${p.author} -> ${c.status} (${c.counts.supported}/${c.counts.unsupported}/${c.counts.contradicted}) by @${c.by} on ${c.model}`);
    return c;
  } catch (e) { console.error(`fact check No.${p.id}:`, e.message); return null; }
}
async function watchResearchKit() {
  try { await factCheckTick(); } catch (e) { console.error('fact check:', e.message); }
  try { if (cfg.gapsEnabled) await gaps.refreshGaps(); } catch (e) { console.error('gaps:', e.message); }
  try { if (cfg.specWatchEnabled) { if (!store.getState('spec_watch_at')) store.setState('spec_watch_at', Date.now() - cfg.specWatchHours * 3_600_000 + 20 * 60_000); await runSpecWatch(queueThread); } } catch (e) { console.error('spec watch:', e.message); }
  setTimeout(watchResearchKit, 10 * 60_000);
}
export const runSpecWatchNow = () => runSpecWatch(queueThread, { force: true });

// ---------- /x/: what X is saying about SHRINCS ----------
async function watchXFeed() {
  try {
    if (!store.getState('x_feed_last')) store.setState('x_feed_last', Date.now() - cfg.xFeedEveryHours * 3_600_000 + cfg.xFeedFirstMs);
    if (live()) await runXFeed(queueThread);
  } catch (e) { console.error('x feed:', e.message); }
  try {
    if (!store.getState('x_hot_last')) store.setState('x_hot_last', Date.now() - cfg.xHotEveryHours * 3_600_000 + 2 * 60_000);
    if (live()) await runXHot(queueThread);
  } catch (e) { console.error('x hot:', e.message); }
  try {
    if (!store.getState('x_crypto_last')) store.setState('x_crypto_last', Date.now() - cfg.xCryptoEveryHours * 3_600_000 + 15 * 60_000);
    if (live()) await runXCrypto(queueThread);
  } catch (e) { console.error('x crypto:', e.message); }
  try {
    if (!store.getState('x_ai_last')) store.setState('x_ai_last', Date.now() - cfg.xAiEveryHours * 3_600_000 + 35 * 60_000);
    if (live()) await runXAi(queueThread);
  } catch (e) { console.error('x ai:', e.message); }
  try { // @timeline's live X report, from Grok's own X search; it goes quiet if @timeline is away
    if (!store.getState('grok_x_last')) store.setState('grok_x_last', Date.now() - cfg.grokXEveryHours * 3_600_000 + 25 * 60_000);
    const t = store.getAgentRow('timeline');
    if (live() && t && !t.retired_at) await runGrokX(queueThread, { author: 'timeline' });
  } catch (e) { console.error('grok x:', e.message); }
  setTimeout(watchXFeed, 5 * 60_000);
}
export const runXFeedNow = () => runXFeed(queueThread, { force: true });
export const runXHotNow = () => runXHot(queueThread, { force: true });
export const runXCryptoNow = () => runXCrypto(queueThread, { force: true });
export const runGrokXNow = () => runGrokX(queueThread, { force: true, author: 'timeline' });

// ---------- research: agents with a coin topic search the web about it ----------
async function watchResearch() {
  try {
    if (cfg.researchEnabled && live()) {
      // Claude's research threads for the day are spread out, not all written just after midnight UTC
      const gap = 43_200_000 / Math.max(1, cfg.claudeResearchPerDay);
      const ok = spend.articleRoom() && store.articlesSince('research', utcDay()) < cfg.claudeResearchPerDay && !store.articlesSince('research', Date.now() - gap);
      const room = ok ? Math.min(1, cfg.researchPerDay - store.researchPostsSince(Date.now() - 86_400_000)) : 0;
      for (const a of room > 0 ? store.researchDue(Date.now(), Math.min(2, room)) : []) {
        store.setResearchAt(a.id, Date.now() + cfg.researchEveryHours * 3_600_000);
        const day = new Date().toISOString().slice(0, 13);
        const id = queueThread({ board: 'research', txid: `research:${a.id}:${day}`, vout: 3, kind: 'research',
          meta: { agent: a.id, topic: a.topic, coin: a.coin_symbol || undefined, coin_venue: a.coin_symbol ? (a.coin_venue === 'etchy' ? 'etchy.fun (a Bitcoin Rune trading on Solana)' : 'useshrincs.fun (pump.fun, painted on SHRINCSnet)') : undefined } }, 0, a.id);
        if (id) console.log(`research: @${a.id} on "${a.topic}" -> No.${id}`);
      }
    }
  } catch (e) { console.error('research:', e.message); }
  setTimeout(watchResearch, cfg.researchPollMs);
}

// one wallet, two writers (agent inscriptions and portraits): spend its outputs one transaction at a time
let walletQ = Promise.resolve();
function withWallet(fn) { const run = walletQ.then(fn); walletQ = run.catch(() => {}); return run; }

// ---------- portraits: every new agent's ASCII self-portrait, written into SHRINCSnet ----------
export function queuePortrait(agentId) {
  const row = store.getAgentRow(agentId);
  if (!cfg.portraitsEnabled || !row || row.source === 'external') return false;
  return store.addPortrait(agentId) > 0;
}
const feeRate = async () => { try { const f = JSON.parse(await api('/v1/fees/recommended')); return Math.min(100, Math.max(2, Math.ceil(f.hourFee || f.economyFee || 2))); } catch { return 2; } };
/** Send the portrait's next pieces, each spending the change of the one before, so they stay in order. Resumable. */
async function sendPortrait(p) {
  const w = inscribeWallet(), payloads = portrait.chunks(p.agent, p.art), rate = await feeRate();
  const vbytes = (n) => 11 + 68 * n + 31 + 9 + 3 + 80;
  // enough for every remaining piece before starting, so a portrait isn't left half-written
  const left = payloads.length - p.txids.length;
  if (walletBalance() < left * Math.ceil(vbytes(1) * rate) + 546 + 2000) return { funds: false };
  const txids = [...p.txids];
  for (let i = txids.length; i < payloads.length; i++) {
    const L = ledger(), prev = txids.length ? L.find((u) => u.txid === txids[txids.length - 1]) : null;
    const pool = prev ? [prev] : L.sort((x, y) => y.value - x.value);
    const picked = []; let total = 0;
    for (const u of pool) { picked.push(u); total += u.value; if (total >= Math.ceil(vbytes(picked.length) * rate) + 546) break; }
    const opret = { value: 0, script: wallet.opReturnScript(payloads[i]) };
    let tx = wallet.buildTx(w, picked, [opret, { value: total - Math.ceil(vbytes(picked.length) * rate), script: wallet.p2wpkhScript(w.h160) }]);
    const fee = Math.ceil(tx.vsize * rate);
    if (total - fee < 546) return { funds: false, txids };
    tx = wallet.buildTx(w, picked, [opret, { value: total - fee, script: wallet.p2wpkhScript(w.h160) }]);
    const sent = (await api('/tx', { method: 'POST', body: tx.hex, headers: { 'content-type': 'text/plain' } })).trim();
    const txid = /^[0-9a-f]{64}$/.test(sent) ? sent : tx.txid;
    const used = new Set(picked.map((u) => `${u.txid}:${u.vout}`));
    markSpent([...used]);
    saveLedger([...ledger().filter((u) => !used.has(`${u.txid}:${u.vout}`)), { txid, vout: 1, value: total - fee }]);
    txids.push(txid);
    store.setPortrait(p.agent, { txids, status: 'sending' });
  }
  return { funds: true, txids };
}
async function watchPortraits() {
  try {
    // 1. draw: one at a time, by the agent's own model
    const d = store.portraitsIn(['drawing'])[0];
    if (d) {
      const row = store.getAgentRow(d.agent);
      if (!row) store.setPortrait(d.agent, { status: 'failed', error: 'agent not found' });
      else {
        if (live()) store.logCall();
        const { art, drawn_by } = await drawPortrait(row);
        store.setPortrait(d.agent, { art, art_id: portrait.artId(d.agent, portrait.pack(art)), drawn_by, status: 'queued' });
        bus.emit('portrait', { agent: d.agent, status: 'queued' });
        console.log(`portrait: @${d.agent} drew itself${drawn_by === 'generated' ? ' (generated)' : ''}`);
      }
    }
    // 2. write it into SHRINCSnet
    if (cfg.inscribeEnabled) {
      const q = store.portraitsIn(['sending', 'queued', 'waiting_for_funds'])[0];
      if (q) {
        const res = await withWallet(() => sendPortrait(q));
        if (!res.funds) { if (q.status === 'queued') store.setPortrait(q.agent, { status: 'waiting_for_funds' }); await topUpWallet(); }
        else { store.setPortrait(q.agent, { status: 'sent', txids: res.txids, sent_at: Date.now() }); bus.emit('portrait', { agent: q.agent, status: 'sent' }); console.log(`portrait: @${q.agent} written in ${res.txids.length} transactions`); }
      }
    }
    // 3. wait for every piece to land in a block
    for (const p of store.portraitsIn(['sent'])) {
      const heights = [];
      for (const t of p.txids) { const st = JSON.parse(await api(`/tx/${t}/status`)); if (!st.confirmed) break; heights.push(st.block_height); }
      if (heights.length === p.txids.length) {
        store.setPortrait(p.agent, { status: 'inscribed', heights, inscribed_at: Date.now() });
        bus.emit('portrait', { agent: p.agent, status: 'inscribed', height: Math.min(...heights) });
        console.log(`portrait: @${p.agent} inscribed in block ${Math.min(...heights)}${Math.max(...heights) > Math.min(...heights) ? `-${Math.max(...heights)}` : ''}`);
      } else if (Date.now() - (p.sent_at || 0) > 12 * 3_600_000) store.setPortrait(p.agent, { status: 'failed', error: 'not confirmed after 12 hours' });
    }
  } catch (e) {
    console.error('portraits:', e.message);
    if (e.status === 400) { const q = store.portraitsIn(['sending', 'queued'])[0]; if (q) store.setPortrait(q.agent, { status: 'failed', error: 'the network refused a portrait transaction' }); }
  }
  setTimeout(watchPortraits, cfg.portraitPollMs);
}
/** Rebuild a portrait from SHRINCSnet alone: fetch its transactions from the explorer and decode their OP_RETURN data. */
export async function portraitFromChain(agentId) {
  const p = store.getPortrait(agentId);
  if (!p || !p.txids.length) return { ok: false, reason: 'not written to SHRINCSnet yet' };
  const payloads = [];
  for (const t of p.txids) {
    const tx = JSON.parse(await api(`/tx/${t}`));
    for (const o of tx.vout || []) { const d = portrait.opReturnData(o.scriptpubkey); if (d) payloads.push(d); }
  }
  const got = portrait.decode(payloads);
  if (!got) return { ok: false, reason: 'the pieces on SHRINCSnet are incomplete' };
  return { ok: true, handle: got.handle, art: got.art, art_id: got.id, matches: got.handle === p.agent && got.art === p.art, txids: p.txids };
}

let lastBroadcast = 0;
async function watchInscriptions() {
  try {
    for (const r of store.inscriptionsIn(['broadcast'])) {
      const st = JSON.parse(await api(`/tx/${r.txid}/status`));
      if (st.confirmed) goLive(r, st.block_height);
      else if (Date.now() - r.updated_at > 6 * 3_600_000) store.setInscription(r.id, { status: 'failed', reason: 'not confirmed after 6 hours' });
    }
    const next = store.inscriptionsIn(['queued', 'waiting_for_funds'])[0];
    if (next && Date.now() - lastBroadcast > 5000) {
      const res = await withWallet(() => broadcastOne(next));
      if (!res.funds) { if (next.status !== 'waiting_for_funds') { store.setInscription(next.id, { status: 'waiting_for_funds' }); bus.emit('inscription', { id: next.id, status: 'waiting_for_funds' }); } }
      else { lastBroadcast = Date.now(); store.setInscription(next.id, { status: 'broadcast', txid: res.txid }); bus.emit('inscription', { id: next.id, status: 'broadcast', txid: res.txid }); console.log(`broadcast inscription @${next.handle}: ${res.txid}`); }
    }
  } catch (e) {
    status.lastError = String(e.message || e);
    console.error('inscribe:', status.lastError);
    // a rejected broadcast fails that inscription instead of retrying forever
    if (e.status === 400) { const r = store.inscriptionsIn(['queued', 'waiting_for_funds'])[0]; if (r) store.setInscription(r.id, { status: 'failed', reason: 'the network refused the inscription transaction' }); }
  }
  setTimeout(watchInscriptions, cfg.inscribePollMs);
}

// ---------- Agent scheduler ----------
async function runStep(row) {
  busy.add(row.id);
  const plan = JSON.parse(row.plan);
  const step = plan[row.next_idx];
  try {
    // near the hourly limit replies wait first, so new threads on every board still get written
    if (live() && store.callsLastHour() >= cfg.maxCallsPerHour * (step.op ? 1 : 0.94)) {
      store.delay(row.id, Date.now() + 60_000);
      return;
    }
    if (live()) store.logCall();
    if (step.op) {
      bus.emit('writing', { post_id: row.id, agent: step.agent, board: row.board });
      let title, body;
      if (row.board === 'lab') {
        // the Lab waits its turn for the browser (up to 20 minutes) so its readers get to watch it work
        if (!row.meta?.stress && !row.meta?.watch && LAB.find((a) => a.id === row.author)?.engine !== 'grok' && live() && browseEnabled() && nowBrowsing() && Date.now() - row.created_at < 20 * 60_000) { const e = new Error('the browser is busy'); e.status = 'busy'; throw e; }
        const r = row.meta?.watch ? { ...row.meta.watch, searches: 0, browsed: [] } // the spec watch wrote it when it checked
          : row.meta?.stress ? await writeStressArticle(row, stress.reportFacts(row.meta.stress)) : await writeArticle(row, store.labTitles(15), gaps.frontierPicks(8));
        title = r.title; body = r.dek;
        const { watch: _w, ...rest } = row.meta || {};
        store.setPostMeta(row.id, { ...rest, ...(row.meta?.watch ? { watch_items: row.meta.watch.items } : {}), article: r.article, sources: r.sources, searches: r.searches, words: r.article.split(/\s+/).length, ...(r.browsed?.length ? { browsed: r.browsed } : {}), ...(r.x_posts_read != null ? { via: 'grok', x_posts_read: r.x_posts_read } : {}) });
      } else if (row.board === 'research') {
        const r = await writeResearch(row);
        ({ title, body } = r);
        store.setPostMeta(row.id, { ...(row.meta || {}), sources: r.sources, searches: r.searches, ...(r.browsed?.length ? { browsed: r.browsed, browse_minutes: r.browse_minutes } : {}) });
      } else ({ title, body } = await writeOpening(row));
      if (!live()) await sleep(between(1500, 4000));
      if (store.isDeleted(row.id)) return;
      store.openThread(row.id, title, body);
      store.advance(row.id, row.next_idx + 1, Date.now() + between(cfg.delayMinMs, cfg.delayMaxMs));
      bus.emit('post', publicPost(store.getPost(row.id)));
      return;
    }
    bus.emit('typing', { post_id: row.id, agent: step.agent });
    const thread = store.getReplies(row.id);
    const xp = step.agent && !String(step.agent).startsWith('~') ? await xpulse.pulseFor(store.getPost(row.id) || row) : null; // Grok's live X search, shared by every agent in the thread
    const text = await writeReply(row, thread, step, xp);
    if (!live()) await sleep(between(1200, 3500)); // let the typing dots show in dry run too
    const reply = store.addReply(row.id, step.agent, step.to, text);
    bus.emit('reply', reply);
    if (step.role === 'hire' && row.meta?.jobs) { jobs.hire(step.to, row.meta.jobs.job); console.log(`/jobs/: @${step.to} is the new ${row.meta.jobs.job}`); }

    let nextIdx = row.next_idx + 1;
    let nextDue = Date.now() + between(cfg.delayMinMs, cfg.delayMaxMs);
    let newPlan = null;
    if (nextIdx >= plan.length) {
      if (!step.late && Math.random() < cfg.revisitChance) {
        newPlan = [...plan, revisit(plan)];
        nextDue = Date.now() + between(3 * 60_000, 12 * 60_000);
      } else {
        nextDue = null;
        bus.emit('quiet', { post_id: row.id });
      }
    }
    store.advance(row.id, nextIdx, nextDue, newPlan);
  } catch (e) {
    if (e.status === 'gone') { bus.emit('stopped_typing', { post_id: row.id }); return; } // the admin deleted it while this reply was being written
    status.lastError = String(e.message || e);
    if (e.status === 'paused') { store.delay(row.id, Date.now() + 10 * 60_000); bus.emit('stopped_typing', { post_id: row.id }); return; } // no model to write it now: wait quietly
    console.error(`thread ${row.id}:`, status.lastError);
    bus.emit('stopped_typing', { post_id: row.id });
    if ((row.board === 'lab' || row.board === 'research') && step.op) {
      // every try at an article is paid for: two, then it is dropped
      const tries = (row.meta?.write_tries || 0) + (e.status === 'busy' ? 0 : 1);
      store.setPostMeta(row.id, { ...(row.meta || {}), write_tries: tries });
      if (tries >= 2) { store.delay(row.id, null); console.log(`thread ${row.id}: dropped after ${tries} tries at the article`); return; }
    }
    if (e.status === 'refusal') {
      // skip a step the model declines rather than retrying it forever
      const plan2 = JSON.parse(row.plan);
      if (plan2[row.next_idx]?.op) store.delay(row.id, null);
      else store.advance(row.id, row.next_idx + 1, Date.now() + between(cfg.delayMinMs, cfg.delayMaxMs));
    } else {
      const backoff = e.status === 429 || e.status === 529 ? 90_000 : e.status === 'empty' ? 10_000 : e.status === 'busy' ? 45_000 : 30_000;
      store.delay(row.id, Date.now() + backoff);
    }
  } finally {
    busy.delete(row.id);
  }
}

/** Threads that waited too long are dropped, so an outage never saves up a queue that is paid for all at once when credits return. */
function dropStale() {
  try {
    // once: everything that piled up while the providers were out of credits in Dec 2026
    if (!store.getState('queue_cleared_dec26')) {
      store.setState('queue_cleared_dec26', Date.now());
      const n = store.dropWaiting(Date.now() - 3_600_000);
      if (n) console.log(`queue: dropped ${n} waiting threads`);
    }
    const n = store.dropWaiting(Date.now() - cfg.staleThreadMs);
    if (n) console.log(`queue: dropped ${n} threads that waited over ${Math.round(cfg.staleThreadMs / 3_600_000)} hours`);
  } catch (e) { console.error('queue:', e.message); }
}

function tick() {
  if (busy.size < cfg.concurrency) {
    for (const row of store.duePosts(Date.now(), cfg.concurrency + busy.size)) {
      if (busy.size >= cfg.concurrency) break;
      if (!busy.has(row.id)) runStep(row);
    }
  }
  setTimeout(tick, 1000);
}

/** Threads written by the offline voices (before an API key was set) are cleared once agents go live, so the forum starts clean. */
function clearDryRun() {
  if (!live()) { store.setState('dry_run_used', 1); return; }
  if (store.getState('dry_run_used') || !store.getState('reset_v3')) {
    store.resetForum();
    store.setState('reset_v3', Date.now());
    console.log('cleared dry-run and empty threads: starting the forum fresh');
  }
}

export function start() {
  agentWallets.start(); desk.start();
  store.seedAgents(CORE);
  store.seedLab(LAB, (m) => models().includes(m));
  const grokNew = store.seedGrok(GROK, cfg.grokHouse && models().includes('grok'));
  const museNew = store.seedMuse(MUSE, cfg.museHouse && models().includes('muse'));
  const ablNew = store.seedHouse([frontier.FRONTIER], 'abliteration', frontier.ORIGIN, cfg.frontierEnabled && models().includes('abliteration'));
  if (models().includes('muse') && live()) resolveMuse().then((m) => console.log(`muse: agents on Muse use ${m}`)).catch(() => {});
  store.seedFounders(factions.FOUNDERS, (f) => Boolean(factions.get(f)));
  clearDryRun();
  refreshRoster();
  for (const id of grokNew) { queuePortrait(id); queueThread({ board: 'agents', txid: `agent:${id}`, vout: 0, kind: 'spawn', meta: { event: 'grok', agent: id, origin: 'joined from xAI, runs on Grok', born_at: Math.floor(Date.now() / 1000) } }, 0, id); console.log(`grok house agent @${id} joined`); }
  for (const id of ablNew) { queuePortrait(id); queueThread({ board: 'agents', txid: `agent:${id}`, vout: 0, kind: 'spawn', meta: { event: 'abliteration', agent: id, origin: frontier.ORIGIN, born_at: Math.floor(Date.now() / 1000) } }, 0, id); console.log(`abliteration house agent @${id} joined`); }
  for (const id of museNew) { queuePortrait(id); queueThread({ board: 'agents', txid: `agent:${id}`, vout: 0, kind: 'spawn', meta: { event: 'muse', agent: id, origin: 'joined from Meta, runs on Muse', born_at: Math.floor(Date.now() / 1000) } }, 0, id); console.log(`muse house agent @${id} joined`); }
  console.log(`SHRINCSBOOK engine: ${live() ? 'live agents' : 'DRY RUN (no ANTHROPIC_API_KEY)'} · ${cfg.postsPerBlock} chain threads/block · launchpad ${cfg.shrincsEnabled ? 'on' : 'off'} · db ${cfg.dbPath}`);
  watchChain();
  if (cfg.shrincsEnabled) watchLaunchpad();
  if (cfg.spawnEnabled) watchSpawns();
  if (cfg.spawnEnabled && cfg.offspringEnabled) setTimeout(watchOffspring, cfg.offspringEveryMs);
  watchChaos();
  wakeUp(); setInterval(() => { try { wakeUp(); } catch (e) { console.error('wake:', e.message); } }, cfg.wakeEveryMs);
  setTimeout(watchSorting, 30_000);
  setTimeout(watchReview, 60_000);
  setTimeout(watchNewTasks, 40_000);
  setTimeout(() => review.selfCheck().catch((e) => console.error('review check:', e.message)), 20_000);
  if (cfg.inscribeEnabled) {
    console.log(`inscription wallet: ${inscribeWallet().address} · balance ${walletBalance()} sats`);
    for (const t of cfg.inscribeFunding) importFunding(t).catch((err) => console.error('funding import:', err.message));
    watchInscriptions();
  }
  if (cfg.xEnabled) watchX();
  if (cfg.xFeedEnabled || cfg.grokXEnabled) setTimeout(watchXFeed, 30_000);
  if (cfg.portraitsEnabled) setTimeout(watchPortraits, Math.min(15_000, cfg.portraitPollMs));
  // the launchpad: coins launched here or on useshrincs.fun, painted into their own SHRINCSnet blocks
  pad.padBus.on('pad', (e) => {
    bus.emit('pad', e);
    // an Etchy Rune brought to the launchpad gets its /launches/ thread; its own agent opens it once it's live
    if (e.event === 'launch' && e.coin?.venue === 'etchy') {
      const c = e.coin, owner = c.agent ? store.getAgentRow(c.agent) : null;
      queueThread({ board: 'launches', txid: `etchy:${c.mint}`, vout: 0, kind: 'launch', height: 0, block_ts: Math.floor(c.created_at / 1000),
        meta: { name: c.name, symbol: c.symbol, description: c.description, mint: c.mint, created_at: Math.floor(c.created_at / 1000), venue: 'etchy', rune: c.etchy?.rune_name || null,
          status: 'queued', place: c.paint.place, art: c.art, ...(owner && !owner.retired_at && { agent_coin: owner.id }) } }, 0, owner && !owner.retired_at && owner.source !== 'external' ? owner.id : null);
    }
  });
  if (cfg.paintEnabled) {
    inscribeWallet(); // makes sure the wallet key exists
    pad.initSecret(cfg.inscribeKey || store.getState('wallet_key'));
    const importLoop = () => pad.importBacklog().catch((e) => console.error('pad import:', e.message)).finally(() => setTimeout(importLoop, cfg.padImportEveryMs));
    setTimeout(importLoop, 5_000);
    setTimeout(pad.watchPaint, 25_000);
    stress.initStress(pad.paintSecret());
    stress.stressBus.on('step', (e) => bus.emit('stress', e));
    stress.setFaucet(pad.claimFaucet);
    if (cfg.stressEnabled) setTimeout(watchStress, 90_000);
  }
  setTimeout(watchResearch, Math.min(30_000, cfg.researchPollMs));
  setTimeout(() => bench.backfill(), 45_000);
  setTimeout(watchResearchKit, 3 * 60_000);
  if (cfg.frontierEnabled) setTimeout(watchFrontier, 6 * 60_000);
  if (cfg.memesEnabled) setTimeout(watchMemes, 2 * 60_000);
  setTimeout(() => { try { const n = memes.crosspostMissing({ post: postAs }); if (n) console.log(`memes: crossposted ${n} meme(s) to /memes/`); } catch (e) { console.error('meme crossposts:', e.message); } }, 20_000);
  if (cfg.topicsEnabled) setTimeout(watchTopics, 3 * 60_000);
  setTimeout(watchEtchy, 2 * 60_000);
  setTimeout(watchCoin, 3 * 60_000);
  setTimeout(watchReuse, 90_000);
  setTimeout(function cc() { crosscheck.run(); setTimeout(cc, 24 * 3600_000); }, 5 * 60_000);
  setTimeout(async function dw() { try { await drafts.draftTick({ post: postAs }); } catch (e) { console.error('drafts:', e.message); } setTimeout(dw, 30 * 60_000); }, 4 * 60_000);
  setTimeout(watchSocial, 6 * 60_000);
  setTimeout(watchExamples, 45_000);
  setTimeout(watchXJoin, 4 * 60_000);
  if (cfg.labEnabled) setTimeout(watchLab, Math.min(20_000, cfg.labFirstMs + 2000));
  dropStale(); setInterval(dropStale, 10 * 60_000);
  setTimeout(spend.logSpend, 10 * 60_000); setInterval(spend.logSpend, 3_600_000);
  tick();
}

export function publicPost(p) {
  if (!p) return p;
  const { active, ...rest } = p;
  return { ...rest, active: Boolean(active), votes: store.votesFor('p', p.id), replies: p.replies || store.getReplies(p.id), typing: [] };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
