# GangGang — Architecture & Implementation Plan

Status: **Approved 2026-12-18. Phases 1–5 implemented; real-device checks in docs/DEVICE-TESTING.md**
Date: 2026-12-18

GangGang is a private, mobile-first PWA for managing a small social club (8–20 members),
replacing a Google Sheets workflow: weekly availability, mood, organizer rotation, events,
pinned events, chat and notifications.

---

## 1. Repository inspection

`C:\git\GangGang` is empty and not yet a git repository. Local tooling found:

| Tool | Status |
|---|---|
| Node.js | 22.16.0 (OK for current Angular) |
| npm | 10.9.2 |
| git | 2.56 |
| Angular CLI | not installed globally (will use `npx @angular/cli`) |
| Supabase CLI | not installed (will add as a dev dependency, run via `npx supabase`) |
| Docker | Docker Desktop 29.10 (WSL2), installed 2026-12-18 |

Versions: at scaffold time I will pin the latest **stable** Angular major and its matching
Angular Material / `@angular/pwa`, plus the current `@supabase/supabase-js` v2. All versions
get pinned in `package.json` and recorded in `CLAUDE.md`.

---

## 2. Architecture

```
 ┌──────────────────────────────┐        ┌─────────────────────────────────────────────┐
 │ Angular PWA (Cloudflare Pages)│        │ Supabase                                    │
 │  - standalone components      │  HTTPS │  Auth ── issues JWT                          │
 │  - Signals + RxJS             │───────▶│  PostgREST ── tables & RPC, guarded by RLS   │
 │  - Service Worker (ngsw)      │  WSS   │  Realtime ── chat, live availability         │
 │  - supabase-js (publishable   │◀──────▶│  Storage ── avatars bucket (RLS)             │
 │    key only)                  │        │  Postgres                                    │
 └──────────────┬───────────────┘        │   ├─ SQL functions (business rules, txn)     │
                │ push (VAPID)            │   ├─ pg_cron  ── hourly "scheduler tick"     │
                ▼                         │   └─ pg_net   ── calls Edge Functions        │
        Browser push service              │  Edge Functions (Deno)                       │
                ▲                         │   ├─ dispatch-notifications (push)           │
                └─────────────────────────│   └─ (invites: SQL RPCs, no function needed) │
                                          │                                              │
                                          └───────────────┬─────────────────────────────┘
                                                          ▼
                                          Google OAuth (sign-in only)
```

### Key design decisions

1. **No custom API server.** The frontend talks to Supabase directly. Every table has RLS,
   so the database enforces authorization no matter which client calls it.

2. **Business rules live in Postgres functions; Edge Functions handle secrets and I/O.**
   - Rules that must be transactional and idempotent (create the week, assign the
     organizer, submit availability, cast a vote, post a system message) are
     `SECURITY DEFINER` SQL functions, called over RPC or by cron. Unique constraints make
     them safe to retry.
   - Edge Functions handle anything that needs a secret or an outside call: Web Push (VAPID
     private key) and, later, email.
   - This is a deliberate adjustment to "business logic in Edge Functions": it is simpler,
     transactional, and testable with pgTAP.

3. **Scheduling is time-zone safe.** `pg_cron` runs in UTC, so it calls
   `run_scheduled_jobs()` **hourly**. That function converts `now()` to `Europe/Vilnius`,
   reads the club's configured local schedule from `club_settings`, and runs each due step
   at most once. A step claims its slot by inserting into
   `scheduled_job_runs (club_id, job_key, period_key)` with a unique key and
   `ON CONFLICT DO NOTHING`. Daylight-saving changes therefore need no special handling,
   and a missed hour catches up on the next tick.

4. **Notifications use an outbox.**
   - Business code only inserts rows into `notifications`, one per recipient. Each row has
     a unique `(user_id, dedupe_key)`, so duplicates cannot happen.
   - An insert trigger calls `dispatch-notifications` through `pg_net`. A cron sweep every
     5 minutes retries failures.
   - The dispatcher checks preferences and channel mutes, then sends push to every
     subscription and/or email. It records each attempt in `notification_deliveries`,
     unique per `(notification_id, channel, target)`.
   - Push endpoints that return 404/410 are deleted.

5. **Chat push is not stored as in-app notifications.** Unread counts come from
   `chat_read_states`. Chat pushes are collapsed per channel using the Web Push `topic`
   header (a phone that was offline gets only the latest per channel). Every message
   pushes; the notification list doesn't fill with chat noise because chat isn't stored there.

6. **Weeks are keyed by their Monday** (`week_start date`, in Vilnius local time). All
   instants are stored as `timestamptz`. Dates shown in the UI are formatted in
   Europe/Vilnius.

7. **Single club now, ready for more later.** A `clubs` table exists, and `club_id` is on
   every club-scoped table and in every RLS helper. The MVP seeds exactly one club and has
   no UI for switching clubs.

---

## 3. Database schema (initial migration set)

Conventions: `uuid` PKs (`gen_random_uuid()`), `created_at`/`updated_at timestamptz`,
an `updated_at` trigger, and snake_case names. Enums are Postgres enums. RLS is enabled on
every table.

| Table | Key columns | Constraints / notes |
|---|---|---|
| `clubs` *(added)* | id, name, timezone (`Europe/Vilnius`) | |
| `profiles` | id = `auth.users.id`, first_name, last_name, email, avatar_path, birthday?, theme_pref | Created by a trigger on `auth.users` insert |
| `club_members` | club_id, user_id, role (`admin`/`member`), status (`invited`/`active`/`paused`/`former`), member_since, mood_visible_default | unique (club_id, user_id) |
| `club_settings` | club_id PK, schedule JSON (open / remind / deadline / summary local times), defaults | One row per club |
| `weeks` | club_id, week_start (Monday), opens_at, deadline_at | unique (club_id, week_start) |
| `weekly_availability` | week_id, user_id, day (1–7), state (`available`/`maybe`/`unavailable`) | unique (week_id, user_id, day) |
| `weekly_moods` | week_id, user_id, score (1–5), comment?, is_visible | unique (week_id, user_id) |
| `organizer_rotation` | club_id, user_id, position, eligible | unique (club_id, user_id), unique (club_id, position) |
| `organizer_assignments` | week_id, user_id, source (`rotation`/`override`/`swap`), status (`assigned`/`replacement_requested`/`replaced`), assigned_by? | **unique (week_id)**, so no duplicates |
| `events` | club_id, week_id?, title, description, category (`weekly`/`monthly_table`/`trip`/`other`), starts_at, ends_at, location, organizer_id, host_id?, external_url?, status (`scheduled`/`cancelled`) | index (club_id, starts_at) |
| `event_attendance` | event_id, user_id, rsvp (`attending`/`maybe`/`not_attending`) | unique (event_id, user_id) |
| `discussion_topics` | event_id (monthly_table), proposed_by, title, details, selected bool | |
| `discussion_topic_votes` | topic_id, user_id | unique (topic_id, user_id) |
| `chat_channels` | club_id, slug, name, kind (`public`/`announcements`/`private`), is_archived | unique (club_id, slug) |
| `chat_channel_members` | channel_id, user_id, muted | unique; reserved for private channels and per-user mute |
| `chat_messages` | channel_id, sender_id? (null = system), kind (`user`/`system`), body, payload JSON, edited_at, deleted_at | index (channel_id, created_at desc); soft delete |
| `chat_read_states` | channel_id, user_id, last_read_at | unique (channel_id, user_id) |
| `notifications` | club_id, user_id, category, title, body, url, dedupe_key, read_at | **unique (user_id, dedupe_key)** |
| `notification_preferences` | user_id, category, push bool, email bool, in_app bool | unique (user_id, category) |
| `push_subscriptions` | user_id, endpoint, p256dh, auth, user_agent, last_success_at | unique (endpoint) |
| `notification_deliveries` | notification_id, channel (`push`/`email`), target, status, attempts, last_error | unique (notification_id, channel, target) |
| `scheduled_job_runs` *(added)* | club_id, job_key, period_key, ran_at, result | **unique (club_id, job_key, period_key)**, used for idempotency |

Announcements are messages in the `announcements` chat channel, so no separate table is
needed. Recent announcements on the dashboard are just a query on that channel.

### Organizer rotation algorithm (`assign_organizer(week_id)`)
1. If the week already has an assignment, return it (no-op).
2. Find the most recent earlier assignment with `source = 'rotation'` and take its
   member's `position`.
3. Pick the next row (wrapping around) with `eligible = true` whose member is
   `status = 'active'`.
4. Insert it. The unique `(week_id)` constraint protects against concurrent runs.
   Overrides and swaps don't move the rotation pointer (see Q3).

