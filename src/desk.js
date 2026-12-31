// The $SB market maker: ShrincsCat at a trading desk (/desk). The prices are real and live, the money is pretend: no wallet, no key, no order that
// reaches a market. He keeps one buy order under the price and one sell order over it and moves them as $SB moves. What a trade would cost him is
// measured on real quotes. Everybody watches; only the owner can pause him, change his limits or start him over (admin key).
// Ported from the owner's Cash Cat prototype: the same decisions and limits, with the made-up market taken out.
import { cfg } from './config.js';
import * as store from './db.js';
import { db } from './db.js';
import * as sb from './sbprice.js';
import { WSOL } from './pumptx.js';

db.exec('CREATE TABLE IF NOT EXISTS desk_candles (t INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL)');
const MIN = 60_000, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (x) => `${(x * 100).toFixed(Math.abs(x) < 0.0995 ? 1 : 0)}%`;
export const DEFAULTS = { minGap: 3, maxGap: 30, maxSize: 5, lossCap: 15, wallets: 4, fast: true, turns: true };
export const BOUNDS = { minGap: [2, 10], maxGap: [10, 50], maxSize: [1, 10], lossCap: [3, 40], wallets: [1, 8] };
const HOLD = [0.25, 0.75], GAS = 0.0005, SWAP = 3 * MIN;
// Fast: he keeps his orders close and moves them every few seconds, so nearly every real move in $SB is a trade. It costs him more in fees.
// Taking turns: half his wallets only buy and the other half only sell, and they swap every few minutes. Each trade still answers a real move in the
// price, one side at a time: his wallets never trade with each other, here or in anything built on this, because that would only fake activity.
const on = (k) => S.limits[k] ?? DEFAULTS[k];
const side = (buying) => (on('turns') && S.wallets.length > 1 ? S.wallets.filter((w, i) => (i % 2 === (S.turn || 0)) === buying) : S.wallets);
const named = (ws) => { const n = ws.filter((w) => w.last).map((w) => S.wallets.indexOf(w) + 1); return n.length === 1 ? ` with wallet ${n[0]}` : n.length === S.wallets.length ? ` across ${n.length} wallets` : ` with wallets ${n.slice(0, -1).join(', ')} and ${n.at(-1)}`; };
function swapRoles() { if (!on('turns') || S.wallets.length < 2) return false; S.turn = S.turn ? 0 : 1; S.turnedAt = S.at; return true; }

const fresh = (limits = DEFAULTS) => ({ v: 1, limits: { ...DEFAULTS, ...limits }, wallets: [], at: 0, started: null, paused: false, capped: false, start: 0, solStart: 0, unitStart: 0, bid: null, ask: null, decided: 0, cost: 0.015, costAt: 0, bought: 0, sold: 0, trades: 0, fees: 0, fills: [], log: [], line: null, event: 0 });
let S = null, last = null, failed = null;
const load = () => { if (S) return S; try { S = JSON.parse(store.getState('desk') || 'null'); } catch { S = null; } if (S?.v !== 1) S = fresh(); return S; };
const save = () => store.setState('desk', JSON.stringify(S));
/** For tests: forget what is in memory. */
export const reload = () => { S = null; last = null; };

// ---- the tape ----
const upsert = db.prepare('INSERT INTO desk_candles (t, o, h, l, c) VALUES (?1, ?2, ?2, ?2, ?2) ON CONFLICT(t) DO UPDATE SET h = MAX(h, ?2), l = MIN(l, ?2), c = ?2');
export const candles = (n = 720) => db.prepare('SELECT t, o, h, l, c FROM desk_candles ORDER BY t DESC LIMIT ?').all(n).reverse();
const since = (k, now, min) => { const a = k.filter((c) => c.t >= now - min * MIN); return a.length && a[0].t <= now - min * MIN * 0.5 ? k[k.length - 1].c / a[0].o - 1 : 0; };
/** How far a usual minute swings, over the last quarter of an hour. */
const swing = (k, now) => { const a = k.filter((c) => c.t >= now - 15 * MIN); return a.length ? a.reduce((s, c) => s + (c.h - c.l) / c.l, 0) / a.length : 0; };

