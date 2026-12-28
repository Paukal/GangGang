# GangGang

Private social club app: weekly availability, mood, organizer rotation, events,
pinned events, chat (private 1-to-1 chats with 24 h disappearing messages, private and temporary channels, photos, typing indicators, emoji reactions, @mentions, mark as unread, online status and last active, "seen by"), polls, member profiles with nicknames, and notifications. It replaces the club's Google Sheet.
Mobile-first PWA, installable on Android, iOS and desktop.

- **Frontend:** Angular 21 (standalone, signals, zoneless), Angular Material 3, SCSS, Angular service worker
- **Backend:** Supabase (Postgres + RLS, Auth, Realtime, Storage, Edge Functions, Cron)
- **Hosting:** Cloudflare Workers static assets (frontend), Supabase (backend); free tiers
- **Sign-in:** Google only. Members join through single-use invitation links that any member
  creates and sends from their own Gmail (or shares/copies). The app sends no email.

Architecture, schema and roadmap: [`docs/PLAN.md`](docs/PLAN.md). Conventions: [`CLAUDE.md`](CLAUDE.md).

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Foundation: Google sign-in, invitation links, profiles, members, admin, shell, CI | ✅ done, verified locally |
| 2 | Availability, mood, organizer rotation, weekly automation | ✅ done, verified locally |
| 3 | Events, RSVP, Google Calendar links (Monthly Table later removed; pinned events added) | ✅ done, verified locally |
| 4 | Chat, in-app notifications, Web Push | ✅ done, verified locally (no email: members use push + in-app) |
| 5 | Stabilization: security review, CI end-to-end tests, update prompt, icons | ✅ done; real-device checks: [docs/DEVICE-TESTING.md](docs/DEVICE-TESTING.md) |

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
npm --prefix web start         # app on http://localhost:4200
npm run functions:serve        # Edge Functions (push dispatcher), separate terminal
```
Local push needs `supabase/functions/.env` (copy `.env.example`, fill `VAPID_KEYS` from
`node scripts/gen-vapid.mjs`) and the matching `VAPID_PUBLIC_KEY` in the root `.env`.
The service worker (and so push) only runs in production builds: test push with
`npm --prefix web run build` and a static server, or on the deployed site.

### Demo accounts (local seed)

Locally the sign-in page also shows a **dev-only email/password form** (hidden in
production, where only Google is offered). All passwords: `password123`

| Email | Role |
|---|---|
| `admin@ganggang.local` | admin |
| `aiste@ganggang.local` | member |
| `tomas@ganggang.local` | member |
| `rasa@ganggang.local` | member (paused) |

To try an invitation locally: as any member, open **Profile → Members & invitations**,
create a link, sign out, and open the link. Google isn't configured locally, so use
`supabase/config.jsonc` → `auth.external.google` if you want to try the real Google flow.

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
| `npm run test:e2e` | API end-to-end suites (`tests/e2e/`); run right after `db:reset` |
| `npm run db:types` | regenerate `web/src/app/data/database.types.ts` from the local DB |
| `npx supabase migration new <name>` | create a migration file |
| `npm --prefix web test` / `run lint` / `run format` | unit tests / Prettier check / fix |

### Tests

- **Database (pgTAP)**, `supabase/tests/database/`: permissions, rules and the scheduler,
  each file in a rolled-back transaction.
- **End-to-end**, `tests/e2e/`: the queries the pages make, through the real API,
  realtime and the push dispatcher (with a fake push service that decrypts what it
  receives). The suites expect fresh seed data: `npm run db:reset && npm run test:e2e`.
  Run one suite with e.g. `npm run test:e2e -- chat`.
- **Unit (Vitest)**: `npm --prefix web test`.

CI runs all three on every push.

### App icons

The source is `web/icon-source/icon.svg`. The PNGs in `web/public/icons/` and
`web/public/favicon.ico` are rendered from it at 72–512 px, plus full-bleed `maskable-*`
and `apple-touch-icon.png` variants with the mark inside the safe zone. After changing
the SVG, re-render them with any SVG → PNG tool (e.g. a headless browser screenshot).
The launch splash in `web/src/index.html` holds an inline copy of the same logo (flames
wrapped in animated groups); update it too when the logo changes.
`web/icon-source/badge.svg` → `web/public/icons/badge-96.png` is the notification status-bar
icon: white on transparent (Android uses only its shape; a filled square shows as a white box).

### Without Docker: hosted dev project

Everything also works against a free hosted Supabase **dev** project:

1. Configure it like production (see Deployment), with Site URL `http://localhost:4200`.
2. Point `.env` at it: project URL, publishable key, and `SUPABASE_DB_URL` = the
   "Session pooler" URI.
