// Post-restore verification helper (see ../../../docs/operator-setup.md's
// "Production backup and restore" section). Compares what a schema dump
// actually DECLARES (via its own explicit GRANT statements) against what
// a restored target ACTUALLY has, per table/role. Reports every
// discrepancy — in either direction — rather than assuming a blanket
// revoke is correct. Never prints row data; only table/role/privilege
// identifiers, which this project already treats as non-secret (table
// names appear throughout its own public source code).
//
// Note: this only inspects explicit `GRANT ... ON TABLE` statements — it
// does not account for `ALTER DEFAULT PRIVILEGES` (the mechanism
// Supabase's own anon/authenticated roles typically get their table
// access through), so those roles will routinely show as having "extra"
// privileges here. That is expected, not a finding — confirm the actual
// mechanism (explicit grant vs. default-privilege grant) before treating
// any "extra" result as a real discrepancy.
//
// Usage: node compare-grants.mjs <schema-dump.sql> <postgresql://target-connection-string>
import { readFileSync } from "node:fs";
import { Client } from "pg";

const schemaPath = process.argv[2];
const targetConnString = process.argv[3];
if (!schemaPath || !targetConnString) {
  console.error("Usage: node compare-grants.mjs <schema-dump.sql> <postgresql://target-connection-string>");
  process.exit(1);
}

const dumpText = readFileSync(schemaPath, "utf8");
const declared = new Map(); // "table|role" -> Set(privileges)
const grantRe = /^GRANT ([A-Z, ]+) ON TABLE "([a-z_]+)"\."([A-Za-z0-9_]+)" TO "([a-z_]+)"/;
for (const line of dumpText.split("\n")) {
  const m = grantRe.exec(line);
  if (!m) continue;
  const [, privs, schema, table, role] = m;
  if (schema !== "public") continue;
  const key = `${table}|${role}`;
  const set = declared.get(key) ?? new Set();
  for (const p of privs.split(",").map((s) => s.trim())) {
    if (p === "ALL") ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].forEach((x) => set.add(x));
    else set.add(p);
  }
  declared.set(key, set);
}

const client = new Client({ connectionString: targetConnString });
await client.connect();
const res = await client.query(`
  SELECT table_name, grantee, privilege_type
  FROM information_schema.table_privileges
  WHERE table_schema = 'public' AND grantee NOT IN ('postgres', 'supabase_admin')
`);
await client.end();

const actual = new Map();
for (const row of res.rows) {
  const key = `${row.table_name}|${row.grantee}`;
  const set = actual.get(key) ?? new Set();
  set.add(row.privilege_type);
  actual.set(key, set);
}

const allKeys = new Set([...declared.keys(), ...actual.keys()]);
let extraCount = 0;
let missingCount = 0;
const extraDetail = new Map(); // role -> Set(privileges) aggregated across tables, for a compact summary
for (const key of allKeys) {
  const declaredSet = declared.get(key) ?? new Set();
  const actualSet = actual.get(key) ?? new Set();
  const extra = [...actualSet].filter((p) => !declaredSet.has(p));
  const missing = [...declaredSet].filter((p) => !actualSet.has(p));
  if (extra.length > 0) {
    extraCount++;
    const [, role] = key.split("|");
    const roleSet = extraDetail.get(role) ?? new Set();
    extra.forEach((p) => roleSet.add(p));
    extraDetail.set(role, roleSet);
  }
  if (missing.length > 0) missingCount++;
}

console.log(`Tables/roles with EXTRA privileges on the target (present but not declared by the dump): ${extraCount}`);
for (const [role, privs] of extraDetail) {
  console.log(`  role "${role}": extra privileges found — ${[...privs].join(", ")}`);
}
console.log(`Tables/roles with MISSING privileges on the target (declared by the dump but absent): ${missingCount}`);
