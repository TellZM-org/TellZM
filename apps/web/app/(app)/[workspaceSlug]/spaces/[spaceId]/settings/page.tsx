"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Loader2, ArrowLeft, Plus, Trash2, Settings, Columns3, Pencil } from "lucide-react";
import { personName } from "../../../../../../src/lib/person-name";
import { FieldEditDialog } from "../../../../../../src/components/spaces/FieldEditDialog";
import { EntryFilterBar } from "../../../../../../src/components/spaces/EntryFilterBar";
import type { EntryFilterState } from "../../../../../../src/hooks/useEntryFilters";
import { ContentTypeEditDialog } from "../../../../../../src/components/spaces/ContentTypeEditDialog";
import { AddSpaceMemberDialog } from "../../../../../../src/components/spaces/AddSpaceMemberDialog";
import {
  useSpace,
  useUpdateSpace,
  useDeleteSpace,
  useSpaceRoles,
  useSpaceTags,
  useSpaceContentTypes,
  useCreateSpaceContentType,
  useDeleteSpaceContentType,
} from "../../../../../../src/hooks/useSpaces";
import { useWorkspaceBySlug, useWorkspaceMembers } from "../../../../../../src/hooks/useWorkspace";
import {
  useCreateBaseField,
  useUpdateBaseField,
  useDeleteBaseField,
} from "../../../../../../src/hooks/useBaseTables";
import type { FieldType, FieldTypeConfig } from "@axon/shared-types";
import Link from "next/link";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

const SPACE_COLORS = [
  "#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA",
  "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8",
];

const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: "text", label: "Text" },
  { value: "rich_text", label: "Rich Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date & Time" },
  { value: "checkbox", label: "Checkbox" },
  { value: "select", label: "Select" },
  { value: "multi_select", label: "Multi Select" },
  { value: "url", label: "URL" },
  { value: "email", label: "Email" },
  { value: "user", label: "Person" },
  { value: "attachment", label: "Media" },
];

function defaultConfig(type: FieldType): FieldTypeConfig {
  switch (type) {
    case "select": return { type: "select", options: [] };
    case "multi_select": return { type: "multi_select", options: [] };
    case "number": return { type: "number" };
    case "date": return { type: "date" };
    case "datetime": return { type: "datetime" };
    case "checkbox": return { type: "checkbox" };
    case "url": return { type: "url" };
    case "email": return { type: "email" };
    case "user": return { type: "user" };
    case "attachment": return { type: "attachment" };
    default: return { type: "text" };
  }
}

