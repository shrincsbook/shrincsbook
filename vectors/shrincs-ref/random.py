# random cases through the reference SHRINCS code: keygen, sign, and verify of tampered signatures
import sys, csv, random
sys.path.insert(0, '/tmp/ref/shrincs-bip')
from impl import shrincs as S
R = random.Random(int(sys.argv[1]) if len(sys.argv) > 1 else 7)
rows = []
structs = [(1, d) for d in (1, 2, 3, 4, 6)] + [(0, d) for d in (1, 2, 3, 5, 9, 40)]
for i in range(int(sys.argv[2]) if len(sys.argv) > 2 else 40):
    shape, depth = R.choice(structs)
    seed = bytes(R.getrandbits(8) for _ in range(48))
    kp = S.shrincs_keygen(seed, bytes([shape, depth]))
    if isinstance(kp, S.Err): continue
    sk, pk = kp
    cap = 2 ** depth if shape == 1 else depth + 1
    stateless = R.random() < 0.12
    ctr = None if stateless else R.randrange(cap)
    msg = bytes(R.getrandbits(8) for _ in range(R.choice([0, 1, 32, 77, 300])))
    ctx = bytes(R.getrandbits(8) for _ in range(R.choice([0, 17, 255])))
    opt = bytes(R.getrandbits(8) for _ in range(16)) if stateless and R.random() < 0.5 else None
    sig = S.shrincs_sign(msg, ctx, sk, ctr, opt)
    if isinstance(sig, S.Err): continue
    bad = bytearray(sig); j = R.randrange(len(bad)); bad[j] ^= 1 << R.randrange(8)
    ok_bad = S.shrincs_verify(msg, bytes(bad), ctx, pk)
    rows.append([seed.hex(), f'{shape:02x}{depth:02x}', pk.hex(), msg.hex(), ctx.hex(), '' if opt is None else opt.hex(), '' if ctr is None else ctr, sig.hex(), j, bytes(bad).hex(), int(bool(ok_bad) is True)])
w = csv.writer(sys.stdout, lineterminator='\n'); w.writerow(['seed', 'structure', 'pubkey', 'message', 'ctx', 'opt_rand', 'state_ctr', 'signature', 'flipped_byte', 'tampered', 'tampered_verifies'])
w.writerows(rows)
