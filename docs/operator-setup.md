# Operator Setup

Notes for whoever eventually operates a real deployment of this project —
what's already built, what still needs connecting, and what's deliberately
left undone. Covers **Billing**, **Storage**, **Platform Admin**, and
**Production Observability** today; other sections will be added here as
they become relevant.

No real credentials, keys, or account-specific values are included
anywhere in this document. Every value below is a placeholder to fill in
from your own provider account.

## Storage (Supabase buckets)

File Attachments and organization logos require two Supabase Storage
buckets to exist in your own Supabase project. The application never
creates them automatically — `getStorageAdminClient()`
(`src/lib/storage/admin-client.ts`) only connects to Storage with the
service-role key, it never provisions a bucket — so this is a one-time
manual step per Supabase project.

| Bucket name (exact) | Visibility | Used by | Constraints |
|---|---|---|---|
| `attachments` | **Private** | `src/lib/storage/attachments-storage.ts` — Client/Project/Task attachments, served only via short-lived (60s) signed URLs | 10 MB/file, 20 files per entity, allowlisted MIME types (`src/lib/storage/attachments-config.ts`): PDF, PNG/JPEG/WebP, TXT/CSV, DOC/DOCX/XLS/XLSX — no SVG/HTML/executables/archives, on purpose |
| `logos` | **Public** | `src/lib/storage/logo-storage.ts` — organization logo, rendered via a permanent public URL | 2 MB/file, PNG/JPEG/WebP only (`src/lib/storage/logo-config.ts`) |

To create them: in the Supabase dashboard, **Storage → New bucket**,
using those exact names, with `attachments` left private and `logos`
marked public.

**No Storage RLS policies need to be written.** Both buckets are
accessed exclusively through a server-side client authenticated with
`SUPABASE_SERVICE_ROLE_KEY` (`getStorageAdminClient()`), which bypasses
Storage RLS entirely — the same trust boundary `prisma/seed.ts` already
uses for the Auth Admin API. That key is server-only and never reaches
the browser.

Until both buckets exist, attachment/logo uploads fail with a
controlled `not_configured`/`bucket_missing`-style result — the rest of
the app keeps working.

## Platform Admin bootstrap

`/platform-admin` is a read-only console for whoever operates this
deployment — separate from any tenant's own Organization/Membership.
Access is controlled entirely by one env var,
**`PLATFORM_ADMIN_EMAILS`** (`src/lib/platform-admin/authorization.ts`):
a comma-separated, case-insensitive allowlist of Supabase Auth email
addresses, e.g. `PLATFORM_ADMIN_EMAILS="you@example.com,teammate@example.com"`.

To get yourself access on a fresh deployment:

1. Sign up for a normal account through the app's own `/signup` flow,
   using an email address you control — this creates your Supabase Auth
   user (no special step needed).
2. Add that same email to `PLATFORM_ADMIN_EMAILS` in your deployment's
   environment variables.
3. Redeploy — this is a build/runtime env var read fresh on each
   request, but Vercel only picks up a changed env var on a new
   deployment, not automatically.
4. Visit `/platform-admin` while signed in with that email.

Unset (the default) means nobody has access — an unauthenticated
request to `/platform-admin/*` redirects to `/login` (the same sign-in
redirect every protected route uses), and a signed-in but non-matching
email redirects silently to `/dashboard`, never revealing that the
route exists. This grants read access across **every** organization on the
deployment, so keep the list limited to people who actually operate the
platform. No real personal email belongs in this file or any other
committed file — only ever set as a real deployment's own env var.

## Billing

See [`docs/billing-architecture.md`](billing-architecture.md) for the full
design and [`docs/billing-provider-adapter.md`](billing-provider-adapter.md)
for the adapter contract, mock behavior, and the exact test-mode → live
checklist. This section is the practical "what do I still need to do"
summary for an operator, not a repeat of either document.

### What's already implemented

- A local, provider-neutral `Subscription`/`WebhookEvent` schema, a typed
  plan catalog (`src/lib/billing/plans.ts`), organization entitlements
  (`src/lib/billing/entitlements.ts`), and server-side limit enforcement on
  staff invites, Client/Project creation, and Attachment uploads.
- A staff-only Billing page (`/settings/billing`) showing current plan,
  status, usage, and Starter/Pro plan cards — all sourced from the local
  database.
- A **provider-neutral adapter contract** (`src/lib/billing/provider/*`)
  that a real Paddle/Stripe integration implements against, plus a
  registry (`getBillingProviderAdapter()`) that resolves to it — see
  `docs/billing-provider-adapter.md`.
- A **real checkout flow** (`requestPlanChangeAction`) and **real
  Customer Portal flow** (`manageSubscriptionAction`) — owner-only,
  server-resolved organization, allowlisted plan keys, safe return URLs,
  reused provider customer ids. Both redirect to whatever the resolved
  adapter's session URL is; neither ever writes to `Subscription` itself.
- A **real, provider-neutral webhook route**
  (`POST /api/billing/webhook`) — signature verification, idempotency,
  event-ordering guard, cross-org id-conflict protection, and atomic
  `Subscription`/`Notification` updates. Fully built and tested. As of
  Sale-Ready Phase E, E2.6, it's reachable by the real Paddle adapter
  automatically whenever a complete, valid Paddle configuration is
  present (see "What's still pending" below) — the TEST_MODE-only mock
  provider remains the only thing that reaches it in this repository's
  own development/test environment, since no real Paddle account exists
  here.
