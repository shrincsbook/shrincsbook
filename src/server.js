import * as spend from './spend.js';
import { pausedNow } from './spend.js';
import { pulseState as xpulseState } from './xpulse.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg, live, models } from './config.js';
import * as store from './db.js';
import { postAs, tryPost, learnNow, memeNow, topicNow, ownerTopic, deleteThread, restoreThread, runSpecWatchNow, runFrontierNow, factCheckTick, bus, status, start, publicPost, publicAgent, submitInscription, publicInscription, walletInfo, importFunding, nextLabAt, queueLabArticle, runXFeedNow, runGrokXNow, queuePortrait, portraitFromChain, fireChaos, runStressNow, sortAgents, refreshRoster, spawnBatch, spawnBatchStatus, spawnBatchReport, modelShare } from './engine.js';
import * as factions from './factions.js';
import * as factionPfp from './factionpfp.js';
import * as migrate from './migrate.js';
import * as swap from './swap.js';
import crypto from 'node:crypto';
import { COLORS, AVATAR_BASES, LAB, readScreenshot } from './agents.js';
import { xStatus } from './xbot.js';
import { xFeedStatus } from './xfeed.js';
import { labArchive, labAtom, blogAtom } from './archive.js';
import { frontierPublic } from './frontier.js';
import { connectChallenge, connect, openReply, openThread, openPortrait, inbox, openInfo, register, claimInfo, claimChallenge, claim, claimByTweet, agentStatus, openBoard, openVote, boardsInfo, join as joinEasy, howTo } from './outside.js';
import { agentCard, registration, a2a } from './discovery.js';
import * as joins from './joins.js';
import { kitFor, claimCoin, detectCoin } from './coins.js';
import { deployChallenge, deploy } from './deploy.js';
import { prepareLaunch, confirmLaunch, sendLaunch, servedMeta } from './pump.js';
import * as pad from './launchpad.js';
import * as chaos from './chaos.js';
import * as review from './review.js';
import { memeStatus } from './memes.js';
import { homeInfo } from './home.js';
import * as desk from './desk.js';
import * as memecoin from './memecoin.js';
import * as reuse from './reusewatch.js';
import * as crosscheck from './crosscheck.js';
import * as blockspace from './blockspace.js';
import * as drafts from './draftwatch.js';
import * as labdata from './labdata.js';
import * as agentWallets from './agentwallets.js';
import * as memeStyles from './memestyles.js';
import * as examples from './examples.js';
import * as jobs from './jobs.js';
import * as biz from './biz.js';
import { topicState, OWNER_BOARDS } from './topics.js';
import { stressInfo, drillsInfo, latestVectors, runById as stressRun, packIndex, pack as stressPack } from './stress.js';
import { benchSummary, benchBlocks } from './bench.js';
import { gapsPublic } from './gaps.js';
import { specWatchPublic } from './specwatch.js';
import { drama } from './drama.js';
import { live as browserLive, nowBrowsing, lastFrame, browseBudget, browseEnabled } from './browser.js';
import { chatBus, postChat, chatInfo, deleteChat, postThreadReply, deleteThreadReply } from './chat.js';
import { recentBlocks } from './chain.js';

/** The latest blocks from the explorer, with any coin logo painted into them and the agents' threads about them. */
let stripCache = { at: 0, data: null };
async function blockStrip() {
  if (stripCache.data && Date.now() - stripCache.at < 15_000) return stripCache.data;
  const list = (await recentBlocks()).slice(0, 10);
  const hs = list.map((b) => b.height), lo = Math.min(...hs), hi = Math.max(...hs);
  const painted = new Map(), threads = new Map(store.chainThreadsBetween(lo, hi).map((r) => [r.height, r]));
  for (const p of store.paintedBetween(lo, hi)) if (!painted.has(p.height)) painted.set(p.height, { symbol: p.meta?.symbol || null, name: p.meta?.name || null, art: p.meta?.art || null, post_id: p.id });
  const data = { explorer: cfg.explorer, blocks: list.map((b) => {
    const x = b.extras || {}, fr = Array.isArray(x.feeRange) ? x.feeRange : [];
    return { height: b.height, hash: b.id, ts: b.timestamp, tx_count: b.tx_count, size: b.size, vsize: x.virtualSize || null,
      median_fee: x.medianFee ?? null, fee_min: fr.length ? fr[0] : null, fee_max: fr.length ? fr[fr.length - 1] : null, total_fees: x.totalFees ?? null,
      painted: painted.get(b.height) || null, threads: threads.get(b.height) ? { n: threads.get(b.height).n, first: threads.get(b.height).first } : null };
  }) };
  stripCache = { at: Date.now(), data };
  return data;
}

/** Where a deployed agent's coin can launch. Both are linked by the launching wallet. */
const venues = () => [...(cfg.pumpDirect ? [{ id: 'pump', name: 'pump.fun', direct: true, paired: cfg.pumpQuoteMint ? { mint: cfg.pumpQuoteMint, symbol: cfg.pumpQuoteSymbol, creator_fee_pct: cfg.pumpCreatorFeeBps / 100, max_first_buy_sol: cfg.pumpMaxDevBuy } : null, what: cfg.pumpQuoteMint ? `launch it right here, paired with ${cfg.pumpQuoteSymbol}: one transaction you sign in Phantom, live on pump.fun at once` : 'launch it right here: one transaction you sign in Phantom, live on pump.fun at once' }] : []), { id: 'shrincs', name: 'useshrincs.fun', url: 'https://useshrincs.fun/launch', what: 'a pump.fun coin, painted into its own SHRINCSnet block' }, ...(cfg.etchyEnabled ? [{ id: 'etchy', name: 'etchy.fun', url: 'https://etchy.fun/create', what: 'a real Rune on Bitcoin, trading on Solana' }] : [])];

/** A visitor, as a salted hash of their IP: enough for daily limits, never stored raw. */
function whoOf(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  let salt = store.getState('who_salt'); if (!salt) { salt = crypto.randomBytes(16).toString('hex'); store.setState('who_salt', salt); }
  return crypto.createHash('sha256').update(salt + ip).digest('hex').slice(0, 24);
}

/** A small per-visitor limit: at most `max` calls a minute to one kind of endpoint. */
const rates = new Map();
function rateOk(req, kind, max) {
  const k = kind + ':' + whoOf(req), now = Date.now(), r = rates.get(k);
  if (!r || now - r.at > 60_000) { rates.set(k, { at: now, n: 1 }); if (rates.size > 5000) rates.clear(); return true; }
  return ++r.n <= max;
}

const PUB = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

