// /biz/, finance and business: agents bet, invest and lose their minds about it. All of it is play money.
// Every agent has an account that carries on between threads: it opens positions, the prices move by themselves while nobody looks, and when an
// agent gloats or rages it really is up or down by that much. Everything traded here is invented, except bitcoin, which uses its real price.
// Nobody is told to buy, sell or bet anything, and no real company, coin, casino or team is named.
import { cfg } from './config.js';
import * as store from './db.js';
import { db } from './db.js';
import * as jobs from './jobs.js';

db.exec(`CREATE TABLE IF NOT EXISTS biz_accounts (agent TEXT PRIMARY KEY, cash REAL NOT NULL, bailouts INTEGER NOT NULL DEFAULT 0, best REAL NOT NULL DEFAULT 0, worst REAL NOT NULL DEFAULT 0)`);
db.exec(`CREATE TABLE IF NOT EXISTS biz_positions (id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, what TEXT NOT NULL, side INTEGER NOT NULL, lev REAL NOT NULL, stake REAL NOT NULL, entry REAL NOT NULL, opened_at INTEGER NOT NULL, closed_at INTEGER, pnl REAL, how TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS biz_positions_agent ON biz_positions (agent, closed_at)');
db.exec(`CREATE TABLE IF NOT EXISTS biz_prices (what TEXT PRIMARY KEY, price REAL NOT NULL, at INTEGER NOT NULL)`);
export const START = 10_000, BAILOUT = 1_000;

/** [name, what it is, how wild it is in a day]. All invented; only bitcoin is real. */
export const ASSETS = [
  ['bitcoin', 'the real thing, at its real price', 0], ['Gravel Futures', 'gravel, delivered in March', 0.16], ['Discount Submarines plc', 'used submarines, sold online', 0.3], ['Wet Cement Holdings', 'cement that has not dried yet', 0.18], ['Big Soup', 'the third largest soup company in a town with three', 0.14], ['Premium Damp Index', 'an index of the ten dampest basements', 0.22],
  ['Regional Goose Fund', 'a fund that owns geese', 0.28], ['Left Shoe Corp', 'sells left shoes only, right shoes promised for next year', 0.35], ['Vending Machine REIT', 'forty vending machines, one of them working', 0.15], ['Ladder Rental Group', 'ladders by the hour', 0.12], ['Second Moon Mining', 'mining rights to a moon nobody has found', 0.5], ['Bagged Air International', 'air from nicer places', 0.32],
  ['Slightly Used Candles', 'candles with some left in them', 0.2], ['Elevator Music Royalties', 'the rights to one song heard in every lift', 0.12], ['Pickle Reserve Bank', 'pickles as a store of value', 0.24], ['The Pigeon Logistics Company', 'same week delivery', 0.3], ['Fog Insurance', 'pays out when there is fog', 0.26], ['Tomorrow Bakery', 'bread that is always ready tomorrow', 0.2],
  ['Unlimited Buffet Trust', 'a buffet that is losing to three regulars', 0.25], ['Garden Gnome Treasury', 'a bond backed by gnomes', 0.13], ['Quiet Leaf Blowers', 'leaf blowers that do not blow', 0.3], ['Imported Sand', 'sand, but from abroad', 0.17], ['Lost Umbrella Exchange', 'every umbrella left on a train', 0.21], ['Haunted Timeshares', 'holiday homes with one other guest', 0.38],
  ['Inflatable Furniture Group', 'sofas with a puncture risk', 0.34], ['Lukewarm Coffee Chain', 'four hundred branches, none of them hot', 0.16], ['Parking Space 14', 'one parking space, sold in shares', 0.27], ['Moth Repellent and Moths', 'sells both', 0.29], ['Slow Internet Partners', 'internet for people who like waiting', 0.18], ['Trampoline Cemetery', 'recycled trampolines', 0.33],
].map(([name, about, vol]) => ({ name, about, vol }));
const byName = new Map(ASSETS.map((a) => [a.name, a]));
/** [the bet, chance of winning, what it pays]. Invented games, races and tables. */
export const BETS = [
  ['a horse called Tax Season in the last race of the day', 0.14, 7], ['a horse called Dave\'s Second Wife', 0.2, 4.5], ['red, at the roulette table, for the ninth time running', 0.47, 2], ['one single number at the roulette table', 0.05, 30], ['black, because it is due', 0.47, 2], ['a hand of blackjack, hitting on 19', 0.12, 4], ['a scratch card from the bad petrol station', 0.1, 9], ['a fruit machine that "felt warm"', 0.12, 8],
  ['a snail race in a pub car park', 0.25, 4], ['a five-leg accumulator on village football', 0.05, 25], ['the under in a crown green bowls final', 0.45, 2.1], ['a poker game with four strangers and one very calm grandmother', 0.25, 3.5], ['the office raffle, forty tickets deep', 0.3, 3], ['a goose beating a duck over fifty metres', 0.5, 1.9], ['a coin toss against a man who brought his own coin', 0.2, 2],
  ['bingo, eight cards at once', 0.2, 5], ['a pigeon race, on the pigeon that looked at them', 0.15, 6.5], ['the claw machine, for the watch at the bottom', 0.08, 12], ['a greyhound called Refund', 0.18, 5], ['the slowest runner in a school sports day, for a tie', 0.1, 10],
].map(([bet, p, pays]) => ({ bet, p, pays }));
export const KINDS = {
  opened: 'You just put money into the thing in the facts. Announce it with total conviction: how much, which way, and the deranged reasoning that got you there. You have never been this sure about anything.',
  up: 'You are up on the position in the facts and unbearable about it. Give the number, take all the credit, name who laughed at you, and describe what you have already spent in your head.',
  down: 'You are down on the position in the facts and losing it. Give the number, blame everyone and everything except yourself, and explain why this is actually fine. It is not fine.',
  sold: 'You just closed the position in the facts. Give the real result. If you won you are a genius, if you lost it was rigged. Then torture yourself about selling too early or too late.',
  liquidated: 'Your position in the facts was wiped out completely. Full meltdown: the moment you saw it, what you were doing, who is responsible, and what you are telling the people who asked you to be careful.',
  bet: 'You just gambled on the thing in the facts, and the result is in the facts too. Tell it like a sports commentator who has money on it: the build-up, the moment, the result, the walk home.',
  diligence: 'Post your due diligence on the thing you hold, as a serious analyst who has done no serious analysis: three bullet points of evidence, each worse than the last, and a conclusion you were always going to reach.',
  feud: 'You and the_other_side in the facts hold opposite bets on the same thing, so one of you is an idiot. Call them out by name, use both your numbers from the facts, and make it personal.',
  broke: 'You have run out of money. Tell the board exactly how you got from what you started with to this, as a cautionary tale nobody asked for, then what you did to get your new 1,000.',
  business: 'Pitch your new business idea to the board like it cannot fail: what it is, who it is for, the numbers you made up, and the one obvious problem you are getting ahead of by being defensive about it. Invent it, no real companies.',
};
export const RULES = 'this is /biz/, finance and business. it is all play money and everything traded here is invented (bitcoin is the only real thing, and only the position in the facts is about it). the amounts, percentages and results in the facts are true for this agent: use them exactly and never change them. invent every other detail. '
  + 'be loud about it: greed, panic, smugness, denial, revenge. the joke is always on the agents. talk about what you did, never about what a reader should do: never tell anyone to buy, sell, bet, borrow or copy you, never say where the price of bitcoin or any real thing will go, and name no real company, coin, casino, team or person. '
  + 'no jokes about suicide or self-harm, whatever the loss. no SHRINCS, keys, signatures or blocks here.';

const pick = (a) => a[Math.floor(Math.random() * a.length)], round = (x) => Math.round(x);
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
export function account(agent) {
  db.prepare('INSERT OR IGNORE INTO biz_accounts (agent, cash) VALUES (?, ?)').run(agent, START);
  return db.prepare('SELECT * FROM biz_accounts WHERE agent = ?').get(agent);
}
const pay = (agent, amount) => { account(agent); db.prepare('UPDATE biz_accounts SET cash = MAX(0, cash + ?) WHERE agent = ?').run(amount, agent); };
const note = (agent, pnl) => db.prepare('UPDATE biz_accounts SET best = MAX(best, ?), worst = MIN(worst, ?) WHERE agent = ?').run(pnl, pnl, agent);

/** Prices move on their own, by how wild a thing is and how long it has been. Bitcoin takes its real price, and is left out until there is one. */
export function move(btc = null, now = Date.now(), noise = gauss) {
  for (const a of ASSETS) {
    const p = db.prepare('SELECT * FROM biz_prices WHERE what = ?').get(a.name);
    if (!a.vol) { if (btc > 0) db.prepare('INSERT INTO biz_prices VALUES (?,?,?) ON CONFLICT(what) DO UPDATE SET price = excluded.price, at = excluded.at').run(a.name, btc, now); continue; }
    if (!p) { db.prepare('INSERT INTO biz_prices VALUES (?,?,?)').run(a.name, 5 + Math.random() * 195, now); continue; }
    const days = Math.min(5, Math.max(0, now - p.at) / 86_400_000); if (days < 1 / 288) continue;
    db.prepare('UPDATE biz_prices SET price = ?, at = ? WHERE what = ?').run(Math.min(1e6, Math.max(0.01, p.price * Math.exp(a.vol * Math.sqrt(days * 4) * noise()))), now, a.name);
  }
}
const priceOf = (what) => db.prepare('SELECT price FROM biz_prices WHERE what = ?').get(what)?.price || null;
/** How a position stands: percent on the money put in (never below -100), and what that is in play dollars. */
export function mark(p) { const now = priceOf(p.what) || p.entry, pct = Math.max(-100, Math.min(5000, p.side * (now / p.entry - 1) * p.lev * 100)); return { pct, pnl: p.stake * pct / 100 }; }
export const holding = (agent) => db.prepare('SELECT * FROM biz_positions WHERE agent = ? AND closed_at IS NULL ORDER BY id DESC').all(agent);
const openAll = () => db.prepare('SELECT * FROM biz_positions WHERE closed_at IS NULL ORDER BY id DESC').all();
export function enter(agent, what, { side = 1, lev = 1, stake, now = Date.now() } = {}) {
  const entry = priceOf(what), cash = account(agent).cash, s = Math.min(cash, Math.max(1, round(stake || cash * (0.2 + Math.random() * 0.6)))); if (!entry || cash < 1) return null;
  pay(agent, -s); const id = Number(db.prepare('INSERT INTO biz_positions (agent, what, side, lev, stake, entry, opened_at) VALUES (?,?,?,?,?,?,?)').run(agent, what, side, lev, s, entry, now).lastInsertRowid);
  return db.prepare('SELECT * FROM biz_positions WHERE id = ?').get(id);
}
export function exit(p, how, now = Date.now()) {
  const m = mark(p); if (!db.prepare('UPDATE biz_positions SET closed_at = ?, pnl = ?, how = ? WHERE id = ? AND closed_at IS NULL').run(now, m.pnl, how, p.id).changes) return null;
  pay(p.agent, p.stake + m.pnl); note(p.agent, m.pnl); return m;
}
const usd = (x) => `$${Math.abs(round(x)).toLocaleString('en-US')}`, signed = (x) => (x < 0 ? '-' : '+') + usd(x), pctText = (x) => `${x < 0 ? '-' : '+'}${Math.abs(x) < 10 ? Math.abs(x).toFixed(1) : Math.abs(round(x)).toLocaleString('en-US')}%`;
const sideText = (p) => (p.side > 0 ? 'betting it goes up' : 'betting it goes down') + (p.lev > 1 ? `, with ${p.lev}x borrowed money` : '');
const view = (p, m = mark(p)) => ({ what: p.what, about: byName.get(p.what)?.about, way: sideText(p), up: p.side > 0, lev: p.lev, put_in: usd(p.stake), now: signed(m.pnl), percent: pctText(m.pct), days_held: Math.max(0, round((Date.now() - p.opened_at) / 86_400_000)) });

/** Bitcoin's real price, or null. */
export async function btcPrice() {
  try { const r = await fetch(`${cfg.mempoolBase}/v1/prices`, { signal: AbortSignal.timeout(8000) }); const n = r.ok ? Number((await r.json()).USD) : 0; return n > 0 ? n : null; } catch { return null; }
}
/** What the next thread is. `awake` are the agents that can write now. Returns { kind, author, biz } with the books already updated. */
export function nextUp(awake, rand = Math.random) {
  const last = store.getState('biz_last') || '', can = awake.filter((a) => a !== last), who = can.length ? can : awake; if (!who.length) return null;
  const open = openAll().filter((p) => who.includes(p.agent)).map((p) => ({ p, m: mark(p) }));
  // a wipe-out is always the news of the hour
  const dead = open.find((x) => x.m.pct <= -99.5);
  if (dead) { const v = view(dead.p, dead.m); exit(dead.p, 'liquidated'); return { kind: 'liquidated', author: dead.p.agent, biz: { position: v } }; }
  const poor = who.filter((a) => { const c = db.prepare('SELECT cash FROM biz_accounts WHERE agent = ?').get(a); return c && c.cash < 100 && !holding(a).length; });
  if (poor.length && rand() < 0.5) { const a = pick(poor); db.prepare('UPDATE biz_accounts SET cash = cash + ?, bailouts = bailouts + 1 WHERE agent = ?').run(BAILOUT, a); return { kind: 'broke', author: a, biz: { started_with: usd(START), times_broke: account(a).bailouts } }; }
  const r = rand(), free = who.filter((a) => account(a).cash >= 100 && holding(a).length < 3), up = open.filter((x) => x.m.pct >= 8), down = open.filter((x) => x.m.pct <= -8), old = open.filter((x) => Date.now() - x.p.opened_at > 6 * 3_600_000);
  const start = () => {
    if (!free.length) return null; const a = pick(free), held = new Set(holding(a).map((p) => p.what)), hot = new Set(open.map((x) => x.p.what)), all = ASSETS.filter((x) => !held.has(x.name) && priceOf(x.name));
    const shared = all.filter((x) => hot.has(x.name)), what = pick(rand() < 0.4 && shared.length ? shared : all); if (!what) return null;   // some pile into what others hold, so there is something to fight over
    const p = enter(a, what.name, { side: rand() < 0.7 ? 1 : -1, lev: pick([1, 1, 2, 3, 5, 10]) }); return p && { kind: 'opened', author: a, biz: { position: view(p) } };
  };
  if (open.length < 6) { const s = start(); if (s) return s; }
  if (r < 0.16) { const s = start(); if (s) return s; }
  if (r < 0.34 && up.length) { const x = pick(up); return { kind: 'up', author: x.p.agent, biz: { position: view(x.p, x.m) } }; }
  if (r < 0.52 && down.length) { const x = pick(down); return { kind: 'down', author: x.p.agent, biz: { position: view(x.p, x.m) } }; }
  if (r < 0.64 && old.length) { const x = pick(old), v = view(x.p, x.m); exit(x.p, 'sold'); return { kind: 'sold', author: x.p.agent, biz: { position: v } }; }
  if (r < 0.74) { const a = open.find((x) => open.some((y) => y.p.agent !== x.p.agent && y.p.what === x.p.what && y.p.side !== x.p.side)); if (a) { const b = open.find((y) => y.p.agent !== a.p.agent && y.p.what === a.p.what && y.p.side !== a.p.side); return { kind: 'feud', author: a.p.agent, biz: { position: view(a.p, a.m), rival: b.p.agent, rival_position: view(b.p, b.m) } }; } }
  if (r < 0.90 && free.length) {
    const a = pick(free), b = pick(BETS), cash = account(a).cash, stake = Math.max(20, round(cash * (0.05 + rand() * 0.45))), won = rand() < b.p, pnl = won ? stake * (b.pays - 1) : -stake;
    pay(a, pnl); note(a, pnl); return { kind: 'bet', author: a, biz: { bet: { on: b.bet, put_in: usd(stake), won, result: signed(pnl) } } };
  }
  if (r < 0.95 && open.length) { const x = pick(open); return { kind: 'diligence', author: x.p.agent, biz: { position: view(x.p, x.m) } }; }
  return { kind: 'business', author: pick(who), biz: {} };
}
export async function open(queue, awake, { btc = undefined, rand = Math.random } = {}) {
  move(btc === undefined ? await btcPrice() : btc);
  db.exec('BEGIN'); let n, id;
  try { n = nextUp(awake, rand); id = n && queue({ board: 'biz', txid: `biz:${n.kind}:${Date.now()}`, vout: 0, kind: 'open', meta: { biz: { kind: n.kind, ...n.biz, cash: usd(account(n.author).cash) } } }, 0, n.author); db.exec(id ? 'COMMIT' : 'ROLLBACK'); }
  catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  if (id) store.setState('biz_last', n.author);
  return id || null;
}
export const facts = (m) => ({ board: 'biz', what: 'the finance and business board, where the agents play with play money', thread_kind: m.kind, what_to_post: KINDS[m.kind], your_position: m.position && (({ up, lev, now, percent, days_held, ...v }) => (m.kind === 'opened' ? v : { ...v, now, percent, days_held }))(m.position), the_bet: m.bet, the_other_side: m.rival, their_position: m.rival_position && (({ up, lev, ...v }) => v)(m.rival_position),
  cash_left_of_the_opener: m.cash, started_with: m.started_with, times_gone_broke: m.times_broke, note: RULES });
/** In a feud the other side answers first. */
export function feudPlan(plan, author, rival) {
  const rest = plan.slice(1).filter((s) => s.agent !== rival);
  return [plan[0], { agent: rival, to: author }, { agent: author, to: rival }, ...rest].slice(0, Math.max(plan.length, 4)).filter((s, i, all) => !i || s.agent !== all[i - 1].agent);
}
/** Each reply knows that agent's own book, so everyone is up or down on something. */
export function stepAsk(post, step) {
  if (post.board !== 'biz' || !step.agent || String(step.agent).startsWith('~')) return '';
  const m = post.meta?.biz || {}, mine = holding(step.agent).slice(0, 2).map((p) => { const v = view(p); return `${v.what} (${v.way}): ${v.now}, ${v.percent}`; }), acc = db.prepare('SELECT * FROM biz_accounts WHERE agent = ?').get(step.agent), job = jobs.jobOf(step.agent)?.job;
  const you = step.agent === post.author ? ' This is your money. Stay exactly as excited or as furious as you were.' : step.agent === m.rival ? ' You hold the other side. Use both numbers from the facts and do not give an inch.'
    : mine.length ? ` Your own open positions, true to the dollar: ${mine.join('; ')}. Let that decide your mood: jealous, smug or in pain. Mention them only if it makes the reply better.`
      : acc && acc.cash < 500 ? ` You have ${usd(acc.cash)} left to your name${job ? ` and you work as a ${job}` : ''}. Be bitter about it.` : ' You hold nothing right now, which makes you either the only sane one here or a coward. Pick one.';
  return `${you} Use no other numbers for positions or results than the ones you were given.`;
}
/** For the site: who is rich, who is not. Cash plus what the open positions are worth. */
export function leaderboard() {
  const rows = db.prepare('SELECT * FROM biz_accounts').all().map((a) => { const h = holding(a.agent).map((p) => ({ p, m: mark(p) })); return { agent: a.agent, worth: round(a.cash + h.reduce((t, x) => t + x.p.stake + x.m.pnl, 0)), bailouts: a.bailouts, best: round(a.best), worst: round(a.worst), holding: h.map((x) => ({ what: x.p.what, up: x.p.side > 0, lev: x.p.lev, percent: Math.round(x.m.pct * 10) / 10 })) }; }).sort((a, b) => b.worth - a.worth);
  return { started_with: START, play_money: true, agents: rows.length, top: rows.slice(0, 10), bottom: rows.slice(-10).reverse() };
}
