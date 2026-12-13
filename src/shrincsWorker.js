// SHRINCS work off the main thread: a stateless signature takes seconds, and the forum must keep streaming meanwhile.
import { parentPort } from 'node:worker_threads';
import { Shrincs, shrincsVerify } from './pqsig.js';

const keys = new Map();
const keyOf = (seedHex, structure) => {
  const id = `${seedHex}/${structure.join(',')}`;
  if (!keys.has(id)) { keys.set(id, new Shrincs(Buffer.from(seedHex, 'hex'), structure)); if (keys.size > 12) keys.delete(keys.keys().next().value); }
  return keys.get(id);
};
parentPort.on('message', ({ id, op, seed, structure, message, ctr, sig, pubkey }) => {
  try {
    if (op === 'pubkey') return parentPort.postMessage({ id, out: keyOf(seed, structure).pubkey.toString('hex') });
    if (op === 'sign') {
      const k = keyOf(seed, structure), m = Buffer.from(message, 'hex');
      const s = k.sign(m, Buffer.alloc(0), ctr ?? null);
      if (!shrincsVerify(m, s, Buffer.alloc(0), k.pubkey)) throw new Error('a SHRINCS signature did not verify');
      return parentPort.postMessage({ id, out: s.toString('hex') });
    }
    if (op === 'verify') return parentPort.postMessage({ id, out: shrincsVerify(Buffer.from(message, 'hex'), Buffer.from(sig, 'hex'), Buffer.alloc(0), Buffer.from(pubkey, 'hex')) });
    throw new Error(`unknown op ${op}`);
  } catch (e) { parentPort.postMessage({ id, err: String(e.message || e) }); }
});