3. Run `npx supabase link --project-ref <dev-ref>`, then `npm run db:push` and `npm run db:test`.
4. Test invitations with a second Google account.

---

## Deployment

### 1. Supabase (production)

1. Create a project at [supabase.com](https://supabase.com) (region: EU Central/Frankfurt).
2. **Google OAuth client** (Google Cloud Console → APIs & Services):
   - OAuth consent screen: External, app name GangGang, scopes `email`, `profile`, `openid` only.
     Publish it ("In production"); with only these basic scopes no Google review is needed.
   - Credentials → Create OAuth client ID → *Web application*.
     Authorized JavaScript origins: your app URL (e.g. `https://ganggang.<you>.workers.dev`).
     Authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback`.
3. **Auth → Sign In / Providers:**
   - **Google:** enable, paste the client ID and client secret.
   - **Email:** disable (members only use Google).
   - "Allow new users to sign up": **on**. Google needs it to create accounts; a new account
     has no access to anything until it redeems an invitation link (enforced by RLS).
4. **Auth → URL Configuration:** Site URL = your app URL; add
   `https://<your-pages-domain>/**` to Redirect URLs.
5. Push the schema (or let the GitHub Action do it, see below):
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npm run db:push
   ```
6. **Bootstrap the club and first admin** (once):
   - Open the app and **Continue with Google** with your own account. You'll land on
     "No access"; that's expected.
   - Supabase SQL Editor: `select public.bootstrap_club('GangGang', 'you@gmail.com');`
   - Reload the app. Invite everyone else from **Profile → Members & invitations**.
7. **Push notifications** (once):
   - Generate keys locally: `node scripts/gen-vapid.mjs`. It prints `VAPID_PUBLIC_KEY` and
     `VAPID_KEYS`. Keep `VAPID_KEYS` private (it contains the private key).
   - **Edge Functions → Secrets:** add `VAPID_KEYS` (the whole JSON line) and
     `VAPID_SUBJECT` (`mailto:you@gmail.com`).
   - **SQL Editor**, so the database knows where to call the dispatcher:
     `select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');`
   - Add `VAPID_PUBLIC_KEY` as a Cloudflare **build** variable (below) and redeploy.
8. **Calls relay** (once, recommended): calls go phone to phone, but some networks (often
   mobile data) can't reach each other directly, and then Cloudflare's free TURN relay carries
   the call (free up to 1,000 GB a month).
   - Cloudflare dashboard → **Realtime** → **TURN Server** → **Create**. Give it a name
     (e.g. `GangGang calls`). It shows a **Turn Token ID** and an **API Token**: copy both now
     (the API token is shown once).
   - Supabase → **Edge Functions → Secrets**: add `CLOUDFLARE_TURN_KEY_ID` (the token ID) and
     `CLOUDFLARE_TURN_API_TOKEN` (the API token).
   - **Or Metered.ca instead** (free plan ~50 GB a month, no card): create an app, then on its
     **TURN Server** page create a credential. Add its username and password as the secrets
     `METERED_USERNAME` and `METERED_CREDENTIAL`. (If the RTCConfiguration snippet shows a host
     other than `global.relay.metered.ca`, also add `METERED_TURN_HOST` with that host.)
   - Without these, calls still work on most Wi-Fi, but some calls won't connect.

### 2. Cloudflare Workers (frontend)

The frontend is served as a Cloudflare **Worker with static assets** (`web/wrangler.jsonc`;
unknown paths fall back to `index.html`). Create it under Workers & Pages → Create →
import the GitHub repo, then in the Worker's **Settings → Build**:

| Setting | Value |
|---|---|
| Root directory (path) | `web` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |
| Build variable `NODE_VERSION` | `22` |
| Build variable `APP_ENV` | `production` |
| Build variable `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| Build variable `SUPABASE_PUBLISHABLE_KEY` | project's publishable key |
| Build variable `VAPID_PUBLIC_KEY` | public key from `scripts/gen-vapid.mjs` (push) |

The Supabase values must be **build** variables (they're baked in at build time), not
runtime Variables. The Worker name must match `"name"` in `web/wrangler.jsonc`.
Security headers (including the Content-Security-Policy) and service-worker cache
headers are in `web/public/_headers`. If you add a new external service (fonts, images,
APIs), add its origin to the CSP there, or the browser will block it.

### 3. GitHub Actions

- **CI** (`.github/workflows/ci.yml`) on every push/PR: Prettier, unit tests, build,
  migrations + pgTAP tests on a throwaway Supabase stack, `deno check` for functions.
  Cloudflare Workers Builds deploys the frontend on its own on every push to `main`.
- **Deploy Supabase** (`.github/workflows/supabase-deploy.yml`) on `main` when
  `supabase/**` changes. Add repository secrets `SUPABASE_ACCESS_TOKEN`,
  `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`. Without them it skips. It also deploys
  the Edge Functions (`dispatch-push`, and `push-action` for notification buttons; both run
  without a user JWT, see `supabase/config.jsonc`). Locally, restart the stack (`npx supabase
  stop`, `npm run db:start`) after adding a function.

### Secrets: where each lives

| Secret | Location | Never in |
|---|---|---|
| Supabase publishable/anon key | `.env`, Cloudflare build variables | (public by design) |
| Supabase service-role / secret key | Supabase platform (auto-injected into functions) | frontend, git |
| DB password, access token | GitHub Actions secrets | frontend, git |
| Google OAuth client secret | Supabase Auth → Providers → Google | frontend, git |
| VAPID private key (`VAPID_KEYS`) | Supabase → Edge Functions → Secrets | frontend, git |
| Push dispatch secret | Supabase Vault (created by the migration) | anywhere else |
| Calls relay (Cloudflare TURN or Metered API key) | Supabase → Edge Functions → Secrets | frontend, git |

## Known limitations

- iOS push notifications require the app to be added to the Home Screen (iOS 16.4+).
- Supabase free projects pause after a long period of inactivity; regular club use prevents this.
- The app encrypts new chat text, media and locations on the sender’s device. The first signed-in browser sets up the chat key automatically.
  Use **Chat backup** on Home to protect your identity and eligible history with a passkey. Save a private recovery code as a fallback. Sign-out removes local private keys. A new browser can recover eligible backed-up messages using the linked passkey or saved code. Earlier one-use messages without a backup require the receiving browser data. Direct chats need a ready device for each person. Every existing and new chat requires encrypted user messages. Older clients must update before posting. Earlier unencrypted schedules remain available to reschedule.
  Search and previews open locally. Chat previews are on by default. You can hide them per device.
  See [key setup, recovery and rollout](docs/ENCRYPTED-TEXT.md) before deploying.
- Calls: when the app is closed, an incoming call is a notification (tap to answer), not a
  full-screen ringing phone. Up to 8 people, with video for all; quality steps down as people join (everyone connects
  to everyone, so each phone sends its video to each person). Bigger calls would need a media server.
