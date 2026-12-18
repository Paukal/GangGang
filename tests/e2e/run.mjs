// Runs the end-to-end suites in order against the local Supabase stack.
//   npm run db:reset && npm run test:e2e
// Each suite expects the seed data; together they assume one fresh reset
// (later suites tolerate what earlier ones add). Exit code 1 if any fails.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const here = dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const suites = readdirSync(here)
  .filter((f) => /^\d\d-.*\.mjs$/.test(f))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();

// Realtime's first subscription after a reset takes a few seconds to go live.
async function warmUpRealtime() {
  const c = createClient(
    process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321',
    process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  await c.auth.signInWithPassword({ email: 'admin@ganggang.local', password: 'password123' });
  for (let attempt = 0; attempt < 10; attempt++) {
    const status = await new Promise((resolve) => {
      const ch = c
        .channel(`warmup-${attempt}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, () => {})
        .subscribe((s) => {
          if (s !== 'SUBSCRIBED' && s !== 'CHANNEL_ERROR' && s !== 'TIMED_OUT') return;
          void c.removeChannel(ch);
          resolve(s);
        });
    });
    if (status === 'SUBSCRIBED') break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  await new Promise((r) => setTimeout(r, 3000));
  await c.auth.signOut();
}

await warmUpRealtime();
let failed = 0;
for (const f of suites) {
  console.log(`\n=== ${f}`);
  const r = spawnSync(process.execPath, [join(here, f)], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) failed++;
}
console.log(`\n${failed ? `${failed} of ${suites.length} suites FAILED` : `All ${suites.length} suites passed`}`);
process.exit(failed ? 1 : 0);
