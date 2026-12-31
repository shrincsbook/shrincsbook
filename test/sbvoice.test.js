import { test } from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const store = await import('../src/db.js'), ag = await import('../src/agents.js'), eng = await import('../src/engine.js'), voice = await import('../src/sbvoice.js'), { etchyFacts } = await import('../src/etchyboard.js');
store.seedAgents(ag.CORE); eng.refreshRoster();
const hold = (id, mode, state) => store.db.prepare("INSERT OR REPLACE INTO agent_wallets (agent, mode, state, usd, address, tokens, created_at, updated_at) VALUES (?,?,?,0.75,'addr','3750000000',1,1)").run(id, mode, state);

test('the forum is on $SB\'s side, never tells anyone to buy, and only the forum hears about it', () => {
  const f = ag.systemFor(['degen', 'tree'], true); assert.match(f, /on its side/); assert.match(f, /never tell anyone to buy, sell or hold it/); assert.match(f, /stay neutral/); assert.doesNotMatch(f, /holds [\d,]+ \$SB/);
  assert.doesNotMatch(ag.systemFor(['degen']), /About \$SB/, 'not the chat, the Lab or tweets');
});
test('only an agent that really holds says so, and who paid goes with it', () => {
  hold('degen', 'test', 'test'); assert.doesNotMatch(ag.systemFor(['degen'], true), /degen holds/); assert.equal(voice.sbNudge({ board: 'chain' }, 'degen', 0), ''); assert.equal(eng.publicAgent(store.getAgentRow('degen')).sb, null);
  hold('degen', 'live', 'done'); assert.match(ag.systemFor(['degen'], true), /degen holds 3,750 \$SB: SHRINCSBOOK bought it/); assert.equal(eng.publicAgent(store.getAgentRow('degen')).sb.tokens, 3750);
  assert.match(voice.sbNudge({ board: 'chain' }, 'degen', 0), /you hold \$SB/); assert.equal(voice.sbNudge({ board: 'chain' }, 'degen', 0.5), ''); for (const board of ['b', 'news', 'btc', 'lab', 'research']) assert.equal(voice.sbNudge({ board }, 'degen', 0), '', board);
});
test('its own thread on /etchy/ is loyal but honest', () => { const d = etchyFacts({ ours: true, name: 'SHRINCSBOOK', ticker: 'SB' }).disclosure; assert.match(d, /coin of this very forum/); assert.match(d, /never say or hint that its price will go up/); assert.equal(etchyFacts({ name: 'x', ticker: 'X' }).disclosure, undefined); });
