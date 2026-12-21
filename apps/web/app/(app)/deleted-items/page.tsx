"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useMyDeletedItems } from "../../../src/hooks/useDeletedItems";
import { DeletedItemsList } from "../../../src/components/deleted/DeletedItemsList";

export default function MyDeletedItemsPage() {
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");

  const { data, isLoading } = useMyDeletedItems({
    type: typeFilter || undefined,
    search: search || undefined,
  });

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center gap-2 mb-6">
        <Trash2 size={20} className="text-text-muted" />
        <h1 className="text-2xl font-semibold text-text">My Deleted Items</h1>
      </div>
      <p className="text-sm text-text-muted mb-6">
        Items you deleted are kept for 30 days, then removed for good.
        Click "Restore" to bring them back.
      </p>
      <DeletedItemsList
        items={data?.items ?? []}
        total={data?.total ?? 0}
        isLoading={isLoading}
        typeFilter={typeFilter}
        searchQuery={search}
        onTypeFilterChange={setTypeFilter}
        onSearchChange={setSearch}
      />
    </div>
  );
}
