-- Reference only — NOT executed by any script in this repository, and
-- NOT run against Production as part of preparing this change. Creating
-- a Production role is a Production change requiring its own explicit
-- approval; this file exists so that approval has an exact, reviewed
-- statement to approve, rather than something improvised at the time.
--
-- Must be run as a true superuser (supabase_admin in this project — the
-- connecting "postgres" role here is NOT a superuser and cannot perform
-- this grant; confirmed empirically, see docs/backup-automation-design.md).
--
-- IMPORTANT, read before running: this role's practical privilege
-- ceiling is NOT meaningfully narrower than full admin access. The
-- GRANT ... WITH INHERIT FALSE membership below means ordinary queries
-- run as this role cannot write or alter anything — but ANY client
-- holding this role's password can issue `SET ROLE postgres;` itself
-- (not only supabase db dump internally) and from that point has
-- unrestricted read/write/DDL, confirmed directly against a disposable
-- local instance. This is unavoidable with `supabase db dump` as
-- currently implemented (it requires SET ROLE to the schema-owning role
-- for all three of its dump modes — schema, data, and role), not a
-- mistake in this file. See docs/backup-automation-design.md's "Database
-- backup completeness and permissions" section for the full empirical
-- trail. The value of a separate role here is credential isolation
-- (independent rotation, distinguishable access logging from the
-- migration/deploy credential) — not privilege reduction.
--
-- <generate-a-strong-random-password> below is a placeholder — generate
-- a real one at creation time (e.g. `openssl rand -base64 32`) and place
-- it only into the GitHub Environment secret this role's connection
-- string will live in. Never commit a real password to this file.

CREATE ROLE "backup_automation" WITH LOGIN PASSWORD '<generate-a-strong-random-password>';

-- Baseline read access across every schema/table — does not by itself
-- bypass Row Level Security (confirmed: RLS-enabled tables with no
-- permissive policy, e.g. auth.users/storage.objects/storage.buckets in
-- this project, return zero rows under this grant alone).
GRANT pg_read_all_data TO "backup_automation";

-- The grant that makes `supabase db dump` actually work for schema,
-- data, and role-only modes alike (SET ROLE "postgres" is what pg_dump
-- performs internally for all three, confirmed empirically) — and the
-- grant that makes this role's practical privilege ceiling equal to
-- postgres's, per the warning above. WITH INHERIT FALSE only prevents
-- AUTOMATIC/PASSIVE inheritance for ordinary queries; it does not
-- prevent an explicit `SET ROLE "postgres";` from the same credential.
GRANT "postgres" TO "backup_automation" WITH INHERIT FALSE;

-- Sanity checks to run immediately after creating this role (read-only,
-- safe to run as part of the same approved change):
--   Confirm ordinary queries still cannot write:
--     SET ROLE backup_automation; -- as this new role's own session
--     CREATE TABLE should_fail(x int); -- must fail
--     DELETE FROM "User" LIMIT 1; -- must fail
--   Confirm SET ROLE postgres is available and bypasses RLS (this is the
--   expected, documented capability this role needs — not a bug to
--   "fix"):
--     SET ROLE postgres;
--     SELECT count(*) FROM auth.users; -- must succeed, non-zero if any exist