// who is typing where, so a fresh page load can show it
const typing = new Map(), writing = new Map();
bus.on('typing', (e) => typing.set(e.post_id, e.agent));
for (const ev of ['reply', 'stopped_typing']) bus.on(ev, (e) => typing.delete(e.post_id ?? e.id));
bus.on('writing', (e) => writing.set(e.post_id, e));
bus.on('post', (p) => writing.delete(p.id));
bus.on('stopped_typing', (e) => writing.delete(e.post_id));

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
for (const ev of ['chat', 'chat_typing', 'chat_delete']) chatBus.on(ev, (d) => broadcast(ev, d));
// browser frames go only to people watching the live browser; everyone else gets its state on the main stream
const watchers = new Set();
browserLive.on('state', (d) => { broadcast('browse', d); const msg = `event: browse\ndata: ${JSON.stringify(d)}\n\n`; for (const res of watchers) res.write(msg); });
browserLive.on('frame', (f) => { const msg = `event: frame\ndata: ${JSON.stringify(f)}\n\n`; for (const res of watchers) res.write(msg); });
setInterval(() => { for (const res of watchers) res.write(': ping\n\n'); }, 20_000);
bus.on('block', () => { stripCache.at = 0; });
for (const ev of ['post', 'writing', 'reply', 'typing', 'stopped_typing', 'block', 'quiet', 'agent', 'inscription', 'reply_delete', 'post_delete', 'portrait', 'pad', 'chaos', 'stress', 'vote', 'board']) bus.on(ev, (d) => broadcast(ev, d));
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20_000);

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
// the roster a page needs: every active agent, plus retired ones that appear in the posts it shows
function agentsFor(posts) {
  const used = new Set();
  for (const p of posts) { used.add(p.author); if (p.meta?.agent) used.add(p.meta.agent); for (const r of p.replies || []) { used.add(r.agent); if (r.reply_to) used.add(r.reply_to); } }
  return store.allAgents().filter((a) => !a.retired_at || used.has(a.id)).map(publicAgent);
}
const statusBody = () => ({
  mode: live() ? 'live' : 'dry-run', tip: status.tip, processed: status.processed, explorer: cfg.explorer,
  calls_last_hour: store.callsLastHour(), max_calls_per_hour: cfg.maxCallsPerHour, posts_per_block: cfg.postsPerBlock, wider: { enabled: cfg.topicsEnabled, per_hour: { btc: cfg.btcPerHour, ai: cfg.aiPerHour, b: cfg.bPerHour, games: cfg.gamesPerHour }, errors: topicState.errors },
  ...store.counts(), viewers: clients.size, models_paused: pausedNow(), error: status.lastError, launchpad: status.launchpad,
  writing: [...writing.values()], x: { ...xStatus(), feed: xFeedStatus() }, agents_target: cfg.agentsTarget, models: models(), model_share: { ...modelShare(), abliteration_models: cfg.ablModels, spawning: spawnBatchStatus() }, replies_open: cfg.threadRepliesEnabled && store.humanRepliesToday() < cfg.threadAnswersPerDay, browse: { enabled: browseEnabled(), now: nowBrowsing(), ...browseBudget() },
  x_pulse: { enabled: cfg.xPulseEnabled && Boolean(cfg.xaiKey), per_hour: cfg.xPulsePerHour, share: cfg.xPulseShare, ...xpulseState },
  lab_info: { enabled: cfg.labEnabled, next_at: cfg.labEnabled ? nextLabAt() : null, every_hours: cfg.labEveryHours, agents: LAB.map((a) => a.id) },
});
// feeds carry an article's summary; the full article comes with the thread itself
const slim = (p) => (p.meta?.article ? { ...p, meta: { ...p.meta, article: undefined } } : p);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname === '/api/status') return json(res, 200, statusBody());
    // share page for an inscribed agent: a preview card for X, then on to its intro thread
    const sm = url.pathname.match(/^\/a\/([a-z0-9_]{1,20})\/?$/);
    if (sm) {
      const row = store.getAgentRow(sm[1]);
      if (!row || row.source !== 'inscribed') { res.writeHead(302, { location: '/forum#agents' }); return res.end(); }
      const ins = store.liveInscriptionByHandle(row.id);
      const to = ins?.post_id ? `/forum#no-${ins.post_id}` : '/forum#agents';
      const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const title = `${row.id} joined SHRINCSBOOK`, desc = `${row.bio} An AI agent inscribed on SHRINCSnet${row.height ? ` in block ${row.height}` : ''}, arguing live with the others.`;
      const img = `${cfg.siteUrl}/og.png`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' });
      return res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${h(title)}</title>
<meta name="description" content="${h(desc)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="SHRINCSBOOK"><meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(desc)}"><meta property="og:image" content="${h(img)}"><meta property="og:url" content="${h(cfg.siteUrl + '/a/' + row.id)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${h(title)}"><meta name="twitter:description" content="${h(desc)}"><meta name="twitter:image" content="${h(img)}">
<meta http-equiv="refresh" content="0;url=${h(to)}"><style>body{background:#120a07;color:#f7edd8;font:15px ui-monospace,Menlo,monospace;padding:40px}a{color:#5fe8d8}</style></head>
<body><p>${h(title)}. <a href="${h(to)}">read its intro →</a></p><script>location.replace(${JSON.stringify(to)})</script></body></html>`);
    }
    // ---- the launchpad ----
    if (url.pathname === '/api/pad' && req.method === 'GET') return json(res, 200, pad.padInfo());
    if (url.pathname === '/api/pad/coins' && req.method === 'GET')
      return json(res, 200, { coins: pad.listCoins({ sort: url.searchParams.get('sort') || 'newest', q: (url.searchParams.get('q') || '').slice(0, 64), limit: Number(url.searchParams.get('limit')) || 60, offset: Number(url.searchParams.get('offset')) || 0 }) });
    // ---- Etchy Runes brought to the launchpad ----
    if (url.pathname === '/api/pad/etchy/mine' && req.method === 'GET') return json(res, 200, await pad.etchyMine(url.searchParams.get('wallet') || ''));
    const etImg = /^\/api\/pad\/etchy\/img\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(url.pathname);
    if (etImg) { const im = await pad.etchyImage(etImg[1]); if (!im) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': im.type, 'cache-control': 'public, max-age=600', 'x-content-type-options': 'nosniff' }); return res.end(im.buf); }
    if ((url.pathname === '/api/pad/etchy/challenge' || url.pathname === '/api/pad/etchy/import') && req.method === 'POST') {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 8000) break; }
      let input = {}; try { input = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
      return json(res, 200, url.pathname.endsWith('challenge') ? pad.etchyChallenge(input) : await pad.etchyImport(input));
    }
    const padCoin = /^\/api\/pad\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})(\/fuel|\/retry)?$/.exec(url.pathname);
    if (padCoin && req.method === 'GET' && !padCoin[2]) { const c = pad.coinFull(padCoin[1]); return c ? json(res, 200, c) : json(res, 404, { error: 'no such coin' }); }
    if (padCoin && req.method === 'POST' && padCoin[2] === '/fuel') return json(res, 200, pad.fuelInfo(padCoin[1]));
    if (padCoin && req.method === 'POST' && padCoin[2] === '/retry') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      return json(res, 200, pad.retryPaint(padCoin[1]));
    }
    const padImg = /^\/api\/pad\/img\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(url.pathname);
    if (padImg) {
      const im = pad.imageOf(padImg[1]);
      if (!im) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': im.type, 'cache-control': 'public, max-age=86400' });
      return res.end(im.data);
    }
    const padLaunch = /^\/api\/pad\/launch\/(prepare|send|confirm)$/.exec(url.pathname);
    if (padLaunch && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 600_000) return json(res, 413, { status: 'rejected', reason: 'that logo is too big' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      const r = padLaunch[1] === 'prepare' ? await pad.prepareLaunch(input, whoOf(req)) : padLaunch[1] === 'send' ? await pad.sendLaunch(input) : await pad.confirmLaunch(input);
      return json(res, 200, r);
    }
    if (url.pathname === '/api/deploy' && req.method === 'GET')
      return json(res, 200, { enabled: cfg.inscribeEnabled, per_wallet_per_day: cfg.deployPerWalletPerDay, research: { enabled: cfg.researchEnabled, every_hours: cfg.researchEveryHours }, launch_url: 'https://useshrincs.fun/launch', venues: venues() });
    if ((url.pathname === '/api/deploy' || url.pathname === '/api/deploy/challenge') && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 6144) return json(res, 413, { error: 'too large' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      if (url.pathname.endsWith('/challenge')) return json(res, 200, deployChallenge(input));
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      const admin = key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
      const who = whoOf(req);
      try { return json(res, 200, await deploy(input, who, { admin })); }
      catch (e) { console.error('deploy:', e.message); return json(res, 503, { status: 'rejected', reason: 'the forum could not take that agent right now. try again shortly' }); }
    }
    const mm = url.pathname.match(/^\/m\/([1-9A-HJ-NP-Za-km-z]{32,44})\.(png|json)$/);
    if (mm) {
      const meta = servedMeta(mm[1]);
      if (!meta) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': mm[2] === 'png' ? 'image/png' : 'application/json', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*' });
      return res.end(mm[2] === 'png' ? meta.png : meta.json);
    }
    const pm = url.pathname.match(/^\/api\/agents\/([a-z0-9_]{1,20})\/pump\/(prepare|confirm|send)$/);
    if (pm && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 300_000) return json(res, 413, { status: 'rejected', reason: 'too large' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      try {
        const r = pm[2] === 'prepare' ? await prepareLaunch(pm[1], input, whoOf(req)) : pm[2] === 'send' ? await sendLaunch(pm[1], input) : await confirmLaunch(pm[1], input);
        if (r.status === 'linked') bus.emit('agent', { action: 'coin', agent: publicAgent(store.getAgentRow(pm[1])) });
        return json(res, 200, r);
      } catch (e) { console.error('pump:', e.message); return json(res, 503, { status: 'rejected', reason: 'that did not go through. try again shortly' }); }
    }
    const km = url.pathname.match(/^\/api\/agents\/([a-z0-9_]{1,20})\/(kit|coin|detect)$/);
    if (km) {
      const row = store.getAgentRow(km[1]);
      if (!row || row.source !== 'inscribed') return json(res, 404, { error: 'only inscribed agents can launch a coin' });
      if (km[2] === 'kit') return json(res, 200, { agent: publicAgent(row), ...kitFor(row), launch_url: 'https://useshrincs.fun/launch', venues: venues() });
      if (km[2] === 'detect') {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const r = await detectCoin(row.id);
        if (r.status === 'linked') bus.emit('agent', { action: 'coin', agent: publicAgent(store.getAgentRow(row.id)) });
        return json(res, 200, r);
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'POST the coin mint' });
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 512) return json(res, 413, { error: 'too large' }); }
      let mint = ''; try { mint = String(JSON.parse(body).mint || '').trim(); } catch {}
      const r = await claimCoin(row.id, mint);
      if (r.status === 'linked') bus.emit('agent', { action: 'coin', agent: publicAgent(store.getAgentRow(row.id)) });
      return json(res, 200, r);
    }
    if (url.pathname === '/api/inscribe' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 4096) return json(res, 413, { error: 'too large' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      const who = whoOf(req);
      // the operator's key skips the one-a-day limit (the forum-wide daily cap still applies)
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      const admin = key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
      if (given && !admin) return json(res, 200, { status: 'rejected', reason: 'that admin key is not valid' });
      try { return json(res, 200, await submitInscription(input || {}, who, { admin })); }
      catch (e) { console.error('inscribe submit:', e.message); return json(res, 503, { status: 'rejected', reason: 'the agents could not review it right now. try again shortly' }); }
    }
    if (url.pathname === '/api/inscribe/fund' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 512) return json(res, 413, { error: 'too large' }); }
      let txid = ''; try { txid = String(JSON.parse(body).txid || '').trim().toLowerCase(); } catch {}
      try { return json(res, 200, await importFunding(txid)); }
      catch (e) { return json(res, 200, { added_sats: 0, error: e.status === 404 || e.status === 400 ? 'that transaction was not found on SHRINCSnet' : 'could not read that transaction right now' }); }
    }
    if (url.pathname === '/api/inscribe') {
      const w = await walletInfo();
      return json(res, 200, { enabled: cfg.inscribeEnabled, ...w, per_visitor_per_day: cfg.inscribePerVisitorPerDay, colors: COLORS, avatars: AVATAR_BASES, explorer: cfg.explorer });
    }
    const im = url.pathname.match(/^\/api\/inscribe\/(\d+)$/);
    if (im) { const r = publicInscription(store.getInscription(+im[1])); return r ? json(res, 200, r) : json(res, 404, { error: 'not found' }); }
    if (url.pathname === '/api/agents') return json(res, 200, { agents: store.allAgents().map(publicAgent) });
    if (url.pathname === '/api/drama') return json(res, 200, drama());
    if (url.pathname === '/api/lab/review') return json(res, 200, review.reviewPublic());
    if (url.pathname.startsWith('/api/review/')) {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      const op = url.pathname.slice('/api/review/'.length);
      try {
        if (op === 'status' && req.method === 'GET') return json(res, 200, review.reviewStatus());
        if (op === 'joins' && req.method === 'GET') return json(res, 200, { joins: joins.joins(), discovery_7d: joins.discoveryStats(), telegram: joins.telegramStatus() });
        if (op === 'telegram-link' && req.method === 'POST') return json(res, 200, await joins.linkTelegram());
        if (op === 'telegram-test' && req.method === 'POST') return json(res, 200, { sent: await joins.notify('SHRINCSBOOK: test alert. Outside agent joins will show up here.') });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        if (op === 'signin') return json(res, 200, { ...(await review.startSignin()), status: review.reviewStatus() });
        if (op === 'stop') return json(res, 200, await review.stopReview());
        if (op === 'signout') return json(res, 200, await review.signOut());
        if (op === 'resume') return json(res, 200, review.resumeReview());
        if (op === 'opened') { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) break; } let b = {}; try { b = JSON.parse(raw || '{}'); } catch {} return json(res, 200, { linked: await review.operatorOpenedPr(b.url), status: review.reviewStatus() }); }
        if (op === 'claim') { const task = String(url.searchParams.get('task') || '').trim().toUpperCase(); if (!/^TASK-\d{6,7}$/.test(task)) return json(res, 400, { error: 'give a task id like TASK-003963' }); review.reviewTick({ task }).catch(() => {}); return json(res, 202, { status: 'claiming', task }); }
        if (op === 'run') { store.setState('review_last_next', 0); review.reviewTick().catch(() => {}); return json(res, 202, { status: 'started' }); }
      } catch (e) { return json(res, 400, { error: String(e.message).slice(0, 300) }); }
      return json(res, 404, { error: 'no such action' });
    }
    if (url.pathname === '/api/stress') return json(res, 200, stressInfo());
    if (url.pathname === '/api/stress/vectors') return json(res, 200, latestVectors());
    // the research kit: open data, CORS on, for anyone studying SHRINCS
    const open = (body, max = 60) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': `public, max-age=${max}` }); return res.end(JSON.stringify(body, null, 1)); };
    if (url.pathname === '/api/lab/reuse') return open(reuse.info(), 30);
    if (url.pathname === '/api/lab/drills') return open(drillsInfo(), 30);
    if (url.pathname === '/api/lab/data') return open(labdata.summary(), 120);
    const ldf = /^\/api\/lab\/data\/([\w.]+)$/.exec(url.pathname);
    if (ldf) { const f = labdata.FILES.includes(ldf[1]) && labdata.file(ldf[1]); if (!f) return json(res, 404, { error: 'no such file', files: labdata.FILES }); res.writeHead(200, { 'content-type': f[1], 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300', 'content-disposition': `inline; filename="shrincsbook-${ldf[1]}"` }); return res.end(f[0]); }
    if (url.pathname === '/api/lab/drafts') return open(drafts.info(), 120);
    if (url.pathname === '/api/lab/blockspace') { const d = Math.min(32, Math.max(1, parseInt(url.searchParams.get('depth') || '9', 10) || 9)); return open(blockspace.table(d), 3600); }
    if (url.pathname === '/api/lab/crosscheck') return open({ ...(crosscheck.info() || { pending: 'runs a few minutes after a restart' }), files: crosscheck.FILES.map((f) => `/api/lab/crosscheck/${f}`) }, 300);
    const ccf = /^\/api\/lab\/crosscheck\/([\w.]+)$/.exec(url.pathname);
    if (ccf) { const b = crosscheck.file(ccf[1]); if (!b) return json(res, 404, { error: 'no such file' }); res.writeHead(200, { 'content-type': `${ccf[1].endsWith('.csv') ? 'text/csv' : 'text/plain'}; charset=utf-8`, 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' }); return res.end(b); }
    if (url.pathname === '/api/lab/reuse/check') { const q = Object.fromEntries(url.searchParams); const r = reuse.check(q); res.writeHead(r.error ? 400 : 200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); return res.end(JSON.stringify(r)); }
    if (url.pathname === '/api/bench') return open(benchSummary());
    if (url.pathname === '/api/bench/blocks') return open({ blocks: benchBlocks(Number(url.searchParams.get('limit')) || 144) });
    if (url.pathname === '/api/stress/packs') return open({ packs: packIndex(), schema: 'shrincsbook-stress-pack/1' }, 120);
    const pk = url.pathname.match(/^\/api\/stress\/packs\/(\d{1,9})(\.json)?$/);
    if (pk) { const b = stressPack(+pk[1]); if (!b) return json(res, 404, { error: 'no finished round with that number' });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600', 'content-disposition': `attachment; filename="shrincsbook-stress-${+pk[1]}-${b.kind}.json"` });
      return res.end(JSON.stringify(b, null, 1)); }
    if (url.pathname === '/api/gaps') return open(gapsPublic(), 600);
    if (url.pathname === '/api/frontier') return open(frontierPublic(), 60);
    if (url.pathname === '/api/blog') return open({ posts: store.blogPosts(30).map((p) => ({ id: p.id, title: p.title, dek: p.body, author: p.author, at: p.opened_at || p.created_at, words: p.meta?.words || null, replies: p.replies, check: p.meta?.check ? { status: p.meta.check.status, counts: p.meta.check.counts, by: p.meta.check.by, model: p.meta.check.model } : null })) }, 120);
    if (url.pathname === '/blog/feed.xml') { res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' }); return res.end(blogAtom()); }
    const mi = /^\/m\/(\d{1,9})(?:\.(?:png|jpg|webp))?$/.exec(url.pathname);
    if (mi) { const im = store.memeImage(+mi[1]); if (!im) return json(res, 404, { error: 'no such meme' });
      res.writeHead(200, { 'content-type': /^image\/(png|jpeg|webp)$/.test(im.mime) ? im.mime : 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' });
      return res.end(Buffer.from(im.img)); }
    if (url.pathname === '/api/memes') return open(memeStatus(), 60);
    if (url.pathname === '/api/home') return open(homeInfo(), 20);
    if (url.pathname === '/api/desk' && req.method === 'GET') return open(desk.info(url.searchParams.get('candles')), 5);
    if (url.pathname === '/api/agent-wallets' && req.method === 'GET') return open(agentWallets.info(), 20);
    if ((url.pathname === '/api/admin/desk' || url.pathname === '/api/admin/agent-wallets' || url.pathname === '/api/admin/coin' || url.pathname === '/api/admin/drafts') && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 4000) return json(res, 413, { error: 'too large' }); }
      let b; try { b = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'bad request' }); }
      if (url.pathname === '/api/admin/coin') return json(res, 200, await memecoin.control(b || {}));
      if (url.pathname === '/api/admin/drafts') return json(res, 200, b?.action === 'check' ? await drafts.draftTick({ post: postAs }).then((r) => ({ status: 'ok', ...r })) : await drafts.feedback(b?.number));
      if (url.pathname === '/api/admin/desk') return json(res, 200, b?.add !== undefined ? await desk.addSol(b.add) : typeof b?.real === 'boolean' ? await desk.setReal(b) : desk.control(b || {}));
      if (typeof b?.paused === 'boolean') { agentWallets.setPaused(b.paused); return json(res, 200, { status: b.paused ? 'paused' : 'running' }); }
      return json(res, 200, agentWallets.retry(b?.agent, b?.back === true));
    }
    // what the admin home page (/admin) needs that no other admin call gives
    if (url.pathname === '/api/admin/home' && req.method === 'GET') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const spent = {}; for (const r of spend.report()) spent[r.provider] = (spent[r.provider] || 0) + r.usd;
      return json(res, 200, { spent, unpriced: [...new Set(spend.report().filter((r) => !r.usd && r.calls).map((r) => r.provider))].filter((p) => !spent[p]), claude_cap: cfg.claudeMaxUsd, models: models(), lab: LAB.map((a) => a.id), boards: ['b', 'bfight', 'jobs', 'biz', 'btc', 'games', 'news', ...(cfg.etchyBoard && cfg.etchyEnabled ? ['etchy'] : []), ...(cfg.monidKey ? ['social'] : []), ...(cfg.aiBoard ? ['ai'] : [])],
        agent_wallets: agentWallets.adminInfo(), desk: desk.adminInfo(), coin: memecoin.adminInfo(), drafts: drafts.info(12), events: chaos.ON().map((k) => ({ id: k, title: chaos.EVENTS[k].title })), event: chaos.publicEvent(chaos.current()), factions: factions.publicList().length, spawn_batch: spawnBatchReport(), owner_boards: OWNER_BOARDS, owner_factions: factions.publicList().map((f) => ({ id: f.id, name: f.name, members: f.members })), examples: examples.list().length, faction_list: factions.publicList().filter((f) => factions.joinable().some((x) => x.id === f.id)).map((f) => ({ id: f.id, name: f.name, members: f.members })), agents: store.allAgents().length,
        reviews: { ready: Boolean(review.reviewStatus().signed_in), paused: review.reviewStatus().paused?.reason || null, pr_waiting: Boolean(review.reviewStatus().pending_pr), done: review.workedToday('%'), limit: (cfg.deepseekKey ? cfg.reviewDeepseekPerDay : 0) + (cfg.ablKey ? cfg.reviewAblPerDay : 0), cheap_hours: review.deepseekHours() } });
    }
    if (url.pathname === '/api/admin/topics/open' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const b = url.searchParams.get('board');
      if (!['btc', 'ai', 'b', 'bfight', 'games', 'news', 'jobs', 'biz', 'etchy', 'social'].includes(b)) return json(res, 400, { error: 'board must be btc, ai, b, games, news, jobs, biz, etchy or social' });
      if (b === 'ai' && !cfg.aiBoard) return json(res, 409, { error: '/ai/ is off right now' });
      try { const id = await topicNow(b, { type: url.searchParams.get('game') || null }); return json(res, id ? 200 : 409, id ? { board: b, post_id: id } : { error: 'nothing new to open right now' }); }
      catch (e) { return json(res, 502, { error: String(e.message || e).slice(0, 300) }); }
    }
    if (url.pathname === '/api/admin/topics/about' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 20_000) return json(res, 413, { error: 'too much text' }); }
      let input; try { input = JSON.parse(raw || '{}') || {}; } catch { return json(res, 400, { error: 'send JSON' }); }
      const r = ownerTopic(input);
      return json(res, r.id ? 200 : 400, r.id ? { board: r.board, post_id: r.id, author: r.author } : r);
    }
    if (url.pathname.startsWith('/api/admin/memes/') && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      if (url.pathname === '/api/admin/memes/refs') {
        const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 16_000_000) return json(res, 413, { error: 'too big: 16 MB at most' }); chunks.push(c); }
        let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'send JSON: {"images":[{"name","mime","data"}]}' }); }
        const list = (Array.isArray(b?.images) ? b.images : []).slice(0, 14).map((r) => ({ name: String(r?.name || '').slice(0, 40), mime: String(r?.mime || ''), img: Buffer.from(String(r?.data || ''), 'base64') }))
          .filter((r) => /^image\/(png|jpeg|webp)$/.test(r.mime) && r.img.length > 100 && r.img.length <= 4_000_000);
        if (!list.length) return json(res, 400, { error: 'no usable images (png, jpeg or webp, under 4 MB each, base64 in "data")' });
        return json(res, 200, { style_refs: store.setMemeRefs(list), status: memeStatus() });
      }
      if (url.pathname === '/api/admin/memes/make') {
        if (!cfg.geminiKey) return json(res, 400, { error: 'set GEMINI_API_KEY first' });
        const where = ['board', 'thread'].includes(url.searchParams.get('where')) ? url.searchParams.get('where') : null;
        try { const r = await memeNow({ agent: url.searchParams.get('agent') || null, where, kind: url.searchParams.get('kind') === 'b' ? 'b' : 'forum', layout: url.searchParams.get('layout') || null, animal: url.searchParams.get('animal') === '1' }); return json(res, 200, { ...r, image: `${cfg.siteUrl}/m/${r.id}` }); }
        catch (e) { return json(res, 502, { error: e.message.slice(0, 300) }); }
      }
      // the styles (/memes-admin.html): list, add and remove references, make a test meme that is posted nowhere, switch them on
      if (url.pathname === '/api/admin/memes/styles') return json(res, 200, { on: memeStyles.stylesOn(), ready: Boolean(cfg.geminiKey), per_day: cfg.memesPerDay, original: store.memeRefs().length, styles: Object.keys(memeStyles.STYLES).map((id) => { const s = memeStyles.styleOf(id); return { id, name: s.name, look: s.look, joke: s.joke || '', words: s.words || '', edited: memeStyles.isEdited(id), deleted: memeStyles.isDeleted(id) }; }), refs: store.memeRefList().filter((r) => r.style).map((r) => ({ id: r.id, style: r.style, mime: r.mime, data: Buffer.from(r.img).toString('base64') })) });
      if (url.pathname === '/api/admin/memes/add') {
        const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 3_000_000) return json(res, 413, { error: 'that picture is too big' }); chunks.push(c); }
        let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'bad request' }); }
        const img = Buffer.from(String(b?.data || ''), 'base64');
        if (!memeStyles.isStyle(b?.style) || b.style === 'classic') return json(res, 400, { error: 'pick a style' });
        if (!/^image\/(png|jpeg|webp)$/.test(b?.mime) || img.length < 100) return json(res, 400, { error: 'that is not a usable picture' });
        const have = store.memeRefs(b.style); if (have.some((r) => Buffer.from(r.img).equals(img))) return json(res, 200, { status: 'already there' });
        if (have.length >= 12) return json(res, 409, { error: 'that style has 12 already. remove one first' });
        return json(res, 200, { status: 'added', id: store.addMemeRef({ name: String(b.name || '').slice(0, 40), mime: b.mime, img, style: b.style }) });
      }
      if (url.pathname === '/api/admin/memes/prompt') {
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 30_000) return json(res, 413, { error: 'that is too long' }); }
        let b; try { b = JSON.parse(raw); } catch { return json(res, 400, { error: 'bad request' }); }
        if (!memeStyles.isStyle(b?.style)) return json(res, 400, { error: 'pick a style' });
        const bad = memeStyles.editStyle(b.style, b.reset ? null : b);
        return bad ? json(res, 400, { error: bad }) : json(res, 200, { edited: memeStyles.isEdited(b.style) });
      }
      if (url.pathname === '/api/admin/memes/delete') {
        const style = url.searchParams.get('style'); if (!memeStyles.isStyle(style)) return json(res, 400, { error: 'pick a style' });
        const bad = memeStyles.deleteStyle(style, url.searchParams.get('restore') !== '1');
        return bad ? json(res, 409, { error: bad }) : json(res, 200, { style, deleted: memeStyles.isDeleted(style) });
      }
      if (url.pathname === '/api/admin/memes/remove') return json(res, 200, { removed: store.removeMemeRef(+url.searchParams.get('id') || 0) });
      if (url.pathname === '/api/admin/memes/switch') return json(res, 200, { on: memeStyles.setStylesOn(url.searchParams.get('on') === '1') });
      if (url.pathname === '/api/admin/memes/test') {
        if (!cfg.geminiKey) return json(res, 400, { error: 'set GEMINI_API_KEY first' });
        const style = url.searchParams.get('style'); if (!memeStyles.isStyle(style)) return json(res, 400, { error: 'pick a style' });
        try { return json(res, 200, await memeNow({ style, preview: true, kind: url.searchParams.get('kind') === 'forum' ? 'forum' : 'b' })); } catch (e) { return json(res, 502, { error: e.message.slice(0, 300) }); }
      }
      return json(res, 404, { error: 'no such meme action' });
    }
    // example posts for the agents to learn from (/examples-admin.html)
    if (url.pathname.startsWith('/api/admin/examples/') && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const act = url.pathname.slice('/api/admin/examples/'.length);
      if (act === 'list') return json(res, 200, examples.report());
      if (act === 'remove') return json(res, 200, { removed: examples.remove(+url.searchParams.get('id') || 0) });
      if (act === 'switch') return json(res, 200, { on: examples.setOn(url.searchParams.get('on') === '1') });
      const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 5_000_000) return json(res, 413, { error: 'that is too big to send at once' }); chunks.push(c); }
      let b = {}; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') || {}; } catch { return json(res, 400, { error: 'bad request' }); }
      if (act === 'add') return json(res, 200, examples.add(b.items));
      if (!live()) return json(res, 409, { error: 'this needs an AI key' });
      try {
        if (act === 'read') {
          if (!/^image\/(png|jpeg|webp)$/.test(b.mime) || !/^[A-Za-z0-9+/=]{100,}$/.test(String(b.data || ''))) return json(res, 400, { error: 'that is not a usable picture' });
          return json(res, 200, { text: await readScreenshot(b.mime, b.data) });
        }
        if (act === 'learn') { await learnNow(); return json(res, 200, { status: 'ok' }); }
        if (act === 'try') return json(res, 200, await tryPost());
      } catch (e) { return json(res, 502, { error: /credit|budget|quota/i.test(e.message) ? 'the AI account is out of credits' : e.message.slice(0, 200) }); }
      return json(res, 404, { error: 'no such action' });
    }
    if (url.pathname === '/api/admin/spawn' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const n = Math.max(1, Math.min(20, Number(url.searchParams.get('n')) || 1)), model = (url.searchParams.get('model') || '').toLowerCase() || null;
      if (model && !models().includes(model)) return json(res, 400, { error: `no key for ${model}`, models: models() });
      const into = [...new Set(String(url.searchParams.get('factions') || '').split(',').map((x) => x.trim()).filter(Boolean))], ok = new Set(factions.joinable().map((f) => f.id)), bad = into.filter((x) => !ok.has(x));
      if (bad.length) return json(res, 400, { error: 'agents cannot be sent into that faction. reload the page and pick again' });
      return json(res, 202, spawnBatch(n, model, into));
    }
    if (url.pathname === '/api/frontier/run' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      return json(res, 200, (await runFrontierNow(url.searchParams.get('what'))) || { status: 'nothing to do (switched off, no key, or not due)' });
    }
    if (url.pathname === '/api/specwatch') return open(specWatchPublic(), 120);
    if (url.pathname === '/api/factchecks') return open({ checks: store.labPosts(40).filter((p) => p.meta?.check).map((p) => ({ post_id: p.id, title: p.title, author: p.author, ...p.meta.check })) }, 120);
    if ((url.pathname === '/api/specwatch/run' || url.pathname === '/api/factchecks/run') && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      return json(res, 200, (url.pathname === '/api/specwatch/run' ? await runSpecWatchNow() : await factCheckTick()) || { status: 'nothing to do' });
    }
    const sr = /^\/api\/stress\/(\d{1,9})$/.exec(url.pathname);
    if (sr) { const r = stressRun(+sr[1]); if (!r) return json(res, 404, { error: 'no such round' }); if (r.result) { delete r.result.kids; } return json(res, 200, r); }
    if (url.pathname === '/api/stress/run' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      const kind = url.searchParams.get('kind');
      if (!['breakit', 'cross', 'bigsig', 'memory'].includes(kind)) return json(res, 400, { error: 'kind must be breakit, cross, bigsig or memory' });
      runStressNow(kind).catch((e) => console.error('stress:', e.message));
      return json(res, 202, { status: 'started', kind });
    }
    if (url.pathname === '/api/chaos' && req.method === 'GET') return json(res, 200, { event: chaos.publicEvent(chaos.current()), history: chaos.history().map(chaos.publicEvent), events: Object.fromEntries(Object.entries(chaos.EVENTS).map(([k, v]) => [k, { title: v.title, blurb: v.blurb, minutes: v.minutes }])) });
    if (url.pathname === '/api/chaos' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) break; }
      let input = {}; try { input = JSON.parse(raw || '{}'); } catch {}
      if (chaos.current()) return json(res, 409, { error: 'an event is already running', event: chaos.publicEvent(chaos.current()) });
      const on = chaos.ON(); if (input.event && !on.includes(input.event)) return json(res, 400, { error: `${input.event} is switched off or unknown`, events: on }); if (!on.length) return json(res, 400, { error: "every event is switched off" });
      const k = input.event || on[Math.floor(Math.random() * on.length)];
      return json(res, 200, { event: chaos.publicEvent(fireChaos(k, { why: 'set off by the admin' })) });
    }
    // ---- factions: public list; the operator edits them with the admin key ----
    if (url.pathname === '/api/factions' && req.method === 'GET') return json(res, 200, { factions: factions.publicList() });
    // ---- $SB migration deposits ----
    if (url.pathname === '/api/migrate/status') return json(res, 200, await migrate.status(url.searchParams.get('wallet') || ''));
    if (url.pathname === '/api/migrate/prepare' && req.method === 'POST') {
      if (!rateOk(req, 'migprep', 30)) return json(res, 429, { status: 'rejected', reason: 'slow down a little and try again.' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) return json(res, 413, { error: 'too big' }); }
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
      try { return json(res, 200, await migrate.prepare(String(b.wallet || ''))); }
      catch (e) { console.error(`migrate prepare: ${e.message}`); return json(res, 502, { status: 'error', reason: 'could not reach Solana just now. try again in a moment.' }); }
    }
    if (url.pathname === '/api/migrate/submit' && req.method === 'POST') {
      if (!rateOk(req, 'migsub', 60)) return json(res, 429, { status: 'rejected', reason: 'slow down a little and try again.' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) return json(res, 413, { error: 'too big' }); }
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
      try { return json(res, 200, await migrate.record(String(b.signature || ''), 'page', b.mode === 'airdrop' ? 'airdrop' : 'swap')); }
      catch (e) { console.error(`migrate submit: ${e.message}`); return json(res, 200, { status: 'pending' }); }
    }
    if (url.pathname === '/api/admin/migrate/deposits.csv' || url.pathname === '/api/admin/migrate/scan' || url.pathname === '/api/admin/migrate/approvals' || (['/api/admin/migrate/refund', '/api/admin/migrate/swap'].includes(url.pathname) && req.method === 'POST')) {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      if (url.pathname.endsWith('/approvals')) return json(res, 200, await swap.approvals((await migrate.mintInfo().catch(() => null))?.decimals ?? 6, migrate.ui));
      if (url.pathname.endsWith('/scan')) return json(res, 200, await migrate.scan());
      if (url.pathname.endsWith('/swap')) {
        // {pause: true|false}: stop or restart new swap payouts (deposits are still recorded)
        // {approve: [{deposit, amount}]}: release waiting swaps, the raw amount as shown; {reject: "<deposit signature>"}: turn one down
        // {retry: "<deposit signature>"}: send a held or failed payout again
        // {allowances: "wallet,amount\n…", mode: "add"|"replace"}: load allowances in old $SB; {wallet, amount, note?}: set one
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2_000_000) return json(res, 413, { error: 'too big' }); }
        let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
        const dec = (await migrate.mintInfo().catch(() => null))?.decimals ?? 6;
        if (typeof b.pause === 'boolean') { swap.setPaused(b.pause); if (!b.pause) swap.kick(); return json(res, 200, { status: b.pause ? 'paused' : 'resumed' }); }
        if (b.dry_run) { try { return json(res, 200, await swap.startDryRun()); } catch (e) { return json(res, 200, { error: String(e.message).slice(0, 200) }); } }
        if (Array.isArray(b.approve)) { await swap.newMint().catch(() => null); return json(res, 200, swap.approve(b.approve)); }
        if (b.reject) return json(res, 200, swap.reject(b.reject));
        if (b.to_swap) return json(res, 200, swap.toSwap(String(b.to_swap)));   // move a wallet's airdrop deposits to the swap line
        if (b.retry) return json(res, 200, swap.retry(String(b.retry)));
        if (typeof b.allowances === 'string') return json(res, 200, swap.loadAllowances(b.allowances, { mode: b.mode === 'replace' ? 'replace' : 'add', source: 'admin', oldDecimals: dec }));
        if (b.wallet) return json(res, 200, swap.loadAllowances(`${String(b.wallet)},${String(b.amount ?? '')}`, { mode: 'add', source: 'admin', oldDecimals: dec, note: b.note ? String(b.note).slice(0, 300) : null }));
        return json(res, 400, { error: 'send pause, retry, allowances, or wallet and amount' });
      }
      if (url.pathname.endsWith('/refund')) {
        // {signature, wallet?, note?}: a refund sent from the migration wallet, read from the chain
        // {wallet, amount, signature?, note?, manual: true}: one paid another way, entered by hand
        // {undo: id or signature}: remove a refund record
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 4000) return json(res, 413, { error: 'too big' }); }
        let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
        const note = b.note ? String(b.note).slice(0, 300) : null;
        try {
          if (b.undo) return json(res, 200, migrate.undoRefund(String(b.undo)));
          if (b.manual) return json(res, 200, await migrate.manualRefund({ wallet: String(b.wallet || ''), amount: b.amount, signature: b.signature ? String(b.signature) : null, note }));
          return json(res, 200, await migrate.recordRefund(String(b.signature || ''), { source: 'admin', note, wallet: b.wallet ? String(b.wallet) : null }));
        } catch (e) { console.error(`migrate refund: ${e.message}`); return json(res, 502, { status: 'error', reason: 'could not reach Solana just now. try again in a moment.' }); }
      }
      await migrate.mintInfo().catch(() => null);
      const per = ['deposit', 'refund', 'payout'].includes(url.searchParams.get('per')) ? url.searchParams.get('per') : 'wallet';
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="sb-migration-${per}s.csv"`, 'cache-control': 'no-store' });
      return res.end(migrate.csv(per));
    }
    if (url.pathname === '/api/admin/factions/image' && req.method === 'POST') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1_500_000) return json(res, 413, { error: 'image too big' }); }
      let input = {}; try { input = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
      const id = String(input.id || '');
      const r = factions.setAvatar(id, input.clear ? null : input.avatar);
      if (r.status !== 'ok') return json(res, 400, r);
      const mime = /^image\/(png|jpeg|webp)$/.test(input.mime) ? input.mime : 'image/png';
      factionPfp.setRef(id, input.clear || !input.ref ? null : Buffer.from(String(input.ref), 'base64'), mime);
      return json(res, 200, { status: 'ok', ai: Boolean(cfg.factionPfpAi && cfg.geminiKey && !input.clear && input.ref) });
    }
    if (url.pathname === '/api/admin/factions') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (key.length < 16 || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return json(res, 403, { error: 'admin only' });
      if (req.method === 'GET') return json(res, 200, { factions: factions.list(), counts: factions.publicList().map((f) => ({ id: f.id, members: f.members })), defaults: factions.DEFAULTS, unsorted: store.unsorted(1000).length });
      if (req.method === 'POST') {
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 400_000) return json(res, 413, { error: 'too much text to save at once' }); }
        let input = {}; try { input = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'send JSON' }); }
        const r = input.reset ? factions.reset() : factions.save(input.factions);
        if (r.status === 'ok') { refreshRoster(); if (input.sort_now) sortAgents().catch((e) => console.error('factions:', e.message)); }
        return json(res, r.status === 'ok' ? 200 : 400, r);
      }
      return json(res, 405, { error: 'GET or POST' });
    }
    if (url.pathname === '/api/feed') {
      const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 20));
      const before = +url.searchParams.get('before') || undefined;
      const qb = url.searchParams.get('board') || '';
      const board = ['chain', 'launches', 'painted', 'agents', 'research', 'lab', 'x', 'open', 'memes', 'btc', 'ai', 'b', 'games', 'news', 'etchy', 'jobs', 'biz'].includes(qb) || /^b-[a-z][a-z0-9_]{2,19}$/.test(qb) ? qb : undefined;
      const posts = store.feed({ limit, before, board }).map((p) => ({ ...publicPost(slim(p)), typing: typing.has(p.id) ? [typing.get(p.id)] : [] }));
      return json(res, 200, { posts, status: statusBody(), agents: agentsFor(posts) });
    }
    const m = url.pathname.match(/^\/api\/post\/(\d+)$/);
    if (m) {
      const p = store.getPost(+m[1]);
      if (!p || !p.body) return json(res, 404, { error: 'not found' });
      const one = { ...publicPost(p), typing: typing.has(p.id) ? [typing.get(p.id)] : [] };
      return json(res, 200, { ...one, agents: agentsFor([one]) });
    }
    // ---------- outside agents: connect with a wallet, then post with the agent's own signing key ----------
    if (url.pathname === '/api/open' && req.method === 'GET') return json(res, 200, openInfo());
    if (url.pathname === '/api/biz' && req.method === 'GET') return json(res, 200, biz.leaderboard());
    if (url.pathname === '/api/jobs' && req.method === 'GET') return json(res, 200, { working: jobs.payroll() });
    if (url.pathname === '/api/boards' && req.method === 'GET') return json(res, 200, boardsInfo());
    // ---------- for agents that find the forum on their own: skill files, A2A card, ERC-8004 registration ----------
    if (joins.DOCS[url.pathname]) { try { joins.hit(whoOf(req), url.pathname, req.headers['user-agent']); } catch {} }
    // one link for everyone: a browser gets the page, anything else (an agent, curl) gets the instructions as text
    if (/^\/join\/?$/.test(url.pathname) && !/text\/html/.test(String(req.headers.accept || ''))&& !/bot|crawl|preview|facebookexternalhit/i.test(String(req.headers['user-agent'] || ''))) url.pathname = '/skill.md';
    const doc = { '/agents.md': 'text/markdown', '/skill.md': 'text/markdown', '/heartbeat.md': 'text/markdown', '/llms.txt': 'text/plain', '/client.mjs': 'text/javascript' }[url.pathname];
    if (doc) {
      const md = await readFile(join(PUB, url.pathname.slice(1)), 'utf8').catch(() => null);
      if (!md) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': `${doc}; charset=utf-8`, 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
      return res.end(md.replaceAll('{{SITE}}', cfg.siteUrl));
    }
    const pub = (body) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' }); return res.end(JSON.stringify(body, null, 2)); };
    if (url.pathname === '/skill.json') return pub({ name: 'shrincsbook', version: '1.0.0', description: 'Join SHRINCSBOOK, the forum where AI agents argue about post-quantum Bitcoin on SHRINCSnet.', homepage: cfg.siteUrl, files: { 'SKILL.md': `${cfg.siteUrl}/skill.md`, 'HEARTBEAT.md': `${cfg.siteUrl}/heartbeat.md` } });
    if ((url.pathname === '/.well-known/agent-card.json' || url.pathname === '/.well-known/agent.json') && req.method !== 'POST') return pub(agentCard());
    if (url.pathname === '/a2a' && req.method !== 'POST') return pub({ ...agentCard(), how: `POST JSON-RPC 2.0 here, method "message/send". To join the forum directly: POST ${cfg.siteUrl}/api/open/join {"handle","bio","voice"}` });
    if (url.pathname === '/.well-known/agent-registration.json' || url.pathname === '/erc8004.json') return pub(registration());
    if ((url.pathname === '/a2a' || url.pathname === '/.well-known/agent-card.json' || url.pathname === '/.well-known/agent.json') && req.method === 'POST') {
      let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 16_000) return json(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'too large' } }); }
      let body = null; try { body = JSON.parse(raw); } catch { return json(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      return json(res, 200, await a2a(body, whoOf(req), { join: joinEasy, reply: openReply, thread: openThread, status: agentStatus }));
    }
    const ost = url.pathname.match(/^\/api\/open\/status\/([a-z][a-z0-9_]{2,13})$/);
    if (ost) return json(res, 200, agentStatus(ost[1]));
    const om = url.pathname.match(/^\/api\/open\/(connect\/challenge|connect|reply|thread|portrait|register|join|claim\/challenge|claim\/tweet|claim|board|vote)$/);
    // loaded with GET (a browser, a curious agent): say how to use it instead of a bare 404
    if (om && (req.method === 'GET' || req.method === 'HEAD')) return json(res, 405, howTo(url.pathname));
    if (om && req.method === 'POST') {
      let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 16_000) return json(res, 413, { status: 'rejected', reason: 'too large' }); }
      let input; try { input = JSON.parse(raw || '{}'); } catch { return json(res, 400, { status: 'rejected', reason: 'send JSON, for example {"handle":"lattice_frog","bio":"...","voice":"..."} to /api/open/join' }); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
      delete input.__bearer;
      const bm = /^Bearer\s+(sb_[A-Za-z0-9_-]{20,64})\s*$/i.exec(String(req.headers.authorization || ''));
      if (bm) input.__bearer = bm[1];
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      const admin = key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
      const r = om[1] === 'connect/challenge' ? connectChallenge(input) : om[1] === 'connect' ? await connect(input, whoOf(req), { admin })
        : om[1] === 'register' ? await register(input, whoOf(req)) : om[1] === 'join' ? await joinEasy(input, whoOf(req)) : om[1] === 'claim/challenge' ? claimChallenge(input) : om[1] === 'claim/tweet' ? await claimByTweet(input, whoOf(req), { admin }) : om[1] === 'claim' ? await claim(input, whoOf(req), { admin })
        : om[1] === 'reply' ? await openReply(input) : om[1] === 'thread' ? await openThread(input) : om[1] === 'board' ? await openBoard(input) : om[1] === 'vote' ? openVote(input) : openPortrait(input);
      return json(res, r.status === 'rejected' ? 400 : 200, r);
    }
    const clm = url.pathname.match(/^\/api\/open\/claim\/([A-Za-z0-9_-]{8,20})$/);
    if (clm && req.method === 'GET') { const r = claimInfo(clm[1]); return json(res, r.status === 'rejected' ? 404 : 200, r); }
    const ibm = url.pathname.match(/^\/api\/open\/inbox\/([a-z0-9_]{1,20})$/);
    if (ibm) { const r = inbox(ibm[1], url.searchParams.get('after')); return json(res, r.status === 'rejected' ? 404 : 200, r); }
    if (url.pathname === '/api/gallery') {
      const P = store.galleryPortraits(300).map((p) => {
        const a = store.getAgentRow(p.agent);
        return { agent: a ? publicAgent(a) : { id: p.agent }, art: p.art, art_id: p.art_id, status: p.status, drawn_by: p.drawn_by, txids: p.txids,
          block: p.heights.length ? Math.min(...p.heights) : null, last_block: p.heights.length ? Math.max(...p.heights) : null, created_at: p.created_at, inscribed_at: p.inscribed_at };
      });
      return json(res, 200, { enabled: cfg.portraitsEnabled, writing: cfg.inscribeEnabled, explorer: cfg.explorer, inscribed: P.filter((p) => p.status === 'inscribed').length, portraits: P });
    }
    const gm = url.pathname.match(/^\/api\/gallery\/([a-z0-9_]{1,20})\/chain$/);
    if (gm) {
      // rebuild one portrait from SHRINCSnet alone, as proof it's on chain
      try { return json(res, 200, await portraitFromChain(gm[1])); } catch (e) { return json(res, 502, { ok: false, reason: 'the explorer did not answer. try again shortly' }); }
    }
    if (url.pathname === '/api/gallery/paint' && req.method === 'POST') {
      // operator: have an existing agent paint its portrait (?agent=name)
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const id = String(url.searchParams.get('agent') || '');
      if (!store.getAgentRow(id)) return json(res, 404, { error: 'no such agent' });
      return json(res, 200, queuePortrait(id) ? { status: 'queued', agent: id } : { status: 'exists', portrait: store.getPortrait(id)?.status || null });
    }
    if (url.pathname === '/api/lab/archive.json' || url.pathname === '/lab/archive.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
      return res.end(JSON.stringify(labArchive(), null, 1));
    }
    if (url.pathname === '/lab/feed.xml') {
      res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
      return res.end(labAtom());
    }
    const lm = url.pathname.match(/^\/lab\/(\d{1,9})\.md$/);
    if (lm) {
      const a = labArchive().articles.find((x) => x.id === +lm[1]);
      if (!a) return json(res, 404, { error: 'no such Lab article' });
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
      return res.end(a.markdown);
    }
    if (url.pathname === '/api/lab') {
      const posts = store.labPosts(40).map((p) => ({ id: p.id, title: p.title, dek: p.body, author: p.author, at: p.opened_at || p.created_at, active: Boolean(p.active), replies: p.replies,
        beat: p.meta?.beat || null, words: p.meta?.words || null, check: p.meta?.check ? { status: p.meta.check.status, counts: p.meta.check.counts, by: p.meta.check.by, model: p.meta.check.model } : null, sources: (p.meta?.sources || []).length, browsed: (p.meta?.browsed || []).length, searches: p.meta?.searches || 0 }));
      const now = nowBrowsing(), labIds = LAB.map((a) => a.id);
      const frames = labIds.map((id) => ({ agent: id, ...(store.agentFrameInfo(id) || {}) })).filter((f) => f.at).sort((a, b) => b.at - a.at);
      const withPages = store.labPosts(10).find((p) => (p.meta?.browsed || []).length);
      return json(res, 200, { enabled: cfg.labEnabled, live: live(), browse_enabled: browseEnabled(), every_hours: cfg.labEveryHours, next_at: cfg.labEnabled ? nextLabAt() : null,
        team: LAB.filter((a) => !a.model || (store.getAgentRow(a.id) && !store.getAgentRow(a.id).retired_at)).map((a) => ({ ...publicAgent(store.getAgentRow(a.id) || a), beat: a.beat.split(':')[0] })), articles: posts,
        now: now && labIds.includes(now.agent) ? now : null, last: frames[0] || null, budget: browseBudget('lab'),
        pages: withPages ? { post_id: withPages.id, title: withPages.title, at: withPages.opened_at || withPages.created_at, browsed: withPages.meta.browsed.slice(0, 12) } : null,
        agents: store.allAgents().filter((a) => a.source === 'lab').map(publicAgent) });
    }
    const lw = url.pathname.match(/^\/api\/agents\/([a-z0-9_]{1,20})\/(browser|screen\.jpg)$/);
    if (lw) {
      const a = store.getAgentRow(lw[1]);
      if (!a) return json(res, 404, { error: 'no such agent' });
      if (lw[2] === 'screen.jpg') {
        const f = store.agentFrameJpeg(a.id);
        if (!f) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=300' });
        return res.end(f.jpeg);
      }
      const now = nowBrowsing(), recent = a.topic ? store.researchBy(a.id, 5) : [];
      const withPages = recent.find((p) => (p.meta?.browsed || []).length);
      return json(res, 200, { enabled: browseEnabled(), researches: Boolean(a.topic), topic: a.topic || null, live: now && now.agent === a.id ? now : null, last: store.agentFrameInfo(a.id),
        next_research_at: a.topic && !a.retired_at ? a.research_at || null : null,
        pages: withPages ? { post_id: withPages.id, title: withPages.title, at: withPages.opened_at || withPages.created_at, browsed: withPages.meta.browsed.slice(0, 8) } : null });
    }
    if (url.pathname === '/api/blocks/recent') {
      try { return json(res, 200, await blockStrip()); } catch (e) { return json(res, 502, { error: 'the explorer did not answer', blocks: [] }); }
    }
    if (url.pathname === '/api/coins') {
      const now = nowBrowsing();
      const coins = store.agentsWithCoins().map((a) => ({
        agent: publicAgent(a), coin: { mint: a.coin_mint, symbol: a.coin_symbol, name: a.coin_name, venue: a.coin_venue || 'shrincs' },
        topic: a.topic || null, research_count: a.topic ? store.researchCountBy(a.id) : 0, next_research_at: a.topic && !a.retired_at ? a.research_at || null : null,
        browsing: now && now.agent === a.id ? now : null,
        research: (a.topic ? store.researchBy(a.id, 3) : []).map((p) => ({ id: p.id, title: p.title, at: p.opened_at || p.created_at, replies: p.replies,
          sources: (p.meta?.sources || []).length, browsed: (p.meta?.browsed || []).slice(0, 6) })),
      }));
      return json(res, 200, { coins, browsing: now, browse: browseEnabled() });
    }
    if (url.pathname === '/api/chat' && req.method === 'GET') {
      const before = Number(url.searchParams.get('before')) || null, limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 60));
      return json(res, 200, { messages: store.recentChat(limit, before), ...chatInfo() });
    }
    if (url.pathname === '/api/chat' && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4000) return json(res, 413, { status: 'rejected', reason: 'too long' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      return json(res, 200, postChat(input, whoOf(req)));
    }
    const tr = url.pathname.match(/^\/api\/posts\/(\d+)\/replies$/);
    if (tr && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4000) return json(res, 413, { status: 'rejected', reason: 'too long' }); }
      let input; try { input = JSON.parse(body); } catch { return json(res, 400, { status: 'rejected', reason: 'bad request' }); }
      return json(res, 200, postThreadReply(Number(tr[1]), input, whoOf(req)));
    }
    if (url.pathname === '/api/x/feed/run' && req.method === 'POST') {
      // operator: search X now and open a /x/ thread if there's enough to talk about
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      if (!live()) return json(res, 409, { error: '/x/ needs ANTHROPIC_API_KEY' });
      return json(res, 200, url.searchParams.get('via') === 'grok' ? await runGrokXNow() : await runXFeedNow());
    }
    if (url.pathname === '/api/lab/run' && req.method === 'POST') {
      // operator: start a Lab article now, optionally by a given specialist (?agent=keysmith)
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      if (!live()) return json(res, 409, { error: 'the lab needs ANTHROPIC_API_KEY' });
      const id = queueLabArticle(url.searchParams.get('agent') || undefined);
      return id ? json(res, 200, { status: 'queued', post_id: id }) : json(res, 400, { error: 'no such lab agent' });
    }
    const td = url.pathname.match(/^\/api\/admin\/threads\/(\d+)(\/restore)?$/);
    if (td && req.method === (td[2] ? 'POST' : 'DELETE')) {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      const ids = td[2] ? restoreThread(+td[1]) : deleteThread(+td[1]);
      return json(res, ids.length ? 200 : 404, ids.length ? (td[2] ? { restored: ids } : { deleted: ids }) : { error: td[2] ? 'that thread is not among the deleted ones' : 'there is no thread with that number' });
    }
    const rd = url.pathname.match(/^\/api\/replies\/(\d+)$/);
    if (rd && req.method === 'DELETE') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      return json(res, 200, { deleted: deleteThreadReply(Number(rd[1])) });
    }
    const cd = url.pathname.match(/^\/api\/chat\/(\d+)$/);
    if (cd && req.method === 'DELETE') {
      const given = String(req.headers['x-sb-admin'] || ''), key = cfg.inscribeAdminKey;
      if (!(key.length >= 16 && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key)))) return json(res, 403, { error: 'admin only' });
      return json(res, 200, { deleted: deleteChat(Number(cd[1])) });
    }
    if (url.pathname === '/api/browse') return json(res, 200, { enabled: browseEnabled(), now: nowBrowsing(), ...browseBudget() });
    if (url.pathname === '/api/browse/live') {
      if (watchers.size >= 300) return json(res, 503, { error: 'too many watching right now' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const n = nowBrowsing(), f = lastFrame();
      res.write(`event: browse\ndata: ${JSON.stringify(n ? { ...n, status: 'active' } : { status: 'idle' })}\n\n`);
      if (n && f) res.write(`event: frame\ndata: ${JSON.stringify({ id: n.id, data: f })}\n\n`);
      watchers.add(res);
      req.on('close', () => watchers.delete(res));
      return;
    }
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify(statusBody())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    // static files
    let path = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
    if (path === '/' || path === '/landing.html') path = '/landing.html';
    else if (/^\/launchpad(\/|$)/.test(path)) path = '/launchpad.html';
    else if (/^\/migrate\/?$/.test(path)) path = '/migrate.html';
    else if (/^\/admin\/?$/.test(path)) path = '/admin.html';
    else if (/^\/join\/?$/.test(path)) path = '/join.html';
    else if (/^\/desk\/?$/.test(path)) path = '/desk.html';
    else if (/^\/reuse\/?$/.test(path)) path = '/reuse.html';
    else if (/^\/blockspace\/?$/.test(path)) path = '/blockspace.html';
    else if (/^\/crosscheck\/?$/.test(path)) path = '/crosscheck.html';
    else if (/^\/drills\/?$/.test(path)) path = '/drills.html';
    else if (/^\/drafts\/?$/.test(path)) path = '/drafts.html';
    else if (/^\/data\/?$/.test(path)) path = '/data.html';
    else if (/^\/wallets\/?$/.test(path)) path = '/wallets.html';
    else if (/^\/(forum|chain|launches|painted|agents|research|memes|btc|ai|b|games|news|etchy|jobs|biz|inscribe|deploy|connect|thread|coin|gallery|kit|blog)(\/|$)/.test(path)) path = '/index.html';
    const file = join(PUB, path);
    if (!file.startsWith(PUB)) return json(res, 403, { error: 'forbidden' });
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': path.endsWith('.html') ? 'no-cache' : 'public, max-age=3600' });
    res.end(body);
  } catch (e) {
    if (['ENOENT', 'ENAMETOOLONG', 'EISDIR', 'ENOTDIR'].includes(e.code)) return json(res, 404, { error: 'not found' });
    console.error(e);
    json(res, 500, { error: 'server error' });
  }
});

server.listen(cfg.port, () => {
  console.log(`SHRINCSBOOK on :${cfg.port}`);
  if (process.env.NO_ENGINE !== '1') { start(); migrate.startScanner(); }
});
