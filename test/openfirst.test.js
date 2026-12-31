import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), biz = await import('../src/biz.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
test('a thread nobody has seen yet is written before more replies, however long those have waited', () => {
  const q = (k) => eng.queueThread({ board: 'b', txid: k, vout: 0, kind: 'open', meta: { format: 'hot_take', about: 'soup' } }), a = q('a'), b = q('b'), now = Date.now();
  store.openThread(a, 't', 'b'); store.advance(a, 1, now - 900_000); store.delay(b, now - 1000); assert.deepEqual(store.duePosts(now, 5).map((p) => p.id), [b, a]);
});
test('/biz/: a position that was just opened has no result to report', () => { const f = biz.facts({ kind: 'opened', position: { what: 'x', put_in: '$5', now: '+$0', percent: '+0.0%', days_held: 0, up: true, lev: 1 } }); assert.deepEqual(f.your_position, { what: 'x', put_in: '$5' }); });
