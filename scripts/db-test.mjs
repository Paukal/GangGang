// Runs supabase/tests/database/*.test.sql against a Postgres database WITHOUT
// Docker (replacement for `supabase test db`). Each test file wraps itself in
// BEGIN … ROLLBACK, so it leaves no data behind and is safe on a dev project.
//
// Usage: npm run db:test            (uses SUPABASE_DB_URL from the root .env)
// NEVER point this at production.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error('SUPABASE_DB_URL is not set (root .env). Use the dev project\'s "Session pooler" connection string.');
  process.exit(2);
}
if (process.env.APP_ENV === 'production') {
  console.error('Refusing to run tests with APP_ENV=production.');
  process.exit(2);
}

const dir = join(root, 'supabase/tests/database');
const files = readdirSync(dir).filter((f) => f.endsWith('.test.sql')).sort();
const isLocal = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const client = new pg.Client({
  connectionString: url,
  ssl: isLocal ? false : { rejectUnauthorized: false },
});
await client.connect();

let failedFiles = 0;
for (const file of files) {
  const sql = readFileSync(join(dir, file), 'utf8');
  const lines = [];
  try {
    const results = await client.query(sql);
    for (const r of [results].flat()) {
      for (const row of r.rows ?? []) {
        const values = Object.values(row);
        if (values.length === 1 && typeof values[0] === 'string') lines.push(values[0]);
      }
    }
  } catch (e) {
    lines.push(`not ok - ${file} aborted: ${e.message}`);
    await client.query('rollback').catch(() => {});
  }
  const tap = lines.filter((l) => /^(not )?ok\b|^#|^\d+\.\.\d+/.test(l));
  const failed = tap.some((l) => l.startsWith('not ok') || /Looks like/.test(l));
  if (failed) failedFiles++;
  console.log(`\n${failed ? '✗' : '✓'} ${file}`);
  for (const l of tap) console.log(`  ${l}`);
}

await client.end();
console.log(`\n${files.length - failedFiles}/${files.length} test files passed`);
process.exit(failedFiles ? 1 : 0);
