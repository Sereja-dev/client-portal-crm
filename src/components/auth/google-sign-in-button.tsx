"use client";

import { useActionState } from "react";
import { signInWithGoogle } from "@/lib/auth/google-sign-in-action";
import { Button } from "@/components/ui/button";
import { GoogleIcon } from "@/components/ui/icons";
import type { ValidSignupInvitation } from "@/lib/invitations/resolve-signup-invitation";
import type { AuthActionState } from "@/types";

const initialState: AuthActionState = { error: null };

/**
 * "Continue with Google" — its own, separate <form> from each page's
 * existing email/password form, since it submits to a different Server
 * Action (signInWithGoogle, not signup()/login()). Rendered only when the
 * caller's own page.tsx has already checked isGoogleAuthEnabled() — this
 * component itself has no opinion on the rollout gate, it only ever
 * renders what it's told to.
 */
export function GoogleSignInButton({
  from,
  redirectTo,
  invitation,
}: {
  from: "signup" | "login";
  redirectTo?: string;
  /** Same already-server-validated invitation the page's own password form receives — carried through so a mismatched or expired one is caught again at the callback, never trusted twice for the same reason. */
  invitation?: ValidSignupInvitation | null;
}) {
  const [state, formAction, pending] = useActionState(signInWithGoogle, initialState);

  return (
    <div>
      <form action={formAction}>
        <input type="hidden" name="from" value={from} />
        {redirectTo && <input type="hidden" name="redirectTo" value={redirectTo} />}
        {invitation && <input type="hidden" name="invitationToken" value={invitation.token} />}

        <Button type="submit" variant="secondary" loading={pending} className="w-full">
          {!pending && <GoogleIcon className="h-4 w-4" />}
          {pending ? "Connecting to Google…" : "Continue with Google"}
        </Button>
      </form>

      {state.error && (
        <p role="alert" className="text-danger mt-2 text-sm">
          {state.error}
        </p>
      )}
    </div>
  );
}
