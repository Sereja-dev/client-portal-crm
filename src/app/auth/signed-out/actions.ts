"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { attemptLocalSignOutAndVerify } from "@/lib/auth/verified-sign-out";
import { withToast } from "@/lib/toast-url";

/**
 * Manual retry for this page's own "we couldn't confirm you were signed
 * out" state (see ./page.tsx's own doc comment for why this page exists
 * at all). A deliberate, user-initiated click — never an automatic
 * retry/redirect loop, which is exactly what would risk stranding a
 * visitor bouncing between this page and itself forever. If
 * attemptLocalSignOutAndVerify() still can't confirm the session is
 * gone, the escalated message suggests a manual, browser-level fix
 * rather than trying again silently in the same way.
 */
export async function retrySignOutAction(): Promise<void> {
  const supabase = await createClient();
  const confirmedSignedOut = await attemptLocalSignOutAndVerify(supabase);

  if (!confirmedSignedOut) {
    redirect(
      withToast(
        "/auth/signed-out",
        "We still couldn't confirm you were signed out. Try closing every tab for this site, or clearing cookies for this site, then visit it again.",
        "error",
      ),
    );
  }

  redirect("/login");
}
