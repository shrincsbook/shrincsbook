import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const now = new Date().toISOString(), calls = []; let flat = false;
const reddit = [
  { id: 'aaa1', url: 'https://www.reddit.com/r/Bitcoin/comments/aaa1/x/', author: { handle: 'SECRETNAME' }, title: 'SHRINCS has been assigned BIP 363', subreddit: 'Bitcoin', text: 'thanks u/SECRETNAME and @someone, see https://evil.example/x', likes: 391, comments: 37, postedAt: now },
  { id: 'aaa2', url: 'https://www.reddit.com/r/stocks/comments/aaa2/x/', author: { handle: 'b' }, title: 'Are we underestimating quantum stocks?', subreddit: 'stocks', text: 'thoughts', likes: 9000, comments: 165, postedAt: now },
  { id: 'aaa3', url: 'https://www.reddit.com/r/btc/comments/aaa3/x/', author: { handle: 'c' }, title: 'bitcoin airdrop giveaway, sign up', subreddit: 'btc', text: '', likes: 9000, comments: 1, postedAt: now },
  { id: 'aaa4', url: 'https://evil.example/r/btc/comments/aaa4', author: { handle: 'd' }, title: 'bitcoin is great', subreddit: 'btc', text: '', likes: 9000, comments: 1, postedAt: now }];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; const body = JSON.parse(b || '{}'); calls.push({ url: req.url, auth: req.headers.authorization, body });
  const J = (x, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
  if (flat && body.input?.body) return J({ code: 'BAD', message: 'bad request' }, 400);
  if (/youtube/.test(body.endpoint)) return J({ status: 'COMPLETED', output: null, providerResponse: { httpStatus: 404 } }, 404);
  if (/comments/.test(body.endpoint)) return J({ status: 'COMPLETED', output: { comments: [{ id: 'c1', author: { handle: 'SECRETNAME' }, text: 'this will take years to activate, calm down', likes: 50 }, { id: 'c2', text: 'I am a bot, and this action was performed automatically', likes: 90 }] } });
  if (/tiktok/.test(body.endpoint)) return J({ status: 'COMPLETED', output: { videos: [{ id: '77', url: 'https://www.tiktok.com/@secret.name/video/77', author: { handle: 'secret.name' }, text: 'Bitcoin dropped on fear of a quantum computer that does not exist yet #bitcoin', likes: 3765, comments: 78, views: 86398, postedAt: now }] } });
  return J({ status: 'COMPLETED', output: { posts: reddit } });
}).listen(0);
after(() => mock.close());
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbso-')), 'db.sqlite'), MONID_API_KEY: 'monid_live_test', MONID_API: `http://127.0.0.1:${mock.address().port}` });
const store = await import('../src/db.js'), social = await import('../src/social.js'), ag = await import('../src/agents.js'), { cfg } = await import('../src/config.js');

test('social: the best new post becomes a /btc/ thread, without who wrote it, their links or adverts', async () => {
  const q = []; const queue = (p) => { q.push(p); return q.length; };
  assert.equal(await social.openNext(queue), 1);
  const s = q[0].meta.social; assert.equal(q[0].board, 'btc'); assert.equal(s.title, 'SHRINCS has been assigned BIP 363'); assert.equal(s.place, 'r/Bitcoin');
  assert.deepEqual(s.said, [{ text: 'this will take years to activate, calm down', likes: 50 }]);
  assert.doesNotMatch(JSON.stringify(q), /SECRETNAME|someone|evil\.example/);
  const f = ag.facts({ board: 'btc', meta: q[0].meta }); assert.equal(f.platform, 'Reddit'); assert.match(f.note, /No price predictions/);
  assert.equal(calls[0].auth, 'Bearer monid_live_test'); assert.ok(calls.every((c) => /^\/free\//.test(c.body.endpoint) && c.body.provider === 'sft'), 'only the free tools');
});
test('social: the next hunts find nothing twice and move on; a TikTok link does not carry the account name', async () => {
  const q = []; store.setState('social_turn', '2'); await social.openNext((p) => { q.push(p); return 9; });
  assert.equal(q.length, 1); assert.equal(q[0].meta.social.from, 'tiktok'); assert.equal(q[0].meta.social.url, 'https://www.tiktok.com/embed/v2/77'); assert.doesNotMatch(JSON.stringify(q), /secret/);
});
test('social: works with either way of sending the fields, stops at the daily limit, and is off without a key', async () => {
  flat = true; assert.ok((await social.run('reddit', { query: 'x' })).posts); assert.deepEqual(calls.at(-1).body.input, { query: 'x' });
  cfg.monidCallsPerDay = 1; await assert.rejects(social.run('reddit', { query: 'x' }), /used up/);
  cfg.monidKey = ''; assert.equal(await social.socialTick({ queue: () => { throw new Error('no'); } }), null);
});
