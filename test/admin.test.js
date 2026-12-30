import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
Object.assign(process.env, { NO_ENGINE: '1', PORT: '0', DB_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adm-')), 'a.db'), INSCRIBE_ADMIN_KEY: 'test-admin-key-123456', ANTHROPIC_API_KEY: '', X_FEED: 'off' });
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
test('every admin page leads back to the admin home, and the home links to every admin page', () => {
  const pages = fs.readdirSync(new URL('../public/', import.meta.url)).filter((f) => f.endsWith('.html') && f !== 'admin.html' && !['index.html', 'launchpad.html'].includes(f) && read(`public/${f}`).includes('x-sb-admin'));
  assert.ok(pages.length >= 3); const home = read('public/admin.html');
  for (const p of pages) { assert.match(read(`public/${p}`), /href="\/admin"[^>]*>← admin home/, p); assert.ok(home.includes(`/${p}`), `the home links to ${p}`); }
});
test('every admin call on the server has a place on an admin page', () => {
  const ui = ['admin', 'approve', 'operator', 'memes-admin', 'index'].map((p) => read(`public/${p}.html`)).join('\n');
  for (const u of ['topics/open', 'topics/about', 'threads/', 'memes/make', 'spawn', 'migrate/scan', 'migrate/refund', 'migrate/swap', 'migrate/deposits.csv', 'factions/image']) assert.ok(ui.includes(`/api/admin/${u}`), u);
  for (const u of ['/api/chaos', '/api/x/feed/run', '/api/lab/run', '/api/stress/run', '/api/frontier/run', '/api/specwatch/run', '/api/factchecks/run', '/api/gallery/paint', '/api/replies/', '/api/pad/coin/']) assert.ok(ui.includes(u), u);
});