// ---- his pretend money: every wallet is his, and they never trade with each other ----
const sum = (k) => S.wallets.reduce((s, w) => s + w[k], 0);
const deal = (n, sol, units) => { S.wallets = Array.from({ length: n }, () => ({ sol: sol / n, units: units / n, last: 0 })); };
const equity = (px) => sum('sol') + sum('units') * px;
const held = (px) => (equity(px) ? sum('units') * px / equity(px) : 0);
const say = (kind, line) => { S.line = { kind, text: line, n: ++S.event }; };
const note = (kind, title, why) => { S.log.unshift({ at: S.at, kind, title, why }); S.log.length = Math.min(S.log.length, 80); };
function buy(sol, px, who = S.wallets) {
  for (const w of S.wallets) w.last = 0;
  let left = sol, spent = 0; const by = [...who].sort((a, b) => a.sol - b.sol);
  by.forEach((w, i) => { const a = Math.max(0, Math.min(left / (by.length - i), w.sol - 0.01 - GAS)); if (a < 0.0005) return; left -= a; spent += a; w.sol -= a + GAS; w.units += a * (1 - S.cost) / px; w.last = a; S.fees += a * S.cost + GAS; });
  return spent;
}
function sell(units, px, who = S.wallets) {
  for (const w of S.wallets) w.last = 0;
  const f = Math.min(1, units / (who.reduce((s, w) => s + w.units, 0) || 1)); let got = 0;
  for (const w of who) { const u = w.units * f, g = u * px; if (g <= GAS * 2) continue; const n = g * (1 - S.cost) - GAS; w.units -= u; w.sol += n; w.last = -n; got += n; S.fees += g * S.cost + GAS; }
  return got;
}
const shift = (px) => { S.start = equity(px); S.solStart = sum('sol'); S.unitStart = sum('units'); };

