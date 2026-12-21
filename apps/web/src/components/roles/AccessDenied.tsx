"use client";

import { useRouter } from "next/navigation";
import { ShieldOff } from "lucide-react";

type AccessDeniedProps = {
  capability?: string;
};

export default function AccessDenied({ capability }: AccessDeniedProps) {
  const router = useRouter();

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4">
      <div className="flex flex-col items-center gap-4 rounded-lg border border-border bg-surface p-10 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-2">
          <ShieldOff className="h-8 w-8 text-text-muted" />
        </div>

        <h1 className="text-xl font-semibold text-text">Access Denied</h1>

        <p className="max-w-sm text-sm text-text-muted">
          You don&apos;t have permission to access this page. Contact your
          workspace administrator.
        </p>

        {capability && (
          <p className="text-xs text-text-muted">
            Required permission: <span className="font-mono">{capability}</span>
          </p>
        )}

        <button
          onClick={() => router.back()}
          className="mt-2 rounded-md border border-border bg-surface-2 px-4 py-2 text-sm text-text transition-colors hover:bg-border"
        >
          Go back
        </button>
      </div>
    </div>
  );
}
