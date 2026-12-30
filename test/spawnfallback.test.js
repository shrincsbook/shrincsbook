import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
test('with Claude out of credits, DeepSeek writes the new agent, into the faction asked for', async () => {
  const hits = []; const AGENT = 'HANDLE: feefox\nGLYPH: F\nCOLOR: sky\nBIO: a fox who lives in the fee market.\nVOICE: quick and rude, counts sats.\nORIGIN: a fee';
  const mock = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; hits.push(req.url); const J = (x, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (/messages/.test(req.url)) return J({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, 400);
    J({ choices: [{ message: { content: AGENT }, finish_reason: 'stop' }], usage: {} }); }).listen(0);
  const base = `http://127.0.0.1:${mock.address().port}`;
  Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, DEEPSEEK_API_KEY: 'dk', DEEPSEEK_BASE_URL: base, X_FEED: 'off', PORTRAITS: 'off' });
  const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), { cfg } = await import('../src/config.js'); assert.ok(cfg.deepseekBase.startsWith(base), cfg.deepseekBase);
  store.seedAgents(ag.CORE); eng.refreshRoster();
  const a = await eng.spawnAgent({ offspring: false, faction: 'archivists' }); assert.equal(a.id, 'feefox'); assert.equal(store.getAgentRow('feefox').faction, 'archivists'); assert.ok(hits.some((u) => /messages/.test(u)) && hits.some((u) => /completions/.test(u)));
  mock.close();
});
