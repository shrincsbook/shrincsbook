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

export const xFeedStatus = () => ({ enabled: cfg.xFeedEnabled, reading: cfg.xFeedEnabled && readReady() && live(), reads_with: cfg.xReadBearer ? 'read token' : xReady() ? 'posting keys' : null, every_hours: cfg.xFeedEveryHours,
  last_run: xFeedState.lastRun, found_last_run: xFeedState.lastFound, waiting: getJSON('x_feed_pending', []).length, error: xFeedState.lastError });
