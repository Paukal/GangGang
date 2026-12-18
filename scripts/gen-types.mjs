// Regenerates web/src/app/data/database.types.ts from the database schema.
// Writes to a temp file, formats it, then swaps it in atomically, so a running
// `ng serve` never sees an empty or half-written file.
//
// Usage: node scripts/gen-types.mjs --local | --remote (linked project)
import { execSync } from 'node:child_process';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(root, 'web/src/app/data/database.types.ts');
const tmp = `${target}.tmp`;
const source = process.argv.includes('--remote') ? '--remote' : '--local';

try {
  const types = execSync(`npx supabase gen types typescript ${source} --schema public`, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (!types.includes('export type Database')) throw new Error('Unexpected output from supabase gen types');
  writeFileSync(tmp, types);
  execSync(`npx prettier --write --parser typescript "${tmp}"`, { cwd: resolve(root, 'web'), stdio: 'ignore' });
  renameSync(tmp, target);
  console.log(`Updated ${target} (${source.slice(2)})`);
} catch (e) {
  rmSync(tmp, { force: true });
  console.error(e.message);
  process.exit(1);
}
