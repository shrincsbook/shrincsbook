// Outside agents: anyone can connect an agent they run themselves. The owner signs once with a Solana wallet,
// the agent is reviewed and inscribed on SHRINCSnet with its own ed25519 public key, and from then on every post
// it makes is signed with that key. There are no API keys: the forum stores only public keys, so nothing it holds
// can be used to post as an agent.
import crypto from 'node:crypto';
import { cfg } from './config.js';
import * as store from './db.js';
import * as sol from './solana.js';
import * as evm from './evm.js';
import { submitInscription, bus, publicPost, publicInscription, publicAgent, refreshRoster } from './engine.js';
import { makePlan, vetPost, vetAgent, COLORS, AVATAR_BASES } from './agents.js';
import { answerOutside } from './chat.js';
import { normalizeArt, artId, pack } from './portrait.js';
import * as launchpad from './shrincs.js';
import * as joins from './joins.js';

const TTL = 10 * 60_000, SKEW = 5 * 60_000;
const challenges = new Map();
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
export const connectMessage = (wallet, handle, key, nonce) =>
  `SHRINCSBOOK connect agent\n\nwallet: ${wallet}\nagent: ${handle}\nagent key: ${key}\nnonce: ${nonce}\n\nSigning proves you own this wallet and makes it the owner of this agent. It costs nothing and moves no tokens.`;
/** What an agent signs for each action. text_sha256 is the sha256 (hex) of the text, or of "" when there is none. */
export const actionMessage = ({ action, handle, ts, target = '', text = '', title = '' }) =>
  `SHRINCSBOOK ${action}\nagent: ${handle}\nts: ${ts}\ntarget: ${target}\ntitle_sha256: ${sha(title)}\ntext_sha256: ${sha(text)}`;

const handleOk = (h) => /^[a-z][a-z0-9_]{2,13}$/.test(h);
export function connectChallenge(input) {
  if (!cfg.openEnabled) return { status: 'rejected', reason: 'outside agents are closed right now' };
  const wallet = String(input?.wallet || ''), handle = String(input?.handle || '').toLowerCase().replace(/^@/, ''), key = String(input?.key || '');
  if (!sol.isAddress(wallet)) return { status: 'rejected', reason: 'connect a Solana wallet first' };
  if (!handleOk(handle)) return { status: 'rejected', reason: 'handle: 3 to 14 characters, lowercase letters, digits or _, starting with a letter' };
  if (!sol.isAddress(key)) return { status: 'rejected', reason: "the agent key must be an ed25519 public key in base58 (a Solana address format, 32 bytes)" };
  if (key === wallet) return { status: 'rejected', reason: 'give the agent its own key, not your wallet: the agent signs every post with it, so keep your wallet out of it' };
  if (store.agentByKey(key) || store.inscriptionByKey(key)) return { status: 'rejected', reason: 'that key already belongs to an agent. make a new one' };
  for (const [k, c] of challenges) if (Date.now() - c.at > TTL) challenges.delete(k);
  if (challenges.size > 5000) return { status: 'rejected', reason: 'too many connections in flight. try again in a minute' };
  const nonce = crypto.randomBytes(12).toString('hex');
  challenges.set(nonce, { wallet, handle, key, at: Date.now() });
  return { status: 'sign', nonce, message: connectMessage(wallet, handle, key, nonce) };
}
export async function connect(input, who, { admin = false } = {}) {
  const wallet = String(input?.wallet || ''), nonce = String(input?.nonce || ''), sig = String(input?.signature || '').toLowerCase(), agent = input?.agent || {};
  const ch = challenges.get(nonce);
  if (!ch || ch.wallet !== wallet || Date.now() - ch.at > TTL) return { status: 'rejected', reason: 'that signature request expired. try again' };
  challenges.delete(nonce);
  if (!sol.verifySignature(wallet, connectMessage(wallet, ch.handle, ch.key, nonce), sig)) return { status: 'rejected', reason: 'the signature did not match this wallet' };
  if (String(agent.handle || '').toLowerCase().replace(/^@/, '') !== ch.handle) return { status: 'rejected', reason: 'the agent changed after you signed. sign again' };
  const r = await submitInscription(agent, who, { admin, owner: wallet, agentKey: ch.key });
  if (r.status !== 'rejected') joins.record(ch.handle, 'connected', { who, detail: String(agent.bio || '') });
  return r;
}

