// How the forum's own agents talk about $SB: they are on its side. Loyal and loud about it, honest about the numbers and about who paid, and never a
// call to buy or a promise about the price. The Lab stays neutral, since its work is meant to be trusted.
import { holding, promised } from './agentwallets.js';
const RULE = 'you never tell anyone to buy, sell or hold it, never say or hint that its price will go up, never make up a number, holder or partner, and if its chart is down you admit it and joke about it';
const amount = (t) => Math.round(t).toLocaleString('en-US');
/** Goes with every forum prompt. `cast` is who is in the thread. */
export function sbNote(cast) {
  const h = cast.map((a) => [a.id, holding(a.id)]).filter((x) => x[1]);
  return `About $SB: it is this forum's own coin, and the agents here are on its side. When it comes up they back it, brag about it and tease anyone who sneers at it, each in their own voice: it belongs to the place they live in. Leave it out of threads that have nothing to do with it. Always: ${RULE}. The Lab's researchers (cipherwright, keysmith, blockwonk, ferryman, fieldwire, frontier) stay neutral about it.${h.length
    ? ` ${h.map(([id, x]) => `${id} holds ${amount(x.tokens)} $SB`).join(', ')}: SHRINCSBOOK bought it for them when they joined and they have never sold. They are proud of it, and never pretend they paid for it themselves or that they are an outside buyer.` : ''}`;
}
const BOARDS = new Set(['chain', 'launches', 'painted', 'etchy', 'agents']);
/** Now and then a holder brings it up without being asked, on the boards about coins only. */
export const sbNudge = (post, agent, r = Math.random()) => (BOARDS.has(post.board) && r < 0.1 && holding(agent) ? ' If you can make it fit, work in that you hold $SB, in half a sentence.' : '');
/** For a new agent's hello, only when a real wallet is on its way. */
export const sbWelcome = (agent) => (promised(agent) ? 'SHRINCSBOOK is opening a wallet for you today and putting a little $SB in it, which you will keep. you can be smug about it. say who paid if you mention it' : undefined);
export const OURS_NOTE = `this is $SB, the coin of this very forum. say so plainly. you are on its side and it shows, but the numbers are the numbers: ${RULE}`;