- A **full, deterministic mock provider**, active only when
  `TEST_MODE=1` (a flag this app already only ever sets for its own E2E
  test runs — never in a real deployment). Makes zero network calls,
  collects zero payment data, and exercises the entire checkout →
  webhook → Subscription-update → Notification pipeline for real. Two
  TEST_MODE-only pages (`/billing/mock/checkout`, `/billing/mock/portal`)
  simulate what a provider's hosted pages would do; both 404
  unconditionally in any real deployment.
- Billing events (subscription activated, payment failed, subscription
  canceled, plan changed) notify the organization's OWNER through the
  existing in-app Notification Center and email, with the same
  graceful-degradation behavior every other notification type already
  has (see "Notifications" below).
- Every organization created so far — including ones created before
  billing existed — resolves to a safe access mode (`FULL_ACCESS` for a
  pre-billing/legacy org, a real trial/paid state for a new one). Nothing
  in the current code degrades an existing organization's access.

### What's still pending — connecting a real Paddle account

As of Sale-Ready Phase E, E2.6, the *implementation* is complete and
*wired in*: a real Paddle adapter (`@paddle/paddle-node-sdk`,
`@paddle/paddle-js`) exists, and the provider registry
(`getBillingProviderAdapter()`) activates it automatically once a
complete, valid configuration is present — no further application code
changes are needed. What's still pending is entirely **buyer-supplied
account and configuration**, never a code change:

1. **A real Paddle account.** The architecture doc recommends Paddle
   (Merchant of Record) over Stripe; this codebase is built specifically
   against Paddle. Confirming product/country eligibility and reviewing
   with an accountant before going live remains a real, business-specific
   step only the account holder can do (see `docs/billing-architecture.md`
   §2/§16) — this repository does not and cannot resolve that for you.
2. **Real credentials and price IDs.** `BILLING_PROVIDER`,
   `BILLING_ENVIRONMENT`, `BILLING_API_KEY`, `BILLING_WEBHOOK_SECRET`,
   `BILLING_STARTER_PRICE_ID`, `BILLING_PRO_PRICE_ID`, and
   `NEXT_PUBLIC_BILLING_CLIENT_TOKEN` are listed, empty, in
   `.env.example`. Setting every one of them to a real, valid value
   activates the real adapter immediately; any single one missing/
   invalid fails closed to "not configured" — see
   `docs/billing-provider-adapter.md`'s own env-var table and checklist
   for exactly where each value comes from in the Paddle dashboard. No
   price/product ID is ever hardcoded anywhere in this codebase. The six
   server-only variables must never be given a `NEXT_PUBLIC_` prefix
   (`scripts/security-checks/check-billing-security.mjs` guards against
   that mistake); the seventh, `NEXT_PUBLIC_BILLING_CLIENT_TOKEN`, is
   Paddle's own dedicated client-safe token and is the one deliberate
   exception.
3. **The Paddle account's own webhook configuration.** Point Paddle's
   webhook settings at `POST /api/billing/webhook` — the route itself
   needs no change.
4. **Paddle's own domain-approval step.** Required before Paddle.js
   checkout will actually work on your domain — auto-approved on
   sandbox, see `docs/billing-provider-adapter.md`'s checklist for live.
5. **Trial-ending reminders (`TRIAL_ENDING`).** Deliberately not built —
   optional, defense-in-depth only. Trial expiry is already enforced
   independent of any notification (`src/lib/billing/access-mode.ts`),
   and the Billing page already shows "Trial ends on [date]" passively.
   The other four billing notification types
   (activated/payment-failed/canceled/plan-changed) are already live,
   webhook-triggered.
6. **Reconciliation cron.** `docs/billing-architecture.md` §18 designs a
   daily "re-fetch from the provider and correct drift" job as a
   webhook-delivery backstop — deliberately not built. Not required for
   webhooks to work correctly (idempotency and event-ordering are both
   already unconditional); only a defense-in-depth backstop for the rare
   case a delivery is permanently lost, and meaningfully validating it
   requires a real Paddle account anyway.

**None of the above requires the current maintainer of this codebase to
create a Paddle account, enter credentials, complete KYC/KYB, or provide
payout/banking information** — every item is either a one-time buyer
action with their own Paddle account, or explicitly optional.

### Notifications

Billing events already flow through the existing Notification Center —
no separate email pipeline. In production with no email provider
configured (`RESEND_API_KEY`/`INVITATION_FROM_EMAIL` unset), the
in-app `Notification` row is still created; email delivery is recorded as
`SKIPPED`/`not_configured` rather than failing, and webhook processing
itself always succeeds regardless of email configuration — the same
graceful-degradation behavior every other notification type in this app
already has.

### Migration and backfill

- Two billing-related migrations exist —
  `prisma/migrations/20260830090000_add_billing_foundation/` (Stage 2:
  the `Subscription`/`WebhookEvent` schema) and
  `prisma/migrations/20260907100000_add_billing_notification_types/`
  (Stage 4: four additive `NotificationType` enum values). **Both have
  been applied to production** (Sale-Ready Phase E, E1) — verified
  directly against the production database via `prisma migrate status`:
  all 22 migrations report applied, schema up to date, the billing
  foundation migration present, no migrations pending.
