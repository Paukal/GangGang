// Versioning. The version lives in web/package.json; CHANGELOG.md holds what changed.
//
//   npm run release patch|minor|major   bump (4.0.0 → 4.0.1 / 4.1.0 / 5.0.0)
//   npm run release 5.0.0               set exactly
//   node scripts/release.mjs notes 4.1.0   print one version's changelog lines (CI release)
//
// Releasing moves the "Unreleased" lines under a new "## x.y.z · date" heading. Add " · quiet"
// to a heading by hand to keep its lines out of the app's automatic "What's new" pop-up. It never
// commits: commit with the printed message and push; CI tags and publishes the release.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = resolve(root, 'web/package.json');
const lockPath = resolve(root, 'web/package-lock.json');
const logPath = resolve(root, 'CHANGELOG.md');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** Changelog sections: [{ version, date, items }], newest first ("Unreleased" has version null). */
export function parseChangelog(text) {
  const sections = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    // "## 8.7.1 · 2026-12-28 · quiet": listed in What's new, but no pop-up for it on its own.
    const h = line.match(/^## (Unreleased|(\d+\.\d+\.\d+)(?: · (\d{4}-\d{2}-\d{2}))?(?: · (quiet))?)\s*$/);
    if (h) {
      current = { version: h[2] ?? null, date: h[3] ?? null, quiet: !!h[4], items: [] };
      sections.push(current);
    } else if (current && /^- /.test(line)) {
      current.items.push(line.slice(2).trim());
    } else if (current && /^ {2,}\S/.test(line) && current.items.length) {
      current.items[current.items.length - 1] += ' ' + line.trim();
    }
  }
  return sections;
}

function bump(version, kind) {
  if (SEMVER.test(kind)) return kind;
  const [, ma, mi, pa] = version.match(SEMVER).map(Number);
  if (kind === 'major') return `${ma + 1}.0.0`;
  if (kind === 'minor') return `${ma}.${mi + 1}.0`;
  if (kind === 'patch') return `${ma}.${mi}.${pa + 1}`;
  throw new Error(`Use patch, minor, major or a version like 5.0.0 (got "${kind}")`);
}

const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [arg, extra] = process.argv.slice(2);
  const log = readFileSync(logPath, 'utf8');

  if (arg === 'notes') {
    const s = parseChangelog(log).find((x) => x.version === extra);
    if (!s) throw new Error(`No changelog section for ${extra}`);
    console.log(s.items.length ? s.items.map((i) => `- ${i}`).join('\n') : 'Small fixes and improvements.');
    process.exit(0);
  }

  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const from = pkg.version;
  const to = bump(from, arg ?? '');
  if (!newer(to, from)) throw new Error(`${to} is not newer than ${from}`);
  const unreleased = parseChangelog(log).find((s) => s.version === null);
  if (!unreleased?.items.length) console.warn('Note: nothing under "Unreleased" in CHANGELOG.md.');

  // Changelog: new heading right under "## Unreleased" (its lines now belong to the version).
  const date = new Date().toISOString().slice(0, 10);
  if (!/^## Unreleased[ \t]*$/m.test(log)) throw new Error('CHANGELOG.md has no "## Unreleased" heading');
  writeFileSync(logPath, log.replace(/^## Unreleased[ \t]*$/m, `## Unreleased\n\n## ${to} · ${date}`));

  pkg.version = to;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  lock.version = to;
  if (lock.packages?.['']) lock.packages[''].version = to;
  writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');

  console.log(`GangGang ${from} → ${to}`);
  for (const i of unreleased?.items ?? []) console.log(`  - ${i}`);
  console.log(`\nCommit message:  version ${to}`);
}
