"use client";

import type { ReactNode } from "react";
import { useOptionalServices, type OptionalServices } from "../../hooks/useOptionalServices";

/**
 * Says that something will not happen because this installation has no such service, and which
 * settings it needs (spec 081 FR-016). Nothing while loading, on an error, or when it works.
 */
export function ServiceMissing({ service, children }: { service: keyof OptionalServices; children: ReactNode }) {
  const needs = useOptionalServices().data?.[service];
  if (!needs) return null;
  return (
    <p
      role="note"
      className="text-[11px] text-text-muted border border-border rounded-md bg-surface-2/50 px-3 py-2"
    >
      {children} The administrator of this installation can set {needs}.
    </p>
  );
}
