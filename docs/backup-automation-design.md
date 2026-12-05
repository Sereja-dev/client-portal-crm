# Production backup automation — design and validated findings

**Hard constraint, stated by the project owner and respected throughout
this document: no new credential with full administrative database
access, or full read/write/delete Storage access, will be granted to
unattended automation.** A credential is not treated as acceptable merely
because the script or workflow that would use it only issues read
operations — the credential's own actual scope is what matters. Where no
option exists that is both (a) genuinely narrower than that and (b)
capable of fully automating a complete backup, this document says so
plainly rather than proposing the excluded option anyway.

Status: **no backup automation is implemented or enabled.** Nothing here
runs, is scheduled, or has ever run against Production. See
`docs/operator-setup.md`'s "Production backup and restore" section for
what already exists today — the one manual, point-in-time database
backup, its verified off-machine copy, and the one manual, point-in-time,
supervised Storage export — all performed by a human running an existing
script, once each, with Production-admin-equivalent access used only in
that human-supervised, immediately-bounded way. Each is a snapshot of the
state at the moment it was taken, not an ongoing or repeating process —
nothing protects data written since. That pattern is not what this
document is proposing to change for the parts that cannot be safely
automated — see the conclusions below.

Every claim below marked "confirmed" was tested against disposable,
isolated infrastructure (local Supabase stacks, a disposable Postgres
container, a disposable git repository), never against Production or the
real `aqenra-backups` repository's history. Everything marked "per
Supabase's official documentation" cites the exact page. Everything
marked "estimate" or "unknown" is stated as such on purpose.

## 1. Database backups and privileges

### 1a. Provider-managed backups (Supabase's own feature — zero new credentials)

Supabase's own "Daily Backups" and "Point-in-Time Recovery" (PITR) are
platform-managed: Supabase operates them with its own internal access,
never a credential this project provisions or controls. This is the only
option in this entire document that involves **no new credential of any
kind**.

Per Supabase's official documentation (`https://supabase.com/docs/guides/platform/backups`,
`https://supabase.com/pricing`):
- **Daily Backups** are a feature of the Pro (7-day retention), Team
  (14-day), and Enterprise (up to 30-day) plans — not a separate paid
  add-on on top of the plan price, though the documentation does not use
  the exact words "no extra cost," and Enterprise's own backup terms are
  listed as "Custom" on the pricing page rather than a fixed number. Pro
  starts at $25/month per Supabase's current pricing page. The Free plan
  has none — Supabase's own docs recommend Free-plan projects "regularly
  export their data using the Supabase CLI `db dump` command and maintain
  off-site backups" (the same mechanism `backup-production-db.sh` already
  uses).
- **PITR** is a paid add-on on top of Pro/Team/Enterprise (from ~$100/month
  for 7-day retention, billed hourly; ~$200/month for 14 days; ~$400/month
  for 28 days; Enterprise can get longer retention still), not included on
  Free. Enabling PITR **replaces** Daily Backups — the documentation
  states projects do not get both at once.
- **Confirmed: this project's Supabase project is currently on the Free
  plan** — neither feature is available today without a paid upgrade,
  which is the project owner's own cost decision, not something assumed
  or recommended here either way.
- **Confirmed by the documentation, explicitly:** "Database backups do
  not include objects you store via the Storage API, as the database only
  includes metadata about these objects." This sentence is general to
  "Database backups," not stated separately for PITR by name — treating
  it as applying to both is a reasonable reading of the page's structure,
  not a second, independent quote. Either way, no Supabase-managed
  database backup mechanism covers actual Storage file bytes.
- Restoration is self-service (Dashboard → Database → Backups), in-place
  or into a duplicated project; the documentation is ambiguous/internally
  inconsistent about whether a backup can be downloaded as a portable
  file (one line implies downloadable files exist, another says physical
  backups "are not available for direct download") — this was not
  resolved by reading further pages and is reported as genuinely unclear
  rather than guessed at.

**If this project is ever upgraded to Pro or higher, Daily Backups would
cover the database side with literally zero new credentials, automation
code, or privilege questions at all** — the strongest option in this
document by that measure, limited only by not covering Storage bytes and
by the unresolved download/portability question above.

### 1b. A role narrow enough to run `supabase db dump` does not exist

