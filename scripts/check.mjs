// Static check: every JS file parses, every relative import resolves, index.html references exist.
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { if (f === 'node_modules' || f.startsWith('.git')) continue; const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(m?js)$/.test(f) && files.push(p); } })(root);
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status) { bad++; console.error(`SYNTAX ${f}\n${r.stderr}`); }
  for (const m of readFileSync(f, 'utf8').matchAll(/(?:import|export)[^'"]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    const t = resolve(dirname(f), m[1] || m[2]); if (!existsSync(t)) { bad++; console.error(`MISSING ${f} -> ${m[1] || m[2]}`); }
  }
}
const html = readFileSync(join(root, 'index.html'), 'utf8');
for (const m of html.matchAll(/(?:src|href)="(?!https?:|#|data:)([^"]+)"/g)) if (!existsSync(join(root, m[1]))) { bad++; console.error(`index.html references missing ${m[1]}`); }
console.log(`${files.length} JS files checked, ${bad} problem(s)`); process.exit(bad ? 1 : 0);
