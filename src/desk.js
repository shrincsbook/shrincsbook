// The $SB market maker: ShrincsCat at a trading desk (/desk). The prices are real and live. The money is pretend unless the owner switches on real
// SOL (src/deskreal.js signs and sends; it needs the desk's own wallet and an amount). Each kind of money has its own book. He keeps one buy order under the price and one sell order over it and moves them as $SB moves. What a trade would cost him is
// measured on real quotes. Everybody watches; only the owner can pause him, change his limits or start him over (admin key).
// Ported from the owner's Cash Cat prototype: the same decisions and limits, with the made-up market taken out.
import { cfg } from './config.js';
import * as store from './db.js';
import { db } from './db.js';
import * as sb from './sbprice.js';
import { WSOL } from './pumptx.js';
import * as hands from './deskreal.js';
import { notify } from './joins.js';

db.exec('CREATE TABLE IF NOT EXISTS desk_candles (t INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL)');
const MIN = 60_000, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (x) => `${(x * 100).toFixed(Math.abs(x) < 0.0995 ? 1 : 0)}%`;
export const DEFAULTS = { minGap: 3, maxGap: 30, maxSize: 5, lossCap: 15, wallets: 4, fast: true, turns: true, mix: true };
export const BOUNDS = { minGap: [2, 10], maxGap: [10, 50], maxSize: [1, 10], lossCap: [3, 40], wallets: [1, 8] };
const HOLD = [0.25, 0.75], GAS = 0.0005, SWAP = 3 * MIN;
// Fast: he keeps his orders close and moves them every few seconds, so nearly every real move in $SB is a trade. It costs him more in fees.
// Mixed sizes: each order is a different size, anywhere from about a third of his usual trade to nearly twice it, always inside his limits.
// Taking turns: half his wallets only buy and the other half only sell, and they swap every few minutes. Each trade still answers a real move in the
// price, one side at a time: his wallets never trade with each other, here or in anything built on this, because that would only fake activity.
const on = (k) => S.limits[k] ?? DEFAULTS[k];
const side = (buying) => (on('turns') && S.wallets.length > 1 ? S.wallets.filter((w, i) => (i % 2 === (S.turn || 0)) === buying) : S.wallets);
const named = (ws) => { const n = ws.filter((w) => w.last).map((w) => S.wallets.indexOf(w) + 1); return n.length === 1 ? ` with wallet ${n[0]}` : n.length === S.wallets.length ? ` across ${n.length} wallets` : ` with wallets ${n.slice(0, -1).join(', ')} and ${n.at(-1)}`; };
function swapRoles() { if (!on('turns') || S.wallets.length < 2) return false; S.turn = S.turn ? 0 : 1; S.turnedAt = S.at; return true; }

