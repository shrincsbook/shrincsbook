import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const desk = await import('../src/desk.js'), { cfg } = await import('../src/config.js');
let r7 = 1; const rnd7 = () => (r7 = (r7 * 16807) % 2147483647) / 2147483647;
let now = Date.UTC(2027, 0, 1); const at = (usd, s = 15) => { now += s * 1000; desk.step({ usd, sol_usd: 60, in_sol: usd / 60, liquidity_usd: 18000, change_24h: 0 }, now); return desk.info(); };
desk.control({ limits: { fast: false, turns: false, mix: false } });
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

test('taking turns: half the wallets only buy, the other half only sell, and they swap; never both sides of one trade', () => {
  desk.control({ limits: { wallets: 4, turns: true, fast: true } }); desk.control({ restart: true }); let p = 0.0002, i = at(p), seen = new Set(), n = i.money.trades; r7 = 11;
  for (let k = 0; k < 1500; k++) {
    const was = i; p *= Math.exp((rnd7() - 0.5) * 0.03); i = at(p, 5); if (i.status === 'closed') { desk.control({ paused: false }); continue; }
    if (i.money.trades > n) {
      assert.equal(i.money.trades, n + 1, 'one side at a time'); n = i.money.trades; const f = i.fills.at(-1).side, moved = i.wallets.map((w, j) => Math.sign(Math.round((w.units - was.wallets[j].units) * 1e3)));
      assert.ok(moved.every((m) => m === 0 || m === (f === 'bid' ? 1 : -1)), 'nobody takes the other side'); const who = moved.map((m, j) => m ? j % 2 : -1).filter((x) => x >= 0); assert.equal(new Set(who).size, 1, 'one half only'); seen.add(`${f}${who[0]}`);
      if (f === 'bid') assert.ok(p <= was.bid.usd * 1.0001); else assert.ok(p >= was.ask.usd * 0.9999);
    }
  }
  assert.deepEqual([...seen].sort(), ['ask0', 'ask1', 'bid0', 'bid1'], 'each half has done both'); assert.deepEqual(new Set(i.wallets.map((w) => w.job)), new Set(['buying', 'selling']));
});
test('fast trades more, only when the price really moves; both switches are the owner\'s', () => {
  const run = (fast) => { desk.control({ limits: { fast, turns: true } }); desk.control({ restart: true }); r7 = 5; let p = 0.0002, i; for (let k = 0; k < 600; k++) { if (k % 12 === 0) p *= Math.exp((rnd7() - 0.5) * 0.03); i = at(p, 5); if (i.status === 'closed') desk.control({ paused: false }); } return desk.info().money.trades; };
  const slow = run(false), quick = run(true); assert.ok(quick > slow * 1.5, `${quick} vs ${slow}`); const t = desk.info().money.trades; for (let k = 0; k < 200; k++) at(desk.info().price.usd, 5); assert.equal(desk.info().money.trades, t, 'a flat price is no trade');
  assert.equal(desk.control({ limits: { fast: 'yes' } }).status, 'rejected'); assert.equal(desk.control({ limits: { fast: false } }).limits.fast, false); assert.equal(desk.info().fast, false);
});

test('mixed sizes: orders come in many sizes, never past his biggest trade or what the pool can take', () => {
  desk.control({ limits: { mix: true, maxSize: 8 } }); desk.control({ restart: true }); let p = 0.0002; const seen = [];
  for (let k = 0; k < 300; k++) { p *= 1 + (k % 2 ? 0.004 : -0.004); const i = at(p, 61); if (i.status === 'closed') desk.control({ paused: false }); for (const o of [i.bid, i.ask]) if (o) { seen.push(o.sol); assert.ok(o.sol <= i.money.equity * 0.08 + 1e-9 && o.sol <= 18000 / 60 / 2 * 0.02 + 1e-9); } }
  const s = seen.sort((a, b) => a - b); assert.ok(s.at(-1) / s[0] > 3, `${s[0]} to ${s.at(-1)}`); assert.ok(new Set(s.map((x) => x.toFixed(4))).size > 50);
  assert.equal(desk.control({ limits: { mix: 1 } }).status, 'rejected'); assert.equal(desk.control({ limits: { mix: false } }).limits.mix, false); assert.equal(desk.info().mix, false);
});
