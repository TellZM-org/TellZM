// Composable Apps over Platform Primitives (feature 056-app-builder)
// Consumed by apps/api (services, routes) and apps/web (hooks, components).

export type AppEditScope = "CREATOR_ONLY" | "CREATOR_AND_ADMINS" | "ANYONE";
export type AppUseScope = "MEMBERS" | "MEMBERS_AND_GUESTS";
export type AppComponentKind =
  | "FORM"
  | "PROJECT"
  | "PROCESS"
  | "SUB_CALENDAR"
  | "WORKFLOW"
  | "PAGE";
export type AppPermissionLevel = "EDIT" | "USE" | "DENY_USE";

// ---------------------------------------------------------------------------
// DB record shapes (mirror the Prisma models, dates as ISO strings on the wire)
// ---------------------------------------------------------------------------

export type App = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string;
  createdById: string;
  editScope: AppEditScope;
  useScope: AppUseScope;
  primaryActionComponentId: string | null;
  designVersion: number;
  templateId: string | null;
  pinnedSortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedById: string | null;
};

export type AppSummary = App & {
  createdByName: string;
  componentCount: number;
  instanceCount: number;
  canEdit: boolean;
};

export type AppComponent = {
  id: string;
  appId: string;
  kind: AppComponentKind;
  /** Null for a project or page that is closed to the person (spec 086). */
  primitiveId: string | null;
  label: string | null;
  closed?: true;
  sortOrder: number;
  config: Record<string, unknown>;
  createdByApp: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AppWire = {
  id: string;
  appId: string;
  sourceComponentId: string | null;
  sourceEvent: string;
  condition: Record<string, unknown> | null;
  targetComponentId: string | null;
  targetAction: string;
  actionConfig: Record<string, unknown>;
  populatesInstancePointer: boolean;
  instancePointerField: string | null;
  isPrimaryActionWire: boolean;
  sortOrder: number;
  enabled: boolean;
  /** The settings name a project or page that is closed to the person, so they are left out. */
  closed?: true;
  createdAt: string;
  updatedAt: string;
};

export type AppInstanceStatus = "active" | "archived" | "completed";

export type AppInstanceRecord = {
  id: string;
  appId: string;
  /** Null when its project or page is closed to the person: the record is usually named like it. */
  name: string | null;
  closed?: true;
  status: AppInstanceStatus;
  formSubmissionId: string | null;
  projectId: string | null;
  processInstanceId: string | null;
  calendarEventIds: string[];
  pageId: string | null;
  metadata: Record<string, unknown>;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  deletedAt: string | null;
};

/** A project or page that stayed although it should be deleted with the app or record. A closed one is not named. */
export type AppKeptPart = { kind: "PROJECT" | "PAGE"; id: string } | { kind: "PROJECT" | "PAGE"; id: null; closed: true };

export type AppDeleteResult = {
  id: string;
  deletedAt: string;
  deletedPrimitives: Array<{ kind: string; id: string }>;
  keptPrimitives: AppKeptPart[];
};

export type AppPermission = {
  id: string;
  appId: string;
  userId: string;
  level: AppPermissionLevel;
  grantedById: string;
  createdAt: string;
};

export type AppTemplate = {
  id: string;
  key: string;
  name: string;
  description: string;
  iconUrl: string | null;
  version: number;
  blueprint: AppTemplateBlueprint;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AppTemplateSummary = Omit<AppTemplate, "blueprint"> & {
  previewComponentCount: number;
  previewWires: Array<{ summary: string }>;
};

// ---------------------------------------------------------------------------
// Template blueprint shape — used by seed-templates and install
// ---------------------------------------------------------------------------

/** A self-contained primitive definition that can be instantiated in any workspace. */
export type AppTemplatePrimitiveSpec =
  | { kind: "FORM"; spec: { name: string; description?: string; fields: unknown[] } }
  | { kind: "PROJECT"; spec: { name: string; description?: string; sections?: Array<{ name: string }> } }
  | { kind: "PROCESS"; spec: { name: string; nodes: unknown[]; edges: unknown[] } }
  | { kind: "SUB_CALENDAR"; spec: { name: string; color: string; description?: string } }
  | { kind: "WORKFLOW"; spec: { name: string; description?: string } }
  | { kind: "PAGE"; spec: { title: string; blocks?: unknown[] } };

export type AppTemplateComponent = {
  /** Local ref used inside the blueprint to wire up sources/targets. */
  ref: string;
  label: string;
  config?: Record<string, unknown>;
} & AppTemplatePrimitiveSpec;

export type AppTemplateWire = {
  sourceComponentRef: string | null;
  sourceEvent: string;
  condition?: Record<string, unknown>;
  targetComponentRef: string | null;
  targetAction: string;
  actionConfig?: Record<string, unknown>;
  populatesInstancePointer?: boolean;
  instancePointerField?: string;
  isPrimaryActionWire?: boolean;
};

export type AppTemplateBlueprint = {
  name: string;
  description: string;
  icon?: string;
  color: string;
  editScope?: AppEditScope;
  useScope?: AppUseScope;
  components: AppTemplateComponent[];
  wires: AppTemplateWire[];
  primaryActionComponentRef: string;
};

// ---------------------------------------------------------------------------
// Mutation inputs
// ---------------------------------------------------------------------------

export type CreateAppInput = {
  name: string;
  description?: string | null;
  icon?: string | null;
  color: string;
  editScope?: AppEditScope;
  useScope?: AppUseScope;
};

export type UpdateAppInput = Partial<{
  name: string;
  description: string | null;
  icon: string | null;
  color: string;
  editScope: AppEditScope;
  useScope: AppUseScope;
  primaryActionComponentId: string | null;
  pinnedSortOrder: number;
}>;

export type CreateAppComponentInput = {
  kind: AppComponentKind;
  primitiveId: string;
  label: string;
  config?: Record<string, unknown>;
};

export type CreateAppComponentInPlaceInput = {
  kind: AppComponentKind;
  primitiveSpec: AppTemplatePrimitiveSpec;
  label: string;
  config?: Record<string, unknown>;
};

export type UpdateAppComponentInput = Partial<{
  label: string;
  config: Record<string, unknown>;
  sortOrder: number;
}>;

export type CreateWireInput = {
  sourceComponentId?: string | null;
  sourceEvent: string;
  condition?: Record<string, unknown> | null;
  targetComponentId?: string | null;
  targetAction: string;
  actionConfig?: Record<string, unknown>;
  populatesInstancePointer?: boolean;
  instancePointerField?: string | null;
  isPrimaryActionWire?: boolean;
};

export type UpdateWireInput = Partial<CreateWireInput & { enabled: boolean; sortOrder: number }>;

export type CreateAppInstanceInput = {
  name: string;
  metadata?: Record<string, unknown>;
};

export type UpdateAppInstanceInput = Partial<{
  name: string;
  status: AppInstanceStatus;
  metadata: Record<string, unknown>;
}>;

export type AttachAppInstancePointerInput = {
  field: "formSubmissionId" | "projectId" | "processInstanceId" | "calendarEventIds" | "pageId";
  primitiveId: string;
};

export type InstallTemplateInput = {
  workspaceId: string;
  name?: string;
  color?: string;
};

export type AppExport = {
  schemaVersion: 1;
  app: {
    name: string;
    description: string | null;
    icon: string | null;
    color: string;
    editScope: AppEditScope;
    useScope: AppUseScope;
  };
  components: Array<{
    ref: string;
    kind: AppComponentKind;
    label: string;
    primitiveSpec: AppTemplatePrimitiveSpec["spec"];
  }>;
  wires: AppTemplateWire[];
  primaryActionComponentRef: string | null;
};