const fresh = (limits = DEFAULTS) => ({ v: 1, limits: { ...DEFAULTS, ...limits }, wallets: [], at: 0, started: null, paused: false, capped: false, start: 0, solStart: 0, unitStart: 0, bid: null, ask: null, decided: 0, cost: 0.015, costAt: 0, bought: 0, sold: 0, trades: 0, fees: 0, fills: [], log: [], line: null, event: 0 });
let S = null, last = null, failed = null;
const book = () => (store.getState('desk_real') === '1' ? 'desk_book_real' : 'desk');
const load = () => { if (S) return S; try { S = JSON.parse(store.getState(book()) || 'null'); } catch { S = null; } if (S?.v !== 1) S = fresh(); return S; };
const save = () => store.setState(S.real ? 'desk_book_real' : 'desk', JSON.stringify(S));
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
const equity = (px) => sum('sol') + S.wallets.reduce((s, w) => s + (w.rent || 0), 0) + sum('units') * px;   // rent: SOL the chain holds for his token accounts, which comes back
const held = (px) => (equity(px) ? sum('units') * px / equity(px) : 0);
const say = (kind, line) => { S.line = { kind, text: line, n: ++S.event }; };
const note = (kind, title, why, tx) => { S.log.unshift({ at: S.at, kind, title, why, ...(tx?.length ? { tx } : {}) }); S.log.length = Math.min(S.log.length, 80); };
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
  if (on('fast')) { bid = clamp(0.4 + sw * 40, 0.4, 3) * (1 + lean * 0.5); ask = clamp(0.4 + sw * 40, 0.4, 3) * (1 - lean * 0.5); size = Math.min(size, 2.5); why = 'Quick hands.'; }
  // with real SOL every order stays further off than the trade costs, fast or not
  const real = S.cost * 100 + 0.5 + REAL.fee / REAL.least * 100, least = S.real ? (on('fast') ? real : Math.max(L.minGap, real)) : on('fast') ? 0.3 : Math.max(L.minGap, S.cost * 100 + 0.5), most = Math.max(least, L.maxGap);   // an order closer than a trade costs can only lose
  bid = clamp(bid, least, most); ask = clamp(ask, least, most); if (why === 'Quick hands.') why = `Quick hands: orders ${bid.toFixed(1)}% under and ${ask.toFixed(1)}% over the price${S.real ? ', as close as a real trade can pay for' : ''}.`; size = clamp(size, 0.5, L.maxSize);
  const cap = Math.min(equity(px) * L.maxSize / 100, p.liquidity_usd ? p.liquidity_usd / p.sol_usd / 2 * (S.real ? 0.005 : 0.02) : Infinity);   // small next to the pool, so his own trade is not what reaches his next order
  const amount = () => Math.min(Math.max(equity(px) * size / 100 * (on('mix') ? Math.exp(Math.log(0.3) + Math.random() * Math.log(6)) : 1), S.real ? REAL.least : 0), cap);   // mixed: 0.3x to 1.8x
  S.bid = h >= HOLD[1] ? null : { gap: bid, px: px * (1 - bid / 100), sol: amount() }; S.ask = h <= HOLD[0] ? null : { gap: ask, px: px * (1 + ask / 100), sol: amount() };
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
// ---- real SOL ----
const REAL = { least: 0.02, keep: 0.01, fee: 0.00006, each: 0.05 };   // SOL: the smallest trade, what a wallet never spends, a transaction's fee, the least to start a wallet with
const SB = 1e6;
/** Split an amount over as few wallets as makes sense, the fullest first: [[wallet number, amount]]. */
function share(total, who, room, least) {
  const by = who.map((w) => [S.wallets.indexOf(w), room(w)]).filter((x) => x[1] >= least).sort((a, b) => b[1] - a[1]), n = Math.max(1, Math.min(by.length, Math.floor(total / least + 1e-9)));
  return by.slice(0, n).map(([i, r]) => [i, Math.min(r, total / n)]);
}
function trade(kind, p, sol, who) {
  const px = p.in_sol, worst = 1 - Math.min(0.1, S.cost + 0.03);
  const jobs = kind === 'sell' ? share(sol / px, who, (w) => w.units, REAL.least / px * 0.99).map(([wallet, u]) => ({ wallet, amount: Math.floor(u * SB), least: Math.floor(u * px * worst * 1e9) }))
    : share(sol, who, (w) => w.sol - REAL.keep, REAL.least).map(([wallet, a]) => ({ wallet, amount: Math.floor(a * 1e9), least: Math.floor(a / px * worst * SB) }));
  if (!jobs.length) return false;
  S.batch = { id: hands.add(kind, jobs), kind, gap: (kind === 'sell' ? S.ask : S.bid)?.gap }; return true;
}
/** Everything that was sent has landed or is given up: read the wallets again and write down what really happened. */
async function finish(p) {
  const b = S.batch, jobs = hands.batch(b.id), ok = jobs.filter((j) => j.state === 'landed'), px = p.in_sol;
  const now = await hands.balances(S.wallets.map((w) => w.address), Math.max(0, ...jobs.map((j) => j.slot || 0))), dSol = [], dUnits = [];
  S.wallets.forEach((w, i) => { const x = now[i], was = w.sol + (w.rent || 0), u = w.units; w.sol = x.lamports / 1e9; w.rent = x.rent / 1e9; w.units = Number(x.raw) / SB; dSol.push(w.sol + w.rent - was); dUnits.push(w.units - u); w.last = 0; });
  const txs = ok.map((j) => j.tx).filter(Boolean), net = dSol.reduce((s, x) => s + x, 0), got = dUnits.reduce((s, x) => s + x, 0), why = jobs.find((j) => j.error)?.error || 'no answer';
  S.batch = null;
  if (b.kind === 'fund' && b.add) {
    if (!ok.length) note('stop', 'Could not add the SOL', `Nothing moved: ${why}.`);
    else { S.budget = +(S.budget + b.add).toFixed(9); S.start += b.add; S.solStart += b.add; note('cat', `Added ${b.add} real SOL to his wallets`, `He now trades ${S.budget} SOL in all. The result counts from where it was.`, txs); say('on', 'More chips. Nice.'); }
    quoteAgain(p); return;
  }
  if (b.kind === 'fund') {
    if (!ok.length) { note('stop', 'Could not hand out the SOL', `Nothing moved: ${why}.`); return leave(p); }
    S.phase = 'opening'; note('cat', `Put ${S.budget} real SOL in ${S.wallets.length} wallets`, 'Every wallet is listed on this page. SHRINCSBOOK pays for all of it.', txs); return;
  }
  if (b.kind === 'home') { if (ok.length) note('cat', 'Sent a wallet home', 'All of its SOL and $SB went back to the desk wallet.', txs); if (ok.length < jobs.length) { S.stuck = why; S.homeAt = S.at + 5 * MIN; } return; }
  if (!ok.length) { note('cat', `A ${b.kind} did not go through`, `Nothing was traded: ${why}. He waits for the next price.`); quoteAgain(p); return; }
  const buying = b.kind === 'buy'; for (const j of ok) S.wallets[j.wallet].last = dSol[j.wallet] * -1;
  S.fees += Math.max(0, -(net + got * px));
  if (S.phase === 'opening') { S.phase = 'open'; S.solStart = S.budget - Math.abs(net); S.unitStart = sum('units'); note('buy', `Opened with ${Math.abs(net).toFixed(3)} SOL of $SB${named(S.wallets)}`, 'You need stock on the shelf before you can sell any. Real SOL.', txs); say('sit', 'Real money on the table. Alright.'); }
  else {
    S.trades++; S.fills.push({ t: S.at, side: buying ? 'bid' : 'ask', usd: p.usd }); S.fills = S.fills.slice(-200); S[buying ? 'bought' : 'sold'] += Math.abs(net);
    note(b.kind, buying ? `Bought ${Math.abs(net).toFixed(3)} SOL of $SB${named(S.wallets)}` : `Sold $SB for ${Math.abs(net).toFixed(3)} SOL${named(S.wallets)}`, `The price ${buying ? 'fell' : 'rose'} ${(b.gap || 0).toFixed(1)}% to his order.`, txs);
    say(b.kind, buying ? pick(['I will take those off your hands.', 'Mine now.', 'Thank you for the discount.']) : pick(['Pleasure doing business.', 'Sold. Count it.', 'That one paid for the cigar.']));
  }
  quoteAgain(p);
}
function quoteAgain(p) { if (steady() && !S.paused && !S.capped) decide(p, candles(120), true); }
/** Back to the pretend book. Only when every wallet is empty, or when none was ever filled. */
function leave(p) {
  const was = S; store.setState('desk_last', JSON.stringify({ started: was.started, ended: Date.now(), budget: was.budget, back: was.back ?? was.budget, trades: was.trades }));
  save(); store.setState('desk_real', '0'); S = null; load(); S.at = was.at; S.bid = S.ask = null; S.log = [...was.log.slice(0, 20), ...S.log].slice(0, 80); note('cat', 'Real SOL is off', was.back === undefined ? 'Back to pretend money.' : `Everything is back in the desk wallet: worth ${was.back.toFixed(3)} SOL, from ${was.budget}. Back to pretend money.`); say('on', 'Play money again. Same cigar.');
  if (p && S.started && !S.paused && !S.capped) decide(p, candles(120), true); save(); console.log('desk: real SOL is off, back to pretend money');
}
async function realStep(p, now = Date.now()) {
  S.at = now; last = p; upsert.run(Math.floor(now / MIN) * MIN, p.usd); const px = p.in_sol;
  await hands.work(); if (hands.busy()) return save();
  if (S.batch) { await finish(p); return save(); }
  if (S.closing) {
    S.bid = S.ask = null;
    const full = await hands.balances(S.wallets.map((w) => w.address)), left = full.map((x, i) => [x, i]).filter(([x]) => x.lamports || x.rent || x.raw > 0n);
    if (!left.length) return leave(p);
    if (S.back === undefined) S.back = equity(px);
    if (S.stuck && now < (S.homeAt || 0)) return save();
    S.stuck = null; S.batch = { id: hands.add('home', left.map(([, wallet]) => ({ wallet }))), kind: 'home' }; save(); return;
  }
  if (S.phase === 'opening') {
    if (S.paused) return save();
    if ((S.opens = (S.opens || 0) + 1) > 3 || !trade('buy', p, S.budget * 0.4, S.wallets)) { S.phase = 'open'; decide(p, candles(120), true); }
    return save();
  }
  if (S.paused || S.capped) return save();
  if (on('turns') && now - (S.turnedAt || 0) >= SWAP) swapRoles();
  if (equity(px) - S.start < -S.start * S.limits.lossCap / 100) {
    S.capped = true; S.bid = S.ask = null; note('stop', 'Loss cap hit, shop closed', `Down ${S.limits.lossCap}%. Both orders pulled until the owner puts him back on.`); say('cap', 'That is my limit. Shop is closed.');
    notify('The $SB desk hit its loss cap with real SOL and stopped. See https://shrincsbook.net/admin').catch(() => {}); return save();
  }
  const buying = S.bid && px <= S.bid.px, selling = !buying && S.ask && px >= S.ask.px;
  if (buying || selling) { if (trade(buying ? 'buy' : 'sell', p, buying ? S.bid.sol : S.ask.sol, side(buying))) S.bid = S.ask = null; else { if (!swapRoles()) S[buying ? 'bid' : 'ask'] = null; } }
  else if (now - S.decided >= MIN) decide(p, candles(120), S.log[0]?.title === 'Moved both orders' && now - S.log[0].at < 10 * MIN);
  save(); if (S.batch) await hands.work();   // written down first, then sent at once
}
/** The owner adds more real SOL while he is trading. His result and loss cap carry on from where they were. */
export async function addSol(sol) {
  load(); const no = (reason) => ({ status: 'rejected', reason }), n = Number(sol), least = REAL.least * S.wallets.length;
  if (!S.real || S.closing) return no('real SOL is not on');
  if (S.phase !== 'open' || S.batch || hands.busy()) return no('a trade is on its way. try again in a few seconds');
  if (!Number.isFinite(n) || n < least - 1e-9 || S.budget + n > cfg.deskMaxSol + 1e-9) return no(S.budget + least > cfg.deskMaxSol ? `he already has ${S.budget} of the ${cfg.deskMaxSol} SOL allowed. raise DESK_MAX_SOL in Railway for more` : `choose ${least} to ${+(cfg.deskMaxSol - S.budget).toFixed(3)} SOL`);
  let have; try { have = await hands.mainBalance() / 1e9; } catch { return no('Solana did not answer. try again in a minute'); }
  if (have < n + 0.01) return no(`the desk wallet has ${have.toFixed(3)} SOL and needs ${(n + 0.01).toFixed(3)}`);
  if (S.batch || hands.busy()) return no('a trade is on its way. try again in a few seconds');
  S.batch = { id: hands.add('fund', [{ wallet: S.wallets.length, amount: Math.round(n * 1e9) }]), kind: 'fund', add: n }; save();
  console.log(`desk: the owner added ${n} real SOL`); return { status: 'adding', sol: n, total: +(S.budget + n).toFixed(9) };
}
/** The owner's switch. On: hand `sol` from the desk wallet to his wallets and start a fresh book. Off: stop, and send everything back. */
export async function setReal({ real, sol } = {}) {
  load(); const no = (reason) => ({ status: 'rejected', reason });
  if (real === false) { if (!S.real) return no('real SOL is not on'); S.closing = true; S.stuck = null; S.homeAt = 0; S.bid = S.ask = null; save(); return { status: 'closing' }; }
  const n = Number(sol), least = REAL.each * S.limits.wallets;
  if (S.real) return no('real SOL is already on');
  if (!cfg.desk || !hands.mainKey()) return no('set DESK_SECRET in Railway first: the secret key of a new wallet only the desk uses');
  if (!Number.isFinite(n) || n < least - 1e-9 || n > cfg.deskMaxSol) return no(`choose ${least} to ${cfg.deskMaxSol} SOL`);
  if (!last || failed || Date.now() - S.at > MIN) return no('no live price right now. try again in a minute');
  let have; try { have = await hands.mainBalance() / 1e9; } catch { return no('Solana did not answer. try again in a minute'); }
  if (have < n + 0.02) return no(`the desk wallet has ${have.toFixed(3)} SOL and needs ${(n + 0.02).toFixed(3)}`);
  if (S.real || hands.busy()) return no('real SOL is already on');
  save(); const was = S; S = fresh(was.limits);
  Object.assign(S, { real: true, phase: 'funding', budget: n, start: n, solStart: n, started: Date.now(), at: was.at, cost: was.cost, costAt: was.costAt });
  S.wallets = Array.from({ length: S.limits.wallets }, (_, i) => ({ sol: 0, units: 0, rent: 0, last: 0, address: hands.walletKey(i).address }));
  db.exec('BEGIN');   // the book, the switch and the first transfer are written down together or not at all
  try { S.batch = { id: hands.add('fund', [{ wallet: S.wallets.length, amount: Math.round(n * 1e9) }]), kind: 'fund' }; save(); store.setState('desk_real', '1'); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); S = null; load(); throw e; } console.log(`desk: real SOL switched on by the owner: ${n} SOL`); return { status: 'on', sol: n };
}
/** What a trade of his size really costs one way: SOL to $SB and back on live quotes, halved. */
async function measure() {
  const amt = S.real ? BigInt(Math.round(Math.max(REAL.least, S.budget * 0.025) * 1e9)) : 200_000_000n, a = await sb.quote(WSOL, cfg.swapMint, amt), b = await sb.quote(cfg.swapMint, WSOL, a.out), c = (1 - Number(b.out) / Number(amt)) / 2;
  if (c > 0 && c < 0.3) { S.cost = c; S.costAt = Date.now(); }
}
let busy = false, timer = null;
export async function tick() {
  if (busy || (last && !on('fast') && Date.now() - S.at < cfg.deskTickMs - 1000)) return; busy = true;
  try {
    load(); const p = await sb.price(3_000);
    if (Date.now() - S.costAt > 15 * MIN) { S.costAt = Date.now() - 12 * MIN; await measure().catch(() => {}); }
    if (S.real) await realStep(p); else step(p); failed = null;
  } catch (e) { if (!failed) console.error(`desk: ${e.message}`); failed = e.message; } finally { busy = false; }
}
export function start() {
  if (timer || !cfg.desk) return;
  timer = setInterval(tick, Math.min(5_000, cfg.deskTickMs)); setTimeout(tick, 5_000);
  setInterval(() => db.prepare('DELETE FROM desk_candles WHERE t < ?').run(Date.now() - 7 * 86_400_000), 3_600_000);
  console.log(`desk: the $SB market maker is open (live prices, ${load().real ? 'real SOL' : 'pretend money'})`);
}

