import { headers } from "next/headers";
import type { ReactNode } from "react";

export async function AuthProvider({ children }: { children: ReactNode }) {
  await headers(); // Pages are rendered per request, as on the cloud; several read the address while rendering.
  return <>{children}</>;
}
