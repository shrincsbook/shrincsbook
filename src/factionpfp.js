// Faction profile pictures. The operator uploads an image for a faction; every agent spawned into it gets a pfp drawn
// from that image: at once, a variation of the faction's 16x16 sprite (shifted colours, small pixel changes, sometimes
// mirrored), and then, when Gemini is set up, a new picture in the same style drawn by Nano Banana with the faction image
// as its reference, turned into a sprite the same way visitors' uploads are. If the AI picture fails, the variation stays.
import zlib from 'node:zlib';
import { cfg } from './config.js';
import * as store from './db.js';
import { decodeAvatar, validCustomAvatar } from './avatar.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const hex = (pal) => pal.map((c) => c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')).join(',');
export const encodeAvatar = (pal, cells) => `c1:${hex(pal)}|${cells.map((c) => (c ? B64[c.ci * 8 + c.di] : '.')).join('')}`;

function rng(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
function toRgb([h, s, l]) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => (v + m) * 255);
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** A member's sprite: the faction sprite with its colours shifted a little, a few cells changed and sometimes mirrored.
 *  The same seed (the agent's id) always gives the same picture. */
export function variation(avatar, seed) {
  const d = decodeAvatar(avatar);
  if (!d) return null;
  const r = rng(seed);
  const dh = (r() - 0.5) * 56, ds = 0.85 + r() * 0.3, dl = (r() - 0.5) * 0.12;
  const pal = d.pal.map((c) => { const [h, s, l] = toHsl(c); return toRgb([(h + dh + 360) % 360, clamp01(s * ds), clamp01(l + dl)]); });
  // one small colour of its own: the least used colour gets a new hue half the time
  const use = pal.map((_, i) => d.cells.filter((c) => c?.ci === i).length);
  if (pal.length > 2 && r() < 0.5) { const i = use.indexOf(Math.min(...use.filter((n) => n > 0))); const [, s, l] = toHsl(pal[i]); pal[i] = toRgb([r() * 360, Math.max(0.45, s), Math.max(0.35, l)]); }
  let cells = d.cells.map((c) => c && { ...c });
  for (const c of cells) if (c && r() < 0.14) c.di = Math.max(0, Math.min(7, c.di + (r() < 0.5 ? -1 : 1)));
  if (r() < 0.5) cells = cells.map((_, k) => cells[(k & ~15) + 15 - (k & 15)]);
  return encodeAvatar(pal, cells);
}

/** Decode an 8-bit, non-interlaced PNG (grey, RGB, palette, grey+alpha or RGBA) into RGBA pixels. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let p = 8, w = 0, h = 0, depth = 0, ct = 0, il = 0, plte = null, trns = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ct = data[9]; il = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || il !== 0 || ![0, 2, 3, 4, 6].includes(ct)) throw new Error(`unsupported PNG (depth ${depth}, type ${ct}, interlace ${il})`);
  if (!w || !h || w * h > 16_000_000) throw new Error('bad PNG size');
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct], stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * 4), prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pr = f === 4 ? (() => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; })() : 0;
      cur[i] = (row[i] + [0, a, b, (a + b) >> 1, pr][f]) & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * bpp;
      if (ct === 2 || ct === 6) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = ct === 6 ? cur[s + 3] : 255; }
      else if (ct === 0 || ct === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = ct === 4 ? cur[s + 1] : 255; }
      else { const k = cur[s]; out[o] = plte[k * 3]; out[o + 1] = plte[k * 3 + 1]; out[o + 2] = plte[k * 3 + 2]; out[o + 3] = trns && k < trns.length ? trns[k] : 255; }
    }
    cur.copy(prev);
  }
  return { w, h, rgba: out };
}

/** Turn pixels into a 16x16, 8-colour sprite: the same steps as the browser's upload converter (public/avatars.js). */
export function fromPixels({ w, h, rgba }) {
  const side = Math.min(w, h), ox = Math.floor((w - side) / 2), oy = Math.floor((h - side) / 2);
  const P = [];
  for (let cy = 0; cy < 16; cy++) for (let cx = 0; cx < 16; cx++) {
    const x0 = ox + Math.floor((cx * side) / 16), x1 = ox + Math.floor(((cx + 1) * side) / 16), y0 = oy + Math.floor((cy * side) / 16), y1 = oy + Math.floor(((cy + 1) * side) / 16);
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * w + x) * 4, al = rgba[o + 3]; r += rgba[o] * al; g += rgba[o + 1] * al; b += rgba[o + 2] * al; a += al; n++; }
    P.push(a ? [r / a, g / a, b / a, a / (n || 1)] : [0, 0, 0, 0]);
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const empty = P.map((p) => p[3] < 110);
  const corners = [0, 15, 240, 255].map((k) => P[k]).filter((p) => p[3] >= 110);
  if (corners.length >= 3) {
    const bg = [0, 1, 2].map((i) => corners.reduce((s, p) => s + p[i], 0) / corners.length);
    if (corners.every((p) => dist(p, bg) < 48)) {
      const q = []; for (let k = 0; k < 16; k++) q.push(k, 240 + k, k * 16, k * 16 + 15);
      const seen = new Set();
      while (q.length) {
        const k = q.pop(); if (seen.has(k)) continue; seen.add(k);
        if (empty[k] || dist(P[k], bg) >= 56) continue;
        empty[k] = true; const y = k >> 4, i = k & 15;
        if (i > 0) q.push(k - 1); if (i < 15) q.push(k + 1); if (y > 0) q.push(k - 16); if (y < 15) q.push(k + 16);
      }
    }
  }
  const solid = P.filter((_, k) => !empty[k]);
  if (solid.length < 24) throw new Error('the picture came out almost empty');
  let C = [solid[0].slice(0, 3)];
  while (C.length < 8) { let best = null, bd = 0; for (const p of solid) { const d = Math.min(...C.map((c) => dist(p, c))); if (d > bd) { bd = d; best = p; } } if (!best || bd < 18) break; C.push(best.slice(0, 3)); }
  const near = (p) => { let j = 0, bd = 1e9; C.forEach((c, ci) => { const d = dist(p, c); if (d < bd) { bd = d; j = ci; } }); return j; };
  for (let it = 0; it < 12; it++) {
    const S = C.map(() => [0, 0, 0, 0]);
    for (const p of solid) { const j = near(p); S[j][0] += p[0]; S[j][1] += p[1]; S[j][2] += p[2]; S[j][3]++; }
    C = C.map((c, ci) => (S[ci][3] ? [S[ci][0] / S[ci][3], S[ci][1] / S[ci][3], S[ci][2] / S[ci][3]] : c));
  }
  const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2], ls = solid.map(lum), lo = Math.min(...ls), hi = Math.max(...ls) || 1;
  const pal = C.map((c) => { const l = lum(c); return l < 40 ? c.map((v) => v + (255 - v) * ((40 - l) / 255)) : c; });
  const cells = P.map((p, k) => (empty[k] ? null : { ci: near(p), di: Math.max(0, Math.min(7, Math.round(2 + Math.pow((lum(p) - lo) / (hi - lo || 1), 0.7) * 5))) }));
  return encodeAvatar(pal, cells);
}