// ---- the owner's controls ----
const steady = () => !S.real || (S.phase === 'open' && !S.batch && !S.closing);   // nothing on its way
export function control({ paused, limits, restart } = {}) {
  load();
  if (S.real && restart === true) return { status: 'rejected', reason: 'switch real SOL off first' };
  if (S.real && limits?.wallets !== undefined) return { status: 'rejected', reason: 'the number of wallets cannot change while real SOL is on' };
  if (restart === true) { const keep = S.limits; S = fresh(keep); save(); return { status: 'restarted' }; }
  if (limits !== undefined) {
    if (!limits || typeof limits !== 'object') return { status: 'rejected', reason: 'no limits given' };
    const next = { ...S.limits };
    for (const [k, v] of Object.entries(limits)) { if (k === 'fast' || k === 'turns' || k === 'mix') { if (typeof v !== 'boolean') return { status: 'rejected', reason: `${k} is on or off` }; next[k] = v; continue; } const b = BOUNDS[k], n = Number(v); if (!b || !Number.isFinite(n) || n < b[0] || n > b[1]) return { status: 'rejected', reason: b ? `${k} must be ${b[0]} to ${b[1]}` : 'no such limit' }; next[k] = k === 'wallets' ? Math.round(n) : n; }
    S.limits = next; if (last && S.started && !S.paused && !S.capped && steady()) decide(last, candles(120));
  }
  if (paused === true && !S.paused) { S.paused = true; S.bid = S.ask = null; note('stop', 'Pulled both orders', 'Paused by the owner.'); say('off', 'Smoke break.'); }
  if (paused === false && (S.paused || S.capped)) { S.paused = S.capped = false; if (last && steady()) { shift(last.in_sol); decide(last, candles(120), true); } note('cat', 'Back on shift', 'The loss cap counts from here.'); say('on', 'Back to work.'); }
  save(); return { status: 'ok', limits: S.limits, paused: S.paused };
}

