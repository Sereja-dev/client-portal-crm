import { NextResponse } from "next/server";
import { getDbTargetDiagnosticResult } from "@/lib/platform-admin/db-target-diagnostic";

/**
 * Temporary — see src/lib/platform-admin/db-target-diagnostic.ts's own
 * doc comment for scope and removal intent. Never statically generated
 * or cached: the whole point is a fresh read of this exact request's own
 * running environment, every time.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, must-revalidate" };

export async function GET() {
  try {
    const result = await getDbTargetDiagnosticResult();

    if (!result.ok) {
      return NextResponse.json({ error: "Not found." }, { status: result.status, headers: NO_STORE });
    }

    return NextResponse.json(result.data, { status: 200, headers: NO_STORE });
  } catch {
    // Deliberately never the caught error's own message/stack — an
    // unexpected failure here (e.g. a transient Supabase Auth hiccup)
    // must never surface exception details, matching every other route
    // in this app's own "generic, safe messages only" convention.
    return NextResponse.json({ error: "Internal error." }, { status: 500, headers: NO_STORE });
  }
}