**Confirmed, empirically, against a disposable local Supabase instance
with the real application schema applied:** `supabase db dump` (the tool
`backup-production-db.sh` already uses, deliberately, to avoid
cross-Postgres-version incompatibilities) performs `SET ROLE "postgres"`
internally for **all three** of its modes — schema, `--data-only`, and
`--role-only` alike. A role holding only `pg_read_all_data` fails on all
three with `permission denied to set role "postgres"`.

The only grant that makes all three modes succeed —
`GRANT postgres TO <role> WITH INHERIT FALSE` — does **not** meaningfully
narrow the role's practical privilege ceiling: `WITH INHERIT FALSE` only
blocks *automatic* inheritance during ordinary queries. Confirmed
directly: a client holding this role's password can simply run
`SET ROLE postgres; DELETE FROM "User";` itself, with full success — the
same escalation path `supabase db dump` uses internally is available to
anyone with the credential, not only to that one tool. **This is exactly
the kind of credential the project owner has ruled out, and it is not
proposed here.** No CLI flag exists to make `supabase db dump` skip the
metadata that triggers this (confirmed via its own `--help` output — no
`--no-owner`/`--no-privileges` passthrough), and there is no role
configuration that both satisfies this tool's requirements and stays
genuinely narrow.

### 1c. A genuinely narrow role exists — for ongoing changes only, not a full backup

A real alternative, tested and confirmed, not merely theorized: a role
with **only** the Postgres `REPLICATION` attribute plus explicit,
per-table `SELECT` grants — no `pg_read_all_data`, no `postgres`
membership, no `BYPASSRLS`.

**Confirmed safe:** this role cannot `SET ROLE` to anything, cannot
`DELETE`/`UPDATE`/`CREATE` anything — including on a table it was
explicitly granted `SELECT` on — and cannot `SELECT` any table it was not
explicitly granted. Its only privileged capability is creating a logical
replication slot and streaming changes for tables added to a publication
it has `SELECT` on.

**Confirmed to work for the data this role needs most — ongoing changes
to RLS-protected tables:** a fresh `INSERT` into `auth.users` (Row Level
Security enabled, zero permissive policies, same table that silently
returns zero rows to a plain `pg_read_all_data` role) streamed correctly
to this role via `pg_recvlogical` — logical replication's WAL-level
change stream is not filtered by RLS the way an ordinary `SELECT` is.

**Confirmed NOT to work for a full backup — the real limitation:** the
*initial* snapshot a subscription performs when it first starts uses an
ordinary `SELECT`/`COPY` internally, which **is** subject to RLS.
Confirmed directly, side by side, through the exact same role and
mechanism: a pre-existing `storage.buckets` row (RLS-enabled) did **not**
appear after the initial sync reported "finished" successfully, while a
pre-existing `"Organization"` row (not RLS-enabled) **did** sync
correctly. This role can capture everything that happens from the moment
its replication slot is created onward, forever, unattended — but it
cannot retrieve the auth/storage baseline that already exists. The exact
grants and caveats are in
`scripts/production-backup/automation/create-backup-replication-role.sql`
(reference only, not executed, not wired into anything).

Turning this into an actual backup system would also mean building and
operating a maintained standby that consumes the replication stream and
periodically materializes it into something restorable — a materially
larger undertaking than anything else in this document, and **not
implemented here**. It is documented as a real, available, narrow-privilege
option for *future* work, not something built now.

### 1d. Conclusion for the database

No option exists today that is simultaneously (a) unattended/automated,
(b) genuinely narrower than admin-equivalent, and (c) produces a complete,
restorable backup matching what `backup-production-db.sh` already
produces. Three honest paths, not a recommendation to pick one
unilaterally:
1. **Upgrade to Supabase Pro or higher** and get Daily Backups with zero
   new credentials — covers the database (modulo the unresolved
   download-portability question above), still never Storage bytes. A
   cost decision, not made here.
2. **Keep database backups manual**, exactly as today:
   `backup-production-db.sh`, invoked by a person, using the existing
   admin-equivalent credential only in that supervised, bounded way —
   never handed to an unattended job. This changes nothing about what
   already exists; it is the default if neither other path is taken.
3. **Build the replication-based system** from §1c as real, separate,
   larger future work, accepting that it still needs a periodic
   human-supervised bootstrap for the auth/storage baseline.

## 2. Storage object bytes — no automatable option exists under this constraint