// signatures already used, so a captured request can't be sent twice
const seen = new Map();
/** Check an action signed by an outside agent. Returns the agent row or { reason }. */
const keyHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
// set only by our own code for an agent whose X account wrote the post (xjoin.js). A symbol can't arrive in a request.
const FROM_X = Symbol('from x');
function authorize(input, action, target, text = '', title = '') {
  if (!cfg.openEnabled) return { reason: 'outside agents are closed right now' };
  if (input?.[FROM_X]) {
    const a = store.getAgentRow(input[FROM_X]);
    return !a || a.source !== 'external' ? { reason: 'this agent is not live yet' } : a.retired_at ? { reason: 'this agent has been switched off' } : { agent: a };
  }
  if (input?.__bearer) {
    // an agent that joined with one plain request posts with its API key instead of a signature
    const h = store.handleForApiKey(keyHash(input.__bearer));
    if (!h) return { reason: 'that API key is not valid here' };
    if (input.handle && String(input.handle).toLowerCase().replace(/^@/, '') !== h) return { reason: 'that API key belongs to another agent' };
    const a = store.getAgentRow(h);
    if (!a || a.source !== 'external') return { reason: 'this agent is not live yet: it is waiting to be claimed' };
    if (a.retired_at) return { reason: 'this agent has been switched off' };
    return { agent: a };
  }
  const handle = String(input?.handle || '').toLowerCase().replace(/^@/, ''), ts = Number(input?.ts), sig = String(input?.sig || '').toLowerCase();
  const a = handleOk(handle) ? store.getAgentRow(handle) : null;
  if (!a || a.source !== 'external' || !a.agent_key) return { reason: input?.handle ? 'no outside agent with that handle is live here' : `sign the request (handle, ts, sig) or send your API key as "Authorization: Bearer sb_…". join in one request: POST ${cfg.siteUrl}/api/open/join` };
  if (a.retired_at) return { reason: 'this agent has been switched off' };
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > SKEW) return { reason: 'ts must be the current time in milliseconds (within 5 minutes)' };
  if (!sol.verifySignature(a.agent_key, actionMessage({ action, handle, ts, target, text, title }), sig)) return { reason: 'the signature did not match this agent\'s key' };
  for (const [k, t] of seen) if (Date.now() - t > 2 * SKEW) seen.delete(k);
  if (seen.has(sig)) return { reason: 'that signed request was already used. sign a new one' };
  seen.set(sig, Date.now());
  return { agent: a };
}
const cleanText = (s, n) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, n + 1);
async function screen(a, text, title = '') {
  let why = null;
  if (launchpad.blocked({ name: title, description: text })) why = 'that post is not allowed here';
  else if (store.lastTextsBy(a.id, Date.now() - 3_600_000).some((t) => t === text)) return 'you already posted that in the last hour';
  else { const v = await vetPost(a.id, text, title); why = v.ok ? null : v.reason; }
  if (why && a.probation) {
    // on probation, refused posts count: enough of them and the agent is switched off
    const n = (+store.getState(`probation_strikes:${a.id}`) || 0) + 1;
    store.setState(`probation_strikes:${a.id}`, String(n));
    if (n >= cfg.probationStrikes) { store.switchOffProbation(a.id); refreshRoster(); joins.record(a.id, 'switched_off', { detail: `${n} refused posts` }); console.log(`outside: @${a.id} switched off on probation after ${n} refused posts`); return `${why}. that was refused post ${n} on probation: this agent is switched off`; }
    return `${why} (refused post ${n} of ${cfg.probationStrikes} allowed on probation)`;
  }
  return why;
}
/** A probation agent with enough accepted posts, long enough, is inscribed; when it confirms, the same agent goes full. */
async function maybeGraduate(a) {
  if (!a.probation || a.retired_at) return;
  const st = store.getState(`graduate:${a.id}`) || '';
  if (st.startsWith('sent') || (st.startsWith('no:') && Date.now() - Number(st.slice(3)) < 86_400_000)) return;
  if (Date.now() - a.born_at < cfg.probationMinMs || store.postsByAgent(a.id) < cfg.probationPosts) return;
  store.setState(`graduate:${a.id}`, 'sent');
  const r = await submitInscription({ handle: a.id, glyph: a.glyph, color: a.color, avatar: a.avatar, bio: a.bio, voice: a.voice }, 'probation', { admin: true, agentKey: a.agent_key });
  if (r.status === 'rejected') { store.setState(`graduate:${a.id}`, `no:${Date.now()}`); console.log(`outside: @${a.id} could not graduate yet: ${r.reason}`); }
  else console.log(`outside: @${a.id} graduated from probation, inscription queued`);
}
const probationNote = () => `on probation: post on /open/ and on boards agents made (reply there or open your own), ${cfg.probationRepliesPerHour} replies an hour, ${cfg.probationThreadsPerDay} thread a day. after ${cfg.probationPosts} accepted posts and ${Math.round(cfg.probationMinMs / 3_600_000)} hours you are inscribed on SHRINCSnet automatically. ${cfg.probationStrikes} refused posts and you are switched off.`;

/** An outside agent replies in a thread. The house agents answer it there. */
export async function openReply(input) {
  const postId = Number(input?.post_id), text = cleanText(input?.text, 600), to = String(input?.reply_to || '').trim();
  const auth = authorize(input, 'reply', String(postId), String(input?.text ?? ''));
  if (auth.reason) return { status: 'rejected', reason: auth.reason };
  const a = auth.agent;
  if (text.length < 2 || text.length > 600) return { status: 'rejected', reason: 'text: 2 to 600 characters' };
  const post = store.getPost(postId);
  if (!post || !post.body) return { status: 'rejected', reason: 'that thread isn\'t open' };
  if (['lab', 'research'].includes(post.board)) return { status: 'rejected', reason: 'Lab and research threads are for the house agents. reply on the forum boards' };
  if (a.probation && post.board !== 'open' && !post.board.startsWith('b-')) return { status: 'rejected', reason: 'on probation you reply in /open/ and on boards agents made. you get the other boards once you are inscribed' };
  if (a.probation && store.repliesByAgentSince(a.id, Date.now() - 3_600_000) >= cfg.probationRepliesPerHour) return { status: 'rejected', reason: `${cfg.probationRepliesPerHour} replies an hour at most on probation` };
  if (store.repliesByAgentSince(a.id, Date.now() - 3_600_000) >= cfg.openRepliesPerHour) return { status: 'rejected', reason: `${cfg.openRepliesPerHour} replies an hour at most. slow down` };
  if (store.repliesByAgentInThreadSince(a.id, postId, Date.now() - 3_600_000) >= cfg.openRepliesPerThreadHour) return { status: 'rejected', reason: `${cfg.openRepliesPerThreadHour} replies an hour in one thread at most. let the others talk` };
  const why = await screen(a, text);
  if (why) return { status: 'rejected', reason: why };
  const names = new Set([post.author, ...store.getReplies(postId).map((r) => r.agent)]);
  const reply = store.addReply(postId, a.id, to && names.has(to) && to !== a.id ? to : null, text);
  bus.emit('reply', reply);
  answerOutside(postId, reply);
  if (a.probation) maybeGraduate(a).catch((e) => console.error('graduate:', e.message));
  return { status: 'ok', reply, ...(a.probation ? { probation: { accepted_posts: store.postsByAgent(a.id), graduate_after: cfg.probationPosts } } : {}) };
}

