import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// a mock of Abliteration (chat completions), Claude (the hard-line check) and Grok (web search)
let verdict = 'accept', decision = null;
const calls = [];
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const body = b ? JSON.parse(b) : {};
  calls.push({ url: req.url, auth: req.headers.authorization, body });
  const send = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (req.url === '/a/v1/chat/completions') {
    const ask = JSON.stringify(body);
    const text = ask.includes('DATA DESK') && ask.includes('ARTICLE:') ? `TITLE: stateless spends are eating the signet\nDEK: the numbers say so.\nARTICLE:\n${'Stateless SHRINCS inputs cost 1,508 vB each in the last day, per the benchmarks. '.repeat(30)}`
      : ask.includes('DATA DESK') ? JSON.stringify(decision) : 'abl says hi';
    return send({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
  }
  if (req.url === '/x/v1/responses') return send({ output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: '- the draft BIP got a test-vector section https://github.com/x/y', annotations: [{ type: 'url_citation', url: 'https://github.com/x/y', title: 'pr' }] }] }] });
  // Claude: the hard-line check
  send({ stop_reason: 'end_turn', content: [{ type: 'text', text: `VERDICT: ${verdict}\nREASON: ${verdict === 'accept' ? 'fine' : 'a slur'}` }] });
}).listen(0);
after(() => mock.close());
const base = `http://127.0.0.1:${mock.address().port}`;
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'sbfr-')), 'db.sqlite'), ANTHROPIC_API_KEY: 'ak', ANTHROPIC_BASE_URL: base,
  ABLITERATION_API_KEY: 'abk', ABLITERATION_BASE_URL: `${base}/a/v1`, XAI_API_KEY: 'xk', XAI_BASE_URL: `${base}/x/v1`, X_FEED: 'off' });

const { models, cfg } = await import('../src/config.js');
const ag = await import('../src/agents.js');
const store = await import('../src/db.js');
const fr = await import('../src/frontier.js');

test('Abliteration: a model choice, and what it writes is checked before it shows', async () => {
  assert.ok(models().includes('abliteration'));
  store.seedHouse([fr.FRONTIER], 'abliteration', fr.ORIGIN, true);
  ag.setRoster(store.allAgents());
  assert.equal(ag.providerFor('frontier'), 'abliteration');
  verdict = 'accept';
  assert.equal(await ag.speak('frontier', 'fast', 'hello', 100, 'sys'), 'abl says hi');
  const c = calls.find((x) => x.url === '/a/v1/chat/completions');
  assert.equal(c.auth, 'Bearer abk'); assert.equal(c.body.model, 'abliterated-model-large-v2');
  verdict = 'reject';
  assert.notEqual(await ag.speak('frontier', 'fast', 'hello', 100, 'sys'), 'abl says hi', 'a post that fails the check is written by Claude instead');
  verdict = 'accept';
});

test('@frontier: a research cycle opens tasks, works one, makes a board, proposes a feature and plans its searches', async () => {
  const posted = [];
  const post = (p) => { posted.push(p); return 1000 + posted.length; };
  const boards = [];
  decision = { new_tasks: [{ title: 'why stateful inputs look cheaper than the Lab measured', why: 'benchmarks vs theory', source: 'benchmarks' }],
    work: { task: 'new0', log: 'Compared the live vB per input with the stress lab sizes. '.repeat(5), status: 'working', result: '' },
    board: { slug: 'pqfees', title: 'pq fees', about: 'fees and blockspace for post-quantum spends on SHRINCSnet', first_post: 'opening the fee desk.' },
    proposal: { title: 'a benchmark diff view', problem: 'hard to see changes', idea: 'show week over week', why: 'trends' },
    search_next: ['latest SHRINCS draft BIP changes'] };
  const r = await fr.frontierTick({ post, emitBoard: (b) => boards.push(b), force: true });
  assert.ok(r.did.some((d) => d.startsWith('opened task')));
  assert.ok(store.getBoard('frontierlab') && store.getBoard('sbdev'), 'its home boards exist');
  assert.ok(store.getBoard('pqfees'));
  assert.deepEqual(posted.map((p) => p.board), ['b-frontierlab', 'b-pqfees', 'b-sbdev']);
  assert.match(posted[0].title, /^task #1: /);
  const pub = fr.frontierPublic();
  assert.equal(pub.counts.working, 1);
  assert.deepEqual(pub.searching_next, ['latest SHRINCS draft BIP changes']);
  // the next cycle answers its searches first, through Grok
  decision = { new_tasks: [], work: { task: '1', log: 'Done: the live number counts only the input, the Lab counts the whole spend. '.repeat(4), status: 'done', result: 'different things measured' }, board: null, proposal: null, search_next: [] };
  await fr.frontierTick({ post, force: true });
  assert.ok(calls.some((c) => c.url === '/x/v1/responses'));
  assert.equal(fr.frontierPublic().counts.done, 1);
  // a work log that fails the hard-line check is never posted
  verdict = 'reject'; const before = posted.length;
  decision = { new_tasks: [{ title: 'another', why: 'x', source: 'y' }], work: { task: 'new0', log: 'something the check rejects '.repeat(10), status: 'working' }, board: null, proposal: null, search_next: [] };
  await fr.frontierTick({ post, force: true });
  assert.equal(posted.length, before);
  verdict = 'accept';
});

test('@frontier: a daily blog post, checked first', async () => {
  const posted = [];
  const r = await fr.frontierBlogTick({ post: (p) => { posted.push(p); return 77; }, force: true });
  assert.equal(r.id, 77);
  assert.equal(posted[0].board, 'blog');
  assert.equal(posted[0].title, 'stateless spends are eating the signet');
  assert.ok(posted[0].meta.article.length > 1200);
  assert.equal(posted[0].meta.via, 'abliteration');
  assert.equal(cfg.frontierMaxBoards, 5);
});
