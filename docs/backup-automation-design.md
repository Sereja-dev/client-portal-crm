# Production backup automation — design and validated findings

Status: **prepared, not operational.** The workflow files, scripts, and route
in this change can all be merged without causing any automated run — no
schedule is enabled, no Production secret exists yet, no Production role has
been created, and no automated backup has ever run. Enabling any of that is a
separate, later, explicitly approved step. See `docs/operator-setup.md`'s
"Production backup and restore" section for what already exists today
(the one manual backup, its off-machine copy, and the manual Storage export)
— this document is about making that recurring and continuously verified,
not about what already happened.

Every claim below marked "confirmed" was tested against a disposable,
isolated local Supabase stack or a disposable git/Postgres instance, never
against Production or the real `aqenra-backups` repository's history.
Everything marked "estimate" or "unknown" is stated as such on purpose.

## 1. Database backup completeness and permissions

**The question:** can a role meaningfully narrower than the existing
admin/migration credential produce the same backup
`backup-production-db.sh` already produces?

**Confirmed, empirically, against a disposable local Supabase instance with
the real application schema applied:**

- A role holding only `pg_read_all_data` cannot run any of `supabase db
  dump`'s three modes (default/schema, `--data-only`, `--role-only`) — all
  three fail with `permission denied to set role "postgres"`.
- The reason: `supabase db dump` performs `SET ROLE "postgres"` internally,
  for **all three modes**, not only the schema dump — confirmed by removing
  the grant and watching the exact same error recur on `--data-only` and
  `--role-only` too. For data specifically, this is because
  `auth.users`/`storage.objects`/`storage.buckets` have Row Level Security
  enabled with zero permissive policies in a fresh project (confirmed via
  `pg_class.relrowsecurity`), so a role without `BYPASSRLS` sees zero rows
  via ordinary `SELECT` — and `pg_read_all_data` does **not** carry
  `BYPASSRLS` (confirmed in PostgreSQL's own documentation and directly: a
  role with only `pg_read_all_data` got `count = 0` from `auth.users`
  despite a real row existing, while the same role immediately after `SET
  ROLE postgres` got `count = 1`).
- The minimal grant that makes all three dump modes succeed:
  ```sql
  GRANT pg_read_all_data TO backup_automation;
  GRANT postgres TO backup_automation WITH INHERIT FALSE;
  ```
  (`postgres` here because it owns the `public` schema's objects **and**
  happens to carry `BYPASSRLS` directly — confirmed via `pg_roles.rolbypassrls`
  — so this one grant satisfies both the schema-dump's ownership-metadata
  need and the data-dump's RLS-bypass need.)
- **The critical finding:** this grant does **not** meaningfully narrow the
  role's practical privilege ceiling. `WITH INHERIT FALSE` only prevents
  *automatic* inheritance during ordinary queries — it does not prevent the
  connecting client from simply running `SET ROLE postgres;` itself.
  Confirmed directly: after this exact grant, connecting as the new role and
  running `SET ROLE postgres; CREATE TABLE should_fail(x int); DELETE FROM
  "User";` **succeeded** — full read/write/DDL, from a role whose own base
  grants are read-only.
- A narrower alternative was tried and rejected: a dedicated role holding
  only `pg_read_all_data` + `BYPASSRLS` directly (no `postgres` membership
  at all) genuinely cannot escalate — `SET ROLE` to it and attempting
  `CREATE TABLE`/`DELETE`/`UPDATE` all correctly failed. But `supabase db
  dump` itself still required `SET ROLE postgres` specifically (confirmed:
  granting only this narrower role, with `postgres` membership revoked,
  reproduced the exact same "permission denied to set role postgres" error
  on data-only and role-only dumps). There is no CLI flag to tell `supabase
  db dump` to skip the ownership/privilege metadata that triggers this (its
  `--help` output has no `--no-owner`/`--no-privileges` passthrough).
- **Conclusion:** with `supabase db dump` as it exists today — the tool
  `backup-production-db.sh` deliberately uses specifically to avoid
  cross-Postgres-version incompatibilities (the same category of issue the
  existing `strip-pg-attver.mjs` remediation exists for) — there is no role
  configuration that is both (a) capable of producing the full, faithful
  backup this project already relies on and (b) meaningfully safer than
  admin-equivalent if its password leaks. A separate credential from the
  migration/deploy one is still worth having, for rotation and access-log
  separation, but it is not a privilege reduction in the usual sense. The
  only way to get a genuinely narrower credential would be switching to raw
  `pg_dump --no-owner --no-privileges` for schema/role dumping, which
  reintroduces the exact cross-version risk `supabase db dump` exists to
  avoid — not a change to make without its own separate, explicit decision.
- The failure mode without the grant is **loud, not silent**: `supabase db
  dump` exits non-zero with an explicit error; it does not produce a
  quietly-incomplete backup. `backup-production-db.sh`'s own `dump_one`
  fail-closed checks would catch this either way.

The exact statement to run, if and when approved, is in
`scripts/production-backup/automation/create-backup-role.sql` (not executed
by anything — reference only).

## 2. Storage credentials

Already established (see `docs/operator-setup.md`) and reconfirmed here: a
Supabase Storage S3 access key is full read/write/delete across every
bucket and bypasses Storage RLS entirely — Supabase's own documentation
states this explicitly, and there is no dashboard or API option to restrict
one to read-only or to a specific bucket. The only genuinely narrower
alternative Supabase documents — session-token/RLS-respecting access,
"scoped to the authenticated user" — is inherently per end-user, not a
blanket credential a backup job could use, and building a custom RLS
policy to support a backup-scoped claim would itself be a Production
policy change, not something to do as part of this preparation.

**This credential's safety, for this automation, comes entirely from what
the export script's own code calls** (`ListObjectsV2`/`GetObject` only,
confirmed in `export-storage-objects-s3.mjs` — no `PutObject`/`DeleteObject`
call exists anywhere in it), never from the credential itself being
restricted. Stated here again because it must never be described as "a
read-only key" in any future documentation or commit message — it is not.

