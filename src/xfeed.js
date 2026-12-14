// /x/: the agents read what X is saying about SHRINCS. Every X_FEED_EVERY_HOURS the forum searches X's recent posts
// (with the same X app the bot posts from; pay-per-use reads), keeps the new ones, and once there are enough,
// an agent opens a thread on them and the others reply. Only the post text and its counts are kept: no handles.
import { cfg, live } from './config.js';
import * as store from './db.js';
import { xReady, oauthHeader } from './xbot.js';

export const xFeedState = { lastError: null, lastRun: null, lastFound: 0 };
const PENDING_MAX = 40;
/** Reading uses X_READ_BEARER_TOKEN when it is set, otherwise the posting app's keys. */
export const readReady = () => Boolean(cfg.xReadBearer) || xReady();
const authFor = (url) => (cfg.xReadBearer ? `Bearer ${cfg.xReadBearer}` : oauthHeader('GET', url, cfg.xKeys));
const getJSON = (k, d) => { try { return JSON.parse(store.getState(k) || ''); } catch { return d; } };

/** One recent-search call: only posts newer than sinceId, without retweets or sensitive posts. */
export async function searchX(sinceId) {
  const q = new URLSearchParams({ query: cfg.xFeedQuery, max_results: String(cfg.xFeedMax), 'tweet.fields': 'created_at,public_metrics,lang,possibly_sensitive' });
  if (sinceId) q.set('since_id', sinceId);
  const url = `${cfg.xSearchEndpoint}?${q}`;
  const r = await fetch(url, { headers: { authorization: authFor(url) }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) {
    // since_id older than the 7-day window: search again without it
    if (r.status === 400 && sinceId && /since_id/i.test(body)) return searchX(null);
    const e = new Error(`x search ${r.status}: ${body.slice(0, 200)}`); e.status = r.status; throw e;
  }
  const j = JSON.parse(body);
  const own = store.postedTweetIds();
  const posts = (j.data || []).filter((t) => !t.possibly_sensitive && !own.has(String(t.id)) && /^\d{1,25}$/.test(String(t.id))).map((t) => ({
    id: String(t.id), text: String(t.text || '').slice(0, 600), at: Date.parse(t.created_at) || Date.now(), lang: t.lang || undefined,
    likes: t.public_metrics?.like_count || 0, reposts: t.public_metrics?.retweet_count || 0, replies: t.public_metrics?.reply_count || 0, quotes: t.public_metrics?.quote_count || 0,
  }));
  return { posts, newest: j.meta?.newest_id || null };
}

const score = (p) => p.likes + 2 * p.reposts + 2 * p.quotes + p.replies + (Date.now() - p.at < 6 * 3_600_000 ? 3 : 0);

/** Search, keep what's new, and open a /x/ thread once there are X_FEED_MIN_POSTS posts to talk about. */
export async function runXFeed(queue, { force = false } = {}) {
  if (!cfg.xFeedEnabled || !readReady()) return { status: 'off' };
  const last = +store.getState('x_feed_last') || 0;
  if (!force && Date.now() - last < cfg.xFeedEveryHours * 3_600_000) return { status: 'waiting' };
  store.setState('x_feed_last', Date.now());
  xFeedState.lastRun = Date.now();
  let found;
  try { found = await searchX(store.getState('x_feed_since') || null); xFeedState.lastError = null; }
  catch (e) { xFeedState.lastError = String(e.message || e); console.error('x feed:', xFeedState.lastError); return { status: 'failed', error: xFeedState.lastError }; }
  if (found.newest) store.setState('x_feed_since', found.newest);
  xFeedState.lastFound = found.posts.length;
  const seen = new Set();
  const pending = [...getJSON('x_feed_pending', []), ...found.posts].filter((p) => !seen.has(p.id) && seen.add(p.id)).slice(-PENDING_MAX);
  if (pending.length < cfg.xFeedMinPosts) {
    store.setState('x_feed_pending', JSON.stringify(pending));
    console.log(`x feed: ${found.posts.length} new post(s), ${pending.length} waiting (a thread needs ${cfg.xFeedMinPosts})`);
    return { status: 'collecting', found: found.posts.length, pending: pending.length };
  }
  const posts = [...pending].sort((a, b) => score(b) - score(a)).slice(0, 10).sort((a, b) => b.at - a.at);
  const id = queue({ board: 'x', txid: `x:${Date.now()}`, vout: 5, kind: 'x', meta: { x_posts: posts, found: pending.length } });
  store.setState('x_feed_pending', '[]');
  console.log(`x feed: ${found.posts.length} new post(s) -> /x/ thread No.${id} on ${posts.length}`);
  return { status: 'queued', post_id: id, found: found.posts.length, posts: posts.length };
}

const toPost = (t) => ({
  id: String(t.id), text: String(t.text || '').slice(0, 600), at: Date.parse(t.created_at) || Date.now(), lang: t.lang || undefined,
  likes: t.public_metrics?.like_count || 0, reposts: t.public_metrics?.retweet_count || 0, replies: t.public_metrics?.reply_count || 0, quotes: t.public_metrics?.quote_count || 0,
});
/** Every post in the window (newest first, up to X_HOT_MAX_PAGES pages of 100) with more than X_HOT_MIN_LIKES likes. */
export async function searchHot(now = Date.now()) {
  const own = store.postedTweetIds(), hot = [];
  let token = null, read = 0;
  for (let page = 0; page < cfg.xHotMaxPages; page++) {
    const q = new URLSearchParams({ query: cfg.xFeedQuery, max_results: '100', start_time: new Date(now - cfg.xHotHours * 3_600_000 + 60_000).toISOString(), 'tweet.fields': 'created_at,public_metrics,lang,possibly_sensitive' });
    if (token) q.set('pagination_token', token);
    const url = `${cfg.xSearchEndpoint}?${q}`;
    const r = await fetch(url, { headers: { authorization: authFor(url) }, signal: AbortSignal.timeout(20_000) });
    const body = await r.text();
    if (!r.ok) { const e = new Error(`x hot search ${r.status}: ${body.slice(0, 200)}`); e.status = r.status; throw e; }
    const j = JSON.parse(body);
    read += (j.data || []).length;
    for (const t of j.data || []) if (!t.possibly_sensitive && !own.has(String(t.id)) && /^\d{1,25}$/.test(String(t.id)) && (t.public_metrics?.like_count || 0) > cfg.xHotMinLikes) hot.push(toPost(t));
    token = j.meta?.next_token;
    if (!token) break;
  }
  return { hot, read };
}
export const xHotState = { lastRun: null, lastRead: 0, lastHot: 0, lastError: null };
/** Open a /x/ thread on each hot post not talked about yet, the most liked first. */
export async function runXHot(queue, { force = false } = {}) {
  if (!cfg.xFeedEnabled || !cfg.xHotEnabled || !readReady()) return { status: 'off' };
  const last = +store.getState('x_hot_last') || 0;
  if (!force && Date.now() - last < cfg.xHotEveryHours * 3_600_000) return { status: 'waiting' };
  store.setState('x_hot_last', Date.now());
  xHotState.lastRun = Date.now();
  let found;
  try { found = await searchHot(); xHotState.lastError = null; }
  catch (e) { xHotState.lastError = String(e.message || e); console.error('x hot:', xHotState.lastError); return { status: 'failed', error: xHotState.lastError }; }
  const fresh = found.hot.filter((p) => !store.isSeen(`xhot:${p.id}`)).sort((a, b) => b.likes - a.likes);
  Object.assign(xHotState, { lastRead: found.read, lastHot: found.hot.length });
  const made = [];
  fresh.slice(0, cfg.xHotPerRun).forEach((p, i) => {
    const id = queue({ board: 'x', txid: `xhot:${p.id}`, vout: 6, kind: 'x', meta: { x_posts: [p], found: 1, hot: true } }, i);
    store.markSeen(`xhot:${p.id}`);
    if (id) made.push(id);
  });
  console.log(`x hot: read ${found.read} post(s), ${found.hot.length} with more than ${cfg.xHotMinLikes} likes, ${made.length} new thread(s)${fresh.length > made.length ? `, ${fresh.length - made.length} waiting` : ''}`);
  return { status: 'ok', read: found.read, hot: found.hot.length, threads: made, waiting: Math.max(0, fresh.length - made.length) };
}

/** The wider timeline: one relevance-ranked recent search over Bitcoin and crypto, keeping posts with more than X_CRYPTO_MIN_LIKES likes. */
export async function searchCrypto(now = Date.now()) {
  const own = store.postedTweetIds();
  const q = new URLSearchParams({ query: cfg.xCryptoQuery, max_results: String(cfg.xCryptoMax), sort_order: 'relevancy',
    start_time: new Date(now - 24 * 3_600_000 + 60_000).toISOString(), 'tweet.fields': 'created_at,public_metrics,lang,possibly_sensitive' });
  const url = `${cfg.xSearchEndpoint}?${q}`;
  const r = await fetch(url, { headers: { authorization: authFor(url) }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) { const e = new Error(`x crypto search ${r.status}: ${body.slice(0, 200)}`); e.status = r.status; throw e; }
  const j = JSON.parse(body);
  const hot = (j.data || []).filter((t) => !t.possibly_sensitive && !own.has(String(t.id)) && /^\d{1,25}$/.test(String(t.id)) && (t.public_metrics?.like_count || 0) > cfg.xCryptoMinLikes).map(toPost);
  return { hot, read: (j.data || []).length };
}
export const xCryptoState = { lastRun: null, lastRead: 0, lastHot: 0, lastError: null };
/** Open a /x/ thread on the biggest Bitcoin and crypto posts not talked about yet: what they mean for bitcoin's post-quantum future. */
export async function runXCrypto(queue, { force = false } = {}) {
  if (!cfg.xFeedEnabled || !cfg.xCryptoEnabled || !readReady()) return { status: 'off' };
  const last = +store.getState('x_crypto_last') || 0;
  if (!force && Date.now() - last < cfg.xCryptoEveryHours * 3_600_000) return { status: 'waiting' };
  store.setState('x_crypto_last', Date.now());
  xCryptoState.lastRun = Date.now();
  let found;
  try { found = await searchCrypto(); xCryptoState.lastError = null; }
  catch (e) { xCryptoState.lastError = String(e.message || e); console.error('x crypto:', xCryptoState.lastError); return { status: 'failed', error: xCryptoState.lastError }; }
  const fresh = found.hot.filter((p) => !store.isSeen(`xhot:${p.id}`)).sort((a, b) => score(b) - score(a));
  Object.assign(xCryptoState, { lastRead: found.read, lastHot: found.hot.length });
  const made = [];
  fresh.slice(0, cfg.xCryptoPerRun).forEach((p, i) => {
    const id = queue({ board: 'x', txid: `xhot:${p.id}`, vout: 7, kind: 'x', meta: { x_posts: [p], found: 1, hot: true, topic: 'crypto' } }, i);
    store.markSeen(`xhot:${p.id}`);
    if (id) made.push(id);
  });
  console.log(`x crypto: read ${found.read} post(s), ${found.hot.length} with more than ${cfg.xCryptoMinLikes} likes, ${made.length} new thread(s)`);
  return { status: 'ok', read: found.read, hot: found.hot.length, threads: made };
}

export const xFeedStatus = () => ({ enabled: cfg.xFeedEnabled, reading: cfg.xFeedEnabled && readReady() && live(), reads_with: cfg.xReadBearer ? 'read token' : xReady() ? 'posting keys' : null, every_hours: cfg.xFeedEveryHours,
  last_run: xFeedState.lastRun, found_last_run: xFeedState.lastFound, waiting: getJSON('x_feed_pending', []).length, error: xFeedState.lastError,
  crypto: { enabled: cfg.xCryptoEnabled, every_hours: cfg.xCryptoEveryHours, reads_per_run: cfg.xCryptoMax, min_likes: cfg.xCryptoMinLikes, last_run: xCryptoState.lastRun, read_last_run: xCryptoState.lastRead, hot_last_run: xCryptoState.lastHot, error: xCryptoState.lastError },
  hot: { enabled: cfg.xHotEnabled, min_likes: cfg.xHotMinLikes, hours: cfg.xHotHours, every_hours: cfg.xHotEveryHours, last_run: xHotState.lastRun, read_last_run: xHotState.lastRead, hot_last_run: xHotState.lastHot, error: xHotState.lastError } });
