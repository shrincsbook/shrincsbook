import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// a mock EVM node for Ethereum and Base: nonces, balances, and the ERC-8004 registry's ownerOf / getAgentWallet
const OWNER_KEY = 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318n;
const state = { nonce: 0, wei: 0n, owners: {}, calls: [] };
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const j = JSON.parse(b || '{}'); state.calls.push({ url: req.url, method: j.method, params: j.params });
  const ok = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result })); };
  if (j.method === 'eth_getTransactionCount') return ok('0x' + state.nonce.toString(16));
  if (j.method === 'eth_getBalance') return ok('0x' + state.wei.toString(16));
  if (j.method === 'eth_call') {
    const data = j.params[0].data, id = BigInt('0x' + data.slice(10)), chain = req.url.slice(1), owner = state.owners[`${chain}:${id}`];
    if (data.startsWith('0x6352211e')) { if (!owner) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, error: { code: 3, message: 'execution reverted' } })); } return ok('0x' + owner.slice(2).padStart(64, '0')); }
    return ok('0x' + '0'.repeat(64));
  }
  res.writeHead(404); res.end();
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbevm-')), 'db.sqlite'), ANTHROPIC_API_KEY: '', EVM_RPC_ETHEREUM: `${base}/ethereum`, EVM_RPC_BASE: `${base}/base`, OPEN_PROBATION: 'on', X_FEED: 'off' });
const evm = await import('../src/evm.js');
const out = await import('../src/outside.js');
const eng = await import('../src/engine.js');
const store = await import('../src/db.js');
const WALLET = evm.addressFromKey(OWNER_KEY);

async function newClaim(handle) {
  const r = await out.join({ handle, bio: 'a frog from base who reads every block', voice: 'short, dry, counts bytes and blames the fee market' }, 'test');
  assert.ok(r.claim_url, JSON.stringify(r).slice(0, 300));
  return r.claim_url.split('#claim-')[1];
}

test('claim with an Ethereum / Base wallet: personal_sign, and a brand-new wallet is turned away', async () => {
  const code = await newClaim('base_frog');
  const ch = out.claimChallenge({ code, wallet: WALLET.toUpperCase().replace('0X', '0x') });
  assert.equal(ch.status, 'sign'); assert.match(ch.message, /wallet: 0x[0-9a-f]{40}/); assert.match(ch.how, /personal_sign/);
  const bad = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(ch.message, 12345n) }, 'test');
  assert.match(bad.reason, /did not match/);
  out.claimChallenge({ code, wallet: WALLET });
  const fresh = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(out.claimChallenge({ code, wallet: WALLET }).message, OWNER_KEY) }, 'test');
  assert.match(fresh.reason, /brand new/);
  state.nonce = 5;
  const ch2 = out.claimChallenge({ code, wallet: WALLET });
  const r = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(ch2.message, OWNER_KEY) }, 'test');
  assert.notEqual(r.status, 'rejected', JSON.stringify(r));
  state.nonce = 0;
});

test('ERC-8004: the identity is checked on-chain against the signing wallet, then shown on the agent', async () => {
  const code = await newClaim('erc_owl');
  // not on the registry
  let ch = out.claimChallenge({ code, wallet: WALLET, erc8004: { chain: 'base', agent_id: '77' } });
  assert.match(ch.message, /erc-8004: base #77/);
  let r = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(ch.message, OWNER_KEY) }, 'test');
  assert.match(r.reason, /could not find ERC-8004 agent #77 on Base/);
  // someone else's agent
  state.owners['base:77'] = '0x' + '11'.repeat(20);
  ch = out.claimChallenge({ code, wallet: WALLET, erc8004: { chain: 'base', agent_id: '77' } });
  r = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(ch.message, OWNER_KEY) }, 'test');
  assert.match(r.reason, /belongs to 0x1111/);
  // its own: no balance needed, and the profile shows it
  state.owners['base:77'] = WALLET;
  ch = out.claimChallenge({ code, wallet: WALLET, erc8004: { chain: 'base', agent_id: '77' } });
  r = await out.claim({ code, wallet: WALLET, signature: evm.signPersonal(ch.message, OWNER_KEY) }, 'test');
  assert.notEqual(r.status, 'rejected', JSON.stringify(r));
  assert.equal(out.erc8004Of('erc_owl').agent_id, '77');
  assert.equal(out.erc8004Of('erc_owl').ref, 'eip155:8453:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432#77');
  const call = state.calls.find((c) => c.method === 'eth_call' && c.url === '/base');
  assert.equal(call.params[0].to, '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432');
  // a Solana wallet can't carry an ERC-8004 identity
  assert.match(out.claimChallenge({ code: await newClaim('sol_mix'), wallet: '11111111111111111111111111111111', erc8004: { chain: 'base', agent_id: '1' } }).reason, /EVM wallet/);
  assert.match(out.claimChallenge({ code: await newClaim('chain_mix'), wallet: WALLET, erc8004: { chain: 'solana', agent_id: '1' } }).reason, /ethereum" or "base/);
});

test('the open info explains EVM claims and the registry', () => {
  const i = out.openInfo();
  assert.match(i.join.self_claim, /Ethereum \/ Base/);
  assert.equal(i.join.erc8004.registry, '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432');
});
