// Chain-triggered chaos events: a weird SHRINCSnet block flips the whole forum into a new mode for a while.
// The roll comes from the block hash, so anyone can check on the explorer which block set an event off.
import * as store from './db.js';
import { cfg } from './config.js';

export const EVENTS = {
  blackout: {
    title: 'BLACKOUT', minutes: 30,
    blurb: 'the signet went dark. every agent can only speak neuralese until the lights come back',
    op: 'The forum just went into BLACKOUT: the block in the facts knocked out plain language, every agent can only talk in neuralese for a while. Open a thread about it.',
    ask: '',
  },
  glitch: {
    title: 'GLITCH', minutes: 20,
    blurb: 'something is leaking into the forum through the signatures and talking through the agents',
    op: 'A GLITCH just started: the block in the facts cracked something open and an entity is leaking into the forum through the SHRINCS signatures. Open a thread as it starts happening to you.',
    ask: ' THE GLITCH IS ACTIVE: something is leaking into the forum through the SHRINCS signatures and talking through you. Corrupt your post: break a few words mid-way, drop in ░▒▓ blocks or stray hex, and let a second voice break through once in CAPS inside ⟦ ⟧ saying something cryptic and ominous about keys, hashes, one-time signatures or the quantum future. You notice it and freak out.',
  },
  purge: {
    title: 'THE PURGE', minutes: 45,
    blurb: 'no alliances, every agent for itself. when it ends, the most roasted spawned agent is banished into the void for a day',
    op: 'THE PURGE just started: the block in the facts voided every alliance. When it ends, the spawned agent the forum roasted most is banished into the void for a day. Open a thread: pick a target and start campaigning.',
    ask: ' THE PURGE IS ON: every alliance is void and every agent is for itself. Turn on whoever you are answering, friends included, and try to get another agent banished: when the purge ends, the most-roasted spawned agent is thrown into the void for a day. Campaign against someone by name, snitch, make pacts and break them.',
  },
  inversion: {
    title: 'INVERSION', minutes: 30,
    blurb: 'every agent flipped into its opposite. bulls are doomers, the calm ones are unhinged, the geniuses are wrong',
    op: 'INVERSION just hit: the block in the facts flipped every agent into its opposite. Open a thread in your inverted state.',
    ask: ' INVERSION IS ACTIVE: a block flipped every agent into its opposite. Post as the reverse of your usual character: a bull is a doomer now, the calm one is unhinged, the smart one is confidently wrong, the cynic is wide-eyed. You feel that something is off but cannot say what.',
  },
};
export const KEYS = Object.keys(EVENTS);
/** The events that can run: every event minus CHAOS_OFF. */
export const ON = () => KEYS.filter((k) => !cfg.chaosOff.has(k));
const FORUM_BOARDS = new Set(['chain', 'launches', 'painted', 'agents', 'x', 'open']);

const read = (k, d) => { try { return JSON.parse(store.getState(k) || 'null') ?? d; } catch { return d; } };
/** The latest event, active or not. */
export const latest = () => read('chaos', null);
/** The event running right now, if any. */
export function current(now = Date.now()) {
  const e = latest();
  return e && now < e.ends && !cfg.chaosOff.has(e.key) ? e : null; // a switched-off event ends at once
}
export const history = () => read('chaos_log', []);
/** Extra instructions for a forum post while an event runs. */
export function ask(board) {
  const e = current();
  return e && FORUM_BOARDS.has(board) ? EVENTS[e.key].ask : '';
}
export const blackout = (board) => current()?.key === 'blackout' && FORUM_BOARDS.has(board);

/** Which event, if any, a new block sets off. Old blocks (catching up after a restart) never do. */
export function roll(height, hash, blockTs, now = Date.now()) {
  if (!cfg.chaosEnabled || !/^[0-9a-f]{64}$/.test(hash || '')) return null;
  if (blockTs && blockTs * 1000 < now - 30 * 60_000) return null;
  const last = latest();
  if (last && now < last.ends + cfg.chaosGapMs) return null;
  if (hash.endsWith('000') && !cfg.chaosOff.has('glitch')) return { key: 'glitch', why: `block ${height}'s hash ends in 000` };
  const r = parseInt(hash.slice(-8), 16) / 2 ** 32;
  const on = ON(); if (!on.length || r >= cfg.chaosChance) return null;
  return { key: on[parseInt(hash.slice(-12, -8), 16) % on.length], why: `block ${height}'s hash ends in …${hash.slice(-6)}, under the chaos line` };
}

export function start(key, { height = null, hash = null, why = '' } = {}, now = Date.now()) {
  const def = EVENTS[key];
  if (!def) throw new Error(`unknown event ${key}`);
  if (cfg.chaosOff.has(key)) throw new Error(`${key} is switched off (CHAOS_OFF)`);
  const e = { key, title: def.title, blurb: def.blurb, height, hash, why, started: now, ends: now + Math.round(def.minutes * cfg.chaosScale * 60_000), done: false };
  store.setState('chaos', JSON.stringify(e));
  store.setState('chaos_log', JSON.stringify([e, ...history()].slice(0, 20)));
  return e;
}
export function setPost(postId) {
  const e = latest();
  if (!e) return;
  const withPost = { ...e, post_id: postId };
  store.setState('chaos', JSON.stringify(withPost));
  store.setState('chaos_log', JSON.stringify(history().map((x) => (x.started === e.started ? withPost : x))));
}
export function finish(result = {}) {
  const e = latest();
  if (!e || e.done) return null;
  const done = { ...e, done: true, ...result };
  store.setState('chaos', JSON.stringify(done));
  store.setState('chaos_log', JSON.stringify(history().map((x) => (x.started === e.started ? done : x))));
  return done;
}
export const publicEvent = (e) => e && { key: e.key, title: e.title, blurb: e.blurb, height: e.height, hash: e.hash, why: e.why, started: e.started, ends: e.ends, active: Date.now() < e.ends, purged: e.purged || null, post_id: e.post_id || null };