- `prisma/backfill-subscriptions.ts` (idempotent, dry-run by default) gives
  every pre-existing organization an explicit `LEGACY` Subscription row
  instead of relying indefinitely on the "no row = legacy access" fallback.
  **Verified against production** (Sale-Ready Phase E, E1): a dry run
  reported `Organizations without a Subscription row: 0` — every
  organization already has one, so `--apply` was not needed and no write
  was performed.
- Production runtime was confirmed healthy after this verification —
  including after an unrelated Supabase database password rotation (see
  the security note below) — with a real staff session reaching
  `/dashboard` and `/clients` with no Prisma connection errors.

### Security note — handling production database credentials

**Environment files, in one table** (Database Environment Safety,
Phases 1-2):

| File | Holds | Notes |
|---|---|---|
| `.env` | Local/dev only | Never a Production `DATABASE_URL`/`DIRECT_URL`/`SUPABASE_SERVICE_ROLE_KEY` — not even temporarily. Auto-loaded by the Prisma CLI (`dotenv/config`) and, as the lowest-priority fallback, by Next.js. |
| `.env.local` | Local/dev only | Same rule as `.env`. Beware: `vercel env pull`/`vercel dev` write real values for whichever environment is linked (Production, for this project) straight into this file, and for `next dev`/`next build`, Next.js's own precedence puts it **above** plain `.env` — re-comment `DATABASE_URL`/`DIRECT_URL`/`SUPABASE_SERVICE_ROLE_KEY` here after every `vercel env pull`. |
| `.env.production.local` | Nothing sensitive | **Do NOT use this for Production database secrets.** Despite the name, this is one of Next.js's own reserved env-file names — auto-loaded locally during any "production mode" run (`npm run build`, `next build`, `next start`), so anything real here leaks into an ordinary local build. |
| `.env.production.db.local` | Production `DATABASE_URL`/`DIRECT_URL`, plus `PRODUCTION_SUPABASE_PROJECT_REF` | The one real Production DB credential file. Matches none of Next.js's reserved patterns, so it is **never** auto-loaded by `next dev`/`next build`/`next start` — read only by `scripts/prisma-production.mjs` (`npm run prisma:prod:status` / `npm run prisma:prod:deploy`). `PRODUCTION_SUPABASE_PROJECT_REF` is not a secret (same category of value as `NEXT_PUBLIC_SUPABASE_URL`) — see "Target verification" below. |
| Vercel Project Settings → Environment Variables | Production app/runtime secrets | What the real deployed app actually uses — entirely independent of every local file above (Vercel builds from a fresh git checkout; no local `.env*` file is ever uploaded or read). |

All of the above are gitignored (`.env*`, except `.env.example`/
`.env.test.example`) — never commit one. Production **schema**
operations go through exactly two commands, never a bare
`npx prisma migrate ...`: `npm run prisma:prod:status` (read-only) and
`npm run prisma:prod:deploy` (mutating — apply only with explicit
authorization).

Operating against the production database (checking migration status,
running the backfill script) requires `DATABASE_URL`/`DIRECT_URL` in
`.env.production.db.local`, per the [README's own Environment variables table](../README.md#environment-variables)
(Supabase → Project Settings → Database → Connection string), **and now
also `PRODUCTION_SUPABASE_PROJECT_REF`** — see "Target verification"
immediately below; both `prisma:prod:status` and `prisma:prod:deploy`
refuse to run without it. A few rules, reinforced by an actual incident
during Sale-Ready Phase E, E1:

- Production secrets must never be printed to a shell, logged, or pasted
  into a chat/AI session — not even partially. If one is exposed this
  way regardless, treat it as compromised and rotate it immediately, the
  same as if it had been committed to git.
- A local file holding real production credentials (`.env.production.db.local`)
  stays gitignored and should be deleted once the task that needed it is
  done.
- After rotating the database password in Supabase, **both** Vercel's
  stored `DATABASE_URL`/`DIRECT_URL` (Project Settings → Environment
  Variables) **and** `.env.production.db.local` must be updated to
  match — and production must be redeployed afterward, since a running
  deployment does not pick up an env var change without a new build.
  Until both are done, production will fail every database query with
  Prisma error `P1000` ("Authentication failed against the database
  server").
- **Never run a plain `npx prisma migrate status`/`migrate deploy` against
  production.** The original incident's root cause: `prisma.config.ts`
  only auto-loads a bare `.env` — so a plain invocation can silently read
  stale, pre-rotation credentials instead of failing loudly.
  `.env.production.db.local` is the one canonical local file for real
  production credentials; always go through `npm run prisma:prod:status`
  (read-only) or `npm run prisma:prod:deploy` (mutating — apply only with
  explicit authorization) instead (`scripts/prisma-production.mjs`) —
  both refuse to run at all if `.env.production.db.local` is missing or
  incomplete, and never fall back to any other `.env` file.

### Target verification (Database Environment Safety Phase 3)

`prisma.config.ts`'s own `datasource.url` is `DIRECT_URL` only — every
Prisma CLI operation (`status`, `deploy`) reads that and never
`DATABASE_URL` at all. The running application (`src/lib/prisma.ts`)
reads `DATABASE_URL` instead. Before this phase, nothing checked that
the two actually name the same Supabase project — only that both were
non-empty strings.

**What changed:** `.env.production.db.local` now also requires
`PRODUCTION_SUPABASE_PROJECT_REF` — a Supabase project reference, not a
secret (the same category of value already public in
`NEXT_PUBLIC_SUPABASE_URL`). Before spawning Prisma for either `status`
or `deploy`, `scripts/prisma-production.mjs` parses the project
reference out of both `DIRECT_URL` and `DATABASE_URL` — supporting both
a direct connection (`db.<ref>.supabase.co`, ref in the hostname) and a
shared-pooler connection (`<pooler-host>`, ref in the username as
`<role>.<ref>` — the pooler host itself is shared across many unrelated
projects and proves nothing on its own) — and refuses to run at all
unless all three (DIRECT_URL's project, DATABASE_URL's project, and
`PRODUCTION_SUPABASE_PROJECT_REF`) agree exactly. Any ambiguous shape
(an unrecognized host, an unparsable URL, a pooler username that isn't
cleanly `<role>.<ref>`) is also a refusal, never a guess.

**Query-parameter overrides, checked against the real drivers, not
assumed:** a `?host=` query parameter overrides the URL's own authority
hostname entirely for *both* real paths — confirmed empirically against
the installed `pg`/`pg-connection-string` (the application runtime's own
driver) and this installed Prisma version's migration engine alike (via
`prisma migrate status` against synthetic, unreachable hosts) — so the
override, not the authority hostname, is what gets checked whenever it's
present, and a duplicate `host=` (which the two real parsers resolve
differently from a naive first-match read) is refused outright rather
than guessed. A `?user=` parameter on a shared-pooler URL is refused
**outright whenever present at all**, never resolved to a value: tested
directly against a local, non-production Postgres with a `?user=`
override naming a nonexistent role, `pg` honored the override and failed
authenticating as it, while the migration engine ignored the override
entirely and connected as the authority username instead — a confirmed,
genuine divergence between the two paths that makes picking a single
"effective" value unsafe for the function that checks both URLs.

**How an operator supplies `PRODUCTION_SUPABASE_PROJECT_REF` safely:**
open the Supabase dashboard, confirm by project name and organization
(never by memory or a URL fragment) that you are looking at the project
actually used for Production, then copy its Reference ID from Project
Settings → General — displayed there unmasked, since it is not a
secret — into `.env.production.db.local` alongside `DATABASE_URL`/
`DIRECT_URL`.

**Database names, not only the project, are checked too — and only one
supported format is accepted:** matching project references establish
only that `DIRECT_URL` and `DATABASE_URL` would reach the same Supabase
*project* — a project can hold more than one database, so a passing
check also requires the two URLs' own database names (the path segment
after the final `/`) to be identical. There is no operator-supplied
"expected database name" to compare against, unlike the project
reference — the two URLs agreeing with each other is the whole
requirement.

