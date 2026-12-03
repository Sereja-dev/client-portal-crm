import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    // Sibling Git worktrees created inside this checkout (one full copy of
    // the app each, including its own generated Prisma client) — not part
    // of this checkout's source.
    "client-portal-crm-*/**",
    // Supabase CLI's own scratch directory for a running local stack,
    // regenerated fresh by every `supabase start` (confirmed: its only
    // other sibling, supabase/.branches, holds no source; supabase/snippets
    // is empty) — gitignored already (supabase/.gitignore's own ".temp"
    // entry), never committed, and not developer-authored. Scoped to this
    // one directory, not the rest of supabase/ (config.toml, migrations),
    // which stays linted normally.
    "supabase/.temp/**",
  ]),
]);

export default eslintConfig;
