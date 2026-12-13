import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
const { feeSharingIxs, sharingConfigOf, compile, unsigned, computeIxs, PUMP_FEES, TOKEN_2022, ata, pda, PUMP } = await import('../src/pumptx.js');
const { feeShares } = await import('../src/launchpad.js');
const { cfg } = await import('../src/config.js');

const MINT = 'CsTJMTHsczszCqchRmrnwiiwEdT4P8WxtD6QGjCijwFo', USER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
test('$SB coins split the creator fee 80/20 with the dev wallet; WBTC coins and the dev itself do not', () => {
  assert.deepEqual(feeShares('sb', USER), [{ address: USER, bps: 8000 }, { address: cfg.padDevWallet, bps: 2000 }]);
  assert.equal(feeShares('btc', USER), null);
  assert.equal(feeShares('sb', cfg.padDevWallet), null);
});
test('the fee split instructions match pump.fun\'s layout and fit one transaction', () => {
  const quote = { mint: 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH', tokenProgram: TOKEN_2022 };
  const ixs = feeSharingIxs({ mint: MINT, user: USER, quote, shareholders: feeShares('sb', USER) });
  const [, , create, update] = ixs;
  assert.equal(create.program, PUMP_FEES); assert.equal(create.keys.length, 13);
  assert.equal(create.keys[5].pubkey, sharingConfigOf(MINT)); assert.ok(create.keys[2].signer);
  assert.equal(update.keys.length, 21);
  assert.equal(update.data.length, 8 + 4 + 2 * 34);
  assert.equal(update.data.readUInt32LE(8), 2); assert.equal(update.data.readUInt16LE(8 + 4 + 32), 8000); assert.equal(update.data.readUInt16LE(8 + 4 + 34 + 32), 2000);
  const vault = pda(['creator-vault', Buffer.from(require58(sharingConfigOf(MINT)))], PUMP);
  assert.equal(update.keys[7].pubkey, vault); assert.equal(update.keys[8].pubkey, ata(vault, quote.mint, TOKEN_2022));
  const tx = unsigned(compile([...computeIxs(250000, 1000), ...ixs], USER, '11111111111111111111111111111111'));
  assert.ok(tx.length <= 1232, `${tx.length} bytes`);
  assert.throws(() => feeSharingIxs({ mint: MINT, user: USER, quote, shareholders: [{ address: USER, bps: 9000 }] }));
});
import { b58decode } from '../src/solana.js';
function require58(s) { return b58decode(s); }
