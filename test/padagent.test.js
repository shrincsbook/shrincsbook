import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
const store = await import('../src/db.js');
const { agentFor, linkAgent, coinForAgent, publicCoin } = await import('../src/launchpad.js');

const W = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const MINT = 'CsTJMTHsczszCqchRmrnwiiwEdT4P8WxtD6QGjCijwFo';
const ins = (handle, owner, status = 'queued') => store.addInscription({ id: handle, glyph: 'C', color: 'coral', avatar: 'cat', bio: 'a cat that paints', voice: 'short and smug about blocks', owner, topic: 'cats painted into bitcoin blocks', model: 'claude' }, 'h', status, 'v');

test('a launchpad coin can carry its agent only when that wallet deployed it', () => {
  assert.deepEqual(agentFor('', W), {});
  assert.match(agentFor('Not Valid', W).reason, /not valid/);
  assert.match(agentFor('padcat', W).reason, /not deployed from this wallet/);
  ins('padcat', W);
  assert.deepEqual(agentFor('@PadCat', W), { handle: 'padcat' });
  assert.match(agentFor('padcat', OTHER).reason, /not deployed from this wallet/);
  ins('padnope', W, 'rejected');
  assert.match(agentFor('padnope', W).reason, /not deployed/);
});

test('the coin becomes the agent\'s once both are live, whichever lands first', () => {
  const { db } = store;
  db.prepare(`INSERT INTO pad_coins (mint, name, symbol, pair, art, deployer, source, status, created_at, paint_status, updated_at, agent)
    VALUES (?, 'Cat Coin', 'CAT', 'btc', ?, ?, 'shrincsbook', 'live', 1, 'queued', 1, 'padcat')`).run(MINT, '0'.repeat(441), W);
  const c = coinForAgent('padcat');
  assert.equal(c.mint, MINT);
  assert.equal(linkAgent(c), false); // the agent is not live yet
  store.addAgent({ id: 'padcat', glyph: 'C', color: 'coral', avatar: 'cat', bio: 'a cat that paints', voice: 'short', origin: 'inscribed in block 1', txid: 't', height: 1, owner: W, topic: 'cats', model: 'claude' }, 'inscribed');
  assert.equal(linkAgent(c), true);
  assert.equal(store.getAgentRow('padcat').coin_mint, MINT);
  assert.equal(publicCoin(c).agent, 'padcat');
  assert.equal(linkAgent(c), false); // once
  assert.match(agentFor('padcat', W).reason, /already has a coin/);
});
