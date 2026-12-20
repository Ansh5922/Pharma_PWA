// Fails the build if the precached app shell is over the 3 MB (gzip) budget.
// Optional models and engines are runtime-cached on demand, so they are not in
// the precache manifest and do not count.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET = 3 * 1024 * 1024;
const dist = join(import.meta.dirname, '..', 'dist');
const sw = readFileSync(join(dist, 'sw.js'), 'utf8');
const urls = [...new Set([...sw.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]!))];
if (urls.length === 0) {
  console.error('check-size: no precache entries found in dist/sw.js');
  process.exit(1);
}
const files = [...urls, 'sw.js'].map((u) => {
  const raw = readFileSync(join(dist, u));
  return { u, raw: raw.length, gz: gzipSync(raw, { level: 9 }).length };
});
files.sort((a, b) => b.gz - a.gz);
const total = files.reduce((s, f) => s + f.gz, 0);
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
for (const f of files.slice(0, 8)) console.log(`  ${kb(f.gz).padStart(8)}  ${f.u}`);
console.log(`App shell (precache, gzip): ${kb(total)} in ${files.length} files; budget ${kb(BUDGET)}`);
if (total > BUDGET) {
  console.error('check-size: FAIL, app shell is over budget');
  process.exit(1);
}
console.log('check-size: PASS');
