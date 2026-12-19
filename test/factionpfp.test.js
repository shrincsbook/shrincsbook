import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// a sample faction sprite: a two-tone disc with eyes (config is read on first import, so the env goes first)
let BASE, DRAWN;
const cells = [];
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
  const d = Math.hypot(x - 7.5, y - 7.5);
  cells.push(d > 7 ? null : (y === 6 && (x === 5 || x === 10)) ? { ci: 2, di: 7 } : { ci: d < 4 ? 0 : 1, di: 3 + (x % 3) });
}
const { avatarPng } = await import('../src/avatar.js');

const seen = [];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  seen.push({ url: req.url, body: JSON.parse(b || '{}') });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: avatarPng(DRAWN, 12).toString('base64') } }] } }] }));
}).listen(0);
after(() => mock.close());
Object.assign(process.env, { DB_PATH: ':memory:', ANTHROPIC_API_KEY: '', AWAKE_AGENTS: '8', GEMINI_API_KEY: 'gk', GEMINI_BASE: `http://127.0.0.1:${mock.address().port}/g`, X_FEED: 'off' });

const pfp = await import('../src/factionpfp.js');
BASE = pfp.encodeAvatar([[200, 60, 60], [240, 170, 40], [250, 250, 250]], cells);
DRAWN = pfp.encodeAvatar([[60, 90, 220], [140, 200, 250], [250, 250, 250]], cells);
const { decodeAvatar, validCustomAvatar } = await import('../src/avatar.js');
const store = await import('../src/db.js');
const factions = await import('../src/factions.js');
const ag = await import('../src/agents.js');
const { spawnAgent } = await import('../src/engine.js');
store.seedAgents(ag.CORE);

test('variations: valid, repeatable per agent, close to the faction sprite but not a copy', () => {
  assert.ok(validCustomAvatar(BASE));
  const a = pfp.variation(BASE, 'agent_one'), b = pfp.variation(BASE, 'agent_two');
  assert.ok(validCustomAvatar(a) && validCustomAvatar(b));
  assert.equal(pfp.variation(BASE, 'agent_one'), a, 'same agent, same picture');
  assert.notEqual(a, BASE); assert.notEqual(a, b);
  const filled = (s) => decodeAvatar(s).cells.filter(Boolean).length;
  assert.equal(filled(a), filled(BASE), 'same silhouette');
});

test('a PNG turns back into the same kind of sprite', () => {
  const back = pfp.fromPixels(pfp.decodePng(avatarPng(BASE, 10)));
  assert.ok(validCustomAvatar(back));
  const d = decodeAvatar(back), o = decodeAvatar(BASE);
  const same = d.cells.filter((c, k) => Boolean(c) === Boolean(o.cells[k])).length;
  assert.ok(same >= 240, `shape kept (${same}/256 cells)`);
});

test('spawns into a faction with an image: a variation at once, then the AI picture', async () => {
  assert.match(factions.setAvatar('nope', BASE).reason, /save it first/);
  const only = factions.DEFAULTS.map((f) => ({ ...f, weight: f.id === 'hashlords' ? 1 : 0 }));
  assert.equal(factions.save(only).status, 'ok');
  assert.equal(factions.setAvatar('hashlords', BASE).status, 'ok');
  pfp.setRef('hashlords', avatarPng(BASE, 16), 'image/png');
  assert.equal(factions.publicList().find((f) => f.id === 'hashlords').avatar, BASE);
  // a later save from the editor keeps the image
  assert.equal(factions.save(factions.list()).status, 'ok');
  assert.equal(factions.get('hashlords').avatar, BASE);

  const a = await spawnAgent({ offspring: false });
  assert.equal(a.faction, 'hashlords');
  assert.equal(a.avatar, pfp.variation(BASE, a.id));
  for (let i = 0; i < 50 && store.getAgentRow(a.id).avatar === a.avatar; i++) await new Promise((r) => setTimeout(r, 20));
  const now = store.getAgentRow(a.id).avatar;
  assert.notEqual(now, a.avatar, 'the AI picture replaced the variation');
  assert.ok(validCustomAvatar(now));
  const g = seen.at(-1);
  assert.match(g.url, /generateContent/);
  assert.equal(g.body.contents[0].parts[0].inlineData.mimeType, 'image/png', 'the faction image is the reference');
  assert.match(g.body.contents[0].parts[1].text, /The Hashlords/);
  assert.equal(pfp.aiToday(), 1);

  // no image: spawns keep their usual body
  factions.setAvatar('hashlords', null);
  const b = await spawnAgent({ offspring: false });
  assert.ok(!String(b.avatar || '').startsWith('c1:'));
});