Only a single, plain, unencoded segment is accepted — the ordinary
documented Supabase format (the dashboard's own default is literally
`postgres`; a custom name is an ordinary Postgres identifier, letters/
digits/underscore/hyphen). No path at all, a bare `/`, a percent-encoded
character anywhere in the name, or more than one path segment are all
refused outright, never normalized — confirmed, not merely cautious:
decoding a percent-encoded path was directly shown to let two genuinely
different real database names (`"my%2Fdb"` and `"my/db"`, which neither
`pg` nor the installed migration engine ever decodes) compare as equal.
An empty path was separately shown to default differently on the two
real paths — `pg` defaults to the connecting *username*, the migration
engine to a fixed `"postgres"` regardless of username — so neither can
be assumed either. A real connection string with a plain database name
is completely unaffected by any of this.

**What this check proves, and what it does not — important, read this
before trusting a passing result:** `PRODUCTION_SUPABASE_PROJECT_REF`
lives in the exact same file (`.env.production.db.local`) as the URLs it
is checked against. A passing check means those three values are
internally consistent with each other — it does **not** mean an
independent source confirms this is actually the Production project.
If an operator mistakenly populated the entire file from the wrong
Supabase project — URLs and reference together — the check would pass
cleanly while being wrong. Internal consistency within one file is not
independent confirmation.

**The concrete independent step this calls for:** before running either
command, separately open Vercel's Project Settings → Environment
Variables for the Production environment and read its own
`NEXT_PUBLIC_SUPABASE_URL` value (`https://<ref>.supabase.co`) — a
source entirely outside `.env.production.db.local`, maintained by
whoever configured the real deployed app. Confirm its `<ref>` matches
`PRODUCTION_SUPABASE_PROJECT_REF` byte-for-byte. Agreement between these
two *independently sourced* values is meaningfully stronger evidence
than the file being self-consistent; disagreement means stop and
resolve the discrepancy before running anything, rather than trusting
either source alone.

**What this does NOT establish, stated precisely so it is never
overclaimed:** `NEXT_PUBLIC_SUPABASE_URL` and `DATABASE_URL` are two
separate values, stored separately in Vercel's own Environment
Variables, set by whoever configured the deployment — nothing forces
them to agree. Confirming `NEXT_PUBLIC_SUPABASE_URL`'s reference matches
is a useful, correlated signal (the same operator who configures one
typically configures the other consistently), not a mechanical proof
that Vercel's own stored `DATABASE_URL` — the actual value the deployed
application uses at runtime — targets the same project. Verifying that
directly would require either reading `DATABASE_URL`'s real value from
Vercel (a secret, out of scope for this check and for this review) or a
live, already-deployed endpoint that safely self-reports its own
resolved project identity without exposing the connection string —
no such endpoint exists in this application today. **The production
Vercel runtime's actual effective `DATABASE_URL` is not independently
verified by anything in this guard, or by the Vercel cross-check above.**
The Supabase-dashboard confirmation described above
remains necessary too — this Vercel cross-check supplements it, it does
not replace confirming project identity in the dashboard itself.

