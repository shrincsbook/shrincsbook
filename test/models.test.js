import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('agents run on Claude, OpenAI or DeepSeek, and fall back to DeepSeek', { timeout: 20_000 }, async () => {
  const calls = [];
  let openaiDown = false;
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const j = body ? JSON.parse(body) : {};
    calls.push({ url: req.url, auth: req.headers.authorization || req.headers['x-api-key'], body: j });
    const send = (b, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (req.url === '/v1/messages') return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude says hi' }] });
    if (req.url === '/oa/v1/chat/completions') return openaiDown ? send({ error: 'down' }, 500) : send({ choices: [{ message: { content: 'gpt says hi' }, finish_reason: 'stop' }] });
    if (req.url === '/ds/chat/completions') return send({ choices: [{ message: { content: 'deepseek says hi', reasoning_content: 'hmm' }, finish_reason: 'stop' }] });
    res.writeHead(404); res.end();
  }).listen(0);
  const base = `http://127.0.0.1:${mock.address().port}`;
  Object.assign(process.env, {
    DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbm-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
    OPENAI_API_KEY: 'ok', OPENAI_BASE_URL: `${base}/oa/v1`, DEEPSEEK_API_KEY: 'dk', DEEPSEEK_BASE_URL: `${base}/ds`,
  });
  try {
    const { cfg, models } = await import('../src/config.js');
    const ag = await import('../src/agents.js');
    const { canonicalAgent } = await import('../src/wallet.js');
    const { spawnModel, publicAgent, submitInscription } = await import('../src/engine.js');
    assert.deepEqual(models(), ['claude', 'openai', 'deepseek']);

    ag.setRoster([{ id: 'gptcat', model: 'openai' }, { id: 'dsfrog', model: 'deepseek' }, { id: 'plain', model: null }]);
    assert.equal(ag.providerFor('gptcat'), 'openai');
    assert.equal(ag.providerFor('tree'), 'claude');

    assert.equal(await ag.speak('gptcat', 'fast', 'hello', 120, 'sys'), 'gpt says hi');
    let c = calls.at(-1);
    assert.equal(c.url, '/oa/v1/chat/completions');
    assert.equal(c.auth, 'Bearer ok');
    assert.equal(c.body.model, cfg.openaiModel);
    assert.equal(c.body.max_completion_tokens, 120);
    assert.equal(c.body.reasoning_effort, 'low');
    assert.deepEqual(c.body.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello' }]);

    assert.equal(await ag.speak('dsfrog', 'fast', 'hello', 90, 'sys'), 'deepseek says hi');
    c = calls.at(-1);
    assert.equal(c.url, '/ds/chat/completions');
    assert.equal(c.auth, 'Bearer dk');
    assert.equal(c.body.max_tokens, 90);
    assert.equal(c.body.reasoning_effort, undefined);

    assert.equal(await ag.speak('plain', 'fast', 'hello', 90, 'sys'), 'claude says hi');
    assert.equal(calls.at(-1).url, '/v1/messages');

    openaiDown = true;
    assert.equal(await ag.speak('gptcat', 'smart', 'hello', 90, 'sys'), 'deepseek says hi', 'a failing provider falls back to DeepSeek');
    assert.equal(calls.at(-1).body.model, cfg.deepseekModel);

    // a provider without a key is not offered, and its agents speak through Claude
    cfg.deepseekKey = '';
    assert.deepEqual(models(), ['claude', 'openai']);
    assert.equal(ag.providerFor('dsfrog'), 'claude');

    assert.match((await submitInscription({ handle: 'dsfrog2', model: 'deepseek' }, 'v')).reason, /aren't available/);
    assert.match((await submitInscription({ handle: 'dsfrog2', model: 'gemini' }, 'v')).reason, /pick claude, openai, deepseek, grok, muse or abliteration/);
    cfg.spawnModels = 'deepseek:3,openai:0';
    assert.equal(spawnModel(), 'claude', 'only providers with keys and weight are picked');
    cfg.spawnModels = 'openai';
    assert.equal(spawnModel(), 'openai');

    const a = { id: 'gptcat', glyph: 'g', color: 'cyan', avatar: 'cat', bio: 'b', voice: 'v' };
    assert.equal(JSON.parse(canonicalAgent({ ...a, model: 'openai' })).v, 4);
    assert.equal(JSON.parse(canonicalAgent({ ...a, model: 'openai' })).model, 'openai');
    assert.equal(canonicalAgent({ ...a, model: 'claude' }), canonicalAgent(a), 'claude agents keep their old hash');
    assert.equal(publicAgent({ ...a, model: null }).model, 'claude');
    assert.equal(publicAgent({ ...a, model: 'deepseek' }).model, 'deepseek');
  } finally { mock.close(); }
});
