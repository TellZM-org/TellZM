"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { Trash2, Shield } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useWorkspaceDeletedItems } from "../../../../../src/hooks/useDeletedItems";
import { DeletedItemsList } from "../../../../../src/components/deleted/DeletedItemsList";
import { withAccess } from "../../../../../src/components/access/withAccess";

function AdminDeletedItemsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id;

  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");

  const { data, isLoading } = useWorkspaceDeletedItems(workspaceId, {
    type: typeFilter || undefined,
    search: search || undefined,
  });

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center gap-2 mb-6">
        <Shield size={20} className="text-warning" />
        <h1 className="text-2xl font-semibold text-text">Recently Deleted</h1>
      </div>
      <p className="text-sm text-text-muted mb-6">
        Everything that members of this workspace deleted. An item can be restored until its days are over.
        After 30 days it is removed for good and nobody can bring it back.
      </p>
      <DeletedItemsList
        items={data?.items ?? []}
        total={data?.total ?? 0}
        isLoading={isLoading}
        showDeletedBy
        typeFilter={typeFilter}
        searchQuery={search}
        onTypeFilterChange={setTypeFilter}
        onSearchChange={setSearch}
      />
    </div>
  );
}

export default withAccess({ capability: "manage_deleted_items" }, AdminDeletedItemsPage);
