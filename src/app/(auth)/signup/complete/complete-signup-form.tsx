"use client";

import { useActionState } from "react";
import { completeGoogleSignup } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormLabel } from "@/components/ui/form-field";
import type { AuthActionState } from "@/types";

const initialState: AuthActionState = { error: null };

export function CompleteSignupForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(completeGoogleSignup, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="next" value={next} />

      <div>
        <FormLabel htmlFor="organizationName" required>
          Workspace name
        </FormLabel>
        <Input
          id="organizationName"
          name="organizationName"
          type="text"
          autoComplete="organization"
          placeholder="Acme Inc."
          autoFocus
          required
        />
      </div>

      {state.error && (
        <p role="alert" className="text-danger text-sm">
          {state.error}
        </p>
      )}

      <Button type="submit" loading={pending} className="w-full">
        {pending ? "Creating workspace…" : "Create workspace"}
      </Button>
    </form>
  );
}
