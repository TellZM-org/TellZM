"use client";

import { useMemo } from "react";
import { useBucketGrouped, useBuckets } from "./useBuckets";
import type { BucketDTO, BucketGroupItem } from "@axon/shared-types";

export type BucketGridPanel = {
  bucket: Pick<BucketDTO, "id" | "name" | "color"> | null;
  items: BucketGroupItem[];
};

type BucketGridFilters = {
  workspaceId?: string;
  entityType?: string;
};

export function useBucketGrid(filters: BucketGridFilters) {
  const { data: grouped, isLoading: groupedLoading } = useBucketGrouped(filters);
  const { data: buckets, isLoading: bucketsLoading } = useBuckets();

  const panels = useMemo<BucketGridPanel[]>(() => {
    if (!grouped?.groups) return [];

    // Build lookup of full bucket data for color / sortOrder
    const bucketMap = new Map<string, BucketDTO>();
    for (const b of buckets ?? []) {
      bucketMap.set(b.id, b);
    }

    // Convert groups to panels, maintaining sort order
    return grouped.groups
      .map((g) => ({
        bucket: g.bucket
          ? {
              id: g.bucket.id,
              name: g.bucket.name,
              color: g.bucket.color ?? bucketMap.get(g.bucket.id)?.color ?? null,
            }
          : null,
        items: g.items,
      }))
      .sort((a, b) => {
        // Unassigned always last
        if (!a.bucket) return 1;
        if (!b.bucket) return -1;
        const aSo = bucketMap.get(a.bucket.id)?.sortOrder ?? 0;
        const bSo = bucketMap.get(b.bucket.id)?.sortOrder ?? 0;
        return aSo - bSo;
      });
  }, [grouped, buckets]);

  return {
    panels,
    isLoading: groupedLoading || bucketsLoading,
  };
}
