"use client";

import { AccountSecurity, AccountSecurityPageIntro } from "@edition/auth";

/**
 * Account security (spec 078 T147, research R36) — the identity provider's own
 * account screen: password, second factor, sessions and email addresses.
 * Hash routing keeps the component on this one address (Clerk's RoutingOptions
 * pair `routing="hash"` with no `path`) so a 403 enrolment link
 * (policy-enforcement.plugin.ts) can always point here.
 */
export default function AccountSecurityPage() {
  return (
    <div className="max-w-3xl mx-auto p-6">
      <header className="mb-6">
        <h1 className="text-xl font-semibold text-text">Account security</h1>
        <AccountSecurityPageIntro />
      </header>
      <AccountSecurity />
    </div>
  );
}