## 3. Consistency and recovery

The database and Storage backups are two independent systems, captured a
few minutes apart in the same job run — never atomic. The workflow
deliberately captures **Storage first, then the database second** (see
`backup-create.yml`'s step order), so that an object uploaded in the gap
has its database row captured by the (now-later) database snapshot, even
though the object bytes themselves predate that row in the Storage
snapshot — a dangling-but-visible reference, rather than an orphaned,
invisible blob. Either ordering leaves *some* narrow inconsistency window;
this is the direction judged more diagnosable, not a claim of atomicity.

Every run writes a `run-manifest.json` alongside the two encrypted files,
recording `storageExportStartedAt`, `storageExportFinishedAt`,
`databaseDumpStartedAt`, and `databaseDumpFinishedAt` — enough to compute
the exact inconsistency window for any given day's backup and check
whether a specific object/row discrepancy falls inside it, without
guessing.

**What data loss remains possible, stated plainly:**
- Anything written between the last successful run and a real disaster —
  bounded by whatever frequency is enabled (daily, to start).
- Anything written inside the few-minute Storage-then-database gap on any
  single run — bounded by that run's own `run-manifest.json`.
- Anything lost during a missed run that monitoring (section 6) fails to
  catch.
- Everything, permanently, if the recovery private key is ever lost with no
  surviving copy — already mitigated once (password manager, confirmed
  reachable from a second device) but still the one dependency that makes
  every other safeguard here moot if it ever fails.

## 4. Encryption and credentials in CI

- Both backups are encrypted **on the runner**, before the push step, using
  only the existing recovery key's **public** half (`BACKUP_ENCRYPTION_PUBLIC_KEY`
  — not sensitive; safe to store as a plain secret or even committed in
  plain sight). The matching private key is never added to this
  repository's secrets and never enters any CI job.
- Every secret is passed via a step's `env:` mapping and referenced only as
  a quoted shell variable — never spliced into script text — the same
  pattern `production-migration-status.yml` already uses, for the same
  reason (a value containing `"`, `$`, or a backtick must never be
  re-interpreted by the shell).
- The ephemeral Production env file and every plaintext intermediate
  (`db-backup/`, `storage-export/`, the two `.tar.age` files before the
  push, the manifest) are removed in a final `if: always()` step — nothing
  plaintext is ever uploaded as a workflow artifact, logged, or left behind
  past the job's own ephemeral workspace.
- **Triggers:** `workflow_dispatch` only. Deliberately never `pull_request`
  or `pull_request_target` — this repository is public, and those trigger
  types are the ones that can expose secrets to code from an untrusted
  fork. `workflow_dispatch` requires an authenticated human with write
  access to invoke it.