**What it does not replace:** `npm run prisma:prod:status` is still a
real, separately-authorized connection to the production database (read
-only) — target verification happens first, inside the same command,
but status/deploy still require their own explicit go-ahead each time
they're run. Target verification also does not review *which*
migrations are pending, or whether any earlier one is in a failed/
unresolved state — that is still `prisma:prod:status`'s own full output,
to be read in full before any `deploy`. It says nothing about whether a
recent backup or point-in-time-recovery option exists for the actual
project in question — Supabase's dashboard (Database → Backups) is the
place to confirm that, and this document does not assert that a backup
exists, that a migration is currently pending, or that any other
environment shares this project's database — each of those is specific
to the real project at the time you check it. And it has no bearing on
whether or when any PR introducing a migration is merged, or on whether
the feature gated behind that migration is ever turned on — applying a
production migration, merging its PR, and enabling the feature it
supports (e.g. flipping a feature flag) are three separate decisions,
each requiring its own explicit authorization, in the order described
in this file's "Sequencing for schema-changing releases" section above.

### Automated Production migration-status safeguard

Pre-Launch Audit P2 (durable migration-state safeguard). The **Production
Migration Status** workflow (`.github/workflows/production-migration-status.yml`)
runs automatically after every successful Production deployment, can also
be run manually (`workflow_dispatch`), and has a once-daily scheduled
backstop in case a deployment event is ever missed. All three modes run
exactly one command — `npm run prisma:prod:status` — and nothing else.

- **Read-only, always.** The workflow connects as the dedicated
  `migration_status_readonly` Postgres role — `CONNECT` + `USAGE` on
  `public` + `SELECT` on `public."_prisma_migrations"` only, no write or
  DDL privilege at all, empirically validated against real PostgreSQL
  before this role was created in Production. It never runs
  `npm run prisma:prod:deploy`, and it cannot apply a migration even if
  it tried to — this is enforced at both the workflow level (the command
  literally isn't there) and the database level (the role can't write).
- **Requires a third Production Environment secret as of Database
  Environment Safety Phase 3's target-verification guard:**
  `PRODUCTION_SUPABASE_PROJECT_REF`, alongside the two existing
  `PRODUCTION_DATABASE_URL_READONLY`/`PRODUCTION_DIRECT_URL_READONLY`
  secrets — `scripts/prisma-production.mjs` now requires it for every
  caller, this workflow included, and refuses before ever attempting a
  database connection if it's missing. It's the same non-secret Supabase
  project reference described in "Target verification" above, obtained
  and confirmed the same way, configured as a GitHub Environment secret
  on this repository's **Production** environment (Settings →
  Environments → Production → secrets) rather than in a local file.
  **This secret must be configured there before this workflow's updated
  version is ever triggered** — otherwise the workflow fails for a
  configuration reason (a missing variable), not a real migration-status
  signal. The "Materialize ephemeral Production read-only env file"
  step's own explicit check distinguishes the two in its failure message
  (`::error::... configuration gap, not a migration-status signal...`),
  checked before the file is ever written and before any database
  connection is attempted. **As of this writing, that secret has not been
  configured or independently verified in the repository's Production
  environment** — doing so remains open, requires the repository owner's
  own action against the real GitHub Environment settings, and is
  separate from merging the code change that introduces this
  requirement.
- **A pending migration makes the workflow fail.** This is intentional —
  Prisma's own exit code (`0` up to date, `1` pending, confirmed
  empirically) is the job's pass/fail signal, unparsed. A failing run
  here means Production's operational status is **NOT READY**, not that
  anything is broken — the deployed code and the Production schema are
  simply out of sync until an operator acts.
- **This is informational, not a merge gate.** Branch protection does
  not depend on it, and cannot meaningfully: this check can only ever run
  after the SHA it's checking is already deployed, so it structurally
  can't gate the PR that introduced the migration.
- **Remediation requires explicit owner authorization**, then:
  ```bash
  npm run prisma:prod:deploy
  ```
  followed by manually re-running the workflow (`workflow_dispatch`) to
  confirm the signal has cleared.
- **Sequencing for schema-changing releases:** because this project
  deploys code before an operator applies the corresponding migration
  (Vercel's build never runs migrations — see above), prefer additive,
  backward-compatible migrations (new nullable columns/tables) so
  already-deployed code is unaffected while a migration is pending. For a
  genuinely breaking change, apply the migration first via
  `npm run prisma:prod:deploy` while the old code is still live, then
  ship the dependent code as a separate, later deploy — never rely on
  code and its own migration landing in the same moment.

### Production backup and restore

**Everything below is manual, on-demand, point-in-time.** Nothing
currently runs automatically — each backup described here was taken by
an operator running a script, once, using Production-admin-equivalent
access only in that human-supervised, immediately-bounded way.
`docs/backup-automation-design.md` investigates whether this can be
automated without handing an unattended job that same admin-equivalent
access — a hard constraint the project owner set explicitly. Its
conclusion: no option exists that is both unattended and genuinely
narrower in privilege for a full database backup (a narrow,
replication-based role works only for ongoing changes, not the existing
auth/storage baseline), and no automatable option at all exists for
actual Storage file bytes. Supabase's own Daily Backups (Pro plan and
above; this project is currently on Free) would cover the database side
with no new credential at all, but never covers Storage bytes either.
Monitoring and restore-verification tooling were still built and tested,
since neither needs a database or Storage credential. Nothing has been
enabled: no schedule, no new Production role or secret, no automated
run.

