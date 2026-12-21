import { headers } from "next/headers";
import type { ReactNode } from "react";

export function AuthProvider({ children }: { children: ReactNode }) {
  headers(); // Pages are rendered per request, as on the cloud; several read the address while rendering.
  return <>{children}</>;
}