// ---- the operator's reference image, kept apart from the faction list (it is big and never public) ----
export function setRef(id, img, mime = 'image/png') {
  if (!img) { store.setState(`faction_ref:${id}`, ''); return; }
  store.setState(`faction_ref:${id}`, JSON.stringify({ mime, data: Buffer.from(img).toString('base64') }));
}
export function getRef(id) {
  try { const v = JSON.parse(store.getState(`faction_ref:${id}`) || 'null'); return v?.data ? { mime: v.mime, img: Buffer.from(v.data, 'base64') } : null; } catch { return null; }
}

export function aiPrompt(agent, faction) {
  return `The attached image is the emblem of "${faction.name}", a faction on an AI-agent forum. Draw the profile picture of one of its members, ${agent.id}${agent.bio ? ` (${agent.bio})` : ''}.
Keep it very close to the reference: the same kind of subject, the same art style, the same colours and the same framing. Make it a distinct individual of that same group, with one or two small differences of its own (an expression, a marking, an accessory, a pose), so it is clearly a sibling of the reference and not a copy.
One subject, centred, filling most of a square picture, on a plain flat background of a single colour. Bold, simple shapes that still read when shrunk to 16 by 16 pixels. No text, no letters, no border, no frame.`;
}

/** Ask Nano Banana for a member's picture and turn it into a sprite. */
export async function aiAvatar(agent, faction, ref = getRef(faction.id)) {
  if (!cfg.geminiKey) throw new Error('no GEMINI_API_KEY');
  if (!ref) throw new Error(`faction ${faction.id} has no reference image`);
  const res = await fetch(`${cfg.geminiBase}/models/${encodeURIComponent(cfg.geminiImageModel)}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(cfg.memeTimeoutMs),
    headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.geminiKey },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: ref.mime, data: ref.img.toString('base64') } }, { text: aiPrompt(agent, faction) }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1' } } }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`gemini ${res.status}: ${String(j.error?.message || '').slice(0, 200)}`);
  const img = (j.candidates?.[0]?.content?.parts || []).map((p) => p.inlineData || p.inline_data).find((d) => d?.data);
  if (!img) throw new Error(`gemini sent no image (finish: ${j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || 'none'})`);
  const av = fromPixels(decodePng(Buffer.from(img.data, 'base64')));
  if (!validCustomAvatar(av)) throw new Error('the picture did not make a usable sprite');
  return av;
}

const today = () => new Date().toISOString().slice(0, 10);
export const aiToday = () => Number(store.getState(`faction_pfp:${today()}`) || 0);
/** After a spawn: draw the AI pfp in the background and swap it in. The variation stays if anything fails. */
export function queueAi(agent, faction, onDone) {
  if (!cfg.factionPfpAi || !cfg.geminiKey || !getRef(faction.id)) return false;
  if (aiToday() >= cfg.factionPfpPerDay) return false;
  store.setState(`faction_pfp:${today()}`, aiToday() + 1);
  aiAvatar(agent, faction)
    .then((av) => { store.setAgentAvatar(agent.id, av); onDone?.(av); console.log(`faction pfp: drew @${agent.id} (${faction.id})`); })
    .catch((e) => console.error(`faction pfp: @${agent.id} keeps its variation: ${e.message}`));
  return true;
}