- **Branch protection:** confirmed (via the GitHub API), `main` currently
  has none. On a single-owner repository this is a low practical risk, but
  it is a real, standing fact: anyone who ever gains push access could
  alter this workflow file. Worth revisiting if collaborators are ever
  added.
- **The "Production" GitHub Environment:** confirmed (via the GitHub API)
  it currently has `protection_rules: []` and `deployment_branch_policy:
  null` — using it scopes which secrets this job can see, but adds **no**
  approval gate today. Stated plainly so it is never mistaken for one.

## 5. Retention and storage growth

**Tested, not assumed:** in a disposable local git repository, three
~500 KB random (high-entropy, like encrypted ciphertext) files were
committed, then two of the three were removed via `git rm` + a new commit.
`.git`'s on-disk size did **not** shrink — the "removed" blob remained
fully present and fetchable by its exact original SHA and byte count. Git
delta-compression cannot help across daily encrypted backups either, since
each is independent high-entropy ciphertext with nothing in common for a
delta to exploit.

**Conclusion:** deleting files from `aqenra-backups` in new commits does
**not** bound its storage footprint. A genuinely bounded footprint would
require either an actual history rewrite (`git filter-repo` or an
equivalent, followed by a force-push and garbage collection) — destructive,
and exactly the kind of operation this change will never perform
automatically — or moving to a storage backend that supports real
deletion (object storage with lifecycle rules), which is not provisioned
today.

**This change ships with no automated pruning at all.** Growth is accepted
and estimated, not hidden: at current scale (database backup ~650 KB,
Storage backup ~400 KB today, growing with real usage) daily backups add
roughly ~1 MB/day, uncompressed by git, indefinitely — on the order of
350–400 MB/year at today's data volume. This is sustainable for a long
time on a free private repository, but it is unbounded, and that fact
should not be allowed to quietly stop being true as usage grows. Any future
pruning — whether a shallow "keep only recent backups visible at HEAD" (which,
per the above, does **not** reduce storage) or a real history rewrite (which
does, but is destructive) — is its own separate, explicitly approved
decision; this change does not attempt to make it.

## 6. Monitoring

Two distinct failure modes, two distinct mechanisms:

- **A run that starts and fails:** caught by GitHub's own default failure
  notification for a failed Actions run — free, already how failures in
  this repository's other workflows are learned about today.