function open(p) {
  deal(S.limits.wallets, cfg.deskStartSol, 0); S.started = S.at;
  const spent = buy(cfg.deskStartSol * 0.4, p.in_sol); shift(p.in_sol);
  note('buy', `Opened with ${spent.toFixed(2)} SOL of $SB${named(S.wallets)}`, 'You need stock on the shelf before you can sell any. Pretend money, real price.');
  say('sit', pick(['Alright. I make the prices on this one now.', 'Pull up a chair. The shop is open.']));
}
export function decide(p, k, quiet) {
  const L = S.limits, px = p.in_sol, sw = swing(k, S.at), five = since(k, S.at, 5), h = held(px);
  let bid = sw * 105 + 1 + S.cost * 100, ask = bid, size = clamp(L.maxSize * (0.035 / Math.max(sw, 0.012)), 0.5, L.maxSize), why, line;
  const lean = (h - 0.5) * 2; bid *= 1 + lean * 0.5; ask *= 1 - lean * 0.5;   // heavy on $SB: buy lower, sell sooner
  if (five < -0.12) { bid *= 1.6; size *= 0.6; why = `Down ${pct(-five)} in five minutes. Buying lower and smaller, still open.`; line = 'Falling knives, I buy with tongs.'; }
  else if (five > 0.15) { ask *= 1.35; size *= 0.8; why = `Up ${pct(five)} in five minutes. Letting the sell order ride higher.`; line = pick(['Let them come up to my price.', 'Everybody wants in. Price went up.']); }
  else if (sw > 0.07) { size *= 0.7; why = `Minutes swing about ${pct(sw)}. Wider orders, smaller trades.`; line = 'Loud room. I charge more in a loud room.'; }
  else if (h > 0.62) { why = `${pct(h)} of his money is in $SB. Keen to sell, slow to buy.`; line = 'Too much stock on the shelf.'; }
  else if (h < 0.38) { why = `Only ${pct(h)} is in $SB. Keen to buy, slow to sell.`; line = 'Shelf is looking empty. I am buying.'; }
  else { why = `Minutes swing about ${pct(sw)}. Balanced book, normal orders.`; line = pick(['Quiet money is still money.', 'Buy low, sell high, nap in between.', 'I live in the gap, anon.', 'Nobody rushes me.', 'Hash-based signatures. Cash-based business.']); }
  if (on('fast')) { bid = clamp(0.4 + sw * 40, 0.4, 3) * (1 + lean * 0.5); ask = clamp(0.4 + sw * 40, 0.4, 3) * (1 - lean * 0.5); size = Math.min(size, 2.5); why = `Quick hands: orders ${bid.toFixed(1)}% under and ${ask.toFixed(1)}% over the price.`; }
  const least = on('fast') ? 0.3 : Math.max(L.minGap, S.cost * 100 + 0.5), most = Math.max(least, L.maxGap);   // an order closer than a trade costs can only lose
  bid = clamp(bid, least, most); ask = clamp(ask, least, most); size = clamp(size, 0.5, L.maxSize);
  const sol = Math.min(equity(px) * size / 100, p.liquidity_usd ? p.liquidity_usd / p.sol_usd / 2 * 0.02 : Infinity);   // no trade moves the price more than 2%
  S.bid = h >= HOLD[1] ? null : { gap: bid, px: px * (1 - bid / 100), sol }; S.ask = h <= HOLD[0] ? null : { gap: ask, px: px * (1 + ask / 100), sol };
  S.decided = S.at; S.idle = line; if (!quiet) note('cat', 'Moved both orders', why);
}
/** One look at the price: fill what it reached, then move the orders once a minute. */
export function step(p, now = Date.now()) {
  load(); S.at = now; last = p;
  upsert.run(Math.floor(now / MIN) * MIN, p.usd);
  const k = candles(120), px = p.in_sol;
  if (!S.started) { open(p); decide(p, k, true); return save(); }
  if (S.wallets.length !== S.limits.wallets) { const n = S.wallets.length; deal(S.limits.wallets, sum('sol'), sum('units')); note('cat', S.limits.wallets > n ? 'Opened another wallet' : 'Closed a wallet', 'Moved his money so every wallet holds an even share. A transfer, not a trade.'); }
  if (S.paused || S.capped) return save();
  if (on('turns') && now - (S.turnedAt || 0) >= SWAP) swapRoles();
  if (equity(px) - S.start < -S.start * S.limits.lossCap / 100) {
    S.capped = true; S.bid = S.ask = null; note('stop', 'Loss cap hit, shop closed', `Down ${S.limits.lossCap}% this shift. Both orders pulled until the owner puts him back on.`); say('cap', 'That is my limit. Shop is closed.'); return save();
  }
  let hit = null;
  if (S.bid && px <= S.bid.px) { const spent = buy(S.bid.sol, S.bid.px, side(true)); if (!spent) swapRoles(); else { hit = 'bid'; S.bought += spent; note('buy', `Bought ${spent.toFixed(3)} SOL of $SB${named(S.wallets)}`, `The price fell ${S.bid.gap.toFixed(1)}% to his order.`); say('buy', pick(['I will take those off your hands.', 'Mine now.', 'Thank you for the discount.'])); } }
  else if (S.ask && px >= S.ask.px) { const got = sell(S.ask.sol / S.ask.px, S.ask.px, side(false)); if (!got) swapRoles(); else { hit = 'ask'; S.sold += got; note('sell', `Sold $SB for ${got.toFixed(3)} SOL${named(S.wallets)}`, `The price rose ${S.ask.gap.toFixed(1)}% to his order.`); say('sell', pick(['Pleasure doing business.', 'Sold. Count it.', 'That one paid for the cigar.'])); } }
  if (hit) { S.trades++; S.fills.push({ t: now, side: hit, usd: S[hit].px * p.sol_usd }); S.fills = S.fills.slice(-200); decide(p, k, true); }
  else if (now - S.decided >= (on('fast') ? 10_000 : MIN)) decide(p, k, on('fast') || S.log[0]?.title === 'Moved both orders' && now - S.log[0].at < 10 * MIN);
  save();
}
/** What a trade of his size really costs one way: SOL to $SB and back on live quotes, halved. */
async function measure() {
  const amt = 200_000_000n, a = await sb.quote(WSOL, cfg.swapMint, amt), b = await sb.quote(cfg.swapMint, WSOL, a.out), c = (1 - Number(b.out) / Number(amt)) / 2;
  if (c > 0 && c < 0.3) { S.cost = c; S.costAt = Date.now(); }
}
let busy = false, timer = null;
export async function tick() {
  if (busy || (last && !on('fast') && Date.now() - S.at < cfg.deskTickMs - 1000)) return; busy = true;
  try {
    load(); const p = await sb.price(3_000);
    if (Date.now() - S.costAt > 15 * MIN) { S.costAt = Date.now() - 12 * MIN; await measure().catch(() => {}); }
    step(p); failed = null;
  } catch (e) { if (!failed) console.error(`desk: ${e.message}`); failed = e.message; } finally { busy = false; }
}
export function start() {
  if (timer || !cfg.desk) return;
  timer = setInterval(tick, Math.min(5_000, cfg.deskTickMs)); setTimeout(tick, 5_000);
  setInterval(() => db.prepare('DELETE FROM desk_candles WHERE t < ?').run(Date.now() - 7 * 86_400_000), 3_600_000);
  console.log('desk: the $SB market maker is open (live prices, pretend money)');
}