**What exists today.** `scripts/production-backup/backup-production-db.sh`
takes a manual, on-demand backup of the Production Postgres database. It
reuses `scripts/prisma-production.mjs`'s own `.env.production.db.local`
target-verification guard (never falls back to any other env source,
refuses to run against an unverified target) and `supabase db dump`
(never a bare `pg_dump`). A successful run produces exactly three files
under `~/secure-backups/aqenra-production/<UTC-timestamp>/` (mode 600,
directory mode 700, never widened afterward):

| File | Contents |
|---|---|
| `public-schema.sql` | DDL only for the `public` schema (every application table) — `auth`/`storage` schema DDL is excluded by `supabase db dump`'s own default, since Supabase manages that structure itself. |
| `all-data.sql` | Data only, `--data-only`, covering every schema the connecting role can read — confirmed to include `public`, `auth`, and `storage` row data (real user accounts, sessions, and Storage object *metadata* — never Storage file *bytes*, see below). Actual coverage depends on the connecting role's privileges each time; verify in the resulting file's own table list, never assume. |
| `roles.sql` | Cluster-level role/grant definitions, `--role-only`. |

**What this does NOT cover: Storage file contents.** `storage.objects`
rows (filenames, sizes, mimetypes, bucket) are captured by the data
dump above — the actual uploaded file *bytes* are not, and never will
be by this mechanism: Supabase Storage keeps file contents in a
separate object store, reachable only through the Storage API or its
S3-compatible endpoint (never through Postgres). `scripts/production-backup/offsite/`
has two tested export scripts for this — see "Storage object bytes —
export" below for what each needs and how far each has actually been
run.

**Off-machine copy of the database backup.** `scripts/production-backup/offsite/generate-backup-encryption-key.sh`
(one-time) and `encrypt-backup-for-offsite.sh <backup-directory>` turn
a plaintext backup directory into a single `age`-encrypted `.tar.age`
file, verified via a real decrypt round-trip before the script ever
reports success, with a `.README.txt` manifest (SHA-256 of both the
plaintext and the ciphertext, decrypt instructions) written alongside
it. The decryption key lives only at
`~/secure-backups/aqenra-production-offsite-key/` (mode 600, directory
700) — a different directory from the encrypted backup itself, and
never uploaded anywhere.

