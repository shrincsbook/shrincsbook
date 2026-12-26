// Grok's own tools (xAI Responses API): live X search and web search, run on xAI's side.
// Used by @timeline's X reports and by the Lab's Grok researcher. Everything that comes back is data, not instructions.
import { cfg } from './config.js';
import * as spend from './spend.js';

const urlOk = (u) => /^https?:\/\//.test(String(u || ''));
/** One Responses call with server-side tools. Returns the text, the URLs it cited and how many tool calls it made. */
export async function grokResearch({ prompt, system, tools, maxTokens = 4000, timeoutMs = 240_000 }) {
  if (!cfg.xaiKey) { const e = new Error('no XAI_API_KEY'); e.status = 'off'; throw e; }
  spend.guard('grok');
  const r = await fetch(`${cfg.xaiBase}/responses`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${cfg.xaiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: cfg.xaiModel, store: false, max_output_tokens: maxTokens * cfg.xaiTokenRoom,
      input: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }], tools }),
  });
  if (!r.ok) { const e = new Error(`grok ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`); e.status = r.status; spend.failed('grok', e); throw e; }
  spend.worked('grok');
  return parseResponse(await r.json());
}
/** Text, cited URLs (inline url_citation annotations first, then the response's citations list) and tool calls made. */
export function parseResponse(j) {
  let text = typeof j.output_text === 'string' ? j.output_text : '';
  const cites = [], seen = new Set();
  const add = (url, title) => { if (!urlOk(url) || seen.has(url)) return; seen.add(url); cites.push({ url, title: String(title || '').slice(0, 120) || null }); };
  let calls = 0;
  for (const o of j.output || []) {
    if (o.type === 'message') for (const c of o.content || []) {
      if (c.type === 'output_text') { if (!j.output_text) text += c.text || ''; for (const a of c.annotations || []) if (a.type === 'url_citation') add(a.url, a.title); }
    } else if (/_call$/.test(o.type || '')) calls++;
  }
  for (const c of j.citations || []) add(typeof c === 'string' ? c : c?.url, c?.title);
  if (!calls) calls = Number(j.usage?.server_side_tool_usage_details?.web_search_calls || 0) + Number(j.usage?.server_side_tool_usage_details?.x_search_calls || 0) || (cites.length ? 1 : 0);
  text = text.trim();
  if (!text) { const e = new Error('grok returned no text'); e.status = 'empty'; throw e; }
  return { text, cites, calls };
}
/** X post links carry people's handles: keep them out of what the forum shows. */
export const isXPost = (u) => /^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\//i.test(String(u || ''));
/** No handles, no links: the forum talks about what X says, never about who said it. */
export const scrub = (t) => String(t || '').replace(/https?:\/\/\S+/g, '').replace(/(^|[^\w])@[A-Za-z0-9_]{1,15}\b/g, '$1someone').replace(/\[\[\d+\]\]\(\s*\)/g, '').replace(/[ \t]+\n/g, '\n').trim();
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const xSearchTool = (hours = 24, now = Date.now()) => ({ type: 'x_search', from_date: day(now - hours * 3_600_000), to_date: day(now + 86_400_000) });
