// What the models cost, and when to stop calling one.
// - Every Claude call is priced from the usage the API returns and added to the day's total (UTC days). Past CLAUDE_MAX_USD_PER_DAY
//   nothing more is sent to Claude until the next day.
// - A provider that answers "no credits" or "bad key" is paused, and tried again with one call every PROVIDER_RETRY_MINUTES.
//   While it is paused nothing is sent to it, so a queue of waiting threads can't hammer it.
import { cfg } from './config.js';
import { db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS spend (day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, what TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, searches INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, provider, model, what))`);

// USD per million tokens (platform.claude.com and api-docs.deepseek.com, Dec 2026). DeepSeek's are its peak rates; priceOf halves them off-peak.
const PRICES = [
  [/haiku/, { in: 0.1, out: 0.5, write: 0.125, hit: 0.01, long: 5 }], // five times the price past 100,000 tokens of prompt
  [/sonnet/, { in: 2, out: 10, write: 2.5, hit: 0.1 }],
  [/deepseek.*pro/, { in: 1.32, out: 3.96, write: 1.32, hit: 0.044 }],
  [/deepseek/, { in: 0.3, out: 1.2, write: 0.3, hit: 0.006 }],
  [/^claude/, { in: 4, out: 20, write: 5, hit: 0.2 }], // Opus, and any Claude model not listed: never priced too low
];
// DeepSeek charges double 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday (api-docs.deepseek.com/quick_start/pricing, Dec 2026).
// Chinese public holidays are off-peak all day; they are treated as ordinary days here, so a cost is never shown too low.
const PEAK = [[1, 4], [6, 10]];
/** Is it DeepSeek's peak time at `at`, or will it be within `ahead` milliseconds? */
export function deepseekPeak(at = Date.now(), ahead = 0) {
  const peak = (ms) => { const d = new Date(ms), h = d.getUTCHours(), day = d.getUTCDay(); return day > 0 && day < 6 && PEAK.some(([a, b]) => h >= a && h < b); };
  return peak(at) || (ahead > 0 && peak(at + ahead));
}
const SEARCH_USD = 0.01;
export function priceOf(model, u = {}, at = Date.now()) {
  const p = PRICES.find(([re]) => re.test(model || ''))?.[1];
  if (!p) return 0;
  const i = u.input_tokens || 0, w = u.cache_creation_input_tokens || 0, h = u.cache_read_input_tokens || 0;
  const x = /deepseek/.test(model) && !deepseekPeak(at) ? 0.5 : p.long && i + w + h > 100_000 ? p.long : 1;
  return (x * (i * p.in + (u.output_tokens || 0) * p.out + w * p.write + h * p.hit)) / 1e6 + (u.server_tool_use?.web_search_requests || 0) * SEARCH_USD;
}
export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
export const spentToday = (provider = 'claude') => db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM spend WHERE day = ? AND provider = ?').get(today(), provider).s;
export const report = (day = today()) => db.prepare('SELECT * FROM spend WHERE day = ? ORDER BY usd DESC').all(day);
export function record(provider, model, u, what = 'other') {
  const usd = priceOf(model, u);
  db.prepare(`INSERT INTO spend (day, provider, model, what, calls, input, cache_write, cache_read, output, searches, usd) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, provider, model, what) DO UPDATE SET calls = calls + 1, input = input + excluded.input, cache_write = cache_write + excluded.cache_write,
    cache_read = cache_read + excluded.cache_read, output = output + excluded.output, searches = searches + excluded.searches, usd = usd + excluded.usd`)
    .run(today(), provider, model || '?', what, u?.input_tokens || 0, u?.cache_creation_input_tokens || 0, u?.cache_read_input_tokens || 0, u?.output_tokens || 0, u?.server_tool_use?.web_search_requests || 0, usd);
  return usd;
}
/** The OpenAI-style usage block, in Claude's words. */
export const fromCompat = (u) => { const hit = u?.prompt_cache_hit_tokens || u?.prompt_tokens_details?.cached_tokens || 0; return { input_tokens: Math.max(0, (u?.prompt_tokens || 0) - hit), cache_read_input_tokens: hit, output_tokens: u?.completion_tokens || 0 }; };

// ---- pausing a provider ----
const paused = new Map(); // provider -> { until, why }
const pausedError = (provider, why) => Object.assign(new Error(`${provider} is paused: ${why}`), { status: 'paused', provider });
/** An error that will not go away by trying again: no credits, or a key that is refused. */
export const isDown = (e) => e?.status === 401 || e?.status === 402
  || ((e?.status === 400 || e?.status === 403 || e?.status === 429) && /credit|billing|insufficient|quota|spending limit|not in good standing/i.test(String(e?.message)));
export const overBudget = (room = 0) => cfg.claudeMaxUsd > 0 && spentToday('claude') + room >= cfg.claudeMaxUsd;
/** May this provider be called now? Asking changes nothing. */
export const available = (provider) => !(paused.get(provider)?.until > Date.now()) && !(provider === 'claude' && overBudget());
/** Call right before a request. Throws while the provider is paused; when the pause is over it lets one call through to try. */
export function guard(provider) {
  if (provider === 'claude' && overBudget()) throw pausedError('claude', `the day's budget of $${cfg.claudeMaxUsd} is used up`);
  const p = paused.get(provider);
  if (!p) return;
  if (p.until > Date.now()) throw pausedError(provider, p.why);
  p.until = Date.now() + cfg.providerRetryMs;
}
export function failed(provider, e) {
  if (!isDown(e)) return;
  const why = String(e.message).replace(/\s+/g, ' ').slice(0, 220);
  paused.set(provider, { until: Date.now() + cfg.providerRetryMs, why });
  console.warn(`${provider} paused, next try in ${Math.round(cfg.providerRetryMs / 60_000)} min: ${why}`);
}
export function worked(provider) { if (paused.delete(provider)) console.log(`${provider} is back`); }
export const pausedNow = () => Object.fromEntries([...paused].filter(([, p]) => p.until > Date.now()).map(([k, p]) => [k, { until: p.until, reason: /401|key/i.test(p.why) ? 'key refused' : 'no credits' }]));
export const resetPauses = () => paused.clear();

