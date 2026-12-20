// Keeps the icon font small: index.html asks Google Fonts for only the Material Symbols the app
// uses (the full font is ~465 KB; ours is a few dozen KB).
//
// It collects every quoted or tag-wrapped lowercase word in src/ (templates, TS, SCSS) that is a
// real Material Symbols name (scripts/material-symbols.txt) and writes them into the font link.
// A few extra words that are also icon names cost almost nothing; a missing icon would show as
// text, so: `node scripts/icons.mjs` updates index.html, `--check` (in `npm run lint`) fails
// when it is out of date.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const names = new Set(
  readFileSync(join(root, 'scripts/material-symbols.txt'), 'utf8').split(/\r?\n/).filter(Boolean),
);

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    // environments/ is generated (and absent in CI when lint runs), so it must not count.
    if (statSync(p).isDirectory()) {
      if (f !== 'environments') walk(p, out);
    }
    else if (/\.(ts|html|scss)$/.test(f) && !f.endsWith('.spec.ts') && f !== 'database.types.ts')
      out.push(p);
  }
  return out;
}

const used = new Set();
for (const file of walk(join(root, 'src'))) {
  const text = readFileSync(file, 'utf8');
  // 'name', "name", `name`, and >name< (static <mat-icon>name</mat-icon>).
  for (const m of text.matchAll(/['"`>]\s*([a-z][a-z0-9_]{1,40})\s*['"`<]/g))
    if (names.has(m[1])) used.add(m[1]);
}
const list = [...used].sort();

const indexPath = join(root, 'src/index.html');
const index = readFileSync(indexPath, 'utf8');
const re = /(family=Material\+Symbols\+Outlined:[^"&]*)(&amp;icon_names=[a-z0-9_,]*)?(&amp;display=block)/;
if (!re.test(index)) {
  console.error('icons: Material Symbols link not found in src/index.html');
  process.exit(1);
}
const next = index.replace(re, `$1&amp;icon_names=${list.join(',')}$3`);

if (process.argv.includes('--check')) {
  if (next !== index) {
    console.error('icons: the icon font list in src/index.html is out of date. Run: npm run icons');
    process.exit(1);
  }
  console.log(`icons: ${list.length} icons, up to date`);
} else {
  writeFileSync(indexPath, next);
  console.log(`icons: ${list.length} icons written to src/index.html`);
}