export default function SpaceSettingsPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string; spaceId: string }>();
  const router = useRouter();
  const spaceId = params?.spaceId ?? "";
  const workspaceSlug = params?.workspaceSlug ?? "";

  const { data: workspace } = useWorkspaceBySlug(workspaceSlug || undefined);
  const { data: spaceMembers } = useWorkspaceMembers(workspace?.id);
  const memberOptions = (spaceMembers ?? [])
    .filter((m) => m.isActive)
    .map((m) => ({ id: m.userId, label: personName(m.user) }));
  const workspaceId = workspace?.id ?? "";

  const { data: space, isLoading } = useSpace(spaceId || undefined);
  const updateSpace = useUpdateSpace(spaceId);
  const deleteSpaceMutation = useDeleteSpace(workspaceId);
  const { data: roles } = useSpaceRoles(spaceId || undefined);
  const { data: spaceTags } = useSpaceTags(spaceId || undefined);
  const { data: contentTypes } = useSpaceContentTypes(spaceId || undefined);
  const createContentType = useCreateSpaceContentType(spaceId);
  const deleteContentType = useDeleteSpaceContentType();

  // Content type form
  const [newTypeName, setNewTypeName] = useState("");
  const [newTypeColor, setNewTypeColor] = useState("#7C6FF7");

  // Field management
  const createField = useCreateBaseField(space?.tableId ?? "");
  const updateField = useUpdateBaseField(space?.tableId ?? "");
  const deleteField = useDeleteBaseField(space?.tableId ?? "");

  const [name, setName] = useState("");
  const [color, setColor] = useState("");
  const [description, setDescription] = useState("");
  const [defaultView, setDefaultView] = useState<"list" | "board" | "table">("list");
  const [boardFieldId, setBoardFieldId] = useState<string | null>(null);
  const [defaultFilters, setDefaultFilters] = useState<EntryFilterState>({
    fields: {}, typeIds: [], dates: {}, negate: {},
  });
  const [initialized, setInitialized] = useState(false);

  // New field form
  const [newFieldName, setNewFieldName] = useState("");
  const [newFieldType, setNewFieldType] = useState<FieldType>("text");
  const [showFieldForm, setShowFieldForm] = useState(false);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [editingContentTypeId, setEditingContentTypeId] = useState<string | null>(null);
  const [addMemberOpen, setAddMemberOpen] = useState(false);

  // New category form
  const [newCatName, setNewCatName] = useState("");
  const [categories, setCategories] = useState<Array<{ id: string; name: string; color?: string }>>([]);
  const [catInitialized, setCatInitialized] = useState(false);


  // Initialize from space data
  if (space && !initialized) {
    setName(space.name);
    setColor(space.color ?? SPACE_COLORS[0]!);
    setDescription(space.description ?? "");
    setDefaultView(space.defaultView as "list" | "board" | "table");
    setBoardFieldId(space.boardGroupByFieldId);
    const df = space.behaviour.defaultFilters;
    setDefaultFilters({
      fields: { ...(df?.fields ?? {}) },
      typeIds: df?.typeIds ?? [],
      dates: { ...(df?.dates ?? {}) },
      negate: { ...(df?.negate ?? {}) },
    });
    setInitialized(true);
  }
  if (space && !catInitialized) {
    setCategories(space.categories);
    setCatInitialized(true);
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!space) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-text-muted">Space not found.</p>
      </div>
    );
  }

  if (!space.viewerAccess?.canManage) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-text-muted">Only a manager of this space can change its settings.</p>
      </div>
    );
  }

  const fields = space.fields.filter((f) => !f.deletedAt);
  const selectFields = fields.filter((f) => f.type === "select" || f.type === "multi_select");

  const handleSaveGeneral = () => {
    updateSpace.mutate({
      name: name.trim() || undefined,
      color: color || undefined,
      description: description || undefined,
      defaultView,
      boardGroupByFieldId: boardFieldId,
      // Persist the whole (resolved) config so we don't drop other keys, with
      // the chosen default filters layered on.
      config: {
        ...space.behaviour,
        defaultFilters: {
          fields: defaultFilters.fields,
          typeIds: defaultFilters.typeIds,
          dates: defaultFilters.dates,
          negate: defaultFilters.negate,
        },
      },
    });
  };

  const persistCategories = (next: Array<{ id: string; name: string; color?: string }>) => {
    setCategories(next);
    updateSpace.mutate({ categories: next });
  };

  const handleAddCategory = () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    persistCategories([...categories, { id: crypto.randomUUID(), name: trimmed }]);
    setNewCatName("");
  };

  const handleRemoveCategory = (id: string) => {
    persistCategories(categories.filter((c) => c.id !== id));
  };

  const handleCreateField = async () => {
    const trimmed = newFieldName.trim();
    if (!trimmed) return;
    await createField.mutateAsync({ name: trimmed, type: newFieldType, config: defaultConfig(newFieldType) });
    setNewFieldName("");
    setNewFieldType("text");
    setShowFieldForm(false);
  };

  const handleDeleteSpace = () => {
    if (!confirm(`Delete "${space.name}"? This action cannot be undone. All entries will be permanently deleted.`)) return;
    deleteSpaceMutation.mutate(spaceId, {
      onSuccess: () => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces`),
    });
  };


  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}`}
          className="p-1 text-text-muted hover:text-text rounded-md hover:bg-surface-2 transition-colors"
        >
          <ArrowLeft size={16} />
        </Link>
        <Settings size={18} className="text-accent" />
        <h1 className="text-lg font-semibold text-text">Space Settings</h1>
      </div>

      <div className="flex-1 overflow-y-auto p-6 max-w-2xl space-y-8">
        {/* General */}
        <section>
          <h2 className="text-sm font-semibold text-text mb-3">General</h2>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-text-muted block mb-1">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="text-xs text-text-muted block mb-1">Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className="w-full bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent resize-none"
              />
            </div>
            <div>
              <label className="text-xs text-text-muted block mb-1">Color</label>
              <div className="flex items-center gap-2">
                {SPACE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-5 h-5 rounded-full border-2 transition-all ${color === c ? "border-text scale-110" : "border-transparent"}`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs text-text-muted block mb-1">Default View</label>
              <select
                value={defaultView}
                onChange={(e) => setDefaultView(e.target.value as "list" | "board" | "table")}
                className="bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
              >
                <option value="list">List</option>
                <option value="board">Board</option>
                <option value="table">Table</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-text-muted block mb-1">Board group-by field</label>
              <select
                value={boardFieldId ?? ""}
                onChange={(e) => setBoardFieldId(e.target.value || null)}
                className="bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
              >
                <option value="">None</option>
                {categories.length > 0 && (
                  <option value="__categories">Category (space categories)</option>
                )}
                {selectFields.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-text-muted block mb-1">Default filters</label>
              <p className="text-[11px] text-text-muted mb-1.5">
                Applied when a member first opens this space (before they change any filter).
              </p>
              <EntryFilterBar
                fields={fields}
                contentTypes={space.contentTypes ?? []}
                members={memberOptions}
                state={defaultFilters}
                onChange={setDefaultFilters}
              />
            </div>
            <button
              type="button"
              onClick={handleSaveGeneral}
              disabled={updateSpace.isPending}
              className="px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50 transition-colors"
            >
              {updateSpace.isPending ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </section>

        {/* Fields */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-text">Fields</h2>
            <button
              type="button"
              onClick={() => setShowFieldForm(true)}
              className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
            >
              <Plus size={12} /> Add Field
            </button>
          </div>
          <div className="space-y-1">
            {fields.map((field) => {
              const isGroupable = field.type === "select" || field.type === "multi_select";
              const isActiveGroupBy = boardFieldId === field.id;
              return (
                <div key={field.id} className="flex items-center gap-2 px-3 py-2 border border-border rounded-md bg-surface">
                  <span className="text-sm text-text flex-1 truncate">{field.name}</span>
                  <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">{field.type}</span>
                  {field.isPrimary && (
                    <span className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded">primary</span>
                  )}
                  {field.isSystem && (
                    <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">system</span>
                  )}
                  {isGroupable && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = isActiveGroupBy ? null : field.id;
                        setBoardFieldId(next);
                        updateSpace.mutate({ boardGroupByFieldId: next });
                      }}
                      title={isActiveGroupBy ? "Currently grouping board by this field — click to clear" : "Group board by this field"}
                      className={`p-1 rounded transition-colors ${
                        isActiveGroupBy
                          ? "text-accent bg-accent/10 hover:bg-accent/20"
                          : "text-text-muted hover:text-accent hover:bg-surface-2"
                      }`}
                    >
                      <Columns3 size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditingFieldId(field.id)}
                    title="Edit field"
                    className="p-1 text-text-muted hover:text-accent hover:bg-surface-2 rounded transition-colors"
                  >
                    <Pencil size={12} />
                  </button>
                  {!field.isPrimary && !field.isSystem && (
                    <button
                      type="button"
                      onClick={() => deleteField.mutate(field.id)}
                      className="p-1 text-text-muted hover:text-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {showFieldForm && (
            <div className="mt-2 flex items-center gap-2 p-3 border border-border rounded-md bg-surface">
              <input
                type="text"
                value={newFieldName}
                autoFocus
                placeholder="Field name"
                onChange={(e) => setNewFieldName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void handleCreateField(); }}
                className="flex-1 bg-bg border border-border rounded-md px-2 py-1 text-sm text-text focus:outline-none focus:border-accent"
              />
              <select
                value={newFieldType}
                onChange={(e) => setNewFieldType(e.target.value as FieldType)}
                className="bg-bg border border-border rounded-md px-2 py-1 text-sm text-text focus:outline-none focus:border-accent"
              >
                {FIELD_TYPES.map((ft) => (
                  <option key={ft.value} value={ft.value}>{ft.label}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleCreateField()}
                disabled={!newFieldName.trim() || createField.isPending}
                className="px-2 py-1 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => { setShowFieldForm(false); setNewFieldName(""); }}
                className="px-2 py-1 text-sm text-text-muted hover:text-text"
              >
                Cancel
              </button>
            </div>
          )}
        </section>

        {/* Categories */}
        <section>
          <h2 className="text-sm font-semibold text-text mb-3">Categories</h2>
          <div className="space-y-1 mb-2">
            {categories.map((cat) => (
              <div key={cat.id} className="flex items-center gap-2 px-3 py-2 border border-border rounded-md bg-surface">
                <span className="text-sm text-text flex-1">{cat.name}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveCategory(cat.id)}
                  className="p-1 text-text-muted hover:text-danger"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newCatName}
              placeholder="New category name"
              onChange={(e) => setNewCatName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleAddCategory(); }}
              className="flex-1 bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={handleAddCategory}
              disabled={!newCatName.trim()}
              className="px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
            >
              Add
            </button>
          </div>
          <p className="text-[10px] text-text-muted mt-2">
            Changes save automatically and sync to the &quot;Category&quot; field on entries.
          </p>
        </section>

        {/* Tags */}
        <section>
          <h2 className="text-sm font-semibold text-text mb-3">Tags</h2>
          <div className="space-y-1">
            {spaceTags?.map((tag) => (
              <div key={tag.id} className="flex items-center gap-2 px-3 py-2 border border-border rounded-md bg-surface">
                {tag.color && (
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: tag.color }} />
                )}
                <span className="text-sm text-text flex-1">{tag.name}</span>
              </div>
            ))}
            {(!spaceTags || spaceTags.length === 0) && (
              <p className="text-xs text-text-muted">No tags yet. Tags are created when entries are tagged.</p>
            )}
          </div>
        </section>

        {/* Roles */}
        <section>
          <h2 className="text-sm font-semibold text-text mb-3">Roles</h2>
          <div className="space-y-1 mb-2">
            {roles?.map((role) => (
              <div key={role.id} className="flex items-center gap-2 px-3 py-2 border border-border rounded-md bg-surface">
                <span className="text-sm text-text flex-1">
                  {role.subjectName} ({role.subjectType})
                </span>
                <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">{role.role}</span>
              </div>
            ))}
            {(!roles || roles.length === 0) && (
              <p className="text-xs text-text-muted">No roles assigned. Add users or teams below.</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setAddMemberOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-white hover:bg-accent-hover transition-colors"
          >
            <Plus size={12} /> Add member
          </button>
        </section>

        {/* Content Types (Post Types) */}
        <section className="border border-border rounded-lg p-4">
          <h2 className="text-sm font-semibold text-text mb-3 flex items-center gap-2">
            <Settings size={14} />
            Post Types
          </h2>
          <p className="text-xs text-text-muted mb-3">
            Enable post types so users can pick the right format when creating entries.
          </p>

          {/* Active types */}
          {contentTypes && contentTypes.length > 0 && (
            <div className="space-y-2 mb-4">
              <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium">Active Types</div>
              {contentTypes.map((ct) => {
                const overrideCount = Object.keys(ct.fieldOverrides ?? {}).length;
                return (
                  <div key={ct.id} className="flex items-center justify-between px-3 py-2 bg-surface-2/50 rounded-md">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-6 h-6 rounded flex items-center justify-center text-white text-[10px] font-bold shrink-0" style={{ backgroundColor: ct.color ?? "var(--color-accent)" }}>
                        {ct.icon ?? ct.name[0]?.toUpperCase()}
                      </div>
                      <span className="text-sm text-text font-medium truncate">{ct.name}</span>
                      <span className="text-[10px] text-text-muted shrink-0">{ct.fieldIds.length} fields</span>
                      {overrideCount > 0 && (
                        <span className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded shrink-0">
                          {overrideCount} override{overrideCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingContentTypeId(ct.id)}
                        title="Edit post type"
                        className="p-1 text-text-muted hover:text-accent hover:bg-surface-2 rounded transition-colors"
                      >
                        <Pencil size={12} />
                      </button>
                      <button type="button" onClick={() => deleteContentType.mutate(ct.id)} className="p-1 text-text-muted hover:text-danger">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick-add from templates */}
          <PostTypeTemplateGallery
            existingTypeNames={(contentTypes ?? []).map(ct => ct.name)}
            onAdd={async (data) => {
              await createContentType.mutateAsync({ name: data.name, color: data.color, fields: data.fields });
            }}
          />

          {/* Custom type */}
          <div className="mt-3 pt-3 border-t border-border">
            <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium mb-2">Custom Type</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newTypeName}
                onChange={(e) => setNewTypeName(e.target.value)}
                placeholder="Custom type name..."
                className="flex-1 px-2 py-1.5 text-sm bg-bg border border-border rounded-md text-text outline-none"
              />
              <input
                type="color"
                value={newTypeColor}
                onChange={(e) => setNewTypeColor(e.target.value)}
                className="w-8 h-8 rounded border border-border cursor-pointer"
              />
              <button
                type="button"
                onClick={async () => {
                  if (!newTypeName.trim()) return;
                  const allFieldIds = (space?.fields ?? []).map((f: { id: string }) => f.id);
                  await createContentType.mutateAsync({ name: newTypeName.trim(), color: newTypeColor, fieldIds: allFieldIds });
                  setNewTypeName("");
                }}
                disabled={!newTypeName.trim() || createContentType.isPending}
                className="px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
            >
              Add
            </button>
          </div>
          <p className="text-[10px] text-text-muted mt-2">
            New types include all fields by default. You can customize which fields each type uses after creation.
          </p>
          </div>
        </section>

        {/* Danger Zone */}
        <section className="border border-danger/30 rounded-lg p-4">
          <h2 className="text-sm font-semibold text-danger mb-2">Danger Zone</h2>
          <p className="text-xs text-text-muted mb-3">
            Deleting this space will permanently remove all its entries, fields, and data. This cannot be undone.
          </p>
          <button
            type="button"
            onClick={handleDeleteSpace}
            disabled={deleteSpaceMutation.isPending}
            className="px-3 py-1.5 text-sm bg-danger hover:bg-danger/80 text-white rounded-md disabled:opacity-50 transition-colors"
          >
            {deleteSpaceMutation.isPending ? "Deleting..." : "Delete Space"}
          </button>
        </section>
      </div>

      {editingFieldId && (() => {
        const editingField = fields.find((f) => f.id === editingFieldId);
        if (!editingField || !space) return null;
        return (
          <FieldEditDialog
            workspaceId={space.workspaceId}
            tableId={space.tableId}
            field={editingField}
            open={!!editingFieldId}
            onClose={() => setEditingFieldId(null)}
          />
        );
      })()}

      {editingContentTypeId && (() => {
        const ct = (contentTypes ?? []).find((c) => c.id === editingContentTypeId);
        if (!ct || !space) return null;
        return (
          <ContentTypeEditDialog
            workspaceId={space.workspaceId}
            spaceId={spaceId}
            contentType={ct}
            fields={fields}
            open={!!editingContentTypeId}
            onClose={() => setEditingContentTypeId(null)}
          />
        );
      })()}

      {space && (
        <AddSpaceMemberDialog
          workspaceId={space.workspaceId}
          spaceId={spaceId}
          existing={(roles ?? []).map((r) => ({
            subjectType: r.subjectType as "user" | "team",
            subjectId: r.subjectId,
          }))}
          open={addMemberOpen}
          onClose={() => setAddMemberOpen(false)}
        />
      )}
    </div>
  );
}

type FieldDef = { name: string; type: string; config: Record<string, unknown> };

const POST_TYPE_TEMPLATES: Array<{
  name: string; icon: string; color: string; description: string; fields: FieldDef[];
}> = [
  { name: "Bug", icon: "🐛", color: "#F87171", description: "Track bugs and issues", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Description", type: "rich_text", config: { type: "rich_text" } },
    { name: "Severity", type: "select", config: { type: "select", options: [{ id: "critical", label: "Critical", color: "#F87171" }, { id: "high", label: "High", color: "#FB923C" }, { id: "medium", label: "Medium", color: "#FBBF24" }, { id: "low", label: "Low", color: "#60A5FA" }] } },
    { name: "Status", type: "select", config: { type: "select", options: [{ id: "open", label: "Open", color: "#F87171" }, { id: "in_progress", label: "In Progress", color: "#FBBF24" }, { id: "resolved", label: "Resolved", color: "#34D399" }, { id: "closed", label: "Closed", color: "#888884" }] } },
    { name: "Assignee", type: "user", config: { type: "user" } },
  ] },
  { name: "Feature Request", icon: "✨", color: "#7C6FF7", description: "Collect feature ideas", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Description", type: "rich_text", config: { type: "rich_text" } },
    { name: "Priority", type: "select", config: { type: "select", options: [{ id: "p1", label: "Must Have", color: "#F87171" }, { id: "p2", label: "Should Have", color: "#FB923C" }, { id: "p3", label: "Nice to Have", color: "#FBBF24" }] } },
    { name: "Status", type: "select", config: { type: "select", options: [{ id: "new", label: "New", color: "#888884" }, { id: "planned", label: "Planned", color: "#60A5FA" }, { id: "building", label: "Building", color: "#FBBF24" }, { id: "shipped", label: "Shipped", color: "#34D399" }] } },
  ] },
  { name: "Discussion", icon: "💬", color: "#34D399", description: "Open conversations", fields: [
    { name: "Topic", type: "text", config: { type: "text" } },
    { name: "Body", type: "rich_text", config: { type: "rich_text" } },
  ] },
  { name: "Question", icon: "❓", color: "#60A5FA", description: "Ask and answer", fields: [
    { name: "Question", type: "text", config: { type: "text" } },
    { name: "Details", type: "rich_text", config: { type: "rich_text" } },
    { name: "Resolved", type: "checkbox", config: { type: "checkbox" } },
  ] },
  { name: "Announcement", icon: "📢", color: "#FBBF24", description: "Share news and updates", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Content", type: "rich_text", config: { type: "rich_text" } },
  ] },
  { name: "Task", icon: "✅", color: "#34D399", description: "Simple action items", fields: [
    { name: "Task", type: "text", config: { type: "text" } },
    { name: "Done", type: "checkbox", config: { type: "checkbox" } },
    { name: "Due Date", type: "date", config: { type: "date" } },
    { name: "Assignee", type: "user", config: { type: "user" } },
  ] },
  { name: "Idea", icon: "💡", color: "#FBBF24", description: "Brainstorm and ideate", fields: [
    { name: "Idea", type: "text", config: { type: "text" } },
    { name: "Details", type: "rich_text", config: { type: "rich_text" } },
    { name: "Category", type: "select", config: { type: "select", options: [{ id: "product", label: "Product", color: "#7C6FF7" }, { id: "growth", label: "Growth", color: "#34D399" }, { id: "process", label: "Process", color: "#FBBF24" }] } },
  ] },
  { name: "Feedback", icon: "📝", color: "#A78BFA", description: "Collect user feedback", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Feedback", type: "rich_text", config: { type: "rich_text" } },
    { name: "Rating", type: "select", config: { type: "select", options: [{ id: "positive", label: "Positive", color: "#34D399" }, { id: "neutral", label: "Neutral", color: "#FBBF24" }, { id: "negative", label: "Negative", color: "#F87171" }] } },
  ] },
  { name: "Improvement", icon: "📈", color: "#34D399", description: "Suggest improvements", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Description", type: "rich_text", config: { type: "rich_text" } },
    { name: "Impact", type: "select", config: { type: "select", options: [{ id: "high", label: "High", color: "#F87171" }, { id: "medium", label: "Medium", color: "#FBBF24" }, { id: "low", label: "Low", color: "#60A5FA" }] } },
  ] },
  { name: "Epic", icon: "🏔️", color: "#FB923C", description: "Large initiatives", fields: [
    { name: "Epic", type: "text", config: { type: "text" } },
    { name: "Description", type: "rich_text", config: { type: "rich_text" } },
    { name: "Status", type: "select", config: { type: "select", options: [{ id: "draft", label: "Draft", color: "#888884" }, { id: "active", label: "Active", color: "#60A5FA" }, { id: "completed", label: "Completed", color: "#34D399" }] } },
  ] },
  { name: "Proposal", icon: "📄", color: "#7C6FF7", description: "Formal proposals", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Proposal", type: "rich_text", config: { type: "rich_text" } },
    { name: "Status", type: "select", config: { type: "select", options: [{ id: "draft", label: "Draft", color: "#888884" }, { id: "review", label: "In Review", color: "#FBBF24" }, { id: "approved", label: "Approved", color: "#34D399" }, { id: "rejected", label: "Rejected", color: "#F87171" }] } },
  ] },
  { name: "Note", icon: "🗒️", color: "#888884", description: "Quick notes", fields: [
    { name: "Title", type: "text", config: { type: "text" } },
    { name: "Content", type: "rich_text", config: { type: "rich_text" } },
  ] },
];

function PostTypeTemplateGallery({
  existingTypeNames,
  onAdd,
}: {
  existingTypeNames: string[];
  onAdd: (data: { name: string; color: string; fields: FieldDef[] }) => Promise<unknown>;
}) {
  const existingSet = new Set(existingTypeNames.map(n => n.toLowerCase()));
  const available = POST_TYPE_TEMPLATES.filter(t => !existingSet.has(t.name.toLowerCase()));

  if (available.length === 0) return null;

  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium mb-2">Quick Add</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {available.map((t) => (
          <button
            key={t.name}
            type="button"
            onClick={() => void onAdd({ name: t.name, color: t.color, fields: t.fields })}
            className="flex items-center gap-2 p-2.5 border border-border rounded-lg hover:border-accent/50 hover:bg-accent/5 transition-all text-left group"
          >
            <span className="text-lg shrink-0">{t.icon}</span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-text group-hover:text-accent transition-colors">{t.name}</div>
              <div className="text-[10px] text-text-muted leading-tight">{t.description}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