- **A run that never happens at all** (GitHub Actions disables a scheduled
  workflow after 60 days with no activity on the default branch, among
  other possible platform-level gaps): a failure *inside* the same
  workflow, or a second workflow on the same scheduler, cannot detect this
  by construction — silence from a scheduler that never fired looks
  identical to silence from a scheduler that is simply quiet. This needs a
  mechanism that does not depend on GitHub Actions' scheduler at all.

  **Chosen mechanism:** Vercel Cron — a completely separate scheduling
  system already active on this exact project (`vercel.json` already lists
  six existing cron jobs; nothing new is being provisioned). A new route,
  `src/app/api/cron/backup-health-check/route.ts` (included in this
  change), checks `aqenra-backups`' latest commit timestamp via the GitHub
  API and emails every address in `PLATFORM_ADMIN_EMAILS` (already
  configured, reused as-is) if it is older than 36 hours, using the
  existing `sendEmailViaResend` helper and `INVITATION_FROM_EMAIL` (also
  already configured, reused as-is).

  **Confirmed, directly:** the exact GitHub API call this route makes
  (`GET /repos/Sereja-dev/aqenra-backups/commits?per_page=1`) was run
  read-only against the real repository and returned a correct, sensible
  commit timestamp.

  **Not yet confirmed:** whether `RESEND_API_KEY` is itself marked
  Sensitive in Vercel the same way `SUPABASE_SERVICE_ROLE_KEY` was found to
  be (which would block retrieving it, though not necessarily block it from
  working as a live secret the deployed app already uses) — an attempt to
  check this was blocked by this session's own permission controls before
  it could run, so it is reported as genuinely unknown, not assumed either
  way. A real end-to-end send has not been tested. Before relying on this
  alert, send one real test email through the deployed route (with a
  throwaway "stale" condition) and confirm it actually arrives.

  **Not yet enabled:** this route exists in the codebase but is **not**
  added to `vercel.json`'s `crons` list in this change — adding it there
  would make it live immediately on the next Production deploy, which
  would run before the required `BACKUP_REPO_READONLY_TOKEN` secret exists
  and before any real backup has ever run, both of which this change is
  not meant to trigger yet. Adding that one line is the explicit, separate
  "enable" step, alongside provisioning that token (a fine-grained GitHub
  PAT scoped only to read `aqenra-backups`' contents).

## 7. Restore verification

Automatically verifying that a backup *actually restores* requires
decrypting it — which requires a private key. Keeping the real recovery
key out of CI entirely (as this whole effort has done throughout) means CI
cannot, by itself, rehearse a restore with that key.

**The tradeoff, stated precisely:** `age` supports encrypting for multiple
recipients. A backup could be encrypted for both the real recovery key
(unchanged, for real disaster recovery) and a second, CI-only verification
key, letting an automated job decrypt its own copy and run real sanity
checks. But — confirmed by how `age` recipients work, not assumed — **any**
recipient a file was encrypted for can decrypt that entire file. A
CI-only verification key, if it is ever added as a second recipient to
every backup, would be able to decrypt **every** backup ever encrypted
that way, past and future, exactly as fully as the real key can. It is not
a "weaker, limited" key in terms of confidentiality — only in terms of
where its holder (a GitHub Actions secret store) is trusted to keep it
secret. A leak of this key would be a confidentiality incident of the same
severity as a leak of the real key, even though it would not let anyone
forge a *new* backup or do anything the real key couldn't already do.

**This change does not enable automated restore verification.** It ships
`scripts/production-backup/automation/restore-verify.sh` — tested
end-to-end against fully synthetic data (a disposable local Postgres
container, a from-scratch schema/data pair encrypted with a throwaway
test-only key, decrypted, restored, and checked for row presence and
referential integrity; a wrong-key attempt correctly failed loudly) — as a
ready, reviewed script, not yet wired into any scheduled job. Whether to
accept the dual-key exposure tradeoff and build the second workflow around
it, or to keep restore rehearsal manual and periodic (as it has been twice
so far, each time proven to work), is an open decision for you, not
assumed either way here.

**What `restore-verify.sh` proves, each time it passes:** the exact
encrypted file it was pointed at decrypts correctly with the key it was
given, restores without a SQL error, and the result has no orphaned
`Membership` rows and at least one `Organization`/`User`. **What it does
not prove:** anything about Storage file consistency with that same
snapshot, anything beyond those specific checks, or that the verification
key's own custody is as well-protected as the real key's.

## 8. Cost and prerequisites

| Item | Status | Cost |
|---|---|---|
| GitHub Actions minutes | `client-portal-crm` is a public repository (confirmed via `gh repo view`) | Free, unlimited |
| `aqenra-backups` storage | private repo, 645 KB today (confirmed), growing ~1 MB/day uncompressed (estimate, see §5) | Free at this scale for a long time; not bounded |
| Vercel Cron | already active on this project (6 existing jobs, confirmed via `vercel.json`); exact plan tier (Hobby vs. Pro) not confirmed, though a once-daily job fits either | Likely free; plan tier is a genuine unknown, not assumed |
| New Postgres role (`backup_automation`) | not created | Requires a separately-approved Production change; SQL ready in `create-backup-role.sql` |
| `PRODUCTION_DATABASE_URL_BACKUP` / `PRODUCTION_DIRECT_URL_BACKUP` / `PRODUCTION_SUPABASE_PROJECT_REF` (GitHub Environment secrets) | not created | Depends on the role above existing first |
| Storage S3 key for automation | not created | Full read/write/delete, no cost, see §2 |
| `BACKUP_ENCRYPTION_PUBLIC_KEY` (GitHub secret) | not created | The existing public key value; not sensitive |
| `AQENRA_BACKUPS_REPO_TOKEN` (GitHub secret) | not created | A fine-grained PAT, scoped to `aqenra-backups`, `contents: write` |
| `BACKUP_REPO_READONLY_TOKEN` (Vercel env var) | not created | A fine-grained PAT, scoped to `aqenra-backups`, read-only |
| Adding the health-check route to `vercel.json`'s `crons` | not done | The explicit "enable monitoring" step |
| Adding a `schedule:` trigger to `backup-create.yml` | not done | The explicit "enable backups" step |

Nothing above has been created, enabled, or run against Production. This
document and the files it describes are the reviewed proposal; turning any
specific row from "not created" to "created" is a separate action, taken
only when you ask for it.