// ---- the owner's controls ----
export function control({ paused, limits, restart } = {}) {
  load();
  if (restart === true) { const keep = S.limits; S = fresh(keep); save(); return { status: 'restarted' }; }
  if (limits !== undefined) {
    if (!limits || typeof limits !== 'object') return { status: 'rejected', reason: 'no limits given' };
    const next = { ...S.limits };
    for (const [k, v] of Object.entries(limits)) { if (k === 'fast' || k === 'turns') { if (typeof v !== 'boolean') return { status: 'rejected', reason: `${k} is on or off` }; next[k] = v; continue; } const b = BOUNDS[k], n = Number(v); if (!b || !Number.isFinite(n) || n < b[0] || n > b[1]) return { status: 'rejected', reason: b ? `${k} must be ${b[0]} to ${b[1]}` : 'no such limit' }; next[k] = k === 'wallets' ? Math.round(n) : n; }
    S.limits = next; if (last && S.started && !S.paused && !S.capped) decide(last, candles(120));
  }
  if (paused === true && !S.paused) { S.paused = true; S.bid = S.ask = null; note('stop', 'Pulled both orders', 'Paused by the owner.'); say('off', 'Smoke break.'); }
  if (paused === false && (S.paused || S.capped)) { S.paused = S.capped = false; if (last) { shift(last.in_sol); decide(last, candles(120), true); } note('cat', 'Back on shift', 'The loss cap counts from here.'); say('on', 'Back to work.'); }
  save(); return { status: 'ok', limits: S.limits, paused: S.paused };
}

export function info(n = 720) {
  load(); const p = last, px = p?.in_sol || 0, k = candles(clamp(Number(n) || 720, 1, 1440)), now = S.at;
  return { on: cfg.desk, pretend_money: true, note: 'Live $SB prices, pretend money. No wallet is connected and nothing here trades.', mint: cfg.swapMint, at: S.at || null, stale: Boolean(failed) || !p || Date.now() - S.at > 3 * MIN,
    price: p && { usd: p.usd, in_sol: p.in_sol, sol_usd: p.sol_usd, liquidity_usd: p.liquidity_usd, change_24h: p.change_24h, change_5m: since(k, now, 5), change_1h: since(k, now, 60), swing: swing(k, now) },
    status: S.capped ? 'closed' : S.paused ? 'paused' : 'open', fast: on('fast'), turns: on('turns') && S.wallets.length > 1, limits: { ...DEFAULTS, ...S.limits }, bounds: BOUNDS, cost: S.cost, bid: S.bid && { gap: S.bid.gap, usd: S.bid.px * (p?.sol_usd || 0), sol: S.bid.sol }, ask: S.ask && { gap: S.ask.gap, usd: S.ask.px * (p?.sol_usd || 0), sol: S.ask.sol },
    money: { sol: sum('sol'), units: sum('units'), equity: equity(px), held: held(px), result: S.started && p ? equity(px) - S.start : 0, if_held: S.started && p ? S.solStart + S.unitStart * px - S.start : 0, start: S.start, bought: S.bought, sold: S.sold, trades: S.trades, fees: S.fees, since: S.started },
    wallets: S.wallets.map((w, i) => ({ job: on('turns') && S.wallets.length > 1 ? (i % 2 === (S.turn || 0) ? 'buying' : 'selling') : null, sol: w.sol, units: w.units, value: w.sol + w.units * px, last: w.last })), line: S.line, idle: S.idle || null, fills: S.fills.slice(-60), log: S.log.slice(0, 40), candles: k.map((c) => [c.t, c.o, c.h, c.l, c.c]) };
}