### RLS strategy
- Helper functions (`STABLE SECURITY DEFINER`, `search_path` pinned):
  `is_club_member(club_id)` checks for an active member;
  `is_club_admin(club_id)`; `is_week_organizer(week_id)`.
- **Read:** active members can read all club-scoped data, with these exceptions:
  - `weekly_moods`: a member sees their own row, plus other rows where
    `is_visible = true`. The group summary comes from an RPC that returns only aggregates,
    so hidden moods still count without being exposed.
  - `notifications`, `notification_preferences`, `push_subscriptions`: own rows only.
  - `notification_deliveries`, `scheduled_job_runs`: no client access at all.
- **Write:**
  - Members can insert and update only their own availability, mood, RSVP, votes, read
    states, preferences and subscriptions, and only while the target week or event is
    open.
  - Events can be inserted by admins, or by the organizer of the event's week. Updates are
    allowed for admins and the event's organizer.
  - Messages: the sender must be the current user and a member of the channel. Only admins
    can post in `announcements`. Members can edit or delete their own messages; admins
    can delete any message.
  - `kind = 'system'` messages can only be written by `SECURITY DEFINER` functions or the
    service role.
  - Rotation, settings and member management are admin-only.
- **Storage:** bucket `avatars`. Anyone in the club can read; a user can write only under
  `avatars/{user_id}/*`.
- **Tests:** pgTAP tests cover each policy, impersonating member, admin, non-member and
  anonymous users.

---

## 4. Directory structure

```
GangGang/
├─ web/                              # Angular app
│  ├─ src/
│  │  ├─ app/
│  │  │  ├─ core/                    # supabase client, auth service, guards, interceptors,
│  │  │  │                           # layout shell (bottom nav / side nav), theme, error handling
│  │  │  ├─ shared/                  # reusable UI (empty/error/loading states, avatar, week picker),
│  │  │  │                           # pipes (vilnius date), utils
│  │  │  ├─ data/                    # generated database.types.ts + thin typed repositories
│  │  │  ├─ features/
│  │  │  │  ├─ auth/                 # login, accept-invite, reset password
│  │  │  │  ├─ dashboard/
│  │  │  │  ├─ availability/         # submission, matrix, mood
│  │  │  │  ├─ rotation/
│  │  │  │  ├─ events/               # list, detail, form, RSVP, calendar link
│  │  │  │  ├─ monthly-table/
│  │  │  │  ├─ chat/
│  │  │  │  ├─ notifications/
│  │  │  │  ├─ members/
│  │  │  │  ├─ profile/              # profile + settings + notification prefs
│  │  │  │  └─ admin/
│  │  │  ├─ app.routes.ts            # lazy feature routes
│  │  │  └─ app.config.ts
│  │  ├─ environments/
│  │  └─ styles/                     # SCSS theme (Material 3 tokens, light/dark)
│  ├─ public/                        # icons, manifest.webmanifest
│  └─ ngsw-config.json
├─ supabase/
│  ├─ config.toml
│  ├─ migrations/                    # timestamped SQL migrations
│  ├─ functions/
│  │  ├─ _shared/                    # cors, supabase admin client, web-push helpers
│  │  ├─ dispatch-notifications/
│  ├─ tests/                         # pgTAP: RLS + rotation + scheduling
│  └─ seed.sql                       # dev seed: one club, channels, demo members
├─ .github/workflows/                # ci.yml (lint, test, build), supabase-deploy.yml
├─ docs/PLAN.md
├─ .env.example
├─ README.md
└─ CLAUDE.md
```

The frontend handles push in the Angular service worker (`ngsw` supports
`notificationclick` → `onActionClick: openWindow/navigateLastFocusedOrOpen`). That way
clicking a notification opens the deep link in `data.url`.

---

## 5. Phased implementation plan

Each phase ends with a working, deployed increment and a short review checkpoint with you.

### Phase 1 — Foundation
1. `git init`, `.gitignore`, `.editorconfig`, README / CLAUDE.md / .env.example.
2. Scaffold the Angular app: strict mode, standalone, SCSS, routing, Angular Material
   (M3 theme, light/dark), `@angular/pwa` (manifest, icons, ngsw).
3. Supabase project link and config. Migration 001 adds the core tables (`clubs`,
   `profiles`, `club_members`, `club_settings`), the RLS helpers and policies, the profile
   trigger and the avatars bucket.
4. Auth: **Google sign-in only** (PKCE), logout, session persistence, `authGuard` /
   `adminGuard`. (Revised 2026-12-18: replaced email/password + invite emails.)
5. Invitations: any active member creates a single-use link (`create_invitation`) and
   sends it from their own Gmail / share sheet / copy. `/invite/:token` previews the
   invitation anonymously and redeems it after Google sign-in (`accept_invitation_token`).
6. Profile page (including avatar upload), member directory, app shell (bottom nav on
   mobile, side nav on desktop), dashboard skeleton.
7. Generated DB types (`supabase gen types`), CI (lint, unit tests, build), Cloudflare
   Pages deploy, and a GitHub Action that pushes migrations and functions.

### Phase 2 — Spreadsheet replacement
1. Migrations for `weeks`, `weekly_availability`, `weekly_moods`, `organizer_rotation`,
   `organizer_assignments` and `scheduled_job_runs`, with their RLS.
2. SQL functions: `ensure_week`, `assign_organizer`, `submit_week(availability[], mood?)`
   (one RPC, one transaction), `week_summary(week_id)` (counts, top days, missing
   members, mood aggregate).
3. Availability screen: one tap per day cycles available → maybe → unavailable, with a
   single submit. Includes the matrix view, top-day highlighting, the missing-members
   list and week navigation. Realtime refreshes the matrix.
4. Rotation screen: current and upcoming organizers, history, admin reorder and override,
   "request replacement" (with "take over" for volunteers, pending Q4).
5. `pg_cron` hourly `run_scheduled_jobs()`: open next week, assign organizer. Notification
   rows are queued here; delivery arrives in Phase 4. Until then they appear in-app only.
6. Dashboard filled in with real data.
7. pgTAP tests for rotation, idempotency, DST boundaries and RLS.

### Phase 3 — Events
1. Migrations for `events`, `event_attendance`, `discussion_topics` and
   `discussion_topic_votes`, with their RLS.
2. Event list (upcoming / past), detail page, create/edit/cancel form and RSVP with
   counts.
3. "Suggest dates" from the week summary, and the Google Calendar template link
   (`calendar.google.com/calendar/render?action=TEMPLATE&text=…&dates=…&details=…&location=…&ctz=Europe/Vilnius`).
4. Monthly Table: an `events.category = 'monthly_table'` view with host/moderator, topic
   submission, voting, selecting topics, and an archive.
5. Event reminders and the Wednesday organizer summary added to the scheduler.

### Phase 4 — Communication
1. Chat migrations, seeded default channels, and RLS.
2. Chat UI: channel list with unread badges, message list (keyset pagination, infinite
   scroll upward), composer, edit/delete, system message styling. Realtime
   `postgres_changes` handles live updates, with reconnect and backfill on resume.
3. System posts from SQL functions: organizer assigned, event created/cancelled, deadline,
   Monthly Table.
4. In-app notification centre (list, mark read, mark all read) and preferences UI per
   category and channel, plus per-channel mute.
5. Web Push: generate VAPID keys, add a subscribe flow (explicit opt-in button required
   for iOS), and store subscriptions. `dispatch-notifications` sends push (email optional, see decision 2), with
   dedupe, cleanup of dead subscriptions and the retry sweep.
6. (Optional) email delivery, if ever needed: one sending account via SMTP or Resend.

### Phase 5 — Stabilization
Broader unit tests (Angular, Vitest/Jasmine per CLI default) and an RLS test sweep; a
security review (policies, function `search_path`, secret handling); Lighthouse/PWA
audit; installation testing on Android Chrome and iOS Safari (16.4+); performance (bundle
budgets, lazy routes); final docs.

---

## 6. Manual setup you will need to do

I'll prepare everything I can in code. These steps need your accounts:

