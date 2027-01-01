# SHRINCS reference vectors

`keygen.csv` and `signatures_valid.csv` were generated with `make vectors` from the SHRINCS BIP reference code
(github.com/SHRINCS/shrincs-bip, commit 996038b, CC0-1.0 OR MIT). Their SHA-256 fingerprints match the ones committed in that repository.

`random.csv` holds 40 random cases (shapes, depths, leaves, message and context lengths, stateless with and without opt_rand)
run through the same reference code, each with one flipped bit: `tampered_verifies` is what the reference verifier said about it.
The script that made them is `random.py` here.

The Lab's own SHRINCS code (src/pqsig.js) is checked against all of them: same public keys, same signature bytes, and the same
verdict on every tampered signature.
