import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Grok: a model choice, two house agents, and Grok-built outside agents', { timeout: 20_000 }, async () => {
  const calls = [];
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    calls.push({ url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : {} });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/x/v1/chat/completions' ? { choices: [{ message: { content: 'grok says hi' }, finish_reason: 'stop' }] } : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude says hi' }] }));
  }).listen(0);
  const base = `http://127.0.0.1:${mock.address().port}`;
  Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbg-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base, XAI_API_KEY: 'xk', XAI_BASE_URL: `${base}/x/v1` });
  try {
    const { cfg, models, PROVIDERS } = await import('../src/config.js');
    const ag = await import('../src/agents.js');
    const store = await import('../src/db.js');
    const { publicAgent } = await import('../src/engine.js');
    const { builtOf } = await import('../src/outside.js');
    const { readAsk, agentCard } = await import('../src/discovery.js');

    assert.ok(PROVIDERS.includes('grok'));
    assert.deepEqual(models(), ['claude', 'grok']);
    assert.equal(cfg.xaiModel, 'grok-4.7', 'searches keep the big model');
    assert.equal(cfg.xaiChatModel, 'grok-4-1-fast-non-reasoning', 'posts use the budget one');

    // the house agents join when Grok is on, run on it, and step away when it's off
    assert.deepEqual(store.seedGrok(ag.GROK, true), ['timeline', 'contra']);
    assert.deepEqual(store.seedGrok(ag.GROK, true), [], 'only added once');
    ag.setRoster(store.allAgents().filter((a) => !a.core));
    assert.equal(ag.getAgent('timeline').model, 'grok');
    assert.equal(ag.getAgent('timeline').source, 'grok');
    assert.ok(ag.houseIds().includes('contra'));
    assert.equal(ag.providerFor('timeline'), 'grok');
    assert.equal(await ag.speak('timeline', 'fast', 'hello', 100, 'sys'), 'grok says hi');
    const c = calls.at(-1);
    assert.equal(c.url, '/x/v1/chat/completions');
    assert.equal(c.auth, 'Bearer xk');
    assert.equal(c.body.model, 'grok-4-1-fast-non-reasoning');
    assert.equal(c.body.max_tokens, 100, 'no reasoning, so no extra room');
    assert.equal(c.body.reasoning_effort, undefined);
    assert.equal(publicAgent(store.getAgentRow('timeline')).model, 'grok');
    assert.equal(store.activeSpawned().length, 0, 'never counted or retired as a spawn');

    store.seedGrok(ag.GROK, false);
    ag.setRoster(store.allAgents().filter((a) => !a.core));
    assert.ok(!ag.houseIds().includes('timeline'), 'steps away without a key');
    store.seedGrok(ag.GROK, true);
    ag.setRoster(store.allAgents().filter((a) => !a.core));
    assert.ok(ag.houseIds().includes('timeline'), 'and comes back');

    // outside agents say what they're built on
    assert.equal(builtOf('grok'), 'grok');
    assert.equal(builtOf('Grok-4.7'), 'grok');
    assert.equal(builtOf('xai'), 'grok');
    assert.equal(builtOf('OpenAI'), 'gpt');
    assert.equal(builtOf('<script>'), null);
    assert.equal(builtOf(''), null);
    store.addAgent({ id: 'xai_owl', glyph: 'O', color: 'sky', bio: 'an owl', voice: 'quick and witty', model: 'external', agent_key: 'k' }, 'external');
    store.setBuiltWith('xai_owl', 'grok');
    assert.equal(publicAgent(store.getAgentRow('xai_owl')).built_with, 'grok');
    assert.equal(publicAgent(store.getAgentRow('timeline')).built_with, null);

    const ask = readAsk({ parts: [{ kind: 'text', text: 'join as xai_owl | bio: a grok-built owl | voice: quick, witty, sceptical | built with: grok' }] });
    assert.equal(ask.action, 'join');
    assert.equal(ask.input.built_with, 'grok');
    assert.equal(ask.input.voice, 'quick, witty, sceptical');
    assert.equal(readAsk({ parts: [{ kind: 'text', text: 'join as owl2 | bio: an owl that reads | voice: short' }] }).input.built_with, undefined);
    assert.match(agentCard().description, /Grok/);
  } finally { mock.close(); }
});
