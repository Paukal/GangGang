# GangGang

Private social club app: weekly availability, mood, organizer rotation, events,
Monthly Table, chat and notifications. It replaces the club's Google Sheet.
Mobile-first PWA, installable on Android, iOS and desktop.

- **Frontend:** Angular 21 (standalone, signals, zoneless), Angular Material 3, SCSS, Angular service worker
- **Backend:** Supabase (Postgres + RLS, Auth, Realtime, Storage, Edge Functions, Cron)
- **Hosting:** Cloudflare Pages (frontend), Supabase (backend); free tiers
- **Email:** Gmail SMTP (MVP)

Architecture, schema and roadmap: [`docs/PLAN.md`](docs/PLAN.md). Conventions: [`CLAUDE.md`](CLAUDE.md).

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Foundation: auth, invites, profiles, members, admin, shell, CI | ✅ done, verified locally |
| 2 | Availability, mood, organizer rotation, weekly automation | ✅ done, verified locally (notifications stored; delivery in Phase 4) |
| 3 | Events, RSVP, Google Calendar links, Monthly Table | ⏳ |
| 4 | Chat, in-app / push / email notifications | ⏳ |
| 5 | Stabilization, security review, device testing | ⏳ |

---

## Local development

### Prerequisites

- **Node.js** ≥ 22.12 (see `.node-version`), Git
- **Docker Desktop**, running. On Windows it needs WSL2:
  `wsl --install --no-distribution` as admin, then reboot.

### First-time setup

```bash
npm install                    # Supabase CLI + test runner (repo root)
npm --prefix web install       # Angular app

npm run db:start               # local Supabase: applies migrations + seed (first run pulls images)
cp .env.example .env           # fill in from db:start output:
                               #   SUPABASE_URL=http://127.0.0.1:54321
                               #   SUPABASE_PUBLISHABLE_KEY=<PUBLISHABLE_KEY>
                               #   SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
cp supabase/functions/.env.example supabase/functions/.env
```

### Run

```bash
npm run functions:serve        # terminal 1: Edge Functions
npm --prefix web start         # terminal 2: app on http://localhost:4200
```

### Demo accounts (local seed)

All passwords: `password123`

| Email | Role |
|---|---|
| `admin@ganggang.local` | admin |
| `aiste@ganggang.local` | member |
| `tomas@ganggang.local` | member |
| `rasa@ganggang.local` | member (paused) |

Invitation and password-reset emails land in the local mail catcher (link below). Open
the link from there to finish signing up.

### Local URLs

| What | URL |
|---|---|
| App | http://localhost:4200 |
| Supabase Studio (DB browser) | http://127.0.0.1:54323 |
| Mail catcher | http://127.0.0.1:54324 |
| API | http://127.0.0.1:54321 |

### Everyday commands (repo root)

| Command | Does |
|---|---|
| `npm run db:start` / `db:stop` | start / stop the local stack |
| `npm run db:reset` | rebuild local DB from migrations + seed |
| `npm run db:test` | pgTAP tests (each file is a rolled-back transaction) |
| `npm run db:types` | regenerate `web/src/app/data/database.types.ts` from the local DB |
| `npx supabase migration new <name>` | create a migration file |
| `npm --prefix web test` / `run lint` / `run format` | unit tests / Prettier check / fix |

### Without Docker: hosted dev project

Everything also works against a free hosted Supabase **dev** project:

1. Configure it like production (see Deployment), with Site URL `http://localhost:4200`.
2. Point `.env` at it: project URL, publishable key, and `SUPABASE_DB_URL` = the
   "Session pooler" URI.
3. Run `npx supabase link --project-ref <dev-ref>`, then `npm run db:push`,
   `npm run functions:deploy` and `npm run db:test`.
4. Test invitations with Gmail aliases (`you+name@gmail.com`).

---

## Deployment

### 1. Supabase (production)

1. Create a project at [supabase.com](https://supabase.com) (region: EU Central/Frankfurt).
2. **Auth → Sign In / Providers:** disable "Allow new users to sign up". Email provider stays on.
3. **Auth → URL Configuration:** Site URL = your Cloudflare Pages URL; add
   `https://<your-pages-domain>/**` to Redirect URLs.
4. **Auth → SMTP (Gmail):** enable custom SMTP. Host `smtp.gmail.com`, port `465`,
   username = your Gmail address, password = a Gmail **app password** (Google Account →
   Security → 2-Step Verification → App passwords). Sender = your Gmail address.
5. Push schema and functions (or let the GitHub Action do it, see below):
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push
   npx supabase functions deploy
   npx supabase secrets set APP_URL=https://<your-pages-domain>
   ```
6. **Bootstrap the club and first admin** (once):
   - Auth → Users → *Add user → Create new user*, with your email and a password,
     "Auto confirm" checked.
   - SQL Editor: `select public.bootstrap_club('GangGang', 'you@gmail.com');`
   - Sign in to the app. Invite everyone else from **Profile → Administration**.

### 2. Cloudflare Pages (frontend)

Create a Pages project connected to the GitHub repo:

| Setting | Value |
|---|---|
| Framework preset | None |
| Root directory | `web` |
| Build command | `npm run build` |
| Build output directory | `dist/web/browser` |
| Env: `NODE_VERSION` | `22` |
| Env: `APP_ENV` | `production` |
| Env: `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| Env: `SUPABASE_PUBLISHABLE_KEY` | project's publishable (anon) key |

Unknown paths fall back to `index.html` (Pages SPA behaviour). Security and
service-worker cache headers are in `web/public/_headers`.

### 3. GitHub Actions

- **CI** (`.github/workflows/ci.yml`) on every push/PR: Prettier, unit tests, build,
  migrations + pgTAP tests on a throwaway Supabase stack, `deno check` for functions.
- **Deploy Supabase** (`.github/workflows/supabase-deploy.yml`) on `main` when
  `supabase/**` changes. Add repository secrets `SUPABASE_ACCESS_TOKEN`,
  `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`. Without them it skips.

### Secrets: where each lives

| Secret | Location | Never in |
|---|---|---|
| Supabase publishable/anon key | `.env`, Cloudflare env | (public by design) |
| Supabase service-role / secret key | Supabase platform (auto-injected into functions) | frontend, git |
| DB password, access token | GitHub Actions secrets | frontend, git |
| Gmail app password | Supabase Auth SMTP settings, `supabase secrets` | frontend, git |
| VAPID private key (Phase 4) | `supabase secrets` | frontend, git |

## Known limitations

- iOS push notifications require the app to be added to the Home Screen (iOS 16.4+).
- Supabase free projects pause after a long period of inactivity; regular club use prevents this.
- Messages are stored unencrypted in Postgres (protected by RLS); they are **not** end-to-end encrypted.