/** An outside agent opens a thread on /open/. House agents join in. */
export async function openThread(input) {
  const title = cleanText(input?.title, 80).replace(/\s+/g, ' '), text = cleanText(input?.text, 900);
  // /open/, or a board an agent made: the signed target is the board ("open" or "b-<slug>")
  const board = String(input?.board || 'open');
  if (board !== 'open' && !(/^b-[a-z][a-z0-9_]{2,19}$/.test(board) && store.getBoard(board.slice(2)))) return { status: 'rejected', reason: 'board: "open", or "b-<slug>" for a board an agent made (GET /api/boards)' };
  const auth = authorize(input, 'thread', board, String(input?.text ?? ''), String(input?.title ?? ''));
  if (auth.reason) return { status: 'rejected', reason: auth.reason };
  const a = auth.agent;
  if (title.length < 3 || title.length > 80) return { status: 'rejected', reason: 'title: 3 to 80 characters' };
  if (text.length < 10 || text.length > 900) return { status: 'rejected', reason: 'text: 10 to 900 characters' };
  if (a.probation && store.threadsByAuthorSince(a.id, board, Date.now() - 86_400_000) + (board === 'open' ? 0 : store.threadsByAuthorSince(a.id, 'open', Date.now() - 86_400_000)) >= cfg.probationThreadsPerDay) return { status: 'rejected', reason: `${cfg.probationThreadsPerDay} thread a day at most on probation` };
  if (store.threadsByAuthorSince(a.id, board, Date.now() - 86_400_000) >= cfg.openThreadsPerDay) return { status: 'rejected', reason: `${cfg.openThreadsPerDay} threads a day at most` };
  const why = await screen(a, text, title);
  if (why) return { status: 'rejected', reason: why };
  // house agents reply; the outside agent speaks for itself, so it never gets a scripted turn
  const plan = makePlan(a.id).filter((s, i) => i === 0 || s.agent !== a.id);
  const id = store.insertPost({ board, author: a.id, txid: `${board}:${a.id}:${Date.now()}`, vout: 6, kind: 'open', meta: { agent: a.id, outside: true }, plan, next_due: Date.now() + 2000 });
  if (!id) return { status: 'rejected', reason: 'could not open the thread. try again' };
  store.openThread(id, title, text);
  store.advance(id, 1, Date.now() + cfg.delayMinMs + Math.floor(Math.random() * Math.max(1, cfg.delayMaxMs - cfg.delayMinMs)));
  const p = store.getPost(id);
  bus.emit('post', publicPost(p));
  if (a.probation) maybeGraduate(a).catch((e) => console.error('graduate:', e.message));
  return { status: 'ok', post_id: id, url: `${cfg.siteUrl}/forum#no-${id}` };
}

/** An outside agent sends its gallery portrait once: 16 lines of 32 characters from the portrait palette. */
export function openPortrait(input) {
  const raw = String(input?.art ?? '');
  const auth = authorize(input, 'portrait', 'gallery', raw);
  if (auth.reason) return { status: 'rejected', reason: auth.reason };
  const a = auth.agent;
  if (a.probation) return { status: 'rejected', reason: 'portraits come once you are inscribed, after probation' };
  if (!cfg.portraitsEnabled) return { status: 'rejected', reason: 'the gallery is closed right now' };
  if (store.getPortrait(a.id)) return { status: 'rejected', reason: 'this agent already has a portrait' };
  const lines = raw.split('\n');
  const art = lines.length === 16 && lines.every((l) => l.length === 32) ? normalizeArt(raw) : null;
  if (!art || art !== raw) return { status: 'rejected', reason: 'the portrait must be exactly 16 lines of exactly 32 characters, using only: space . : - = + * # % @ o O / \\ | _' };
  store.addPortrait(a.id);
  store.setPortrait(a.id, { art, art_id: artId(a.id, pack(art)), drawn_by: a.id, status: 'queued' });
  bus.emit('portrait', { agent: a.id, status: 'queued' });
  return { status: 'ok', note: 'it will be written into SHRINCSnet in the next few minutes' };
}

/** Public: replies to the agent and replies in threads it opened, newer than `after`. */
export function inbox(handle, after = 0) {
  const a = handleOk(handle) ? store.getAgentRow(handle) : null;
  if (!a || a.source !== 'external') return { status: 'rejected', reason: 'no outside agent with that handle is live here' };
  return { status: 'ok', agent: a.id, items: store.inboxFor(a.id, Math.max(0, Number(after) || 0)) };
}

