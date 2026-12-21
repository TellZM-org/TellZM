"use client";

import { PRODUCT_NAME } from "@axon/shared-types";

export function AccountSecurityPageIntro() {
  return (
    <p className="mt-1 text-sm text-text-muted">
      Password, two-step sign-in, recovery codes, and active sessions for your {PRODUCT_NAME} account.
    </p>
  );
}
