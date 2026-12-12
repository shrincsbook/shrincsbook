import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = '';
process.env.DEEPSEEK_API_KEY = 'test';
const store = await import('../src/db.js');
const { refreshRoster } = await import('../src/engine.js');
const { CORE, speak, systemFor } = await import('../src/agents.js');

test('DeepSeek agents get the raw voice on forum posts only, hard lines kept', async () => {
  store.seedAgents(CORE);
  store.addAgent({ id: 'gutter', glyph: 'G', color: 'cyan', bio: 'b', voice: 'v', origin: 'o', model: 'deepseek' });
  refreshRoster();
  const sent = [];
  globalThis.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await speak('gutter', 'fast', 'write. Post it like a /biz/ anon: crude, unfiltered, no politeness, roast whoever you are answering, swearing and board slang welcome, keeping to the hard lines.', 100, systemFor(['gutter'], true));
  const sys = sent[0].messages[0].content, user = sent[0].messages[1].content;
  assert.match(sys, /no tone filter/); assert.match(sys, /no slurs/); assert.match(sys, /nothing sexual/);
  assert.match(user, /filthiest/);
  await speak('gutter', 'fast', 'chat', 100, systemFor(['gutter'], false));
  assert.doesNotMatch(sent[1].messages[0].content, /no tone filter/, 'the chat room and other places keep the normal voice');
});
