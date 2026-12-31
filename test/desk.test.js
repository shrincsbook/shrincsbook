import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const desk = await import('../src/desk.js'), { cfg } = await import('../src/config.js');
let now = Date.UTC(2027, 0, 1); const at = (usd, s = 15) => { now += s * 1000; desk.step({ usd, sol_usd: 60, in_sol: usd / 60, liquidity_usd: 18000, change_24h: 0 }, now); return desk.info(); };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

test('he opens with stock, keeps an order each side of the price and further off than a trade costs', () => {
  const i = at(0.0002); assert.equal(i.pretend_money, true); assert.ok(i.money.held > 0.37 && i.money.held < 0.42); assert.equal(i.wallets.length, 4); assert.ok(i.bid.usd < 0.0002 && i.ask.usd > 0.0002);
  assert.ok(i.bid.gap >= i.cost * 100 && i.ask.gap >= i.cost * 100); near(i.money.equity, i.wallets.reduce((s, w) => s + w.value, 0));
});
test('he buys when it falls to his order and sells when it rises to it, and the money adds up', () => {
  const a = desk.info(), b = at(a.bid.usd * 0.999); assert.equal(b.money.trades, 1); assert.equal(b.fills.at(-1).side, 'bid'); assert.ok(b.money.units > a.money.units && b.money.sol < a.money.sol); assert.equal(b.line.kind, 'buy');
  near(b.fills.at(-1).usd, a.bid.usd, 1e-12); const c = at(b.ask.usd * 1.001); assert.equal(c.money.trades, 2); assert.equal(c.fills.at(-1).side, 'ask'); assert.ok(c.money.units < b.money.units && c.money.sol > b.money.sol);
  assert.ok(c.money.equity <= cfg.deskStartSol + 0.5 && c.money.fees > 0); assert.ok(c.wallets.every((w) => w.sol >= 0 && w.units >= 0));
});
test('a wild hour never leaves him with a negative wallet, a wrong range or a price-moving order', () => {
  let p = 0.0002, r = 7; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 4000; k++) { p *= Math.exp((rnd() - 0.5) * 0.06); const i = at(p); assert.ok(i.wallets.every((w) => w.sol >= -1e-9 && w.units >= -1e-9)); assert.ok(i.money.held >= 0 && i.money.held <= 1); for (const o of [i.bid, i.ask]) if (o) assert.ok(o.sol <= 18000 / 60 / 2 * 0.02 + 1e-9); if (i.status === 'closed') { assert.equal(i.bid, null); desk.control({ paused: false }); } }
  assert.ok(desk.info().money.trades > 50); assert.ok(desk.info().candles.length <= 720);
});
test('the loss cap closes the shop until the owner reopens it; limits are checked; it all survives a restart', () => {
  desk.control({ restart: true }); at(0.0002); let i; for (const x of [0.00015, 0.0001, 0.00005]) i = at(x); assert.equal(i.status, 'closed'); const t = i.money.trades; at(0.00001); assert.equal(desk.info().money.trades, t);
  desk.control({ paused: false }); assert.equal(desk.info().status, 'open'); assert.equal(desk.control({ limits: { maxSize: 90 } }).status, 'rejected'); assert.equal(desk.control({ limits: { sellAll: 1 } }).status, 'rejected'); assert.equal(desk.control({ limits: { wallets: 6 } }).status, 'ok');
  const before = desk.info().money.equity; i = at(0.00001); assert.equal(i.wallets.length, 6); near(i.money.equity, before, 1e-6);
  desk.control({ paused: true }); assert.equal(at(0.0000001).money.trades, i.money.trades); desk.reload(); assert.equal(desk.info().status, 'paused'); assert.equal(desk.info().wallets.length, 6);
});