| # | Service | Action |
|---|---|---|
| 1 | GitHub | Create a repository (private) and tell me its URL. |
| 2 | Supabase | Create **two** free projects (`ganggang-dev`, `ganggang-prod`) in an EU region (Frankfurt). Send me the project refs, URL and publishable (anon) key. Keep the secret/service-role key and DB password for CI secrets only. |
| 3 | Supabase | Dashboard → Auth: Google provider on (client ID/secret), Email provider off, sign-ups **on** (needed by Google; RLS keeps uninvited accounts out), Site URL and redirect URLs (Pages URL + `http://localhost:4200`). |
| 4 | Supabase | Database → Extensions: enable `pg_cron` and `pg_net` (migrations will also try). |
| 5 | Google Cloud | OAuth consent screen (basic scopes) + Web OAuth client; redirect URI `https://<ref>.supabase.co/auth/v1/callback`. |
| 6 | VAPID | I generate the key pair (`npx web-push generate-vapid-keys`). The public key goes into frontend config; the private key goes into Supabase function secrets. |
| 7 | Cloudflare | Create a Pages project connected to the GitHub repo. Build command, output dir and env vars will be documented in the README. |
| 8 | GitHub Actions secrets | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF` (prod/dev). |
| 9 | Supabase function secrets | `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`, `APP_URL`. |

### Known platform constraints
- **iOS push** works only after the PWA is added to the Home Screen (iOS 16.4+), and
  permission must be requested from a user tap.
- **Supabase free tier** pauses projects after a period with no activity. Weekly club
  usage should prevent this, but it is worth knowing.
- **Supabase Realtime and the database** on the free tier are more than enough for 20
  members.

---

## 7. Decisions (2026-12-18)

| # | Topic | Decision |
|---|---|---|
| 1 | Local dev | Docker Desktop + local Supabase stack (works after WSL2 install). pgTAP via `scripts/db-test.mjs` (Node `pg`) works locally or against a hosted dev project; CI runs a clean throwaway stack. Hosted *prod* project for deploys. |
| 2 | Email / sign-in | **Google sign-in only; the app sends no email.** (Revised 2026-12-18, replacing Gmail SMTP.) Members invite people with single-use links (14 days) sent from their own Gmail, share sheet or copy. Reminders in Phase 4 go via push + in-app; email can be added later with one sending account. Supabase's built-in mailer is not used. |
| — | Angular version | **Angular 21** (LTS) because local Node is 22.16 and Angular 22 needs ≥ 22.22.3. Upgrade with `ng update` once Node is updated. |
| 3 | Overridden turns | Rotation pointer follows rotation-sourced assignments only; overridden member does **not** get a make-up turn. |
| 4 | Replacement | Any active member can "take over" a replacement-requested week; admins can always reassign. |
| 5 | Availability | Whole-day granularity: available / maybe / unavailable. |
| 6 | Language | English UI, i18n-ready (Angular `$localize`-friendly strings), Lithuanian later. |
| 7 | Schedule | Open **Monday 00:00**; reminders Mon 18:00 and Tue 12:00; deadline Tue 20:00; organizer summary Wed 10:00 (all Europe/Vilnius, configurable). Organizer for week W is assigned when week W opens (Mon 00:00). |
| 8 | Event creation | Current week's organizer creates weekly events; admins create anything and assign Monthly Table hosts. |
| 9 | Statuses | `invited` / `active` / `paused` (no rotation, no reminders) / `former` (soft-removed; history kept). |
| 10 | Mood visibility | Visible by default; member can toggle per submission; default stored on membership. |
| 11 | Upcoming organizers | Persisted only when a week opens; "coming up" is a projection (`preview_rotation`), so overrides/pauses are reflected automatically. |
| 12 | Notifications table | Created in Phase 2 so scheduled steps can queue rows now (dedupe on `(user_id, dedupe_key)`); in-app UI, push and email delivery arrive in Phase 4. |
| 13 | Availability writes | Only via `submit_week` RPC (full 7 days + optional mood, atomic). Editable until the week ends; deadline drives reminders only. |
| 14 | Scheduler cadence | pg_cron every 15 min → `run_scheduled_jobs()`; steps idempotent via `scheduled_job_runs`; reminders skipped once the deadline has passed. |
| 15 | Who can invite | Any **active** member (max 20 open links each); inviter or admin can revoke. Admins still remove members. |
| 16 | Sign-ups | Auth sign-ups on (Google creates accounts). Accounts without a membership see "No access" and RLS returns nothing. Local dev keeps seeded email/password demo accounts; the form is hidden unless `APP_ENV=local`. |
| 17 | Event writes | RPC-only (`create_event`, `update_event`, `cancel_event`, `set_rsvp`, topic RPCs); clients have SELECT only. `create_event` takes a client `request_id` (unique) so a double submit creates one event. |
| 18 | Event week | Events store `week_start` (club-local Monday of `starts_at`) instead of `week_id`, so future events don't force week rows (and organizer assignment) to exist early. |
| 19 | Event rights | Admins: anything. Week organizer: non-Monthly-Table events starting in their week; organizer attends by default. Monthly Table host can edit it and select topics. Paused members can RSVP. |
| 20 | Event notifications | New → all active members except creator; time/place change and cancellation → active members except creator and those who declined; reminder ~24 h before → attending/maybe; Monthly Table topic call ~3 days before; organizer nudge at summary time when the week has no event. |
| 21 | Topics | Up to 5 suggestions per member per Monthly Table; suggesting counts as a vote; voting closes when the event starts; host/admin selects topics (archive shows selected ones). |
| 22 | Chat channels | All channels are club-wide (no per-channel membership yet); `chat_channel_members` only stores mute. Defaults: General, Weekly gatherings, Monthly Table, Trips & activities, Announcements (admin-only posting). Admins create/archive others. Deleting keeps a "Message deleted" stub. Ordinary messages are readable by the backend. See decision 91 for optional encrypted text. |
| 23 | System posts | Event created/cancelled/moved → the category's channel; organizer assigned/replaced/needs replacement → Weekly gatherings; availability deadline → Weekly gatherings. Written by triggers, so they happen whatever path changed the data. |
| 24 | Push delivery | Outbox table `notification_deliveries`, one row per user per notification or chat message, filled by triggers. A statement trigger pokes the `dispatch-push` Edge Function via `pg_net`, plus a once-a-minute cron sweep for retries. The function claims rows with a Vault secret (it holds no DB credentials beyond the platform's service key), sends Web Push (VAPID, `@negrel/webpush`), removes subscriptions that return 404/410, and retries others up to 5 times. |
| 25 | Chat push rules | Only user messages (not system posts); not to the sender, muted channels, paused members, or people who read the channel in the last 30 s (they're looking at it). Every message pushes (changed 2026-12-18, decision 39). Announcements notify via the notification list (and push from there). Chat messages are not copied into the notification list; chat unread counts live in the Chat tab. |
| 26 | Notification preferences | Per category: in-app and push switches (default both on). Both off → not stored; in-app off → stored already read (still pushed if push is on). |
| 27 | Email | Not sent. Supabase's built-in SMTP is left for auth only; members get push + in-app. Can be added later via an SMTP sender in the dispatcher. |
| 28 | Security headers | Strict CSP: scripts only from the site; styles also inline (Angular Material); connections only to Supabase and Google Fonts; images also from Google profile photos. Critical-CSS inlining is off because its `onload` handler is an inline script. |
| 29 | Admin safety | A club always keeps at least one active admin (trigger). Schedule settings are validated server-side. Profile photo paths must point into the member's own folder. Roles are fixed: nobody can change a role through the app or API (see 32). |
| 30 | App updates | The app checks for a new deployment when it comes to the foreground and every 30 min, and offers "Reload"; no forced reloads. |
| 31 | Test layers | pgTAP for rules and permissions; API end-to-end suites (`tests/e2e/`) for the pages' queries, realtime and push; Vitest for pure helpers. All run in CI. Browser UI tests weren't added (they'd need a browser dependency); layout was checked manually at 320–1280 px. |
| 32 | One admin | The club has a single admin (set by `bootstrap_club`). The app has no "make admin" option and `club_members.role` isn't writable through the API. A second admin, if ever needed, is made in the Supabase SQL Editor: `update public.club_members set role = 'admin' where user_id = (select id from public.profiles where email = '…');` |
| 33 | Naming | The weekly get-together is called a **meet** ("Weekly meet" event type, "Meet" chat channel). |
| 34 | Monthly Table removed | Replaces the Monthly Table parts of 8, 17 (topic RPCs), 19 (host part), 20 (topic call), 21 and the Monthly Table channel in 22. No Monthly Table category, hosts, discussion topics or archive. Existing Monthly Table events became "Other" events; the channel was deleted if it had only automatic posts, otherwise archived. The `monthly_table` enum value and `host_id` column remain (constraints keep them unused) to avoid rebuilding dependent functions. |
| 35 | Pinned events | Admins tick "Pinned event" when creating or editing an event. Pinned events that haven't finished appear at the top of Home under "Upcoming events" (that section shows only pinned events). Pinning goes through the admin-only `set_event_pinned` RPC; `pinned` isn't writable directly. |
| 36 | Polls | Polls live in a chat channel (pinned above the message box until resolved; one open poll shows expanded, several start collapsed) or on an event page. Always multiple choice; any member can add options (max 20) and change votes; everyone sees who voted. Optional deadline: a cron sweep closes due polls every minute. The creator or an admin resolves or deletes. Chat polls post "started a poll" and "Poll closed: … → winner" messages; event polls don't post to chat. Chat polls: anyone who can post in the channel; event polls: the event's organizer or an admin. New polls notify (category `poll`), skipping muted channels. Writes are RPC-only (`create_poll`, `add_poll_option`, `set_poll_vote`, `resolve_poll`, `delete_poll`). |
| 37 | Member profiles and nicknames | Tapping a member (Members list, chat sender, event attendee) opens `/members/<id>`: name, nickname, email, birthday, member since, role/status. Every profile has an optional nickname (max 40) that any fellow club member can set or clear via `set_nickname` (direct column writes stay blocked). Wherever a name is shown the nickname wins: `displayName()` = nickname or "First Last"; `shortName()` = nickname or first name. Server-generated texts (chat posts, push titles, previews, poll and organizer messages, the "not answered" list) use `member_short_name` / `member_full_name`. |
| 38 | Chat reactions | One emoji reaction per person per message (a new one replaces it; tapping yours removes it), on user and automatic messages. Long-press (touch) / right-click or the hover button (desktop) opens a bottom sheet: 6 quick emoji, "+" for the full picker (`emoji-picker-element`, lazy-loaded; its emoji list is served from our own `/emoji/data.json`, so no CSP change), who reacted, and Copy / Edit / Delete. Removal sets `emoji = null` so every change is an INSERT/UPDATE that Realtime can filter by channel. The author gets one notification per reacting person (category `reaction`, push + in-app, switchable), skipped if they muted the channel. Writes only via `set_reaction`. |
| 39 | Push on every chat message | The 3-minute per-channel throttle is gone and the "recently read" window is 30 s instead of 2 min, so every message alerts, like Messenger. Each channel keeps one notification on the phone that is replaced and alerts again (`tag` + `renotify`, `vibrate` on Android). Settings has "Send test notification" (`send_test_push`) to check a device end to end. |
| 40 | Chat photos | Up to 2 photos per message, text optional (caption). The phone shrinks them (longest side 1600 px, WebP/JPEG) before upload to the private `chat-photos` bucket at `{club}/{channel}/{user}/{file}`; club members read via signed URLs, uploads only into your own folder of an unarchived channel (`can_access_chat_photo`). `send_message` takes `p_photos` and checks each file exists in the sender's folder. Pushes/previews say "📷 Photo". Tap opens a full-screen viewer. Media is kept forever; when the 1 GB free storage fills up, move to the paid plan (decision by the owner). Deleting your own message also deletes its files. Videos: not supported. |
| 41 | Typing indicator | Realtime Broadcast on private topics `typing:{channel_id}`; policies on `realtime.messages` (`can_use_typing_topic`) limit it to club members. Nothing is stored. Sent at most every 2.5 s while typing; others show the typer's small avatar with three bouncing dots for 4 s after the last signal, or until their message arrives. |
| 42 | Private channels | Any active member can create channels (paused members can't). A channel is for everyone or for selected members (`chat_channels.visibility`, `chat_channel_members.is_member`); the creator is always in. `can_see_channel` replaces club membership in every chat rule: channel list, messages, reactions, chat polls, photos, typing, read/mute, and who gets pushes and poll/reaction notices (`channel_audience`). Admins see every channel but get pushes only from private ones they're picked for, and private channels they're not in don't count as unread. Admins and the creator change members (removed people lose the history too), visibility, name and archiving. General, Meet, Trips and activities and Announcements always stay for everyone and permanent (trigger + checks). New members join only "everyone" channels. |
| 43 | Temporary channels | Optional "deleted after N days" (1–365, from creation or from the last change). Admins and the creator can extend it or make it permanent. A cron job (`run_channel_expiry`, every 15 min) posts a notice a day before and then deletes the channel with its messages, reactions and polls. The database may not delete stored files, so photo paths go to `storage_cleanup` and `dispatch-push` removes them through the Storage API. |
| 44 | Online status | "Online" = the app is open and on screen. Realtime Presence on the private topic `presence:{club_id}` (club members only, `can_use_presence_topic`); the app tracks itself while visible and untracks when hidden; dropped connections leave within ~30 s. Nothing about "online now" is stored. `profiles.last_seen_at` is bumped (`touch_last_seen`) on open, every 4 min while visible and when hidden, for "Active 15 min ago" on profiles and the Members list. Green/grey dots on avatars in chat, Members, profiles and people lists; the channel header shows who's online among people who can see the channel (tap for the list). No setting to hide your status yet. |
| 45 | "Seen by" | Members of a channel can read each other's `chat_read_states` (when each person last read it; already used for unread counts), live via Realtime. Under each message: small pictures of the people whose latest seen message it is (not you, not its author), max 5 then "+N"; tap for the list. No opt-out (like Messenger group chats). |
| 46 | Private chats | 1-to-1 chats between members, started with "Message" on a profile (`open_direct_chat`; one chat per pair via `direct_key`). Built as `chat_channels.kind = 'direct'` with two members, so photos, reactions, typing, "seen by", online dots and pushes work as in channels. Truly private: admins can't see or open them (owner's decision), and they can't be changed; no polls. Every message is deleted 24 h after it's sent (`expire_direct_messages`, every 5 min; photo files via `storage_cleanup`); the app also hides older ones immediately. The Chat tab lists private chats that still have messages, under "Private chats". |
| 47 | Home | "Organizer this week" shows the online dot and opens their profile; "Group mood" lists every visible mood comment under the average. The Chat tab starts with an "Online now" row. |
| 48 | Mood comment likes | Home's Group mood shows "Top comments": every visible mood comment with a 👍 like button and count, most liked first (then by mood). One like per person per comment, not your own (`set_mood_like`, table `mood_comment_likes`). Likes reset when the author changes the comment or hides their mood. |
| 49 | Chat list "seen by" | `chat_overview.last_message.seen_by`: members (not you, not the author, only people in the channel) whose read time is at or after the last message; the Chat tab shows up to 3 small pictures + "+N". Updates when the list refreshes (opening the tab, new messages). |
| 50 | Mark as unread | Channel ⋮ menu and long-press (right-click on desktop) in the Chat tab: "Mark as unread" / "Mark as read", plus mute. `chat_read_states.marked_unread` (not readable by clients, so others' "seen by" is unchanged) makes the channel count as 1 unread until you open it or post (`mark_channel_unread`). |
| 51 | @mentions | Typing "@" in a channel (not private chats) lists active members who can see it; the pick inserts "@Nickname/first name" and is shown in bold. `chat_messages.mentions` (max 20, kept only for people in the channel); mentioned people get a "mention" notification + push even if the channel is muted, instead of the ordinary chat push. New "Mentions of me" setting. |
| 52 | Offline time | Instead of the grey dot, pictures of offline members show "5m", "6h", "2d" (pictures 28 px and larger; smaller ones keep the dot). Text says "Active 5 minutes ago" / "Active 3 hours ago" / "Active 2 days ago"; private chat headers show it under the name, and the 24 h note moved to the top of the conversation. |
| 53 | Chat extras | Double-tap (or double-click) a message toggles your ❤️, with a short heart burst. ":D" becomes 😆 while typing (when followed by a space or punctuation) and at the end of a sent message. Chat wallpaper per device (Profile → Appearance): Plain, Paint (brush strokes and splashes, CSS masks in theme colours), Aurora (soft corner glows). |
| 54 | Composer + photo reactions | Sending keeps the focus (and phone keyboard) in the message box. Unsent text is kept per chat on the device (`localStorage gg-draft:<channel>`) until sent. Profile photos: tap → full screen with emoji reactions (tap = 👍, long-press or the ☺+ button = the chat's reaction row and any emoji; one each, not your own) and comments (author, photo owner or admin can delete); "😂👍 3 💬 2" under the name on profiles. Stored per photo (`profile_photo_reactions/comments`; reactions replaced the first "likes" version in migration 20261219120000, keyed by avatar path or Google URL, set on the server), so a new photo starts fresh. Owner gets a "photo" notification once per person. Status-bar notification icon: white "GG" on transparent (`icons/badge-96.png`). |
| 55 | App wallpaper | Same three choices as the chat (Plain, Paint, Aurora), set separately in Profile → Appearance and saved per device (`gg-app-wallpaper`). Drawn behind every page as fixed `html::before/::after` layers (top bar, bottom nav and cards stay solid); app paint is a bit softer than chat paint. |
| 56 | Previews and counts | Private chats in the Chat tab: when a reaction is newer than the last message, the preview says "Reacted 😂 to your message" / "You reacted 😂 to their message" (`chat_overview.last_reaction`, refreshed live on `chat_reactions`). Profile photo counts always show when there's a photo, "0 0" included. |
| 57 | Logo on fire, splash, notification texts | Logo: same violet "GG" with flames behind the letters, in every icon size, maskable, Apple, favicon and the status-bar badge (white flame + GG). Installed app (standalone only) opens with an inline splash in `index.html`: flames ignite and flicker ~1.2 s, then `main.ts` fades it out (timed from the splash's own animation; reduced motion = still logo). Manifest `background_color` is the splash violet so the system launch screen matches. Notifications say who did what: "Tomas wrote you" / "Tomas wrote in General", "Tomas reacted 😂 to your message (in General)" with the message as body, "Aistė took over organizing…", new/cancelled events name the organizer/canceller. |
| 58 | Top-bar logo | The top bar shows the fire logo (`shared/ui/logo.ts`, same art as the icon) instead of the club name; it still links home (labelled "<club>, home"), and tapping it plays a ~0.9 s flare (flames shoot up and flicker, logo wobbles); reduced motion = no animation. |
| 59 | Members from Chat | The Chat tab has a Members button (`/chat/members/all`, the Members page with route data `chat`): same list without the invite panel, each row opens the profile and has a Message button (not for yourself or paused members) that opens the private chat. Home cards: header icons and card links line up with the card content. |
| 60 | Composer | Message box is 40px tall like the buttons and grows with the text. While typing, the photo/poll buttons fold into one ">" button (opens them again; folds back on the next keystroke). With nothing typed, Send becomes a quick-emoji button: one tap sends it, long-press picks another (reaction row or full picker); default 👍, saved per device (`gg-quick-emoji`). The "21m" label on pictures is hidden where an "Active … ago" line sits next to them (private chat header, organizer card, profiles, member lists). |
| 61 | Big emoji | Hold the quick-emoji button: it inflates above the button (up to ~3×, wobbling, a buzz at each step) and letting go sends it at size 1–3; sliding off cancels; a tap still sends it normally. Stored as `chat_messages.emoji_size`, set only by `send_big_emoji` through a transaction-local setting read by a BEFORE INSERT trigger (arrives big in one realtime event); editing clears it. Shown without a bubble at 48/72/104px, popping in like a balloon for people watching. Changing the quick emoji moved to the channel ⋮ menu ("Quick emoji"). |
| 62 | Notification upgrades | **Badge:** each push carries the unread count (`badge_count`: unread notifications + Chat-tab unread), set on the app icon by `web/public/sw.js` (wraps `ngsw-worker.js`); the open app keeps it in step. **Quiet hours** (`push_settings`, `set_quiet_hours`): deliveries made in them are `held` (mentions optional), and `push_sweep` folds them into one "While you were asleep" digest when they end. **Buttons** (Android): chat 👍 / Mark read, events Going / Can't go, availability Open; tokens (`push_action_tokens`, hashed, 7 days) run through the `push-action` Edge Function, which runs the member's own function as them. **Reminders:** "Are you coming?" 2 days before (no RSVP only), "Today" at 09:00 (or 2 h before), "Poll closes soon" 2 h before (non-voters); birthdays and membership anniversaries at 09:00 (notify + post in General). **Staying subscribed:** every app open re-subscribes silently if allowed, and a pop-up asks (or explains how to unblock / install on iPhone) until notifications are on. **Offline sending:** text messages wait ("Waiting for connection") and send themselves; kept in `gg-outbox` until the server has them. **Cleanup** (daily): read notifications > 90 days, deliveries > 7 days, expired tokens, orphaned chat photos. |
| 63 | Versioning | Semantic versions (`MAJOR.MINOR.PATCH`), started at 4.0.0. The version lives in `web/package.json`; `CHANGELOG.md` collects member-facing lines under "Unreleased" (Claude adds them). `npm run release patch\|minor\|major\|x.y.z` (`scripts/release.mjs`) bumps package + lockfile and moves the lines under "## x.y.z · date"; it never commits. The build stamps version, commit and date into the app (`set-env.mjs`) and writes `public/version.json` (gitignored) with recent changelog. The app shows "GangGang x.y.z · date · commit" in Profile, "GangGang x.y.z is available" in the update prompt, and a one-time "What's new" pop-up after an update. `.github/workflows/release.yml` tags `vX.Y.Z` and publishes a GitHub release when a push to main carries a new version. |
| 64 | Missed messages | Pushes are kept 3 days by the push services (TTL, was 24 h); the per-chat topic means a phone back online gets one per chat. Safety net: `run_missed_messages` (from `run_scheduled_jobs`, once a day from 18:00 club time via `claim_job`) sends one push to active members not seen for 24 h (`profiles.last_seen_at`) with unread chats, counted as their Chat tab does (not muted / archived / hidden): "You missed 12 messages · In General, Meet and from Tomas", opens `/chat`. Category `missed_messages` (push only) has its own switch; quiet hours still apply. |
| 65 | Chat previews + Media | `chat_overview` adds `last_message.sender_id` (list shows "You: …") and `last_reaction.own_message` ("You reacted 😂 to your own message" / "Reacted 😂 to their own message"). Channel ⋮ → **Media**: grid of the chat's photos, newest first, 30 at a time, tap for full screen; reads `chat_messages.photos` under the existing message RLS, no new table. |
| 66 | Short videos | Clips up to 5 s, in the same `chat-photos` bucket and `photos` list as photos: `{kind:'video', path, w, h, duration, poster}`; at most 2 items, 1 video per message (`send_message` checks extension, duration ≤ 6 s, inline `poster` data URL ≤ 40 kB). The poster is stored in the message so file cleanup stays one-file-per-entry. The app re-records clips at ≤1280 px / 2 Mbit/s with canvas + MediaRecorder (MP4 preferred, WebM fallback), cutting to the first 5 s; small MP4s ≤ 3 MB go as they are. Message bar: Gallery (photos + videos) and an in-app Camera (getUserMedia: tap = photo, hold = video, auto-stop at 5 s). `_headers`: camera/microphone allowed for self, `media-src` adds Supabase. Previews say "🎥 Video". |
| 67 | Voice messages | Recorded in the app with `MediaRecorder` (AAC/MP4 first so iPhones play it; WebM/Opus fallback), mono ~48 kbit/s, up to 2 min (~0.7 MB). Stored like photos/videos: same `chat-photos` bucket and `photos` list, `{kind:'audio', path, duration, peaks}`; `peaks` is a 40-digit waveform (0–9) recorded from the mic level. A voice message is alone in its message; `send_message` checks length, digits and the upload path. Previews/pushes say "🎤 Voice message"; voice isn't listed in Media. |
| 68 | Latest activity | `club_activity` feed on Home, written only by `security definer` triggers: profile photo changed (latest per hour), comment on someone else's profile photo, and shared moods (one per person per week; hiding a mood removes it). Members read their club's rows; no client writes. Daily cleanup keeps 30 days. Other actions are deliberately not tracked. |
| 69 | Forwarding | Long-press → Forward opens a picker (channels you can post in, excluding archived and, for members, Announcements; plus people, which opens/uses your private chat). The app copies photos/videos/voice into the target chat's own storage folder and sends through `send_message` (same checks) with `p_forwarded = true` → `chat_messages.forwarded`, shown as a "Forwarded" label. Forwarding a disappearing message (private chat or temporary channel) into a permanent channel asks for confirmation first. |
| 70 | Location sharing | `chat_messages.location` `{lat, lng, acc, at}` + `live_until`. `send_location` (same posting rules as `send_message`; 15/60 min live; starting a live share ends your others), `update_live_location` (sender only, while live), `stop_live_location`. The app (`LiveLocationService`, root) watches the position while open and sends at most every 10 s (sooner only after 15 m of movement, at least every 60 s); it resumes on app start. Phones pause web apps in the background, so the pin waits there; the card shows "Updated … ago". Map: OpenStreetMap tiles (no key; credited on the card; `img-src` allows `tile.openstreetmap.org`), "Open in Maps" = Google Maps link. `Permissions-Policy: geolocation=(self)`. Forwarding a location sends a plain spot. Message bar: ＋ menu (poll, location), camera, gallery, mic. |
| 71 | Club emoji | `club_emoji` (club, unique `name` `[a-z0-9_]{2,32}`, `path`, `animated`, `created_by`); private `club-emoji` bucket, folder per club (members upload/read). `add_club_emoji` checks membership, name, that you uploaded the file, and the 50 limit (club row locked); `delete_club_emoji` = creator or admin, file queued in `storage_cleanup`. Static images are shrunk in the app to 128 px WebP (PNG on Safari); GIFs are kept as they are (≤ 1 MB) so they stay animated. Used as `:name:` in message text (rendered as pictures; 1–3 only → big) and as reactions: `is_reaction_emoji` accepts `:name:` from a club you're in, for chat and profile-photo reactions. Signed links for all club emoji are fetched once per session (`ClubEmojiService`); the reaction picker lists them under "Club". A removed emoji leaves its `:name:` text behind. |
| 72 | Future weeks | Availability can be filled in for any future week (no limit): `ensure_future_week` creates a week on request (members, Mondays from this week on); `submit_week` only locks weeks that are over and keeps mood only once a week has started. The Monday "availability is open" push skips members who already answered that week. The page offers "Same as this week" on future weeks. Also: the newest message from someone else, with no reactions yet, keeps its ☺+ button faintly visible (touch screens too). |
| 73 | Calls | Voice/video calls over WebRTC, browser to browser ("mesh"; video ≤ 4 people, voice ≤ 8). `calls` + `call_participants` (read: can see the chat; writes only via `start_call` / `join_call` / `leave_call(decline)` / `call_heartbeat`). One active call per chat (partial unique index). Ringing = `call` notifications to the chat audience (push link `/chat/<slug>?call=<id>`; `dispatch-push` gives ringing pushes a 60 s TTL, long vibration, requireInteraction). `settle_call` ends a call when nobody's left, when one side of a private call hangs up or declines, or after 60 s unanswered ("Missed call" + notification), and posts the chat note; `sweep_calls` (every minute) drops participants silent for 60 s. Offers/answers/ICE go over private Realtime topic `call:<id>` (`can_use_call_topic`). TURN via Edge Function `call-ice`: Cloudflare (secrets `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN`; needs a card on file) or Metered.ca free plan (fixed credential `METERED_USERNAME` / `METERED_CREDENTIAL` [+ `METERED_TURN_HOST`], or `METERED_DOMAIN` + `METERED_API_KEY`); falls back to STUN only. Client: `CallService` (perfect-negotiation offers from people already in the call to each newcomer, ICE restart on failure, wake lock), `Ringer` (Web Audio tones), full-screen `CallScreen` / `IncomingCall` in the shell; group calls show a banner, not a ringtone. |
| 74 | Favourite reactions, call reactions | Reaction row = your 6 most-used reactions on this device (`reaction-favorites.ts`: use count fading over weeks, defaults fill the rest; removed club emoji skipped). In calls, ☺ sends an emoji over the call topic (`react` signal, ≤ 6/s) that floats up on everyone's screen (global `gg-float-up`; with Reduce motion it just shows). `club_emoji` is in Realtime so new emoji reach everyone live; `send_big_emoji` accepts the chat club's `:name:` emoji. |
| 75 | Video for 8 | Video allowed for the whole call (8 max). Each phone's sent video steps down by call size via `RTCRtpSender.setParameters` (2: full 640×480/24 fps/0.8 Mbit/s; 3–4: ÷1.5/20 fps/0.5; 5–6: ÷2.5/15 fps/0.26; 7–8: ÷4/12 fps/0.12), keeping upload ≈ 1–1.5 Mbit/s. Re-applied when someone joins/leaves, after renegotiation and on camera switch. More people = more relay data (each copy is relayed separately). |
| 76 | Replies | Chat: `chat_messages.reply_to` (same chat, `on delete set null`); `send_message` gains `p_reply_to`; the replied-to person gets a `mention`-category notification ("X replied to you"), even in a muted chat, and the ordinary message push skips them. The app quotes the original (fetching older ones by id) and jumps to it. Photo comments: `reply_to` (one level; replies to replies join the thread, `on delete cascade`) and `profile_photo_comment_likes` (not your own); authors are notified. |
| 77 | I'm out / I'm free | `out_statuses` (mode out/free, note ≤ 140, optional photo, until = 1/2/4 h or tonight → 04:00 club time) + `out_responses` (coming/cant). `start_out` ends my previous one, posts in Meet (General fallback) through `send_message` (photo checked there; `gg.out_status` setting stops the duplicate chat push) and pushes everyone else in the club (category `spontaneous`, at most once per person per 2 h; also to people unavailable today). "I'm coming" notifies the poster. Expiry is by `until` (no cron). App: Home row (+ / statuses), full-screen story viewer (`/?out=<id>` from pushes), coloured ring on avatars (`storyOf`, defaults to `presenceOf`). |
| 78 | Drunk-o-meter, channel photos, reactions pill, story-first taps, reaction activity | `out_statuses.tipsy` 0–100 (null = none): `start_out` gains `p_tipsy`, `set_out_tipsy` (poster only, no push). The story shows it with a club emoji picked by a stable hash of status id + level (fallback: plain emoji per level). `chat_channels.photo_path` (file in the uploader's avatars folder, readable by fellow members) set by any active member who can see the channel through `set_channel_photo`; not on 1-to-1 chats. Reactions under a message: one pill; tap opens who-reacted sheet, your own row removes yours (double-tap ❤️ still toggles). A tap on someone's picture opens their unseen story first (per session), then the profile/photo. `club_activity.kind` gains `photo_reaction` (+ `emoji`), one line per person per photo, removed when the reaction is taken back. |
| 79 | Picture taps, mood comment reactions | A tap on someone's picture opens their active story (`StoryTap` directive on the avatar, stops the surrounding link); no story → the old behaviour (profile). Names always go to the profile. Profile photo with a story: menu View story / View profile photo. Story header links to the profile. Home reuses the Chat tab's "Around now" row. `mood_comment_likes.emoji` (default 👍 for old likes) + `set_mood_reaction` (one each, any emoji incl. club emoji); Top comments reuse the message reaction sheet. |
| 80 | Speed | Icon font subset via Google Fonts `icon_names` (generated by `web/scripts/icons.mjs` from `material-symbols.txt`, checked in `lint`): 465 KB → ~22 KB. Router `PreloadAllModules`. `MembersData.list` shares one roster request for 30 s (admin page fetches fresh, nickname change invalidates). Avatar signed URLs batched (`createSignedUrls`) and kept on the device until shortly before they expire (3-day links), so pictures come from the browser cache. Home uses `home_week(club)` (security invoker, one request instead of ensure + 6). |
| 81 | Ease of use | `home_week` also returns `rsvp_pending`, `polls_pending`, `can_repeat`, `birthdays` (Home "Your turn" card). `repeat_last_week(week)` copies days, never moods (also a push button, `repeat_week` token). `search_messages` is security invoker (RLS decides what's found; `%`/`_` escaped; ≥ 2 chars; 50 newest). Pins: `chat_messages.pinned_at/pinned_by`, `set_message_pin`, any member, max 5 per chat (oldest drops). Undo: `NotifyService.undoable` (already done, Undo reverses) and `deferred` (commit after 5 s or when the app goes to the background); stories use `reopen_out` (owner, within 5 min). Chat pushes stack per chat tag with an unread count. Share target: `sw.js` answers POST `/share-target` before ngsw, stores in the `gg-share` cache, `/share` picks a chat. Pull-to-refresh re-creates the routed page (off in chats). Text size scales the root font (tokens are rem). Welcome once per phone for members who joined in the last 14 days. |
| 82 | Self-destructing messages, Home's week event | `chat_messages.expires_at`; `send_message(..., p_expires_in)` accepts only 60/300/3600/86400 s; `expire_timed_messages()` every minute deletes them (files queued in `storage_cleanup`), the app hides them at the second. `message_preview` returns "⏱ Self-destructing message" (pushes, previews). Not pinnable, not forwardable. The timer stays on for a chat until turned off (not saved). Home's Upcoming events: `thisWeek` (scheduled events with this `week_start`) above the pinned ones, without duplicates. |
| 83 | Day-before reminder, availability calendar | `run_event_jobs` 1b: "Tomorrow: …" at 18:00 club time the day before (`event_eve_reminder`), to active members except `not_attending`; skipped if the event was created after that time. Home shows the next event today/tomorrow (`events.between`) with Going/Can't, and leaves it out of "Your turn". Push vibration `[90, 70, 90]` (Android 8+ may use Chrome's channel setting instead). Stories reload on visibility/online/realtime re-subscribe and pull-to-refresh. Availability `?view=calendar`: month grid from `weeks` + nested `weekly_availability`; `set_my_day(club, date, state)` saves one day (creates the week, locks past weeks, never touches moods). |
| 84 | Member scores, check-ins | `points_ledger` (auto + admin rows with reason, never overwritten); `club_scores()` = 10·attended + 20·organized − 20·failed, clamped ≥ 0. Attendance = `event_checkins` (self "I'm here" from start−1h to end+1h, or organizer `confirm_attendance`, final); auto-settles at end+48h. Week organized if the assignee's event had ≥ 2 other check-ins; settled closes_at+3d by `run_score_jobs`. Counting starts at `club_settings.scores_since`. No top bar: logo + bell on Home, notifications badge on the Profile tab. |
| 85 | Organizer skip, fair weeks | "Can't organize" offers the week to the next in rotation (`organizer_offers`, one open at a time, passes on after a no or 24 h). Taker organizes; the skipper takes the taker's next turn (`skipped_by`/`swap_settled`, applied in `assign_organizer`). `organizer_excused()`: organizer filled in the week and on all their free/maybe days < 3 other active members were free. Excused or unanswered skip + no meet → no score row and the organizer keeps the turn (`kept_turn`, once in a row). Phone pushes show club emoji as “name”. |
| 86 | Leaderboard | `club_leaderboard(club, 'all'\|'month'\|'week')`: points never reset; a period counts ledger rows by the event day, week or (admin) creation day, clamped ≥ 0, `rank()`. Streaks are all-time: settled events attended in a row; auto organized weeks since the last failed one. Points news in category `points` (+10/+20/−20 with the all-time rank); `club_activity` kind `organized` with `detail` = meet title. No monthly winner post (user said no). |
| 87 | Event photos, hype, volunteering | `event_photos` + private bucket `event-photos` (`<club>/<event>/<user>/<file>`), any member once the event started (−1 h), max 200 per event, uploader or admin deletes. Category `tournament`. Hype meter = drunk-o-meter twin (`hype`, `hype_emoji`, `start_out` 7th arg, `set_out_hype`). Falling behind = active, among the 3 lowest all-time scores and below the average; nudged Monday 10:00. `volunteer_to_organize` posts a system card (payload `volunteer_request`, `status`) in the private chat with the organizer; approve hands over the week with no swap owed (note `Volunteered`); requests expire after 24 h or at week end. Touch devices: Enter = new line in chat. |
| 88 | Chat notifications | `mark_channel_read` also marks that chat's notifications read (url `/chat/<slug>…`) and skips its unsent/held deliveries. Notifications about a chat (not calls) use the chat's collapse key `chat:<id>`; deliveries carry `group_count`/`group_label`, sent as `data.chat`. The service worker merges 3+ chat notifications into `chat-summary`; the app removes a chat from it on read (`shared/push/chat-notifications.ts`). Quiet-hours mention exemption now checks the notification category. Queue order: chats and calls first. In-app list: unread chat notifications grouped per chat on top; opening Notifications marks all read (new ones stay highlighted for that visit). Chat push text lists the last 5 unread lines (latest last), the summary one line per chat, for Android's expanded view. |
| 89 | Chat extras | Chat push buttons: 👍 + Reply (`/chat/<slug>?reply=<id>`, replaces Mark read). Unread line from my `chat_read_states.last_read_at` at open. `chat_voice_plays` (+ `mark_voice_played`), playback rate in localStorage. `chat_message_edits` filled by an AFTER UPDATE trigger, cleared on delete. `chat_scheduled_messages` + `schedule_message`/`cancel_scheduled_message`; cron `send_scheduled_messages()` every minute sends as the author via `send_message` (claims set per row). Seen-by sheet from read states (time = when they last read the chat). |
| 90 | Swipe-away = read | Each claimed push gets a `dismiss` push-action token (not for test/call); `data.dismiss` is the push-action URL. sw.js `notificationclose` POSTs it (the chat summary keeps one per chat; notifications the worker closes itself are skipped). `dismiss_delivery`: chat pushes mark that chat's notifications read (not the messages), others their own notification. iOS doesn't fire `notificationclose`. |
| 91 | Encrypted text | A separate composer encrypts text with compact JWE before calling `send_message`. The chat key is exchanged outside the app. A successful send can keep it in memory for the open chat. Envelopes use generic previews and stay out of remote search. Ordinary drafts and pending sends are scoped to the signed-in user. See [scope and key handling](ENCRYPTED-TEXT.md). |
| 92 | Moods, wallpaper, past events | `mood_replies` (FK to weekly_moods, cascade) written via `add_mood_reply`/`delete_mood_reply` (own or admin); readable while the mood is visible (owner always). Owner is notified (category `reaction`); the owner's reply notifies earlier commenters. `set_mood_reaction` works on any visible mood. `chat_channels.wallpaper_path` (avatars bucket) set by anyone who can see the chat via `set_channel_wallpaper`. Admins may create past events: no notifications or chat posts for events starting over an hour ago. Scroll restoration: `ScrollMemory` (router Scroll events, retries ~2 s while data loads). |
| 93 | Turn length | `club_settings.turn_unit/turn_length` (1–6 days or 1–24 weeks, admin via `set_turn_length`). `organizer_assignments` rows are turns (`starts_on..ends_on`, `unit`); week turns end on a Sunday, the length applies from the next turn; `ensure_turn` creates turns (from cron and `ensure_current_week`), skipped whole weeks aren't back-filled. Offers, volunteers and organized/failed points are per turn (`assignment_id`). Week turns: one meet per turn (+20/−20, same excuses). Day turns: no meet needed, no penalty, organized +10 and attended +5 (`points_ledger.points`, null = 10/20). Old RPCs keep their week-id signatures and also take a turn id (`resolve_turn`). |
| 94 | Channel clean-up | Trips and activities removed (trip events post in General). `chat_channels.clears_each_turn` (Meet): `run_turn_clears` deletes messages from before the current turn once per turn. Admins clear Announcements with `clear_channel`. Both use `purge_channel_messages`, which queues the messages' files in `storage_cleanup`. |
| 95 | Presence | Online = in Realtime Presence or `last_seen` under 5 min ago (grace window); a hidden app untracks after 5 min (phones suspend sooner). `profiles.reachable_at`: each push carries a one-time `reach` link the service worker opens on arrival (at most every 2 min, nothing shown); shown as a grey "phone connected" hint on profiles/private chats when newer than last active (≤12 h), and in Around now as "Phone" (grey dot) for 15 min; never as the green dot. |
| 96 | Chat viewing | `chat_viewers` (not in Realtime): the chat page calls `touch_chat_view` every 20 s while on screen and clears it on leave. `is_viewing_chat` (45 s) suppresses reaction, reply, mention and message notifications for that chat. |
| 97 | Phone check-ins | Cron `queue_phone_checkins` every 30 min (every 2 hours since #105): one `checkin` delivery per active member who shares phone status (`push_settings.share_phone_presence`, default on, `set_phone_presence`), has a non-Apple subscription, isn't in quiet hours or the app, and wasn't heard from for 25 min. Payload has no `notification` (ngsw shows nothing); sw.js shows a silent `gg-checkin` notification, opens the reach link and closes it ~1 s after the push is handled (browsers require a visible notification per push). Low urgency, 20 min TTL. Never to iPhones (Safari shows a banner and may revoke silent senders). Turning it off clears `reachable_at` and stops recording. |
| 98 | Organizer, mood activity, chat change lines | `set_event_organizer` (admins; any club member) sets `events.organizer_id`; doesn't fire event posts. `club_activity` kinds `mood_comment` (one per actor+mood, removed with the last comment) and `mood_reaction` (emoji, replaced on change) via triggers on `mood_replies` / `mood_comment_likes`. `set_channel_wallpaper` / `set_channel_photo` post a system line through `post_channel_change` when the value changes (system lines never push). |
| 99 | Chat bubble, event photo points | Floating General chat bubble in the shell (hidden on /chat routes): tap grows into General, drag snaps to a side (position in localStorage), drop on × hides it in memory only, so it's back on the next app start. `points_ledger.kind` adds 'photo' (5 points, auto, unique per event+user): `award_event_photo` when a photo exists within `event_end + 48 h` and the user was there (organizer, check-in or positive attended entry); re-checked on photo insert, check-in and attended entries; removed when no in-time photo is left. `run_photo_reminders` (11:00 the day after the end, while the 48 h last) notifies the organizer, checked-in and attending members without a photo, once per event via `claim_job`. |
| 100 | Tab swipe, bubble overlay | `TabSwipe` on the shell's main: sideways swipes on the five tab pages switch tabs; skipped near the screen edges (Android Back), on inputs/sliders and inside anything that scrolls sideways. The chat bubble opens General as an overlay (`ChannelPage` with `overlay`, lazy via `@defer`) over the live page, with a pushed history entry so Back closes it; scroll is restored on close; navigating elsewhere from the chat closes it, and returning to that history entry reopens it. Hiding offers Undo and leaves an edge tab. |
| 101 | Chat push hold instead of skip | `chat_enqueue_push` no longer skips members viewing the chat or who read it in the last 30 s: their delivery gets `next_attempt_at = now() + 40 s`. `claim_push_deliveries` drops (status skipped, 'read in the app') any due chat delivery whose message was read meanwhile or whose chat is open. |
| 102 | Late-notification help | The reach link now points at the delivery and stamps `notification_deliveries.reached_at`. `push_delay_status()` counts my last 3 days of pushes that reached the phone over 2 min after sending (not check-ins, tests or calls) and returns the latest lock-screen test (`send_lock_test()`: a 'test' delivery due in 60 s, not in the bell; always reports arrival). The app offers phone-specific steps on open when 2+ were late and no on-time test since (Later: 24 h); also from Notification settings and the test notification (`/settings?locktest=1`). A web app can't open Android's battery settings itself. |
| 103 | Club fund = ledger + bank transfer | No payment processing and no card data: members transfer to the admin's IBAN. `fund_settings` (IBAN with mod-97 check, holder, optional monthly amount) and `fund_entries` (contribution/expense, pending/confirmed/rejected), read by club members, written only via RPCs: `report_fund_payment` (member → pending, admins notified), `review_fund_entry` (admin confirm/reject, member notified), `add_fund_entry` (admin: expenses with receipt in the private `fund-receipts` bucket, cash payments), `delete_fund_entry` (admin, or own pending), `set_fund_settings`. New 'fund' notification category. Pay card shows copy buttons and an EPC (SEPA) QR code drawn client-side with `qrcode-generator` (UTF-8 bytes). |
| 104 | Disappearing surprises, surprises, paid edits | Disappearing surprises (view_once photos): paths stay in `photos`, but the storage rule only lets the sender, or someone who opened it via `open_hidden_photo()` in the last 2 minutes, load the file; the app fetches it once into memory (60 s link) and shows it for 3 s; until opened it looks like a present (chat, previews, notifications). Once everyone in the chat has opened it, `expires_at` = +1 min and `expire_timed_messages()` deletes it and its files; unopened ones go after 7 days. Presents (`gift`) are wrapped in the app only; the unwrapped set is per visit. Admins can wrap any message (`set_message_gift`) or a member's future channel photos (`gift_photo_members`, admin-only read; not private chats). Editing someone else's text (sent in the last 24 h): once per Vilnius day, needs ≥ 5 points, logged as a −5 `edit` row in `points_ledger`. The editor goes in `chat_message_edits.editor_id`; that row's policy hides it from the message's author (admins see all), and the message's `edited_at` isn't touched, so the author sees no mark, history or notification. Push "Turn off" is remembered per device (`gg-push-off`) so the app no longer re-subscribes on open. |
| 105 | Gamble surprises, cheaper edits/nicknames | `chat_gambles` (question, red/black options, `correct` not selectable by clients; `gamble_answer()` returns it only to `created_by`) and `chat_gamble_bets` (own rows, plus all rows for the gamble's creator, since a bet reveals the answer). `send_gamble` sends wrapped photos and the question in one transaction; `place_gamble_bet` (stake 1-20 and ≤ current points, serialised by the `points-spend:` advisory lock shared with paid edits and nicknames) writes `gamble` ledger rows: bettor ±stake, poster ∓1. Gambles can't be unwrapped (`set_message_gift`). Admins convert photos with `set_message_gamble` (no bets yet). Admin rule on `gift_photo_members` (`gamble_every` 1-5 + question/options): the trigger `chat_gamble_after_send` counts photo-only channel sends and refuses the Nth plain send with P7601; the app then asks the sender for the answer via `my_gamble_turn` and resends through `send_gamble`, which uses the admin's question, so the admin never learns the answer. `member_top_emojis` counts emoji in group-chat messages and all reactions. Paid edits now cost 2 points, and `set_nickname` charges 2 points (kind `nickname`) when the nickname actually changes. Phone check-ins run every 2 hours (`0 */2 * * *`, skip if reached in the last 115 min). |
| 106 | Titles | `member_titles` (one holder per club and title; read by club members, written only by the job). `title_catalog()` lists the 32 titles (emoji, name, how to get it); `title_candidates()` works each one out from the last 30 days of group-chat messages (never private chats), reactions, meets, polls, calls, stories, gambles, paid edits and nicknames, with a minimum per title. `refresh_member_titles()` keeps a title with the holder on a tie and adds a `title` row to `club_activity` when it changes hands (no push). Cron `ganggang-titles` at 01:00 UTC; the migration fills titles once without activity lines. Shown under the name on both profile pages and in a Titles section on the Leaderboard. |
| 107 | Gamble photo lock | `can_access_chat_photo` lets a gamble's files load only for the sender, `chat_gambles.created_by`, bettors and free openers. Free opens (0 points) are recorded by `open_gamble_free` in `chat_gamble_opens`, and `place_gamble_bet` refuses after one. Media leaves out gambles you can't open yet; Forward is hidden on them. |
| 108 | Gamble tiers and shared results | Bets have no fixed cap but can't exceed your points. `chat_gamble_bets.payout = ceil(stake / 5)` is what's won or lost (older bets keep payout = stake). `can_see_gamble_bets` lets anyone who bet, opened, sent or set a gamble read every bet; `gamble_bet_counts` gives others only the number of bets, since results would reveal the answer. |
| 109 | Event expenses (split the bill) | `event_expenses` + `event_expense_shares` (cents) + `event_settlements` (paid back). Writes go only through `save_event_expense` (shares must add up), `delete_event_expense` (creator, payer or admin), `record_event_settlement` (either party or admin) and `delete_event_settlement` (whoever recorded it, or admin). Balances and the settle-up plan are computed in the app (`expenses.model.ts`). Notifications use the new `expense` category. |
| 110 | Gamble tiers go to the poster | Corrects #108: the bettor wins or loses the full stake (`payout = stake`); the poster gets ±`ceil(stake / 5)` per bet. Migration `20261229100000` tops up both sides for bets placed under the wrong rule and resets their payout to the stake. |
| 111 | Roulette spin after a bet | Frontend only (`roulette.dialog.ts`): after `place_gamble_bet` returns, a full-screen wheel spins (Web Animations, ~3 s) and lands on the colour of the right answer, which the client derives from `won` + `choice`; so the server decides and the animation only shows it. Tap skips; reduced motion jumps straight to the result. |
| 112 | Poster's gamble points doubled | The poster gets ±`2 × ceil(stake / 5)` per bet (2, 4, 6 …). Not applied to bets already placed. |
| 113 | Event spots and automatic check-in | `events.lat/lng` set via `set_event_spot` (whoever can manage the event) from a hand-built OpenStreetMap picker (no map library). The app calls `auto_check_in_pending` on open/return to the front and, only then, reads the phone's location and calls `auto_check_in(lat, lng, accuracy)`: events on now (from 15 min before the start to the end) within 150 m + up to 150 m accuracy slack get a check-in with source `auto`. Web apps can't read location in the background, so `send_checkin_reminders` (cron every 5 min) notifies the organizer and people going, 10 min after the start, if they aren't checked in. Location is trusted from the client, like "I'm here". |
| 114 | Fund payment link | Swedbank has no public link format to prefill a transfer, so the admin pastes their own Swedbank money request link (`fund_settings.pay_link`, https only, via `set_fund_pay_link`). The fund page opens it with a "Pay with Swedbank" button ("Open the payment link" for other banks). Free; no payment provider. |
| 115 | Fund rules | `fund_settings.rules` (≤ 10,000 chars, one rule per line, set by admins via `set_fund_rules`), prefilled by migration with the club's rules in Lithuanian as given. The fund page shows them as a numbered list (first 3, then "Show all"); a short opening phrase ending in "." or ":" is bold. |
| 116 | Fund member list | Admin-only (`fund_members`, RLS admins read; writes via `set_fund_member` / `fund_link_opened`). Starter's fee and a correction are typed by the admin and are records only: the fund total still comes from `fund_entries`. "Amount" = confirmed contributions (`fund_member_summary`) + correction. Payment-link taps are stored as `link_opened_at` and only shown as a reminder hint ("opened the link, no payment yet"), never counted as money, because a tap doesn't mean a payment. |
