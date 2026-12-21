"use client";

import { Providers } from "../../src/lib/providers";

/** These pages stand outside `(app)`, without its menus, but they ask the API as the signed-in person. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <Providers>{children}</Providers>;
}
