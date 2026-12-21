// Permissions for the Composable Apps feature (056-app-builder).
//
// Default rules (per research decision 7):
//   editScope drives who can change the app's design (components / wires / settings):
//     - CREATOR_ONLY        : the creator
//     - CREATOR_AND_ADMINS  : the creator + workspace OWNER/ADMIN  (default)
//     - ANYONE              : any non-GUEST workspace member
//
//   useScope drives who can run the app (fill forms, view dashboard):
//     - MEMBERS              : workspace MEMBER + ADMIN + OWNER  (default)
//     - MEMBERS_AND_GUESTS   : same plus GUEST
//
// Optional `AppPermission` overrides take precedence over the default scopes:
//   - level=EDIT      grants edit access regardless of editScope
//   - level=USE       grants use access regardless of useScope (mostly redundant unless useScope=MEMBERS_AND_GUESTS is too broad)
//   - level=DENY_USE  removes use access (e.g. ban a specific user from this app)
//
// Scope flips (PERSONAL ↔ WORKSPACE-style decisions): only the creator can flip.

import type { MemberRole } from "@prisma/client";
import type {
  App,
  AppEditScope,
  AppPermission,
  AppPermissionLevel,
  AppUseScope,
} from "@axon/shared-types";

export type CallerContext = {
  userId: string;
  /** Caller's role in the app's workspace. `null` if not a member. */
  role: MemberRole | null;
};

type AppForPermissions = Pick<App, "createdById" | "editScope" | "useScope">;

/** Read the override (if any) for this caller on this app. */
export function findOverride(
  caller: CallerContext,
  overrides: Pick<AppPermission, "userId" | "level">[],
): AppPermissionLevel | null {
  return overrides.find((o) => o.userId === caller.userId)?.level ?? null;
}

/**
 * Whether the caller can VIEW this app at all. The default for any non-GUEST
 * workspace member is yes (apps are workspace-public by design); GUESTs only
 * see the app when its `useScope = MEMBERS_AND_GUESTS`. Overrides apply.
 */
export function canViewApp(
  caller: CallerContext,
  app: AppForPermissions,
  overrides: Pick<AppPermission, "userId" | "level">[] = [],
): boolean {
  if (caller.role === null) return false;
  const override = findOverride(caller, overrides);
  if (override === "DENY_USE") return false;
  if (override === "EDIT" || override === "USE") return true;

  if (caller.role === "GUEST") return app.useScope === "MEMBERS_AND_GUESTS";
  return true;
}

/**
 * Whether the caller can USE the app — fill forms, view dashboards, run primary actions.
 * Default = anyone who can view + isn't denied.
 */
export function canUseApp(
  caller: CallerContext,
  app: AppForPermissions,
  overrides: Pick<AppPermission, "userId" | "level">[] = [],
): boolean {
  return canViewApp(caller, app, overrides);
}

/**
 * Whether the caller can EDIT the app's design (add/remove components,
 * change wiring, modify settings).
 */
export function canEditApp(
  caller: CallerContext,
  app: AppForPermissions,
  overrides: Pick<AppPermission, "userId" | "level">[] = [],
): boolean {
  if (caller.role === null) return false;
  if (caller.role === "GUEST") return false;

  const override = findOverride(caller, overrides);
  if (override === "EDIT") return true;
  if (override === "DENY_USE") return false; // can't edit if denied use

  // Creator always can
  if (app.createdById === caller.userId) return true;

  switch (app.editScope) {
    case "CREATOR_ONLY":
      return false;
    case "CREATOR_AND_ADMINS":
      return caller.role === "ADMIN" || caller.role === "OWNER";
    case "ANYONE":
      return true;
  }
}

/**
 * Whether the caller can flip the app's editScope or useScope.
 * Only the creator can flip — admins cannot privatise / publicise someone else's app.
 */
export function canChangeAppScope(
  caller: CallerContext,
  app: Pick<App, "createdById">,
): boolean {
  if (caller.role === null) return false;
  return app.createdById === caller.userId;
}

/**
 * Whether the caller can create new apps in this workspace.
 * Any non-GUEST member can.
 */
export function canCreateApp(caller: CallerContext): boolean {
  if (caller.role === null) return false;
  if (caller.role === "GUEST") return false;
  return true;
}

/**
 * Whether the caller can install templates into this workspace.
 * OWNER / ADMIN only (per FR-014).
 */
export function canInstallAppTemplate(caller: CallerContext): boolean {
  if (caller.role === null) return false;
  return caller.role === "ADMIN" || caller.role === "OWNER";
}

/**
 * Whether the caller can grant/revoke per-user `AppPermission` overrides.
 * Creator + workspace OWNER/ADMIN.
 */
export function canManageAppPermissions(
  caller: CallerContext,
  app: Pick<App, "createdById">,
): boolean {
  if (caller.role === null) return false;
  if (caller.role === "GUEST") return false;
  if (app.createdById === caller.userId) return true;
  return caller.role === "ADMIN" || caller.role === "OWNER";
}

/** Hint helper for FR-types — what `editScope` enums are valid. */
export const APP_EDIT_SCOPES: AppEditScope[] = ["CREATOR_ONLY", "CREATOR_AND_ADMINS", "ANYONE"];
export const APP_USE_SCOPES: AppUseScope[] = ["MEMBERS", "MEMBERS_AND_GUESTS"];
