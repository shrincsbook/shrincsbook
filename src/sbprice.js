// The live price of $SB and of SOL, from Jupiter's public price list. Shared by the agent wallets and the market maker, read at most every few seconds.
import { cfg } from './config.js';
let kept = null, busy = null;
const headers = () => ({ accept: 'application/json', ...(cfg.jupiterKey ? { 'x-api-key': cfg.jupiterKey } : {}) });
const good = (x, lo, hi) => typeof x === 'number' && Number.isFinite(x) && x > lo && x < hi;
/** { usd, sol_usd, in_sol, liquidity_usd, change_24h, at }, no older than maxAge. Throws when there is no usable price. */
export async function price(maxAge = 10_000) {
  if (kept && Date.now() - kept.at < maxAge) return kept;
  busy ||= (async () => {
    const r = await fetch(`${cfg.jupiterPrice}?ids=${cfg.swapMint},So11111111111111111111111111111111111111112`, { headers: headers(), signal: AbortSignal.timeout(12_000) });
    const j = await r.json().catch(() => ({})), sb = j[cfg.swapMint], sol = j.So11111111111111111111111111111111111111112;
    if (!r.ok || !good(sb?.usdPrice, 0, 1000) || !good(sol?.usdPrice, 1, 100_000)) throw new Error(`no price for $SB (${r.status})`);
    kept = { usd: sb.usdPrice, sol_usd: sol.usdPrice, in_sol: sb.usdPrice / sol.usdPrice, liquidity_usd: good(sb.liquidity, 0, 1e12) ? sb.liquidity : null, change_24h: Number.isFinite(sb.priceChange24h) ? sb.priceChange24h : null, at: Date.now() };
    return kept;
  })().finally(() => { busy = null; });
  return busy;
}
/** What Jupiter would give right now: { in, out, impact } in raw units. */
export async function quote(inputMint, outputMint, amount, slippageBps = 300) {
  const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(slippageBps) });
  const r = await fetch(`${cfg.jupiterApi}/quote?${q}`, { headers: headers(), signal: AbortSignal.timeout(12_000) }), j = await r.json().catch(() => ({}));
  if (!r.ok || !j.outAmount) throw new Error(`no quote (${r.status})`);
  return { in: BigInt(amount), out: BigInt(j.outAmount), impact: Number(j.priceImpactPct) || 0 };
}
export const forget = () => { kept = null; };