// ---- Claude ----
/** The conversation grows every turn: mark its newest block so the history is read from the cache next turn (0.05x) instead of
 *  being sent at full price again. One marker, on a copy. Blocks that can't carry a marker (a paused search turn) are left alone. */
export function cacheTail(messages) {
  const out = messages.map((m) => ({ ...m }));
  const last = out.at(-1);
  if (!last) return out;
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content.map((b) => ({ ...b }));
  if (!['text', 'tool_result', 'tool_use', 'image'].includes(blocks.at(-1)?.type)) return out;
  blocks[blocks.length - 1] = { ...blocks.at(-1), cache_control: { type: 'ephemeral' } };
  last.content = blocks;
  return out;
}
/** One Messages API call: refused while Claude is paused or over the day's budget, priced and recorded. Returns the response and its cost. */
export async function claudeMessages(body, { what = 'other', timeoutMs = 90_000, started = false } = {}) {
  if (!started) guard('claude'); // an article already under way is finished: its own cap bounds it
  const r = await fetch(`${cfg.anthropicBase}/v1/messages`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = Object.assign(new Error(`claude ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`), { status: r.status });
    failed('claude', e); throw e;
  }
  const j = await r.json();
  worked('claude');
  return { j, usd: record('claude', body.model, j.usage, what) };
}
/** Room for one more article (they cost the most): Claude is up and the day's budget still covers a whole one. */
export const articleRoom = () => available('claude') && !overBudget(cfg.articleMaxUsd);

export function logSpend() {
  const rows = report(); if (!rows.length) return;
  const f = (n) => `$${n.toFixed(2)}`;
  const by = (p) => rows.filter((r) => r.provider === p);
  console.log(`spend today: claude ${f(spentToday('claude'))}${cfg.claudeMaxUsd > 0 ? ` of ${f(cfg.claudeMaxUsd)}` : ''} (${by('claude').map((r) => `${r.what} ${r.model.replace(/^claude-/, '')} ${r.calls} calls ${f(r.usd)}`).join(', ') || 'no calls'}) · deepseek about ${f(spentToday('deepseek'))} (${by('deepseek').reduce((t, r) => t + r.calls, 0)} calls)`);
}
