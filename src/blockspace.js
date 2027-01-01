// Block space at full adoption: what one block holds, and what a payment costs, if every input used one signature type.
// The weights are measured with the Lab's own serializer on real spend shapes (a P2MR output with the key leaf and a
// marker leaf, as SHRINCSnet's Hashstone has it), not read off a table. An average payment has 2.27 inputs and
// 2.64 outputs (the 90-day average on 2026-03-30, per transactionfee.info, as Blockstream's OP_CHECKSHRINCS post uses).
import { serializeTx, sigLength, SL_SIG, FXMSS_HEIGHT, push } from './pqsig.js';

const P2MR_SPK = Buffer.alloc(34, 0x52), CTL = Buffer.alloc(33, 0xc3);   // one sibling leaf: 1 + 32 bytes
const SHRINCS_LEAF = Buffer.alloc(50, 0xac), P521_LEAF = Buffer.alloc(68, 0xac), SECP_LEAF = Buffer.alloc(34, 0xac);
export const AVG = { inputs: 2.27, outputs: 2.64, source: '90-day average on 2026-03-30 (transactionfee.info), as used in Blockstream\'s OP_CHECKSHRINCS post' };
export const BLOCK_WU = 4_000_000, BLOCK_SECONDS = 600;
/** The witness of one input for each kind. Signatures carry a hash-type byte where the format has one. */
function witness(kind, depth) {
  if (kind === 'schnorr_keypath') return [Buffer.alloc(64)];
  if (kind === 'secp_p2mr') return [Buffer.alloc(64), SECP_LEAF, CTL];
  if (kind === 'p521_p2mr') return [Buffer.alloc(132), P521_LEAF, CTL];
  if (kind === 'shrincs_stateless') return [Buffer.alloc(SL_SIG), SHRINCS_LEAF, CTL];
  if (kind === 'shrincs_stateful') return [Buffer.alloc(sigLength(FXMSS_HEIGHT - depth)), SHRINCS_LEAF, CTL];
  throw new Error(`unknown kind ${kind}`);
}
/** Weight of the transaction's shell (no inputs), of each extra output, and of each input of a kind. */
function parts(kind, depth) {
  const tx = (ni, no) => serializeTx({ version: 2, locktime: 0, ins: Array.from({ length: ni }, () => ({ txid: '00'.repeat(32), vout: 0, sequence: 0xfffffffd })), outs: Array.from({ length: no }, () => ({ value: 1, script: kind === 'schnorr_keypath' ? Buffer.alloc(34, 0x51) : P2MR_SPK })) },
    Array.from({ length: ni }, () => witness(kind, depth))).weight;
  const input = tx(2, 1) - tx(1, 1), output = tx(1, 2) - tx(1, 1), shell = tx(1, 1) - input - output;
  return { shell, input, output, sig_bytes: witness(kind, depth)[0].length };
}
export const KINDS = [
  { id: 'schnorr_keypath', name: 'Schnorr (Taproot key path), today', pq: false },
  { id: 'secp_p2mr', name: 'secp256k1 in a P2MR leaf (Waystone keeps it)', pq: false },
  { id: 'p521_p2mr', name: 'P-521 in a P2MR leaf (Waystone)', pq: false },
  { id: 'shrincs_stateful', name: 'SHRINCS stateful', pq: true, depths: [1, 4, 9, 16, 32] },
  { id: 'shrincs_stateless', name: 'SHRINCS stateless (the backup path)', pq: true },
];
/** Everything the page needs, for one stateful depth. */
export function table(depth = 9) {
  const out = KINDS.map((k) => {
    const p = parts(k.id, depth), w = p.shell + AVG.inputs * p.input + AVG.outputs * p.output;
    return { ...k, ...p, tx_weight: Math.round(w), tx_vbytes: Math.round(w / 4), per_block: Math.floor(BLOCK_WU / w), tps: +(BLOCK_WU / w / BLOCK_SECONDS).toFixed(2) };
  });
  const base = out[0];
  for (const r of out) r.vs_today = +(r.tx_weight / base.tx_weight).toFixed(2);
  return { depth, average_payment: AVG, block_weight: BLOCK_WU, block_seconds: BLOCK_SECONDS, kinds: out };
}