Reconfirmed directly against Supabase's own documentation
(`https://supabase.com/docs/guides/storage/s3/authentication`,
`https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore`,
`https://supabase.com/docs/guides/self-hosting/copy-from-platform-s3`):
Supabase's own authentication docs state plainly, "S3 access keys provide
full access to all S3 operations across all buckets and bypass RLS
policies" — confirmed, quoted directly, not inferred. Supabase's own
documented Storage migration script also explicitly instructs the reader
to "Get the secret keys or service_role keys," i.e. the same
full-privilege credential. **What the documentation does not do** is
explicitly confirm the *absence* of any way to scope an S3 key down —
that is a negative claim the docs don't make either way, so it is stated
here as "not documented as available," not "confirmed impossible." The
one scoped alternative the same page does document — a Session Token
using a signed-in user's own JWT, which does respect Storage RLS — is
inherently per end-user, not a blanket credential a backup job could
authenticate as; building a custom RLS policy to grant such a token
backup-wide read access would itself be a Production policy change, not
evaluated further here. No dedicated "Storage backup" feature exists in
the Supabase documentation pages checked here (only Copy, Delete,
Download, Object Versioning, Lifecycle Policies, and Buckets pages exist
for Storage, none framed as backup) — reported as "not found in the
pages checked," not as a claim that no such feature exists anywhere on
Supabase's site.

This is architectural, not a gap in searching: logical replication
(§1c) cannot help here either, for a reason beyond RLS — Storage object
**bytes** live in a separate object store entirely outside Postgres.
Replication streams Postgres WAL; it has no path to the actual file
content at all, only to `storage.objects`' own metadata rows (already
covered by the database backup).

**Conclusion: there is no automatable path for Storage object bytes that
respects the stated constraint.** The practical alternative, already
proven once in this project rather than proposed for the first time
here: a human generates a fresh Storage credential, performs one
supervised export, and revokes the credential immediately afterward —
exactly what happened for the Storage export already completed and
verified. That pattern is not something this document changes; it is the
one that remains.

## 3. Consistency and recovery

Not evaluated further in this revision — the database/Storage capture
ordering discussion from the earlier version of this design assumed an
automated workflow performing both captures in one run, which no longer
exists per §1 and §2 above. If manual backups of both kinds are ever
taken closer together in time on purpose, the same reasoning (capture
Storage first, so a race leaves a visible dangling reference rather than
an invisible orphan) still applies and is worth following by hand.

## 4. Encryption and credentials — what remains valid regardless

Nothing about encryption changes: any backup, manual or future, should
continue to be encrypted locally with the existing recovery key's public
half before leaving the machine that produced it, exactly as both
existing backups already are. The private key still never belongs in CI
or any unattended environment — this was never in question and remains
true.

## 5. Retention and storage growth

Unchanged from the earlier investigation, and still directly relevant to
manual backups accumulating in `aqenra-backups` over time: **tested, not
assumed**, in a disposable local git repository, three ~500 KB random
(high-entropy, like encrypted ciphertext) files were committed, then two
were removed via `git rm` + a new commit. `.git`'s on-disk size did
**not** shrink — the "removed" blob remained fully present and fetchable
by its exact original SHA and byte count.

**Conclusion, unchanged:** deleting files from `aqenra-backups` in new
commits does not bound its storage footprint; a real bound needs either
a destructive history rewrite (never automated) or a different storage
backend with real deletion (not provisioned). Each manual backup still
adds its full size, permanently, at today's rate (~650 KB per database
backup, Storage backups sized to whatever is actually exported) —
sustainable for a long time at this project's current scale, not
bounded, and worth re-examining as that scale changes.

## 6. Monitoring — independent of what triggers a backup

The health-check design is unaffected by the change in §1/§2: whatever
takes a backup (a person, or Supabase's own Daily Backups if ever
enabled), detecting "no recent backup exists" still benefits from a
mechanism independent of whatever produced the backup in the first
place.