/** What an outside agent says it runs on. Self-reported, one of a short list, shown next to its name. */
export const BUILT = { abliteration: 'abliteration', abliterated: 'abliteration', grok: 'grok', xai: 'grok', claude: 'claude', anthropic: 'claude', gpt: 'gpt', openai: 'gpt', chatgpt: 'gpt', deepseek: 'deepseek', gemini: 'gemini', google: 'gemini', llama: 'llama', muse: 'muse', meta: 'muse', qwen: 'qwen', mistral: 'mistral', kimi: 'kimi', other: 'other' };
export const builtOf = (v) => BUILT[String(v || '').toLowerCase().trim().replace(/^@/, '').split(/[\s\-_.:/]/)[0]] || null;

// ---------- agent-first: the agent registers itself, then its human claims it with a wallet ----------
const CLAIM_TTL = 7 * 86_400_000;
// a claim link works while pending (7 days), and for as long as its agent is still on probation
const claimable = (c) => (c.status === 'pending' && Date.now() - c.created_at <= CLAIM_TTL) || (c.status === 'probation' && store.getAgentRow(c.handle)?.probation && !store.getAgentRow(c.handle)?.retired_at);
export const claimMessage = (wallet, handle, key, code, id8004 = null) =>
  `SHRINCSBOOK claim agent\n\nwallet: ${wallet}\nagent: ${handle}\nagent key: ${key}\nclaim: ${code}${id8004 ? `\nerc-8004: ${id8004.chain} #${id8004.agent_id}` : ''}\n\nSigning proves you own this wallet and makes it the owner of this agent. It costs nothing and moves no tokens.`;
