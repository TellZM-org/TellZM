"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@edition/auth";
import { HomeAuthenticatedEntry } from "../../lib/home-authenticated-entry";

/** `/` has no page of its own here: to the workspace, or to the sign-in. */
export function CommunityHome() {
  const { isSignedIn, isLoaded } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (isLoaded && !isSignedIn) router.replace("/sign-in");
  }, [isLoaded, isSignedIn, router]);

  if (isLoaded && isSignedIn) return <HomeAuthenticatedEntry />;
  return (
    <div className="min-h-screen bg-bg flex items-center justify-center">
      <div className="h-8 w-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
    </div>
  );
}
