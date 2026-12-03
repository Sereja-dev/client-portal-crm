# Client Portal CRM

A multi-tenant CRM SaaS for freelancers and small agencies — every account is an **Organization** with its own team (staff members with roles), its own Clients/Projects/Tasks/Invoices, its own billing subscription, and an optional **Client Portal** its clients can log into directly. Built with Next.js App Router, Prisma, and Supabase.

> A complete, tested multi-tenant SaaS foundation: real multi-tenancy, real Paddle billing (buyer supplies their own account/credentials — see [Billing](#billing)), a Client Portal, attachments, comments, notifications, onboarding, analytics, search, and a Platform Admin console — all built on Server Components and Server Actions with no client-side data-fetching library.

## Live demo

This README previously published a shared staff/Client Portal login
(`demo@clientportal.dev` and related accounts) directly against this
project's own Production deployment and database. That has been retired —
publishing a publicly-writable login into the same database real users
depend on isn't something this project does. **Removing those credentials
from this file does not revoke them or remove them from Git history, any
fork, or any existing clone** — anyone who already has a copy of this
repository from before this change still has them.

To see the product populated with realistic sample data, run it locally
instead — the **preferred** path is fully local and needs no project-ref
bookkeeping at all:

1. Run `supabase start` (see `supabase/config.toml`) to bring up a local Postgres and local Supabase Auth/Storage. Point `DATABASE_URL` at `postgresql://postgres:postgres@127.0.0.1:54322/postgres` and `NEXT_PUBLIC_SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` at `http://127.0.0.1:54321` and the key `supabase start` prints (a public, well-known local default, not a project secret).
2. Run `npm run db:seed` (`prisma/seed.ts`). It creates a fully worked demo organization — clients, projects, tasks, invoices, comments, notifications, and a Client Portal login — entirely inside that local stack, and prints the login it created to your own terminal.

A safety guard (`prisma/seed-guard.ts`) trusts this local path unconditionally, because a loopback address rules out the single most common accident — a `DATABASE_URL`/`NEXT_PUBLIC_SUPABASE_URL` that's actually a remote host. **It is not an infallible guarantee**: a local SSH tunnel, port-forward, or proxy bound to that same loopback address and silently relaying to a remote service is indistinguishable from a genuinely local one from inside this check — don't point one at Production and then "seed locally" through it. Pointing the seed at a real hosted Supabase project instead is also supported, but requires explicitly setting `SEED_ALLOW_REMOTE_TARGET=true` and an `SEED_ALLOWED_SUPABASE_PROJECT_REF` that independently matches both `NEXT_PUBLIC_SUPABASE_URL` and `DATABASE_URL` — see `.env.example` and the guard's own header comment for exactly what that can and cannot prove (it checks that three values agree with each other, never that the project they agree on isn't Production).

A separate, public, read-only guided preview (fictional sample data, no backend, no account required) is being prepared for the marketing site — not yet published.

## Screenshots

| | |
|---|---|
| **Dashboard** — live metrics, revenue trends, and status breakdowns | **Clients** — search, filter, sort, pagination |
| ![Dashboard](docs/images/dashboard.png) | ![Clients](docs/images/clients.png) |
| **Projects** | **Tasks** |
| ![Projects](docs/images/projects.png) | ![Tasks](docs/images/tasks.png) |
| **Invoices** | **Client Portal** — a client's own view of their invoices |
| ![Invoices](docs/images/invoices.png) | ![Client Portal — Invoices](docs/images/client-portal-invoices.png) |
| **Client detail** — Client Portal access management | **Project collaboration** — threaded comments with @-mentions |
| ![Client detail](docs/images/client-detail.png) | ![Project comments](docs/images/project-comments.png) |
| **Analytics** — KPIs and trend charts derived entirely from the org's own data | **Team** — roles and membership |
| ![Analytics](docs/images/analytics.png) | ![Team](docs/images/team.png) |
| **Billing settings** — plan, usage, and Paddle plans (buyer-configurable; intentionally unconfigured in this demo) | **Onboarding** — first-login "Getting started" checklist |
| ![Billing settings](docs/images/billing-settings.png) | ![Onboarding](docs/images/onboarding.png) |

Also: [branded login](docs/images/login.png) · [Client Portal — Projects](docs/images/client-portal-projects.png)

## Features

- **Multi-tenant Organizations** — every account belongs to an `Organization`; staff join it via a `Membership` with a role (`OWNER` / `ADMIN` / `MEMBER`), enforced server-side on every sensitive mutation (team management, billing, etc.), never just in the UI.
- **Clients, Projects, Tasks, Invoices** — full CRUD for each, scoped to the active organization at the database query level.
- **Client Portal** (`/portal`) — a separate, thinner identity space (`PortalUser`, invited per-Client) where a client can log in to view their own projects and invoices — no access to staff data, no access to other clients.
- **Team & invitations** — invite staff by email (token-based, expiring, single-use), manage roles, invite clients to the portal the same way.
- **Attachments** — real file uploads (Supabase Storage) on clients/projects/tasks, with a server-validated type/size allowlist.
- **Comments** — threaded comments with @-mentions on projects.
- **Notifications** — in-app Notification Center + email digest/delivery (Resend), with graceful degradation when no email provider is configured.
- **Onboarding** — a dismissible "Getting started" checklist on first login, computed live from real data (no separate progress table beyond an explicit skip/dismiss).
- **Analytics** (`/analytics`, OWNER/ADMIN) — KPIs and trend charts derived entirely from the org's own data; no external analytics provider, no tracking.
- **Search** — cross-entity search across clients/projects/tasks/invoices/comments.
- **Billing & subscriptions** — plan catalog, usage-based entitlement enforcement, and a real, buyer-configurable Paddle integration (see [Billing](#billing)).
- **Platform Admin** (`/platform-admin`) — a read-only, env-var-gated internal console for whoever operates the deployment (see [Platform Admin](#platform-admin)) — separate from any tenant's own Organization.
- **Search, filter, sort, pagination** — server-side, URL-param-driven (`?q=&status=&sort=field:dir&page=`), so state survives a refresh and is shareable as a link.
- **Dashboard** — live metrics and recent-activity feeds, computed with concurrent Prisma queries.
- **Toast notifications, accessible confirmation dialogs, error boundaries** — small hand-built components, no UI/toast/icon library.
- **Seed script** — creates a working demo organization (real Supabase Auth users, not just database rows) with realistic sample data.

## Architecture

- **Rendering model**: every list/detail page is a Server Component. Data is fetched directly with Prisma inside the page — there is no client-side data-fetching layer (no SWR/React Query) and no global client state store.
- **Mutations**: all writes go through Next.js Server Actions (`"use server"` functions), colocated with the route that uses them (e.g. `app/(dashboard)/clients/new/actions.ts`). Forms use React's `useActionState` for pending/error state.
- **Auth**: Supabase Auth issues a session via cookies. `middleware.ts` refreshes that session on every request. Route protection happens in `app/(dashboard)/layout.tsx`, which redirects to `/login` if there's no session, and separately routes a Client Portal-only identity to `/portal` instead of the staff app.
- **Tenancy model**: every business row (`Client`/`Project`/`Task`/`Invoice`/`Attachment`/`Comment`/...) is scoped by `organizationId`. The active organization is resolved **server-side only** — `getCurrentUserOrganization()`/`getCurrentMembership()` (`src/lib/current-user.ts`) verify the authenticated user actually holds a `Membership` in that organization before any query runs; an org id is never trusted from client input. Role-gated actions (billing, team management) additionally check `membership.role`.
- **Client Portal identity**: a `PortalUser` is a structurally separate identity from staff `User`/`Membership` — it authenticates the same way (Supabase Auth) but has no Membership and no access to the staff app; it's scoped to exactly the `Client` it was invited for.
- **Platform Admin identity**: separate again from both — gated purely by an env-var email allowlist (`PLATFORM_ADMIN_EMAILS`), not a `Role` or `Membership`, since it's an operator-level concern that spans every organization (see [Platform Admin](#platform-admin)).
- **Auth-to-database identity**: `User.id`/`PortalUser.id` are set to the Supabase Auth user's UUID directly (no separate mapping table). `getOrCreateUser()` upserts the Prisma `User` row on first authenticated request.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router, Server Components, Server Actions) |
| Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Database | PostgreSQL (via Supabase) |
| ORM | Prisma 7, with the `@prisma/adapter-pg` driver adapter |
| Auth | Supabase Auth (`@supabase/ssr`, cookie-based sessions) |
| File storage | Supabase Storage (attachments + org logos) |
| Email | Resend |
| Billing | Paddle (`@paddle/paddle-node-sdk` server-side, `@paddle/paddle-js` for checkout) — buyer-configurable, see [Billing](#billing) |
| Hosting target | Vercel |
| Seed runner | `tsx` (dev-only, runs `prisma/seed.ts`) |

No UI component library, no client-side state library, no toast library, no icon library — status badges, tables, dialogs, toasts, and icons are all small hand-built components under `src/components/ui`.

## Project structure

This is an illustrative subset — the app now spans many more domains (organizations/team, billing, notifications, attachments, comments, search, onboarding, platform admin) under the same conventions shown here. See `src/` for the complete tree.

```
prisma/
  schema.prisma            # data model
  migrations/               # applied migrations
  seed.ts                   # demo data (creates real Supabase auth users too)

src/
  app/
    (auth)/                 # /login, /signup — public
    (dashboard)/             # protected staff route group, shares one layout
      layout.tsx             # auth check + active-org resolution + Sidebar/Header shell
      dashboard/              # metrics + recent activity
      clients/, projects/, tasks/, invoices/
        page.tsx              # list: search/filter/sort/pagination
        query.ts               # param parsing + Prisma where/orderBy builder
        new/                    # create form + action
        [id]/edit/               # edit form + action
        actions.ts              # mutations
        loading.tsx             # route-level skeleton
      team/                    # invitations, roles
      settings/                # company, domain, notifications, payment, billing
    portal/                  # Client Portal — separate identity, separate layout
    (platform-admin)/        # operator-only console, env-var gated
    api/
      billing/webhook/        # Paddle webhook route
      cron/                    # notification delivery/cleanup
    billing/checkout/         # Paddle.js checkout bridge page

  components/
    ui/                      # Button, Input, Select, Table, StatusBadge, …
    billing/, platform-admin/, list/, layout/, toast/, dashboard/, …

  lib/
    prisma.ts                # Prisma client singleton (driver adapter)
    current-user.ts          # org/membership resolution — the tenancy boundary
    billing/                 # plans, entitlements, provider adapter, webhook logic
    storage/                 # Supabase Storage (attachments, logos)
    notifications/, email/, onboarding/, search/, platform-admin/, rate-limit/, ...

  types/index.ts             # shared form-state types

middleware.ts                 # calls updateSession on every request
```

## Setup

### Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) project (free tier is enough)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy the example file and fill in your own values (see [Environment variables](#environment-variables) below):

```bash
cp .env.example .env
```

### 3. Set up the database

Follow [Database setup](#database-setup-prisma) below to apply the schema (and optionally seed demo data).

### 4. Run the dev server

```bash
npm run dev
```

Visit [http://localhost:3000](http://localhost:3000).

## Buyer setup overview

If you're standing up your own deployment of this codebase, you supply your own infrastructure and billing configuration — nothing account-specific ships with this repository. At a glance, what you'll configure (details in `.env.example` and the docs linked from each row):

| Category | What you supply | Where |
|---|---|---|
| PostgreSQL / Supabase project | Your own Supabase project's connection strings | `.env.example` (`DATABASE_URL`/`DIRECT_URL`) |
| Supabase Auth | Nothing extra — works out of the box once the Supabase project + anon key are set | `.env.example` |
| Supabase Storage | Two buckets you create yourself in your Supabase project | [Storage setup](#storage-setup-supabase) below |
| Email (Resend) | Your own Resend API key + sender domain (optional — app degrades gracefully without it) | `.env.example` |
| Vercel | Your own project/deployment | `.env.example`, [Deployment](#deployment-vercel) |
| `CRON_SECRET` | A random secret you generate | `.env.example` |
| Platform Admin | Your own email address(es), added to an env var | [Platform Admin](#platform-admin) below |
| Billing (Paddle) | Your **own** Paddle account, API key, webhook secret, price IDs, client-side token | [Billing](#billing) below, [`docs/billing-provider-adapter.md`](docs/billing-provider-adapter.md) |

**This repository contains no Paddle account, no real API keys/secrets/price IDs, no KYC/KYB, and no payout/banking information** — the current maintainer of this codebase has not created a Paddle account or entered any billing credentials. All of that is created and entered by whoever deploys their own instance, with zero application code changes required.

## Environment variables

Full detail (including exactly where to find each value and what happens if an optional one is left unset) lives in `.env.example` — copy it to `.env` and fill in your own values; no real values are shown here.

| Category | Variables | Notes |
|---|---|---|
| Database | `DATABASE_URL`, `DIRECT_URL` | Supabase connection strings — pooled vs. direct, see below |
| Supabase | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Service role key is server-only — used for seeding and Storage |
| Seeding (remote path only) | `SEED_ALLOW_REMOTE_TARGET`, `SEED_ALLOWED_SUPABASE_PROJECT_REF`, `SEED_BLOCKED_SUPABASE_PROJECT_REFS` | Only needed by `npm run db:seed` against a hosted project — not needed for the preferred local (`supabase start`) path; see [Database setup](#database-setup-prisma) |
| Email | `RESEND_API_KEY`, `INVITATION_FROM_EMAIL` | Optional — invitations fall back to a copyable link if unset |
| App | `APP_BASE_URL`, `CRON_SECRET` | Base URL for email links; secret required by the two cron routes |
| Platform branding/legal | `PLATFORM_NAME`, `PLATFORM_TAGLINE`, `PLATFORM_LOGO_URL`, `PLATFORM_FAVICON_URL`, `PLATFORM_LEGAL_NAME`, `PLATFORM_LEGAL_ADDRESS`, `PLATFORM_SUPPORT_EMAIL`, `PLATFORM_JURISDICTION`, `PLATFORM_BILLING_EMAIL`, `PLATFORM_REPLY_TO_EMAIL` | All optional, white-label the product's own identity/legal pages |
| Platform Admin | `PLATFORM_ADMIN_EMAILS` | Comma-separated allowlist — see [Platform Admin](#platform-admin) |
| Billing (Paddle) | `BILLING_PROVIDER`, `BILLING_ENVIRONMENT`, `BILLING_API_KEY`, `BILLING_WEBHOOK_SECRET`, `BILLING_STARTER_PRICE_ID`, `BILLING_PRO_PRICE_ID`, `NEXT_PUBLIC_BILLING_CLIENT_TOKEN` | See [Billing](#billing) below |

`DATABASE_URL` uses the pgbouncer transaction pooler because it's what the deployed app talks to under serverless/edge concurrency. `DIRECT_URL` bypasses the pooler because schema migrations need a session-scoped connection — this split is configured in `prisma.config.ts` (CLI operations use `DIRECT_URL`) and `src/lib/prisma.ts` (the app's runtime client uses `DATABASE_URL`).

## Storage setup (Supabase)

Two Supabase Storage buckets must exist in your own Supabase project before file uploads work — this app never creates them automatically (`getStorageAdminClient()` only connects to Storage, it never provisions a bucket):

| Bucket name | Visibility | Used for | Limits |
|---|---|---|---|
| `attachments` | **Private** | Client/Project/Task attachments — accessed only via short-lived (60s) signed URLs, never a public link | 10 MB/file, 20 files per entity, allowlisted types (PDF, PNG/JPEG/WebP, TXT/CSV, DOC/DOCX/XLS/XLSX — no SVG/HTML/executables/archives) |
| `logos` | **Public** | Organization logos — rendered directly via a permanent public URL | 2 MB/file, PNG/JPEG/WebP only |

To create them: in your Supabase project, go to **Storage** → **New bucket**, create `attachments` (leave it private) and `logos` (mark it public), using those exact names. No Storage RLS policies are required — both buckets are accessed exclusively through a server-side service-role client (`SUPABASE_SERVICE_ROLE_KEY`), which bypasses Storage RLS entirely; that key is never sent to the browser.

## Platform Admin

`/platform-admin` is a read-only console for whoever *operates* this deployment (not a tenant/customer concern) — organization/user lookups and a read-only view of platform-level configuration.

Access is controlled entirely by one env var, **`PLATFORM_ADMIN_EMAILS`** (`src/lib/platform-admin/authorization.ts`): a comma-separated, case-insensitive list of Supabase Auth email addresses. To get access yourself:

1. Sign up for a normal account in the app (any email you control) — this creates your Supabase Auth user.
2. Add that same email to `PLATFORM_ADMIN_EMAILS` in your deployment's environment variables (e.g. `PLATFORM_ADMIN_EMAILS="you@example.com,teammate@example.com"`).
3. Redeploy — this is a build/runtime env var, not something the app can pick up without a new deployment.
4. Visit `/platform-admin` while signed in with that email.

Unset (the default) means nobody has access — an unauthenticated request to `/platform-admin/*` redirects to `/login` (the normal sign-in redirect every protected route uses), and a signed-in but non-matching email redirects silently to `/dashboard`, never revealing that the route exists. This grants access across every organization on the deployment, so keep the list to people who should actually operate the platform — never a tenant's own `Role`/`Membership`.

## Database setup (Prisma)

The full data model lives in `prisma/schema.prisma` — Organizations/Memberships/Invitations, Clients/Projects/Tasks/Invoices, the Client Portal (`PortalUser`), Attachments, Comments, Notifications, Billing (`Subscription`/`WebhookEvent`), and Onboarding — versioned as SQL migrations under `prisma/migrations/`.

1. **Apply the schema** to your database (non-interactive, safe for a fresh database or CI):

   ```bash
   npx prisma migrate deploy
   ```

   **This is for a local/fresh database only.** For the real Production database, never run a plain `npx prisma migrate status`/`migrate deploy` — `prisma.config.ts` only auto-loads a bare `.env`, never `.env.production.db.local` (the canonical local file for real Production credentials — see the [Deployment](#deployment-vercel) section below), so a plain invocation can silently read stale credentials instead of failing loudly. Use `npm run prisma:prod:status` / `npm run prisma:prod:deploy` instead — see below.

2. **(Optional) Seed demo data.** Requires `SUPABASE_SERVICE_ROLE_KEY` to be set (see [Environment variables](#environment-variables) and `.env.example`) — the seed script (`prisma/seed.ts`) creates three real Supabase Auth accounts (two staff, one Client Portal contact), a real Organization with both staff accounts as Members of it, and fills it with realistic clients, projects, tasks, invoices, comments, and notifications — already connected, so the very first login lands on a populated dashboard rather than an empty workspace. Before any of that, `prisma/seed-guard.ts` checks the target: both `NEXT_PUBLIC_SUPABASE_URL` and `DATABASE_URL` pointed at a local `supabase start` stack (127.0.0.1) is allowed unconditionally — this rules out a `DATABASE_URL`/`NEXT_PUBLIC_SUPABASE_URL` that's actually a remote host, though it can't detect a tunnel or proxy deliberately relaying that same loopback address to somewhere else (see the guard's own header comment). Pointing both at the same hosted project instead additionally requires `SEED_ALLOW_REMOTE_TARGET=true` and a matching `SEED_ALLOWED_SUPABASE_PROJECT_REF`, set deliberately by you, not copied from whatever's currently configured — and even then, the guard can only prove those values agree with each other, never that the project they agree on isn't Production. See [Live demo](#live-demo) above and `.env.example` for the exact variables and their limits:

   ```bash
   npm run db:seed
   ```

   This prints the demo login credentials (email + password) it just created to your own terminal — they exist only in whatever project your own `.env` points at.

3. **(Optional) Browse the database** with Prisma Studio:

   ```bash
   npx prisma studio
   ```

During active development, use `npx prisma migrate dev` instead of `migrate deploy` when you change `schema.prisma` — it creates a new migration file and applies it in one step.

## Local Google sign-in testing

"Continue with Google" (`GOOGLE_AUTH_ENABLED`, see [Environment variables](#environment-variables) and `.env.example`) can be exercised against a real Google account without touching Production. This section is for a **local `supabase start` stack only** — it does not describe or recommend any Production configuration; Production's own Google setup (hosted Supabase project, Dashboard-configured provider) is documented in `.env.example`'s own `GOOGLE_AUTH_ENABLED` block, separately from everything below.

1. **Use a separate Google Cloud project for testing**, not the one backing any real deployment. In that project's OAuth consent screen, keep **Publishing status: Testing** and add every Google account you'll sign in with under **Audience → Test users** — an account not on that list is rejected by Google before this app ever sees it.
2. **Create a Web application OAuth 2.0 Client ID** in that test project (APIs & Services → Credentials). The one authorized redirect URI a local stack needs is derived from this repo's own `supabase/config.toml` (`auth.external_url` + `/callback`): with the committed local values, that's:
   ```
   http://localhost:54321/auth/v1/callback
   ```
   This is **not** the same redirect URI Production uses (`https://<your-project-ref>.supabase.co/auth/v1/callback`, per `.env.example`) — a local stack talks to its own local GoTrue, never the hosted one.
3. **Set the two local-only env vars `supabase/config.toml`'s `[auth.external.google]` block references**, in a file the CLI loads automatically but Git never sees — `supabase/.env.local`:
   ```
   SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID=
   SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET=
   ```
   These are separate from the app-level `GOOGLE_AUTH_ENABLED=true` you still set in your own `.env`/`.env.development.local` to make the button render at all.
4. **Before pasting either value in, confirm the file is actually ignored** — do this once, it costs nothing:
   ```bash
   git check-ignore -v supabase/.env.local .env.development.local
   ```
   Both must print a match (`supabase/.gitignore` and the root `.gitignore` respectively). If either prints nothing, stop and fix `.gitignore` before adding a real secret anywhere.
5. **Apply the migration and start the stack**, using the same non-destructive commands as [Database setup](#database-setup-prisma) above — nothing here resets data or deletes volumes:
   ```bash
   npx supabase start        # boots the existing local stack/volumes; no destructive flags exist for this command
   npx prisma migrate deploy # applies any pending migration; safe to re-run, never resets
   ```
   To pick up a `supabase/config.toml` edit on an already-running stack: `npx supabase stop` (never `--no-backup`, which deletes data volumes) then `npx supabase start` again.
6. **Before running anything that writes**, confirm the target is actually local:
   ```bash
   npx tsx scripts/check-google-oauth-test-target.ts
   ```
   It checks that `NEXT_PUBLIC_SUPABASE_URL`, `DATABASE_URL`, `DIRECT_URL`, and `APP_BASE_URL` (if set) all resolve to a loopback address, using the same env cascade Next.js itself uses — not a hand-rolled one. **What it cannot prove:** that the destination isn't Production (a tunnel or proxy bound to a loopback address looks identical to it), and it has no opinion on anything beyond those four variables.
7. Visit `http://localhost:3000/login` and click "Continue with Google."

**Avoid printing secrets from `supabase status`/`supabase start`'s own output, or from a container's full environment** — both commands print the local project's API keys, JWT secret, and DB password in one JSON blob by default. Some of that blob (the JWT secret, the anon/service_role JWTs, the DB password) is confirmed to be Supabase's own fixed, publicly-documented local-dev default — decode a JWT's payload and check for `"iss": "supabase-demo"` if you want to verify this yourself, rather than assume it from the field's name. The newer `sb_publishable_…`/`sb_secret_…`-style keys and the S3 protocol keys are **not** confirmed fixed the same way — don't assume those are harmless just because they look local. A Google Client Secret pasted into `supabase/.env.local` never appears in this blob at all, regardless. If you need to confirm one specific setting actually took effect, target it narrowly instead of dumping everything — redirect the full command's output (including its errors) to a private file first, then read only the one field you need from that file, e.g.:
```bash
docker exec supabase_auth_client-portal-crm env | grep "^GOTRUE_EXTERNAL_GOOGLE_SKIP_NONCE_CHECK="
```

## Deployment (Vercel)

1. Push the repo to GitHub.
2. Import it in Vercel.
3. Add the environment variables above in Vercel's Project Settings → Environment Variables (Paddle variables only once you're ready to enable real billing — see [Billing](#billing); everything else as needed).
4. Vercel runs `next build` automatically. Make sure migrations have already been applied to the target database — the build does not run migrations for you. Never run a plain `npx prisma migrate deploy` against Production: it silently falls back to a bare `.env`'s credentials if you forget to source `.env.production.db.local` yourself. Instead:
   - Put the real Production `DATABASE_URL`/`DIRECT_URL`, plus `PRODUCTION_SUPABASE_PROJECT_REF` (the project's Reference ID from the Supabase dashboard — not a secret, but required so both commands can confirm the two URLs actually target that project before connecting; see `docs/operator-setup.md`'s "Target verification" section), in a local, gitignored `.env.production.db.local` (never committed, never any other tracked file). **Not** `.env.production.local` — despite the name, Next.js auto-loads that file locally during `npm run build`/`next start`, so it must never hold real credentials.
   - Check status first: `npm run prisma:prod:status`.
   - Apply, only once you mean to: `npm run prisma:prod:deploy` — this is a mutating, Production-authorized operation; run it deliberately, never as a routine step.
   - Both commands (`scripts/prisma-production.mjs`) refuse to run at all if `.env.production.db.local` is missing or incomplete, and never fall back to any other `.env` file.
5. Create the two Supabase Storage buckets in your production project (see [Storage setup](#storage-setup-supabase)) — attachment/logo uploads will fail until this is done.
6. **Apply pending migrations before deploying this version of the code at all — not only before setting `GOOGLE_AUTH_ENABLED`.** `/signup/complete` and its Server Action query the `GoogleSignupMarker` table unconditionally, for any authenticated, zero-membership, non-Portal session that reaches that page — `GOOGLE_AUTH_ENABLED` has never gated it (by design, so an in-flight Google user isn't stranded if the flag is flipped off mid-flow). An invited staff member who confirmed an ordinary email/password account but hasn't accepted their invitation yet is exactly such a session, with or without Google ever being enabled — so deploying this code before the migration exists can produce a database error for a real visitor who never touched Google at all. The write path's existing try/catch, and both read call sites' own narrow, verified check for exactly this one condition (confirmed directly against the real Prisma error shape — see `GoogleSignupMarkerSchemaUnavailableError` in `src/lib/auth/google-signup-completion-gate.ts`), turn that into a safe, generic "temporarily unavailable" result rather than a raw crash — but **the feature itself is still non-functional, not merely less error-prone, until the migration is applied**: nobody can actually complete Google sign-up before the table exists, regardless of how gracefully that failure is now handled. Step 4 above's general rule ("migrations before build") already covers this if followed in order; this step exists because the consequence here isn't hidden behind a flag the way it might seem.
   - This migration is purely additive (one new table, no change to anything existing) — if you ever need to roll the *application code* back to a version before this feature, the table can simply be left in place; older code never references it, so its presence is harmless. No migration rollback or manual edit to `_prisma_migrations` is implied by a code rollback.
   - Vercel's standard deployment model promotes a new build atomically — there isn't a long-running window where old and new code serve requests side by side under default settings. The ordering risk is specifically about the gap between "apply the migration" and "promote the new deployment," not about any extended coexistence of two versions.
7. Deploy.

No further configuration is needed — there's no separate backend to deploy; Server Actions run as part of the Next.js deployment itself.

### Background jobs (Vercel Cron)

Two scheduled jobs, defined in `vercel.json`, retry failed notification
emails and clean up old read notifications — see
`docs/notifications-architecture.md`'s cron section for the full retry/
cleanup policy. Both are gated by `CRON_SECRET` (`src/lib/cron/auth.ts`);
Vercel automatically sends it as `Authorization: Bearer <CRON_SECRET>` on
every scheduled invocation once the env var is set in Project Settings —
no extra configuration needed beyond adding that one variable.

**Vercel plan note**: this project assumes a **Hobby** plan, which caps
Cron Jobs at once per day *per job*. Both jobs below are scheduled daily
as a result — the delivery retry job's ideal cadence (every 15–30
minutes) needs a **Pro** plan or higher; if you're on Pro, tighten
`vercel.json`'s schedule for `/api/cron/notification-delivery` accordingly.

## Security approach

- **Every query is tenant-scoped.** Reads and writes filter by `organizationId` (directly or via a relation), resolved server-side only (`getCurrentUserOrganization()`/`getCurrentMembership()`) — never trusted from client input. Delete/update operations use Prisma's `updateMany`/`deleteMany` with a compound `{ id, organizationId }`-style `where`, since Prisma's unique-`where` `update()`/`delete()` can't express "this id, but only if it's mine" in one atomic query.
- **404, not a permission error, on cross-tenant access.** Trying to open another organization's record by guessing its id returns the same `notFound()` response as a record that doesn't exist at all.
- **Foreign keys are always re-verified server-side.** A create/edit form's `<select>` only ever lists the active organization's own clients/projects, but that's a UI convenience, not the security boundary — every action independently re-checks ownership before writing.
- **Role-gated actions check the role server-side.** Team management and billing actions verify `membership.role` on every call, not just in the UI.
- **Three structurally separate identities.** Staff (`User`/`Membership`), Client Portal (`PortalUser`), and Platform Admin (email allowlist) never share a resolution path — a Client Portal identity can never reach the staff app or another client's data; Platform Admin can never be granted via a tenant's own `Role`.
- **The service-role key never reaches the browser.** It's used server-only, for seeding demo data and for the Supabase Storage admin client. Application code otherwise only ever uses the anon key + session cookies.
- **CLI vs. runtime connections are separated.** Prisma CLI operations (migrate, seed) use a direct, non-pooled connection (`DIRECT_URL`); the deployed app uses the pooled connection (`DATABASE_URL`) — configured once in `prisma.config.ts`.
- **No public Supabase Data API access.** A migration revokes `anon`/`authenticated` privileges on every table in the `public` schema — the app talks to Postgres exclusively through Prisma, not PostgREST.
- **Hardened session cookies.** Supabase session cookies are written with one shared `cookieOptions` config, applied at every `createServerClient(...)` call site — `npm run security:check` flags any call site missing it.
- **HTTP security headers on every response.** `next.config.ts` sets a Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and a restrictive `Permissions-Policy`, applied to every route including API routes.
- **Application-level rate limiting.** Sensitive actions (invitations, attachment downloads, billing actions, the webhook route, etc.) are rate-limited in-process (`src/lib/rate-limit`), independent of any platform-level limiting.
- **Billing webhook trust boundary.** `POST /api/billing/webhook` verifies the provider signature before parsing anything, validates the claimed organization against the database before applying an event, and dedupes via a real database unique constraint — never a check-then-insert race.
- **15 dedicated, automated static security checks** (`npm run security:check`) run in CI on every PR, covering tenant isolation, the billing/webhook boundary, TEST_MODE isolation, cron auth, secret handling, and more (see `scripts/security-checks/`).

## Testing

Three layers — unit (pure logic), integration (real Prisma against a real
PGlite-backed Postgres), and E2E (real Chromium against a real production
build) — plus a set of static security checks. See
[`docs/testing.md`](docs/testing.md) for the full architecture, how to run
each layer locally and in CI, what's deliberately not covered at the E2E
layer and why, and the TEST_MODE identity/Storage bypass E2E relies on
(and how it's verified to never affect a real deployment).

## CI

GitHub Actions (`.github/workflows/`) run on every pull request:

- **`ci-fast.yml`** — `prisma validate`, type-check, lint, build, static security checks, unit tests.
- **`ci-integration.yml`** — integration tests, then a production build and the Playwright E2E suite.

Both are intended to be green before merging a pull request.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server |
| `npm run build` | Production build |
| `npm run start` | Run the production build |
| `npm run lint` | ESLint |
| `npm run db:seed` | Seed demo data (see [Database setup](#database-setup-prisma)) |
| `npx prisma migrate dev` | Create/apply a migration in development (local database only) |
| `npm run prisma:prod:status` | Check Production migration status — safe, read-only, requires `.env.production.db.local` |
| `npm run prisma:prod:deploy` | Apply pending migrations to Production — mutating, requires `.env.production.db.local` and explicit authorization |
| `npx prisma studio` | Browse the database |
| `npm test` | Unit + integration tests |
| `npm run test:unit` | Unit tests (Vitest) |
| `npm run test:integration` | Integration tests against a real PGlite-backed Postgres |
| `npm run test:e2e` | Playwright E2E — run `npm run build` first (see [`docs/testing.md`](docs/testing.md)) |
| `npm run security:check` | Static security checks (`scripts/security-checks/`) |

## Roadmap

Ideas for future iterations — not required for the product to work today:

- **Custom domain verification.** Corrected 2026-11-18: Settings → Domain no longer offers a way to save a custom domain — that input/save UI and its read-only status display were removed (`src/app/(dashboard)/settings/domain/page.tsx`'s own "Unfinished Features Cleanup (Block 17)" comment), because no DNS verification or routing of any kind exists anywhere in the app and a saved domain would otherwise sit at "Pending" forever. The page now only shows the organization's always-current, auto-generated subdomain. The underlying data model (`OrganizationDomainSettings`, `upsertDomainSettings()`) and Platform Admin's own read-only visibility into it are unchanged — only the Staff-facing UI was removed. Building real DNS verification remains a future iteration, not required for the product to work today.
- **Trial-ending reminders / billing reconciliation.** See [Billing](#billing) below — both are optional, defense-in-depth additions, not required for correctness.

## Billing

A full, real, **buyer-configurable** Paddle billing integration — see [`docs/billing-architecture.md`](docs/billing-architecture.md) for the original design and [`docs/billing-provider-adapter.md`](docs/billing-provider-adapter.md) for the adapter contract, exact env vars, and the sandbox → live checklist.

**What's implemented and working today:**
- A typed plan catalog, organization entitlements, and server-side limit enforcement on staff invites, Client/Project creation, and Attachment uploads.
- A staff-only Billing page (`/settings/billing`) — current plan, status, usage, Starter/Pro plan cards.
- A real Paddle adapter (`@paddle/paddle-node-sdk` server-side, `@paddle/paddle-js` for the checkout overlay) — real checkout, real Customer Portal, real signature-verified/idempotent webhook processing (`POST /api/billing/webhook`) that updates `Subscription` and notifies the org's OWNER.
- **The provider registry activates this real adapter automatically** once a complete, valid Paddle configuration (all six server-only env vars + the client-side token) is present — no application code changes needed. Missing/partial/invalid configuration fails closed to a clearly-labeled "not configured" state; `TEST_MODE` (used only by this repo's own E2E suite, never in a real deployment) always takes priority over a real Paddle config if both happen to be present.
- A full, deterministic **mock provider**, active only when `TEST_MODE=1`, exercising the entire pipeline end to end with zero network calls and zero payment data collected — this is test infrastructure, not something a real deployment ever uses.

**What you supply as the buyer:** your own Paddle account (sandbox first, then live), API key, webhook secret, Starter/Pro price IDs, and Paddle client-side token — see the env var table above and `docs/billing-provider-adapter.md`'s checklist for the exact steps, including Paddle's own domain-approval requirement. **This repository contains none of that** — no Paddle account has been created, and no real credentials, KYC/KYB, or payout information exist here; that's entirely your own setup with Paddle directly.

**Deliberately not built (optional, not required for correctness):** trial-ending email reminders and a billing-reconciliation cron job — both are defense-in-depth additions a real deployment can add later if desired; the webhook pipeline is already idempotent and correctly ordered without them.

**Not yet validated against a real Paddle account:** the checkout/webhook code has been built and tested against Paddle's own current, real API/documentation and a fully mocked SDK client, but has never been exercised against an actual Paddle sandbox delivery (since no Paddle account exists in this repository's own development). Recommended first step once you have a sandbox account: a real end-to-end checkout and webhook delivery test.

## Onboarding

A dismissible "Getting started" checklist — see
[`docs/onboarding-architecture.md`](docs/onboarding-architecture.md): a
minimal `OrganizationOnboardingStep` table (only for the two things that
can't be derived from real data — an explicit skip and an explicit
dismiss), a pure progress-computation engine that reads live
Client/Project/Task/Membership/PortalUser data, and skip/acknowledge/
finish Server Actions. A dismissible "Getting started" card renders at
the top of `/dashboard` (never a wizard, modal, or blocking overlay)
showing a progress bar and a per-step checklist with "Go to"/"Skip"
actions; it disappears once every substantive step is done or skipped,
or once explicitly dismissed. No settings entry point or resume
mechanism exists yet (deliberately deferred).

One step, **"Review billing,"** points at the real `/settings/billing` page (see [Billing](#billing) above) — every staff role can view it, and it renders safely with no Paddle account configured at all, so reviewing billing never requires setting it up.

The Client Portal side is deliberately separate and much thinner: a
one-time "Welcome to your client portal" banner on `/portal` for a
newly-accepted `PortalUser` (eligibility inferred from `createdAt`, no
new table or column), with a non-persisted "Got it" dismiss and two
CTAs (View projects / View invoices). No checklist, no steps, no shared
state with the staff onboarding system above.

## Analytics

A staff-only Analytics dashboard (`/analytics`, OWNER/ADMIN only) — see
[`docs/analytics-architecture.md`](docs/analytics-architecture.md): KPI
cards (clients, projects, tasks, invoices, members, attachments,
completion rates), trend charts (client/project growth, task and
invoice activity, portal growth) built on Recharts, and a URL-driven
time range selector (today / 7 / 30 / 90 days / all time). A dedicated
Portal analytics section reuses the same chart components. Everything
is computed from this app's own first-party application records — no
external analytics provider, no analytics tracking cookie, and no
external telemetry pipeline. Portal Analytics adds only the
narrowly-scoped persistence documented in §12 (a portal user's most
recent login timestamp, and organization-scoped download-request
events with no per-user or per-document linkage). The Portal section
also includes two plain scalar metrics, "Recently active portal users"
and "Download-link requests" — current-selected-range counts with no
growth comparison or chart, deliberately scoped this way for privacy
reasons — see the architecture doc's own §12 for the full reasoning
and known limitations.

## License

Portfolio project — no license specified.