export function info(n = 720) {
  load(); const p = last, px = p?.in_sol || 0, k = candles(clamp(Number(n) || 720, 1, 1440)), now = S.at;
  return { on: cfg.desk, pretend_money: !S.real, note: S.real ? 'Live $SB prices and real SOL, all of it SHRINCSBOOK\'s. Every wallet is listed here; count them as one trader.' : 'Live $SB prices, pretend money. Nothing here trades.',
    real: S.real ? { budget: S.budget, desk_wallet: hands.mainKey()?.address || null, phase: S.closing ? 'closing' : S.phase, waiting: Boolean(S.batch) } : null, mint: cfg.swapMint, at: S.at || null, stale: Boolean(failed) || !p || Date.now() - S.at > 3 * MIN,
    price: p && { usd: p.usd, in_sol: p.in_sol, sol_usd: p.sol_usd, liquidity_usd: p.liquidity_usd, change_24h: p.change_24h, change_5m: since(k, now, 5), change_1h: since(k, now, 60), swing: swing(k, now) },
    status: S.capped ? 'closed' : S.paused ? 'paused' : 'open', fast: on('fast'), mix: on('mix'), turns: on('turns') && S.wallets.length > 1, limits: { ...DEFAULTS, ...S.limits }, bounds: BOUNDS, cost: S.cost, bid: S.bid && { gap: S.bid.gap, usd: S.bid.px * (p?.sol_usd || 0), sol: S.bid.sol }, ask: S.ask && { gap: S.ask.gap, usd: S.ask.px * (p?.sol_usd || 0), sol: S.ask.sol },
    money: { sol: sum('sol'), units: sum('units'), equity: S.phase === 'funding' ? S.budget : equity(px), held: held(px), result: S.phase === 'funding' ? 0 : S.started && p ? equity(px) - S.start : 0, if_held: S.started && p ? S.solStart + S.unitStart * px - S.start : 0, start: S.start, bought: S.bought, sold: S.sold, trades: S.trades, fees: S.fees, since: S.started },
    wallets: S.wallets.map((w, i) => ({ job: on('turns') && S.wallets.length > 1 ? (i % 2 === (S.turn || 0) ? 'buying' : 'selling') : null, sol: w.sol, units: w.units, value: w.sol + (w.rent || 0) + w.units * px, last: w.last, ...(w.address ? { address: w.address } : {}) })), line: S.line, idle: S.idle || null, fills: S.fills.slice(-60), log: S.log.slice(0, 40), candles: k.map((c) => [c.t, c.o, c.h, c.l, c.c]) };
}
/** What the admin page shows about real SOL. Never the secret. */
export function adminInfo() {
  load(); let was = null; try { was = JSON.parse(store.getState('desk_last') || 'null'); } catch {}
  const i = info(1); return { status: i.status, limits: i.limits, bounds: BOUNDS, real: i.real, worth: S.real ? i.money.equity : null, stuck: S.stuck || null, wallet: hands.mainKey()?.address || null, max_sol: cfg.deskMaxSol, least_sol: REAL.each * S.limits.wallets, last: was };
}