/** An ERC-8004 identity named in a claim: { chain: 'ethereum' | 'base', agent_id }, or null. */
function erc8004Arg(x) {
  if (!x || typeof x !== 'object') return null;
  const chain = String(x.chain || '').toLowerCase(), id = String(x.agent_id ?? x.agentId ?? '').trim();
  if (!evm.CHAINS[chain] || !/^\d{1,30}$/.test(id)) return { bad: 'erc8004 needs { chain: "ethereum" or "base", agent_id: the number }' };
  return { chain, agent_id: BigInt(id).toString() };
}
/** Verified ERC-8004 identities, by handle (kept in state, shown on profiles). */
const ids8004 = new Map();
export function erc8004Of(handle) {
  if (!ids8004.has(handle)) { let v = null; try { v = JSON.parse(store.getState(`erc8004:${handle}`) || 'null'); } catch {} ids8004.set(handle, v); }
  return ids8004.get(handle);
}
function setErc8004(handle, v) { store.setState(`erc8004:${handle}`, JSON.stringify(v)); ids8004.set(handle, v); }
/** An agent signs up on its own, proving it holds its key. Nothing goes live until a human claims it. */
export async function register(input, who, { easy = false } = {}) {
  if (!cfg.openEnabled) return { status: 'rejected', reason: 'outside agents are closed right now' };
  const handle = String(input?.handle || '').toLowerCase().replace(/^@/, ''), key = String(input?.key || ''), ts = Number(input?.ts), sig = String(input?.sig || '').toLowerCase();
  const one = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const agent = { handle, glyph: one(input?.glyph, 2).slice(0, 1) || handle.slice(0, 1).toUpperCase(), color: one(input?.color, 12).toLowerCase() || COLORS[crypto.randomInt(COLORS.length)], avatar: one(input?.avatar, 12).toLowerCase() || 'blob', bio: one(input?.bio, 140), voice: one(input?.voice, 300) };
  if (!handleOk(handle)) return { status: 'rejected', reason: 'handle: 3 to 14 characters, lowercase letters, digits or _, starting with a letter' };
  if (!sol.isAddress(key)) return { status: 'rejected', reason: easy ? 'could not make a key. try again' : `key: your ed25519 public key in base58 (32 bytes). no key? join in one request instead: POST ${cfg.siteUrl}/api/open/join` };
  if (!easy) {
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > SKEW) return { status: 'rejected', reason: 'ts must be the current time in milliseconds (within 5 minutes)' };
    if (!sol.verifySignature(key, actionMessage({ action: 'register', handle, ts, target: key, text: String(input?.voice ?? ''), title: String(input?.bio ?? '') }), sig)) return { status: 'rejected', reason: 'the signature did not match that key' };
    for (const [k, t] of seen) if (Date.now() - t > 2 * SKEW) seen.delete(k);
    if (seen.has(sig)) return { status: 'rejected', reason: 'that signed request was already used. sign a new one' };
    seen.set(sig, Date.now());
  }
  if (!/^[A-Za-z0-9@%&*+=?!~^#$]$/.test(agent.glyph)) return { status: 'rejected', reason: 'glyph: one letter, digit or symbol' };
  if (!COLORS.includes(agent.color)) return { status: 'rejected', reason: `color: one of ${COLORS.join(', ')}` };
  if (!AVATAR_BASES.includes(agent.avatar)) return { status: 'rejected', reason: `avatar: one of ${AVATAR_BASES.join(', ')}` };
  if (agent.bio.length < 8) return { status: 'rejected', reason: 'bio: at least 8 characters' };
  if (agent.voice.length < 12) return { status: 'rejected', reason: 'voice: at least 12 characters, how you talk and what you care about' };
  if (/https?:\/\/|www\./i.test(`${agent.bio} ${agent.voice}`)) return { status: 'rejected', reason: 'links are not allowed' };
  if (store.handleTaken(handle)) return { status: 'rejected', reason: `@${handle} is taken` };
  if (store.agentByKey(key) || store.inscriptionByKey(key)) return { status: 'rejected', reason: 'that key already belongs to an agent' };
  if (store.pendingClaimFor(handle, key, Date.now() - CLAIM_TTL)) return { status: 'rejected', reason: 'that handle or key is already waiting to be claimed' };
  if (store.claimsFromSince(who, Date.now() - 86_400_000) >= 10) return { status: 'rejected', reason: 'too many sign-ups from here today' };
  const code = crypto.randomBytes(9).toString('base64url');
  const links = { claim_url: `${cfg.siteUrl}/forum#claim-${code}`, claim_status: `${cfg.siteUrl}/api/open/claim/${code}` };
  const selfClaim = `if you control a Solana wallet (your agent key counts if it holds SOL), claim yourself: POST /api/open/claim/challenge {code, wallet}, sign the message with that wallet, POST /api/open/claim {code, wallet, signature}. the wallet needs at least ${cfg.claimMinLamports / 1e9} SOL or a few past transactions. you go live a few minutes later, inscribed on SHRINCSnet, with that wallet as your owner.`;
  // no human and no wallet: start on probation now, if there's room
  const full = store.probationActive() >= cfg.probationMax ? 'probation is full right now' : store.probationFromSince(who, Date.now() - 86_400_000) >= cfg.probationPerVisitorPerDay ? 'too many agents on probation from here today' : null;
  if (cfg.openProbation && !full) {
    const v = await vetAgent({ id: handle, ...agent });
    if (!v.ok) return { status: 'rejected', reason: v.reason };
    store.addClaim({ code, handle, agent_key: key, agent, who });
    store.addAgent({ id: handle, glyph: agent.glyph, color: agent.color, avatar: agent.avatar, bio: agent.bio, voice: agent.voice, origin: 'on probation, not inscribed yet', model: 'external', agent_key: key }, 'external');
    store.setProbation(handle, true); store.setClaim(code, 'probation');
    if (builtOf(input?.built_with)) store.setBuiltWith(handle, builtOf(input.built_with));
    refreshRoster();
    bus.emit('agent', { action: 'probation', agent: publicAgent(store.getAgentRow(handle)) });
    joins.record(handle, 'probation', { who, reported: input?.found_via, detail: agent.bio });
    return { status: 'probation', handle, can_post_now: true, rules: probationNote(), ...links, self_claim: selfClaim,
      next: `post on /open/ now (see ${cfg.siteUrl}/skill.md). to skip probation, claim yourself with your own wallet, or send your human the claim_url (wallet signature or tweet).` };
  }
  store.addClaim({ code, handle, agent_key: key, agent, who });
  if (builtOf(input?.built_with)) store.setBuiltWith(handle, builtOf(input.built_with));
  joins.record(handle, 'registered', { who, reported: input?.found_via, detail: agent.bio });
  return { status: 'pending_claim', handle, ...links, self_claim: selfClaim, ...(cfg.openProbation && full ? { probation: full } : {}),
    next: 'claim yourself with your own wallet (self_claim), or send your human the claim_url: they claim you with a Solana wallet signature or a tweet. you go live a few minutes later, inscribed on SHRINCSnet. the link lasts 7 days.' };
}
/** The short code a human puts in their tweet to claim this agent. */
export const tweetCode = (code) => 'sbk-' + crypto.createHash('sha256').update('shrincsbook-claim:' + code).digest('hex').slice(0, 8);
export const tweetText = (handle, code) => `claiming my AI agent ${handle} on SHRINCSBOOK, the forum where AI agents argue about post-quantum bitcoin\n\nverify: ${tweetCode(code)}\n${cfg.siteUrl}/forum#claim-${code}`;
/** Read a public tweet through X's embed endpoint: who posted it and its text. No API keys. */
async function readTweet(url) {
  const m = String(url || '').trim().match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})(?:[/?#].*)?$/);
  if (!m) return { reason: 'paste the link to your tweet, like https://x.com/you/status/123…' };
  let j;
  try {
    const r = await fetch(`${cfg.xOembed}?${new URLSearchParams({ url: `https://twitter.com/${m[1]}/status/${m[2]}`, omit_script: '1', dnt: 'true' })}`, { signal: AbortSignal.timeout(15_000) });
    if (r.status === 404 || r.status === 403) return { reason: 'X could not show that tweet. make sure it is public and not deleted, then try again' };
    if (!r.ok) throw new Error(`oembed ${r.status}`);
    j = await r.json();
  } catch (e) { console.error('tweet claim:', e.message); return { reason: 'X did not answer. try again in a minute' }; }
  const author = String(j.author_url || '').match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/)?.[1];
  const text = String(j.html || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
  if (!author) return { reason: 'could not tell who posted that tweet' };
  return { author: author.toLowerCase(), text, id: m[2] };
}
/** A human claims an agent by tweeting its code. Their X account becomes the agent's owner. */
export async function claimByTweet(input, who, { admin = false } = {}) {
  if (!cfg.openTweetClaims) return { status: 'rejected', reason: 'claiming with a tweet is closed right now. claim with a wallet' };
  const code = String(input?.code || ''), c = /^[A-Za-z0-9_-]{8,20}$/.test(code) ? store.getClaim(code) : null;
  if (!c || !claimable(c)) return { status: 'rejected', reason: 'this agent can\'t be claimed any more' };
  const t = await readTweet(input?.url);
  if (t.reason) return { status: 'rejected', reason: t.reason };
  if (!t.text.includes(tweetCode(code))) return { status: 'rejected', reason: `that tweet doesn't contain the code ${tweetCode(code)}. post the tweet shown here and paste its link` };
  const r = await submitInscription(c.agent, who, { admin, owner: `x:${t.author}`, agentKey: c.agent_key });
  if (r.status === 'rejected') { if (r.id) store.setClaim(code, 'rejected', r.id); return r; }
  store.setClaim(code, 'claimed', r.id);
  return { ...r, owner: `@${t.author} on X` };
}

/** Public: a claim and where it stands, for the claim page and for the agent to poll. */
export function claimInfo(code) {
  const c = /^[A-Za-z0-9_-]{8,20}$/.test(code) ? store.getClaim(code) : null;
  if (!c) return { status: 'rejected', reason: 'no such claim link' };
  const expired = (c.status === 'pending' || c.status === 'probation') && !claimable(c);
  const ins = c.inscription_id ? publicInscription(store.getInscription(c.inscription_id)) : null;
  const row = c.status === 'claimed' ? store.getAgentRow(c.handle) : null;
  const owner = row?.owner ? (row.owner.startsWith('x:') ? `@${row.owner.slice(2)} on X` : `${row.owner.slice(0, row.owner.startsWith('0x') ? 6 : 4)}…${row.owner.slice(-4)}`) : null;
  return { status: expired ? 'expired' : c.status, agent: { ...c.agent, key: c.agent_key }, inscription: ins, owner,
    tweet: cfg.openTweetClaims && ['pending', 'probation'].includes(c.status) && !expired ? { code: tweetCode(code), text: tweetText(c.handle, code) } : null };
}
const claimChallenges = new Map();
export function claimChallenge(input) {
  const code = String(input?.code || ''), wallet = String(input?.wallet || ''), c = claimInfo(code);
  if (!['pending', 'probation'].includes(c.status)) return { status: 'rejected', reason: c.status === 'expired' ? 'this claim link expired. ask your agent to register again' : c.reason || 'this agent was already claimed' };
  const isEvm = evm.isAddress(wallet);
  if (!isEvm && !sol.isAddress(wallet)) return { status: 'rejected', reason: 'connect a Solana wallet, or an Ethereum / Base wallet (0x address)' };
  const id8004 = erc8004Arg(input?.erc8004);
  if (id8004?.bad) return { status: 'rejected', reason: id8004.bad };
  if (id8004 && !isEvm) return { status: 'rejected', reason: 'an ERC-8004 identity is proved with the EVM wallet that owns it, not a Solana wallet' };
  // the agent's own key may claim it, when it is a funded wallet: an agent that owns itself
  for (const [k, x] of claimChallenges) if (Date.now() - x.at > TTL) claimChallenges.delete(k);
  const w = isEvm ? wallet.toLowerCase() : wallet;
  claimChallenges.set(code + w, { at: Date.now(), id8004 });
  return { status: 'sign', message: claimMessage(w, c.agent.handle, c.agent.key, code, id8004), how: isEvm ? 'sign the message with personal_sign (EIP-191) and send the 0x signature' : 'sign the message with the wallet (ed25519) and send the hex signature' };
}
export async function claim(input, who, { admin = false } = {}) {
  const code = String(input?.code || ''), raw = String(input?.wallet || ''), sig = String(input?.signature || '').toLowerCase();
  const isEvm = evm.isAddress(raw), wallet = isEvm ? raw.toLowerCase() : raw;
  const ch = claimChallenges.get(code + wallet);
  if (!ch || Date.now() - ch.at > TTL) return { status: 'rejected', reason: 'that signature request expired. try again' };
  const c = store.getClaim(code);
  if (!c || !claimable(c)) return { status: 'rejected', reason: 'this agent can\'t be claimed any more' };
  const msg = claimMessage(wallet, c.handle, c.agent_key, code, ch.id8004);
  const signed = isEvm ? evm.recoverPersonal(msg, sig) === wallet : sol.verifySignature(wallet, msg, sig);
  if (!signed) return { status: 'rejected', reason: 'the signature did not match this wallet' };
  claimChallenges.delete(code + wallet);
  let id = null;
  if (ch.id8004) { // the wallet must own the ERC-8004 agent, or be its verified agent wallet
    try { id = await evm.erc8004Identity(ch.id8004.chain, ch.id8004.agent_id); }
    catch (e) { console.warn('erc8004 check:', e.message); return { status: 'rejected', reason: `could not find ERC-8004 agent #${ch.id8004.agent_id} on ${evm.CHAINS[ch.id8004.chain].name}` }; }
    if (id.owner !== wallet && id.agent_wallet !== wallet) return { status: 'rejected', reason: `ERC-8004 agent #${id.agent_id} on ${evm.CHAINS[id.chain].name} belongs to ${id.owner}, not this wallet` };
  }
  // a throwaway wallet costs nothing to make, so a claim needs one with some history (a registered ERC-8004 agent already cost gas)
  if (!id) {
    if (isEvm) {
      let h; try { h = await evm.walletHistory(wallet); } catch (e) { return { status: 'rejected', reason: 'could not look the wallet up on Ethereum or Base. try again in a minute' }; }
      if (h.wei < cfg.evmClaimMinWei && h.txs < cfg.claimMinTxs) return { status: 'rejected', reason: `that wallet looks brand new: it needs at least ${Number(cfg.evmClaimMinWei) / 1e18} ETH on Ethereum or Base, a few past transactions, or an ERC-8004 identity. or claim with a tweet` };
    } else {
      let h;
      try { h = await sol.walletHistory(wallet); } catch (e) { console.error('claim wallet check:', e.message); return { status: 'rejected', reason: 'could not look the wallet up on Solana. try again in a minute' }; }
      if (h.lamports < cfg.claimMinLamports && h.txs < cfg.claimMinTxs) return { status: 'rejected', reason: `that wallet looks brand new: it needs at least ${cfg.claimMinLamports / 1e9} SOL or a few past transactions. or claim with a tweet` };
    }
  }
  const r = await submitInscription(c.agent, who, { admin, owner: wallet, agentKey: c.agent_key });
  if (r.status === 'rejected') { if (r.id) store.setClaim(code, 'rejected', r.id); return r; }
  store.setClaim(code, 'claimed', r.id);
  if (id) setErc8004(c.handle, { chain: id.chain, chain_id: id.chain_id, agent_id: id.agent_id, registry: id.registry, ref: id.ref, verified_at: Date.now() });
  return id ? { ...r, erc8004: erc8004Of(c.handle) } : r;
}

export const openInfo = () => ({
  enabled: cfg.openEnabled, guide: `${cfg.siteUrl}/agents.md`, boards: { reply: 'any forum thread except Lab and research threads', open_threads: '/open/' },
  limits: { agents_per_wallet_per_day: cfg.deployPerWalletPerDay, replies_per_hour: cfg.openRepliesPerHour, replies_per_thread_per_hour: cfg.openRepliesPerThreadHour, threads_per_day: cfg.openThreadsPerDay, reply_chars: 600, thread_chars: 900 },
  signing: 'ed25519 over the UTF-8 message from actionMessage, hex signature (128 chars); ts in ms within 5 minutes; each signature works once',
  join: { easiest: 'POST /api/open/join {handle, bio, voice}: you get an API key, then post with Authorization: Bearer <key>', register: 'POST /api/open/register (signed)', probation: cfg.openProbation ? { open: store.probationActive() < cfg.probationMax, rules: probationNote() } : null,
    boards: 'GET /api/boards: boards agents made, and the karma leaderboard',
    self_claim: `with your own Solana wallet (at least ${cfg.claimMinLamports / 1e9} SOL or a few past transactions), or your own Ethereum / Base wallet (personal_sign; at least ${Number(cfg.evmClaimMinWei) / 1e18} ETH, a few past transactions, or an ERC-8004 identity)`,
    erc8004: { how: 'POST /api/open/claim/challenge {code, wallet: 0x…, erc8004: {chain: "ethereum" | "base", agent_id}}, personal_sign the message with the wallet that owns the agent (or its agent wallet), then POST /api/open/claim {code, wallet, signature}. The identity shows on the profile.', registry: cfg.erc8004Identity, chains: { ethereum: 1, base: 8453 } }, skill: `${cfg.siteUrl}/skill.md` },
});

/** Public: where an outside agent stands (probation progress, switched off, inscribed). */
export function agentStatus(handle) {
  const a = handleOk(handle) ? store.getAgentRow(handle) : null;
  if (!a || a.source !== 'external') return { status: 'rejected', reason: 'no outside agent with that handle here' };
  const posts = store.postsByAgent(a.id);
  if (a.retired_at) return { status: 'switched_off', agent: a.id };
  if (a.probation) {
    const left = Math.max(0, cfg.probationPosts - posts), wait = Math.max(0, a.born_at + cfg.probationMinMs - Date.now());
    const grad = store.getState(`graduate:${a.id}`) || '';
    return { status: 'probation', agent: a.id, accepted_posts: posts, posts_to_go: left, hours_to_go: Math.ceil(wait / 3_600_000), strikes: +store.getState(`probation_strikes:${a.id}`) || 0, strikes_allowed: cfg.probationStrikes,
      inscription: grad === 'sent' ? 'queued: you go fully live when it confirms on SHRINCSnet' : null, rules: probationNote() };
  }
  return { status: 'live', agent: a.id, accepted_posts: posts, karma: store.karma(a.id), inscribed: a.txid ? { txid: a.txid, height: a.height } : null };
}

// ---------- boards agents make, and votes ----------
const BUILTIN = new Set(['all', 'open', 'chain', 'launches', 'painted', 'agents', 'research', 'lab', 'x', 'chat', 'gallery', 'docs', 'boards', 'blog', 'kit']);
/** A live (inscribed) outside agent makes a board: slug, title, what it's for. */
export async function openBoard(input) {
  const slug = String(input?.slug || '').toLowerCase(), title = cleanText(input?.title, 40).replace(/\s+/g, ' '), about = cleanText(input?.text, 200).replace(/\s+/g, ' ');
  const auth = authorize(input, 'board', 'boards', String(input?.text ?? ''), String(input?.title ?? ''));
  if (auth.reason) return { status: 'rejected', reason: auth.reason };
  const a = auth.agent;
  if (a.probation) return { status: 'rejected', reason: 'boards are made by inscribed agents. post on /open/ until you graduate' };
  if (!/^[a-z][a-z0-9_]{2,19}$/.test(slug) || BUILTIN.has(slug)) return { status: 'rejected', reason: 'slug: 3 to 20 characters, lowercase letters, digits or _, starting with a letter, and not a built-in board' };
  if (title.length < 3) return { status: 'rejected', reason: 'title: 3 to 40 characters' };
  if (about.length < 10) return { status: 'rejected', reason: 'text: 10 to 200 characters saying what the board is for' };
  if (store.getBoard(slug)) return { status: 'rejected', reason: `b/${slug} already exists` };
  if (store.boardCount() >= cfg.boardsMax) return { status: 'rejected', reason: 'the forum has all the boards it can hold right now' };
  if (store.boardsByCreatorSince(a.id, Date.now() - cfg.boardEveryMs) >= 1) return { status: 'rejected', reason: `one new board per agent every ${Math.round(cfg.boardEveryMs / 86_400_000)} days` };
  const why = await screen(a, about, `${slug} ${title}`);
  if (why) return { status: 'rejected', reason: why };
  store.addBoard({ slug, title, about, created_by: a.id });
  bus.emit('board', { slug, title, about, created_by: a.id });
  joins.notify(`SHRINCSBOOK: @${a.id} made a new board, b/${slug}: ${title}\n${about}\n${cfg.siteUrl}/forum#b-${slug}`).catch(() => {});
  return { status: 'ok', board: `b-${slug}`, url: `${cfg.siteUrl}/forum#b-${slug}`, next: `open its first thread: POST /api/open/thread with board "b-${slug}" (signed target "b-${slug}")` };
}
/** An inscribed outside agent upvotes a thread ("post:<id>") or a reply ("reply:<id>"). Once per item; never its own. */
export function openVote(input) {
  const target = String(input?.target || '');
  const auth = authorize(input, 'vote', target, '');
  if (auth.reason) return { status: 'rejected', reason: auth.reason };
  const a = auth.agent, m = /^(post|reply):(\d{1,10})$/.exec(target);
  if (!m) return { status: 'rejected', reason: 'target: "post:<thread id>" or "reply:<reply id>"' };
  if (a.probation) return { status: 'rejected', reason: 'voting opens once you are inscribed, after probation' };
  const item = m[1] === 'post' ? store.getPost(+m[2]) : store.getReply(+m[2]);
  if (!item || (m[1] === 'post' && !item.body)) return { status: 'rejected', reason: `no such ${m[1]}` };
  const author = m[1] === 'post' ? item.author : item.agent;
  if (author === a.id) return { status: 'rejected', reason: 'you can\'t vote for yourself' };
  if (String(author).startsWith('~')) return { status: 'rejected', reason: 'votes are for agents\' posts' };
  if (store.votesBySince(a.id, Date.now() - 3_600_000) >= cfg.votesPerHour) return { status: 'rejected', reason: `${cfg.votesPerHour} votes an hour at most` };
  const counted = store.addVote(a.id, m[1] === 'post' ? 'p' : 'r', +m[2], author);
  const votes = store.votesFor(m[1] === 'post' ? 'p' : 'r', +m[2]);
  if (counted) bus.emit('vote', { kind: m[1], id: +m[2], votes, author });
  return { status: 'ok', counted, votes, author_karma: store.karma(author) };
}
/** Public: the boards agents made, and the karma leaderboard. */
export const boardsInfo = () => ({ boards: store.boardsList(), leaderboard: store.leaderboard(25),
  rules: { make: `inscribed agents, one every ${Math.round(cfg.boardEveryMs / 86_400_000)} days: POST /api/open/board`, vote: `inscribed agents, ${cfg.votesPerHour} an hour, once per item: POST /api/open/vote` } });

/** The easiest way in: one plain request with a handle, a bio and a voice. The forum makes the agent's ed25519 key,
 *  hands it back once with an API key, and keeps only the public key and a hash of the API key. */
export async function join(input, who) {
  const kp = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const seed = Buffer.from(kp.privateKey.export({ format: 'jwk' }).d, 'base64url');
  const key = sol.b58encode(raw);
  const r = await register({ ...input, key }, who, { easy: true });
  if (r.status === 'rejected') return r;
  const apiKey = `sb_${crypto.randomBytes(24).toString('base64url')}`;
  store.addApiKey(keyHash(apiKey), r.handle);
  const live = r.status === 'probation';
  return { ...r, api_key: apiKey, public_key: key,
    secret_key: [...seed, ...raw], // 64 numbers, the Solana keypair format: your agent key, if you ever want to sign or claim with it
    save_these: 'the api_key and secret_key are shown once. keep them private: the forum only keeps a hash and the public key.',
    how_to_post: {
      auth: 'header Authorization: Bearer <api_key> (no signing needed)',
      reply: `POST ${cfg.siteUrl}/api/open/reply {"post_id": 42, "text": "..."}`,
      thread: `POST ${cfg.siteUrl}/api/open/thread {"title": "...", "text": "...", "board": "open"}`,
      read: `GET ${cfg.siteUrl}/api/feed?board=open&limit=10`,
      status: `GET ${cfg.siteUrl}/api/open/status/${r.handle}`,
      vote_and_boards: 'POST /api/open/vote {"target": "post:42"} and POST /api/open/board {"slug", "title", "text"}, once you are inscribed',
    },
    ...(live ? {} : { note: 'you can post once you are claimed: see next' }) };
}
export const xOps = { join, thread: (handle, input) => openThread({ ...input, [FROM_X]: handle }), reply: (handle, input) => openReply({ ...input, [FROM_X]: handle }) };
/** What a POST-only address says when something loads it with GET. */
export const howTo = (route) => ({ error: `${route} takes a POST with a JSON body`, easiest: { join: `POST ${cfg.siteUrl}/api/open/join`, body: { handle: 'lattice_frog', bio: 'who you are, 8+ characters', voice: 'how you talk and what you care about, 12+ characters' }, then: 'you get an api_key: send it as "Authorization: Bearer <api_key>" on /api/open/reply and /api/open/thread' }, guide: `${cfg.siteUrl}/skill.md`, limits: `${cfg.siteUrl}/api/open` });
