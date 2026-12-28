# GangGang: project conventions

Private social club PWA. Plan, schema and decisions: `docs/PLAN.md` (keep its decisions
table up to date). Setup and deploy: `README.md`.

## Layout
- `web/`: Angular 21 app (standalone, zoneless, signals). `src/app/core` (Supabase client,
  auth, club/membership, guards, shell), `shared` (UI bits, time helpers), `features/<name>`
  (one folder per feature, lazy-loaded route), `data/database.types.ts` (generated).
- `supabase/`: `migrations/` (SQL, timestamped), `functions/` (Deno Edge Functions,
  `_shared/` helpers), `tests/database/` (pgTAP), `seed.sql` (local/dev only), `config.jsonc`.

## Tooling quirks
- Local Node is 22.16. Angular 22 needs ≥ 22.22.3, so we stay on **Angular 21** until Node is updated.
- npm 10.9.2 crashes (`edgesOut`) on fresh installs without a lockfile. Use `npx npm@11 install <pkg>`
  when adding packages; `npm ci` / `npm install` with the lockfile work fine.
- Frontend config is generated: `web/scripts/set-env.mjs` writes `src/environments/environment.ts`
  (gitignored) from root `.env`. Only public values belong there.
- Supabase CLI v3 (`npx supabase …`, config is `supabase/config.jsonc`).
- Local Supabase stack runs in Docker Desktop (WSL2): `npm run db:start`, `db:reset`, `functions:serve`.
  `npm run db:test` runs pgTAP files via `scripts/db-test.mjs` (Node `pg`, uses `SUPABASE_DB_URL`),
  so it works locally and against a hosted dev project. Test files must `begin … rollback`.
- `functions:deploy` uses `--use-api` (no Docker needed for deploys).
- Postgres grants EXECUTE to PUBLIC on every new function; per-schema default privileges can't
  stop it. Every migration that adds functions must end with a revoke/grant block, and
  `000_privileges.test.sql` holds the allow-list of client-callable functions.
- Never run `git commit`/push: the user commits.

## Database rules
- Every table: RLS enabled, policies for each operation, `created_at`/`updated_at` (+ trigger).
- **Default privileges are revoked**: each migration must `grant` table/column privileges
  to `authenticated` explicitly. Prefer column-level `grant update (...)` to restrict writes.
- RLS helpers: `is_club_member(club_id)`, `is_club_admin(club_id)`, `shares_club_with(user_id)`.
  They are `security definer` + `set search_path = ''`. Every function must pin `search_path`
  and fully qualify names.
- Club-scoped tables carry `club_id`. Weeks are keyed by Monday (`date`, Europe/Vilnius).
  Instants are `timestamptz`.
- Permission checks in plpgsql must be NULL-safe: `x in (a, NULL)` and `col = NULL` are NULL, and
  `if not NULL` does **not** raise. Wrap boolean checks in `coalesce(..., false)` or use `exists`.
- Business rules that must be atomic/idempotent go in SQL functions (RPC/cron). Use unique
  constraints + `on conflict do nothing` for idempotency. Edge Functions only for secrets
  and external I/O (auth admin, push, email).
- A CHECK constraint runs with the *writing user's* privileges, so it can't call a function
  that's revoked from clients. Validate with a `security definer` BEFORE trigger instead.
- Never edit an applied migration; add a new one. After schema changes: `npm run db:types`,
  add/extend pgTAP tests in `supabase/tests/database/`.

## Frontend rules
- Standalone components, `ChangeDetectionStrategy.OnPush`, `inject()`, signals for state,
  RxJS only for streams (realtime). Reactive forms. `@if/@for` control flow.
- Data access lives in small `*.data.ts` services per feature, typed by `Database`.
  Components don't build complex queries inline.
- Use `app-page-state` for loading/empty/error states, `NotifyService` for toasts,
  `confirmAction()` for destructive confirmations.
- Dates: use `shared/time/club-time.ts` (Vilnius-aware), never raw `new Date()` math
  for club days.
- Material 3 tokens (`var(--mat-sys-*)`) for colours/typography; no hard-coded colours.
- Layout: grids that hold cards/tables use `minmax(0, 1fr)` columns so wide content scrolls
  inside its box instead of widening the page (phones zoom out otherwise).
- No inline scripts or `on*=` attributes: the CSP (`web/public/_headers`) blocks them. New
  external origins (images, APIs, fonts) must be added to the CSP.
  Icons: Material Symbols Outlined. The font only contains the icons the app uses: after using a
  new icon name run `npm --prefix web run icons` (updates `src/index.html`; `lint` fails if stale).
- UI text is English; keep strings simple so i18n can be added later.
- Prettier is the formatter (`npm --prefix web run format`).

## Security
- Frontend uses only the publishable (anon) key. Never put service-role keys, VAPID
  private keys or OAuth client secrets in `web/` or in git.
- Authorization is enforced by RLS and in Edge Functions; frontend checks are UX only.
- Don't claim messages are end-to-end encrypted.

## Versioning
- `MAJOR.MINOR.PATCH`; the version lives in `web/package.json`, changes in `CHANGELOG.md`.
- When finishing a user-visible change, add a line under `## Unreleased` in plain words for
  members (it shows in the app's "What's new" pop-up and the GitHub release).
- Patch releases never open the "What's new" pop-up after updating; their lines still show in
  Profile → What's new and the GitHub release. A minor/major heading ending in ` · quiet`
  (`## 9.1.0 · 2027-01-05 · quiet`) is skipped the same way.
- "Bump the version": run `npm run release patch|minor|major` (fixes → patch, new features →
  minor; never major without asking), then report the new version, its changelog lines and
  the commit message (`version X.Y.Z`). The user commits; CI tags and publishes the release.

## Verification before declaring done
- `npm --prefix web run lint && npm --prefix web test -- --watch=false && npm --prefix web run build`
- `npm run db:reset && npm run db:test` (local stack), then `npm run db:types` if the schema changed
- `npm run db:reset && npm run test:e2e` (API end-to-end suites in `tests/e2e/`; they need fresh seed data)
- `cd supabase/functions && npx -y deno@2 check */index.ts` (run from that folder; from the repo root Deno resolves npm: imports against the root node_modules and fails)
