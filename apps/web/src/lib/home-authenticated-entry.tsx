"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Providers } from "./providers";
import { api } from "./api-client";
import { pickDefaultWorkspaceSlug } from "./last-workspace";

type WorkspaceLite = { id: string; slug: string; name: string };

/**
 * Fetches the user's workspaces and routes them to the right starting place:
 *   - 0 workspaces → /onboarding
 *   - 1 workspace  → /{slug} always
 *   - 2+           → last-used /{slug} from localStorage, falling back to first
 *
 * Renders only a spinner while loading or redirecting — the user never sees
 * a workspace-less dashboard.
 */
function AuthenticatedRedirect() {
  const router = useRouter();
  const { data: workspaces, isLoading, isError } = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.get<WorkspaceLite[]>("/workspaces"),
  });

  useEffect(() => {
    if (isLoading) return;
    if (isError) {
      router.replace("/onboarding");
      return;
    }
    if (!workspaces || workspaces.length === 0) {
      router.replace("/onboarding");
      return;
    }
    const slug = pickDefaultWorkspaceSlug(workspaces);
    if (slug) router.replace(`/${slug}`);
  }, [workspaces, isLoading, isError, router]);

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center">
      <div className="h-8 w-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

/** Routes a signed-in visitor from `/` into their workspace (shared by cloud and community home). */
export function HomeAuthenticatedEntry() {
  // React Query is needed for the redirect.
  return (
    <Providers>
      <AuthenticatedRedirect />
    </Providers>
  );
}
