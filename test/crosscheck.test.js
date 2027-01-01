import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'sbcc-')), 'db.sqlite');
const cc = await import('../src/crosscheck.js');
test('our SHRINCS code matches the reference: its vectors byte for byte, random cases, tampered signatures', { timeout: 120_000 }, async () => {
  const r = await cc.compare({ limit: 4 });
  assert.deepEqual(r.differences, []); assert.equal(r.matches, true);
  assert.deepEqual(r.keygen, [6, 6]); assert.deepEqual(r.signatures, [6, 6]); assert.deepEqual(r.random, [4, 4]); assert.deepEqual(r.tampered, [4, 4]);
  assert.match(cc.file('README.md').toString(), /996038b/); assert.equal(cc.file('../package.json'), null);
});