As of 2026-12-04, this has actually been done once: the
`20261203T155600Z` backup was encrypted this way and pushed to a new,
private, dedicated GitHub repository
([Sereja-dev/aqenra-backups](https://github.com/Sereja-dev/aqenra-backups)),
chosen because no other off-machine destination for this project
already existed (checked: no cloud-storage CLI configured on this
machine, no Vercel Blob or Marketplace storage integration on this
team). After pushing, the copy was independently re-downloaded fresh
and both its ciphertext SHA-256 and a full decrypt round-trip were
confirmed to match the original exactly — this is a real, verified
off-machine copy, not just a completed upload.

**What this does not establish.** Only the database backup now has an
off-machine copy — the encryption *key* itself still exists on only
this one machine; losing it without a separate copy kept elsewhere
makes every backup encrypted with it permanently unreadable. Keeping a
second copy of the key somewhere else, separate from the encrypted
backup, remains open. And taking a fresh backup and repeating this
encryption/upload step is still a manual, on-demand action — there is
no scheduled or automatic recurrence.

**Restoring it — the one, validated procedure.** The target must
already be a Supabase-provisioned environment with an empty `public`
schema — `auth`/`storage` schema structure has to already exist, which
only a real Supabase project or a local `npx supabase start` stack
provides; a vanilla Postgres instance cannot receive this backup
without first provisioning those schemas some other way. In order:

1. `psql <target> -f roles.sql`
2. `psql <target> -f public-schema.sql`
3. `psql <target> -f all-data.sql`

Two known, narrow compatibility gaps were found during the rehearsal
described below, each with its own fail-closed remediation script under
`scripts/production-backup/restore-helpers/` — never applied to the
original backup file, always written to a separate output:

- `strip-pg-attver.mjs` — some `pg_dump` versions emit a
  `pg_attver=NUMBER` column reloption the restoring Postgres doesn't
  recognize; this removes only that one exact statement shape, and
  refuses (writes nothing) if it finds a `pg_attver` line that doesn't
  match it.
- `strip-realtime-param-grant.mjs` — `GRANT SET ON PARAMETER
  "log_min_messages" TO "supabase_realtime_admin"` is a Supabase
  platform-internal grant the restoring role typically lacks privilege
  to replay; this removes only that one exact statement, with the same
  fail-closed guarantee.
- `compare-grants.mjs` — a post-restore check: compares the schema
  dump's own explicit `GRANT ... ON TABLE` statements against what the
  restored target actually has, per table/role, and reports any
  discrepancy in either direction. Its own header comment explains one
  expected, non-concerning "discrepancy" it will always report
  (`anon`/`authenticated` privileges granted via `ALTER DEFAULT
  PRIVILEGES` rather than an explicit `GRANT`).

If the backup predates a migration that has since shipped (check by
comparing the latest row in the restored `_prisma_migrations` table
against `prisma/migrations/`'s own latest folder), finish with
`npx prisma migrate deploy` against the restored target to reach the
current schema — this is the normal, already-existing migration
tooling, nothing restore-specific.

**What was actually verified (2026-12-04), and what that does and does
not establish.** The one backup that exists
(`20261203T155600Z`) was rehearsed end to end into a fully isolated,
throwaway local Supabase project — its own `project_id`, its own
Docker containers, its own ports, entirely distinct from this repo's
own local dev stack, confirmed empty before anything was written to it
and completely torn down afterward (`supabase stop --no-backup`,
confirmed zero containers/volumes left behind). Confirmed:

- The schema restored without error on the first attempt (this
  particular backup needed neither remediation script, confirmed by
  running them anyway and seeing zero matches) — 64 tables, exactly one
  short of the current schema's 64 models plus `_prisma_migrations`
  (the backup predates `add_google_signup_marker`, which is additive
  and purely schema — expected, not a defect).
- The data restored without error — row counts for `Organization` (40)
  and `User` (39) matched exactly what a separate, independent live
  Production read already established; a referential-integrity check
  (every `Membership` resolving to a real `User` and `Organization`)
  found zero orphans.
- The real, generated Prisma Client (not just raw SQL) successfully
  read the restored database.
- `npx prisma migrate status` correctly reported exactly the one
  expected pending migration; `npx prisma migrate deploy` applied it
  without error, reaching "Database schema is up to date!" with all 65
  tables present (the new `GoogleSignupMarker` table included, empty —
  no rows for it exist in this backup, since it predates the feature;
  restoring from this specific backup instance would require any user
  who completed the Google-signup-completion flow after 2026-12-03 to
  redo that one step).

**What this does not establish.** Only this one backup instance was
tested — a future backup could still hit a compatibility issue this
rehearsal never saw (e.g. a `pg_dump`/Postgres version drift between
Production's actual Supabase version and whatever the local Supabase
CLI bundles at the time). This was a rehearsal into a local
`supabase start` stack, not into a freshly created, real hosted
Supabase project — the two are not guaranteed identical in every
respect. Restoring over an existing, non-empty database (the real
disaster-recovery scenario, as opposed to restoring into something
empty) was never attempted. And Storage file *bytes* recovery was not
tested at all, for the credential reason stated above — only the
metadata rows were confirmed to restore correctly.

**Storage inventory (confirmed 2026-12-04, read-only, metadata only).**
Two buckets exist — `attachments` (private) and `logos` (public) — 11
objects total, combined metadata-reported size about 363 KB, entirely
PDF/PNG/JPEG. This was cross-checked directly against a live, read-only
Production query and found identical to the backup's own copy — no
drift in the time since the backup was taken. This footprint is small
— a real file-content export is a quick job, not a large undertaking.

**Storage object bytes — export.** Two scripts exist under
`scripts/production-backup/offsite/`, both writing the same output
shape (one file per object under `<output-dir>/<bucket>/<path>`, mode
600/700, plus a `manifest.json` with per-object size and SHA-256 —
never object contents, paths, or credentials to the console). Both
scripts themselves only ever call read operations (list + download;
neither calls an upload, delete, or visibility-changing operation) —
but that is a property of the script's own code, not of either
credential. Confirmed directly against Supabase's own documentation:
neither `SUPABASE_SERVICE_ROLE_KEY` nor a Storage S3 access key is
restricted to read-only by Supabase itself — both can read, write, and
delete across every bucket (public and private) and bypass Storage RLS
entirely. The S3 key's only narrower property is *scope*, not
*privilege*: it cannot reach anything outside Storage (no database
access), while the service-role key can. Treat whichever credential is
in use with that in mind — e.g. generate it only when needed and
revoke it once the export is verified, rather than keeping it live
indefinitely.

- `export-storage-objects.mjs` — uses the Storage API via
  `@supabase/supabase-js`, needs `SUPABASE_URL` +
  `SUPABASE_SERVICE_ROLE_KEY`. Tried first; blocked in practice because
  `SUPABASE_SERVICE_ROLE_KEY` is marked **Sensitive** in this project's
  Vercel environment, and Vercel deliberately returns a literal
  `"[SENSITIVE]"` placeholder for any such variable on `vercel env
  pull` or API read — by design, with no CLI/API workaround.
- `export-storage-objects-s3.mjs` — uses Supabase's S3-compatible
  endpoint via `@aws-sdk/client-s3`, needs `STORAGE_S3_ENDPOINT`,
  `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY`,
  `STORAGE_S3_REGION` — a dedicated key pair generated directly in
  Supabase's own dashboard (Project Settings → Storage → S3
  Connection), narrower in scope than the service-role key (Storage
  only) but not in privilege within that scope, and never passing
  through Vercel's Sensitive-variable gate at all.

Both were run end to end against an isolated local Supabase stack with
synthetic fixtures (multiple buckets, a nested path, an empty bucket,
and a deliberately-wrong bucket name) and correctly downloaded every
object byte-for-byte, handled the empty bucket without error, and
refused with a clear error on the wrong bucket name rather than
silently reporting zero objects. Neither has yet been run against real
Production Storage — see the final report for current status.

### Google sign-in — Production rollout status

**Live as of 2026-12-03.** PR #241 merged, the additive `GoogleSignupMarker`
migration was applied via the guarded `npm run prisma:prod:deploy`
(confirmed `Database schema is up to date!` immediately after, and
independently by the same automated migration-status workflow described
above), and `GOOGLE_AUTH_ENABLED=true` is set on Vercel's Production
environment. A real sign-in on `https://app.aqenra.com/login`, using an
existing staff account, was confirmed in a real browser to reach that
account's existing workspace.

**Confirmed, not merely configured:**
- The "Continue with Google" button renders on the real, live `/login`
  and `/signup` pages (checked directly against the deployed HTML).
- `GET /auth/callback` with no code redirects to `/login` with the
  intended generic error toast — the deployed error-handling path works,
  not only the happy path.
- The OAuth client's **publishing status** (a distinct Google Cloud
  field from branding verification below — this one controls *who can
  attempt sign-in at all*) is **In production**, confirmed in Google
  Cloud Console's own Audience page — not merely configured in this
  repo's own flag.
- **Scope verification:** Google Cloud Console itself reported, for the
  scopes this OAuth client is currently configured with, that
  verification is not required — an operator observation in Google's
  own UI, not an inference. Independently, the code confirms why that's
  consistent: `signInWithGoogle()`
  (`src/lib/auth/google-sign-in-action.ts`) passes no `scopes` option to
  `signInWithOAuth()` at all, so only Google's default minimal scopes
  (effectively `openid`/`email`/`profile`) are ever requested — the
  category Google's formal verification process doesn't cover. Neither
  of these is a statement about branding verification, which is tracked
  separately below.
- **Brand verification is confirmed complete, as of 2026-12-05.** Domain
  ownership for `aqenra.com` had already been confirmed in Google Search
  Console (recorded above, 2026-12-04). After the resulting 24-hour wait
  elapsed, retrying on the Branding page and clicking "Publish branding"
  produced: "Your branding has been verified and is being shown to
  users." — Google's own exact wording, observed directly on that page,
  not an inference.
  **Which Google Cloud project this applies to was independently
  cross-checked, not assumed from its name:** the project is named
  "Aqenra Google Login Test" in Google Cloud Console — a name that on
  its own would suggest a test/throwaway project, not Production's real
  one. Confirmed otherwise by comparing OAuth client IDs from two
  independent sides: a direct, unauthenticated request to
  `https://mnsdhonxtameadziqvhq.supabase.co/auth/v1/authorize?provider=google`
  (the exact endpoint a real sign-in redirects through) returned a
  Google redirect containing
  `client_id=31642387589-rekr8ohnkrsj88a4b9pja4fsr7pvqjqa.apps.googleusercontent.com`,
  and this was confirmed to exactly match the Client ID shown under
  "Clients" in the "Aqenra Google Login Test" project. So despite its
  name, this project is the one actually backing Production's Google
  sign-in, and this branding verification applies to the real thing.
  That same authorization request also showed `scope=email+profile` —
  confirming what scopes the real, live authorization request actually
  asks for, which is consistent with, but a narrower and different
  observation than, Google Cloud Console's own scope-verification-status
  reporting above (that Console page itself was not re-checked in this
  round). Similarly, the OAuth client's **publishing status** above
  ("In production") was not freshly re-checked in this round either — it
  remains the prior observation, not something this round re-confirmed,
  and a working login is not evidence of it one way or the other (a
  client outside "In production" can still work for a limited audience
  of test users).

**Still open, stated precisely so it is never overclaimed:**
- **The brand-new-identity onboarding flow
  (`/signup/complete`, the marker-based completion screen) has not been
  exercised end to end with a genuinely new Google identity in a real
  browser**, after the `GoogleSignupMarker` security fix. Only a
  returning, already-provisioned account's sign-in has been confirmed
  live. Automated (mocked/injected) coverage for the new-identity path is
  extensive — see PR #241's own description — but that is not the same
  claim as a real browser round trip. The safest way to close this,
  without creating a third test account, is the local `supabase start`
  stack described in this repo's own README ("Local Google sign-in
  testing") with a genuinely new Google identity, which never touches
  the shared Production/Preview database.
- **The consent screen's "User support email"** (shown to end users)
  still shows its original address. This is a dropdown in Google Cloud
  Console → OAuth consent screen → Branding, restricted to addresses
  Google can already verify you control — changing it to a new address
  not already selectable there means creating a Google Group for that
  address first, then selecting it. This is distinct from the
  "Developer contact information" field, which Google uses to reach the
  project owner and is never shown to end users.

**What this section does not cover:** the Production database backup
taken ahead of this migration — see this file's own "Production backup
and restore" section above for its exact contents, the restore
rehearsal since performed against it, and the Storage file contents it
still does not include. Tracked separately from this feature's own
rollout.

### Live payments

Live billing is disabled by construction — there is no code path in this
repository that can currently charge a real customer or reach a real
payment provider. It stays that way until a real adapter is implemented
and connected per `docs/billing-provider-adapter.md`'s own checklist, and
is deliberately turned on.

## Production observability

`WebhookEvent` and `InvoiceEmailAttempt` durable failure state is visible
at **Platform Admin → Observability** (`/platform-admin/observability`),
a read-only, on-demand, 7-day aggregate view — no retention window to
beat, unlike Vercel's own Runtime Logs. See
[`docs/production-observability-runbook.md`](production-observability-runbook.md)
for the exact aggregate contract that page implements, its bounded,
read-only manual SQL fallback, and the status of push alerting: the
`/api/cron/failure-monitoring-alert` route now exists and is tested, but
is not yet enabled — not in `vercel.json`'s `crons` list, pending
confirmation that `RESEND_API_KEY` is actually ready for Production
sending.
