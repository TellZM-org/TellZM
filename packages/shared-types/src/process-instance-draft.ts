/**
 * Process Instance Draft — payload + socket-event types.
 *
 * Drafts are workspace-shared per template (one row per templateId per
 * workspace). Co-edited via Socket.io with last-write-wins per field.
 *
 * Spec: 053-draft-trigger-flow. See also data-model.md and contracts/api-contracts.md.
 */

// ─── Core shapes ────────────────────────────────────────────────────────────

export type DraftValues = Record<string, Record<string, unknown>>;
//  ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
//  { [stageRef]: { [fieldKey]: value } }

export type DraftFieldEditMeta = { by: string; at: string };
export type DraftFieldUpdatedAt = Record<string, Record<string, DraftFieldEditMeta>>;

export type DraftPayload = {
  id: string;
  workspaceId: string;
  templateId: string;
  values: DraftValues;
  fieldUpdatedAt: DraftFieldUpdatedAt;
  createdAt: string;
  createdBy: { id: string; name: string | null };
  updatedAt: string;
  lastEditedBy: { id: string; name: string | null; viaConnectionName?: string | null };
};

// Single-field patch unit, used by PATCH /draft/fields and the socket event
// payload alike.
export type DraftFieldUpdate = {
  stageRef: string;
  fieldKey: string;
  value: unknown;
};

export type DraftFieldUpdateWithAttribution = DraftFieldUpdate & {
  by: string;
  at: string;
};

// ─── Revision history (US5) ────────────────────────────────────────────────

export type DraftRevisionSummary = {
  id: string;
  version: number;
  takenAt: string;
  takenBy: { id: string; name: string | null };
  note: string | null;
  changedFieldCount: number;
  changedFields: Array<{ stageRef: string; fieldKey: string }>;
};

export type DraftRevisionDiff = {
  left: { version: number | "current"; takenAt: string; values: DraftValues };
  right: { version: number | "current"; takenAt: string; values: DraftValues };
  fieldDiffs: Array<{
    stageRef: string;
    fieldKey: string;
    left: unknown;
    right: unknown;
  }>;
};

// ─── Draft templates (US6) ─────────────────────────────────────────────────

export type DraftTemplateSummary = {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  createdBy: { id: string; name: string | null };
};

// ─── MCP tool args (US7) ───────────────────────────────────────────────────

export type MCPDraftToolArgs = {
  get_draft: { workspaceId: string; templateId: string };
  update_draft_fields: {
    workspaceId: string;
    templateId: string;
    fields: DraftFieldUpdate[];
  };
  discard_draft: { workspaceId: string; templateId: string };
  submit_draft: { workspaceId: string; templateId: string };
  accept_prefills: { instanceId: string; nodeRef: string };
};

// ─── Socket events ─────────────────────────────────────────────────────────

export type DraftSocketEvent =
  | {
      type: "draft:updated";
      draftId: string;
      fieldUpdates: DraftFieldUpdateWithAttribution[];
      lastEditedBy: { id: string; name: string | null };
      savedAt: string;
    }
  | {
      type: "draft:submitted";
      draftId: string;
      instanceId: string;
      by: { id: string; name: string | null };
    }
  | {
      type: "draft:discarded";
      draftId: string;
      by: { id: string; name: string | null };
    }
  | {
      type: "draft:typing";
      draftId: string;
      stageRef: string;
      fieldKey: string;
      by: { id: string; name: string | null };
      isTyping: boolean;
    }
  | {
      type: "draft:revision_restored";
      draftId: string;
      restoredFromVersion: number;
      by: { id: string; name: string | null };
      savedAt: string;
    };

export type DraftSocketEventType = DraftSocketEvent["type"];

// ─── Submit response ───────────────────────────────────────────────────────

export type DraftSubmitResponse = {
  instanceId: string;
  masterRecordId: string;
  activeNodes: string[];
  prefilledNodes: string[];
};
