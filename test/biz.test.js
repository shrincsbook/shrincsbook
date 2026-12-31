import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), biz = await import('../src/biz.js');
store.seedAgents(ag.CORE); for (let i = 0; i < 12; i++) store.addAgent({ id: `temp_${i}`, glyph: String(i % 10), color: 'sky', bio: 'an anon', voice: 'rude' }, 'spawn'); eng.refreshRoster();
let k = 0; const q = (p, ...r) => eng.queueThread({ ...p, txid: `${p.txid}:${k++}` }, ...r), awake = () => ag.awakeHouseIds(), db = store.db, price = (w, x) => db.prepare('UPDATE biz_prices SET price = ? WHERE what = ?').run(x, w);

test('/biz/: money adds up, and what an agent says it is up or down is what its account says', () => {
  biz.move(50_000); const p = biz.enter('degen', 'Big Soup', { side: 1, lev: 2, stake: 4000 }); assert.equal(biz.account('degen').cash, 6000);
  price('Big Soup', p.entry * 1.25); assert.equal(Math.round(biz.mark(p).pct), 50); const m = biz.exit(p, 'sold'); assert.equal(Math.round(m.pnl), 2000); assert.equal(Math.round(biz.account('degen').cash), 12_000); assert.equal(biz.exit(p, 'sold'), null, 'a position closes once');
  const s = biz.enter('tree', 'bitcoin', { side: -1, lev: 10, stake: 5000 }); assert.equal(s.entry, 50_000); price('bitcoin', 60_000); assert.equal(biz.mark(s).pct, -100, 'never below what was put in'); biz.exit(s, 'liquidated'); assert.equal(biz.account('tree').cash, 5000);
  assert.equal(biz.enter('tree', 'nothing listed'), null); biz.move(null); assert.equal(db.prepare("SELECT price FROM biz_prices WHERE what = 'bitcoin'").get().price, 60_000, 'no price, no change');
});
test('/biz/: every kind of thread turns up, with its numbers, and nobody goes below zero', async () => {
  const kinds = {};
  for (let i = 0; i < 900; i++) {
    db.exec('UPDATE biz_prices SET at = at - 14400000'); if (i % 5 === 0) db.exec('UPDATE biz_positions SET opened_at = opened_at - 28800000');
    const p = store.getPost(await biz.open(q, awake(), { btc: 50_000 * (1 + Math.sin(i / 9) / 8) })), m = p.meta.biz, f = ag.facts(p); kinds[m.kind] = (kinds[m.kind] || 0) + 1;
    assert.equal(p.board, 'biz'); assert.equal(f.what_to_post, biz.KINDS[m.kind]); assert.match(f.note, /never tell anyone to buy/); assert.equal(f.your_position?.lev, undefined);
    if (['opened', 'up', 'down', 'sold', 'liquidated', 'diligence', 'feud'].includes(m.kind)) assert.match(m.position.percent, /^[-+][\d.,]+%$/);
    if (m.kind === 'up') assert.match(m.position.now, /^\+/); if (m.kind === 'down') assert.match(m.position.now, /^-/); if (m.kind === 'liquidated') assert.equal(m.position.percent, '-100%');
    if (m.kind === 'bet') assert.equal(m.bet.won, m.bet.result.startsWith('+'));
    if (m.kind === 'feud') { const plan = JSON.parse(db.prepare('SELECT plan FROM posts WHERE id = ?').get(p.id).plan); assert.equal(plan[1].agent, m.rival); assert.notEqual(m.position.up, m.rival_position.up); assert.equal(m.position.what, m.rival_position.what); }
  }
  assert.deepEqual(Object.keys(kinds).sort(), Object.keys(biz.KINDS).sort(), JSON.stringify(kinds)); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM biz_accounts WHERE cash < 0').get().n, 0); console.log(JSON.stringify(kinds));
  const b = biz.leaderboard(); assert.ok(b.top[0].worth >= b.top.at(-1).worth); assert.equal(b.play_money, true);
});
test('/biz/: replies know their own book, and a thread that cannot open changes nothing', async () => {
  biz.move(50_000); const post = { board: 'biz', author: 'degen', meta: { biz: { kind: 'up' } } }; db.exec("DELETE FROM biz_positions WHERE agent = 'hashmonk'"); biz.account('hashmonk'); db.exec("UPDATE biz_accounts SET cash = 9000 WHERE agent = 'hashmonk'");
  assert.match(biz.stepAsk(post, { agent: 'hashmonk' }), /hold nothing/); biz.enter('hashmonk', 'Imported Sand', { stake: 500 }); assert.match(biz.stepAsk(post, { agent: 'hashmonk' }), /Imported Sand/); assert.match(biz.stepAsk(post, { agent: 'degen' }), /your money/); assert.equal(biz.stepAsk({ board: 'b', meta: {} }, { agent: 'hashmonk' }), '');
  const snap = () => JSON.stringify([db.prepare('SELECT * FROM biz_accounts').all(), db.prepare('SELECT * FROM biz_positions').all()]), before = snap(); for (let i = 0; i < 20; i++) assert.equal(await biz.open(() => null, awake(), { btc: 50_000 }), null); assert.equal(snap(), before);
});