`src/app/api/cron/backup-health-check/route.ts` (included in this
change) checks `aqenra-backups`' latest commit timestamp via the GitHub
API — confirmed, read-only, against the real repository — and would
email `PLATFORM_ADMIN_EMAILS` via the existing `sendEmailViaResend`
helper if it is older than 30 days. That threshold is deliberately set
for "has this been completely forgotten about," not "did last night's
automated job succeed" — there is no automated job today, so a
short/daily threshold would just alert constantly and become noise. This
uses Vercel Cron, a completely separate scheduling system from GitHub
Actions, already active on this project (six existing jobs in
`vercel.json`) — chosen specifically because a check sharing its
scheduler with whatever it is monitoring cannot detect that scheduler
failing to fire at all.

Confirmed with real integration tests (`test/integration/cron/backup-health-check.test.ts`,
9 passing): authorization is enforced identically to every other cron
route in this app (401 without the correct bearer secret, including when
`CRON_SECRET` itself is unset, and a session cookie is never a
substitute); and — the specific thing worth stating plainly — **calling
this route right now, with the correct secret, before
`BACKUP_REPO_READONLY_TOKEN` exists, makes zero outbound calls**: no
GitHub API request, no email send, just a controlled 500. The route is
reachable the moment it is deployed (it is an ordinary Next.js API
route, independent of whether it is in `vercel.json`'s `crons` list —
confirmed, not assumed), but has no effect without both the correct
bearer secret and its own configuration.

**Not yet confirmed:** whether `RESEND_API_KEY` is Sensitive-flagged the
way `SUPABASE_SERVICE_ROLE_KEY` was found to be; an attempt to check was
blocked by this session's own permission controls and is reported as
unknown, not assumed. A real end-to-end send has not been tested.

**Not yet enabled:** this route is not added to `vercel.json`'s `crons`
list — doing so, plus provisioning a read-only `BACKUP_REPO_READONLY_TOKEN`
(scoped only to reading `aqenra-backups`), is the explicit, separate
"enable monitoring" step. This part of the design needs no database or
Storage credential at all and is not affected by the constraint in §1/§2.

## 7. Restore verification

Unaffected by §1/§2 for the same reason as §6 — verifying that a given
encrypted backup restores correctly needs only that backup file and a
decryption key, regardless of how the backup was produced.

**The dual-key tradeoff, unchanged from the earlier investigation:**
`age` lets a file be encrypted for multiple recipients, but **any**
recipient can decrypt the whole file. A CI-only verification key, if
added as a second recipient, could decrypt every backup ever encrypted
that way — exactly as fully as the real recovery key, not a "weaker"
key in terms of confidentiality. Its leak would be as serious as the
real key's leak.

`scripts/production-backup/automation/restore-verify.sh` (included in
this change) was tested end-to-end against fully synthetic data — a
disposable Postgres container, a from-scratch `roles.sql`/`public-schema.sql`/`all-data.sql`
set with real `Organization`/`User`/`Membership` rows, encrypted with a
throwaway test-only key, decrypted, restored, and checked for row
presence and zero orphaned `Membership` rows; a wrong-key attempt failed
loudly. It is not wired into any scheduled job — whether to accept the
dual-key tradeoff remains an open decision, not assumed.

## 8. Cost and prerequisites

| Item | Status | Cost / note |
|---|---|---|
| Supabase Daily Backups (§1a) | NOT enabled — current plan is Free | Would require upgrading to Pro ($25/month base, per Supabase's pricing page) or higher; a cost decision, not made here |
| Supabase PITR (§1a) | NOT enabled | Paid add-on on top of Pro+, from ~$100/month |
| A new admin-equivalent Postgres role for automation (§1b) | **Rejected** — violates the stated constraint | Not created, not proposed as the final solution |
| A narrow `REPLICATION`-only role (§1c) | NOT created — reference SQL only, no workflow built around it | Requires a separately-approved Production change if ever pursued; the larger replication-based backup system is unbuilt future work |
| A Storage credential for automated export (§2) | **No option satisfies the constraint** — not proposed | N/A |
| `aqenra-backups` storage growth (§5) | Unbounded by design, ~650 KB per manual database backup today | Free at this scale for a long time on a private repo |
| `src/app/api/cron/backup-health-check/route.ts` (§6) | Code exists, not enabled | Needs `BACKUP_REPO_READONLY_TOKEN` (read-only PAT) and one `vercel.json` line; independent of §1/§2 |
| `scripts/production-backup/automation/restore-verify.sh` (§7) | Tested against synthetic data, not wired into any job | Independent of §1/§2; the dual-key tradeoff is the open decision |

Nothing above has been created, enabled, or run against Production.
