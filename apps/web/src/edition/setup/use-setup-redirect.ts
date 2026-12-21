"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isSetupRequired } from "../local-auth/auth-fetch";

/** On the sign-in page: nobody has an account yet while the installation is not set up (spec 081 T072). */
export function useSetupRedirect(): void {
  const router = useRouter();
  useEffect(() => {
    let left = false;
    isSetupRequired().then(
      (required) => {
        if (required && !left) router.replace("/setup");
      },
      // Not reachable: the sign-in says so when it is used.
      () => undefined,
    );
    return () => {
      left = true;
    };
  }, [router]);
}
