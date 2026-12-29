/**
 * Access manifest — one entry per route the API registers (spec 078 T021,
 * contract access-control.md §1). Key: "METHOD /route/pattern".
 *
 * Classes:
 *   public  — the auth plugin lets the request through without a user; the
 *             entry's reason names the route's own protection (signature,
 *             token in the path, rate limit).
 *   admin   — platform administrators only, via fastify.requireAdmin.
 *   self    — acts only on the caller's own rows (user id from the token).
 *   member  — caller is an active member of the workspace owning the
 *             resource. Enforced by the route file's workspaceGuard
 *             (lib/workspace-guard.ts), by fastify.requirePermission, or by
 *             the service the handler calls; `right` is the capability or
 *             role the route needs beyond membership, when it needs one.
 *   company — caller holds a role in the owning company (lib/company-access).
 *   custom  — a rule that membership plus one right does not describe (a
 *             scope, the creator, a team lead, another company, signed-in
 *             only); the reason names the function that enforces it. A
 *             `right` on a custom entry is checked as well as that rule.
 *
 * The manifest describes what the code enforces (spec 078 T075): each entry
 * was checked against its route's guard. The earlier `pending` flag, which
 * marked a route whose guard had not been built, is no longer used and is
 * not part of the entry type.
 *
 * access-manifest.test.ts fails when a registered route has no entry here,
 * when an entry matches no route, when a custom entry has no reason, or
 * when an entry carries a `pending` flag.
 * Grouped by route file so a reviewer can check it against the code.
 */
import { getLoadedEdition } from "../edition/load.js";
import type { ProjectContent } from "./project-content.js";

export type AccessClass = "public" | "admin" | "self" | "member" | "company" | "custom";

export type ManifestEntry = {
  access: AccessClass;
  right?: { capability: string } | { administrator: true } | { minRole: "MEMBER" | "ADMIN" | "OWNER" };
  reason?: string;
  /** What the route does with projects, for a route of an edition module that no line in project-content.ts fits. */
  projects?: ProjectContent;
};

export const ACCESS_MANIFEST: Record<string, ManifestEntry> = {
  // ── index.ts inline health routes (listed by hand; not registered via registerRoutes) ──
  "GET /health": { access: "public", reason: "Auth plugin PUBLIC_ROUTES; db/redis health probe, serves no user data." },
  "GET /health/ready": { access: "public", reason: "Auth plugin PUBLIC_ROUTES since feature 078 (R19); readiness probe, 503 when the database or Redis does not answer within one second; serves no user data." },
  "GET /health/live": { access: "public", reason: "Auth plugin PUBLIC_ROUTES since feature 078 (R19); liveness probe, always 200, carries no dependency state." },

  // ── routes/uploads.route.ts (1 route) ──
  "GET /uploads/:workspaceId/:filename": { access: "public", reason: "Public prefix /uploads/; locally-stored files under 32-hex random names, served for <img>/tab use; §5 marks this accepted." },

  // ── routes/account.route.ts (1 route) ──
  "DELETE /users/me": { access: "self", reason: "Acts only on the CALLER's own account (id from the token): the body confirmEmail must match the stored email and the SOLE_OWNER gate refuses while the caller is the only owner of a company other people still belong to or that carries a live subscription; enforcement in account-closure.service.ts." },

  // ── routes/exports.route.ts (4 routes) ──
  "POST /users/me/export": { access: "self", reason: "Starts the CALLER's own personal export (target = user id from the token); one QUEUED/RUNNING job per requester and target (409 EXPORT_IN_PROGRESS), enforced in data-export.service.ts. A person action like DELETE /users/me: assistant, demo and service tokens get 403 (authKind must be clerk)." },
  "POST /workspaces/:workspaceId/export": { access: "member", right: { administrator: true }, reason: "Enforced in startWorkspaceExport (data-export.service.ts): the owner, or an administrator from whose role nothing was taken away (hasFullRights, asked again at the download); a non-member gets the same 404 as a missing workspace. Same one-running-job rule as the personal export." },
  "GET /exports/:jobId": { access: "self", reason: "getExportJob (data-export.service.ts) looks the job up by id AND requestedById — only the person who requested the export can read it; anyone else gets the same 404 as a missing job. A DONE job past its 7-day expiresAt is expired lazily on read (archive deleted, status EXPIRED)." },
  "GET /exports/:jobId/download": { access: "self", reason: "downloadArchive (data-export.service.ts) streams the archive from the object store for the CALLER's own job only (id + requestedById, same-404 rule); refused unless the job is DONE and unexpired; the archive itself is deleted seven days after completion by the daily sweep." },

  // ── routes/workspaces.route.ts (17 routes) ──
  "GET /users/me": { access: "self" },
  "PATCH /users/me": { access: "self" },
  "GET /workspaces": { access: "self" },
  "GET /workspaces/check-slug": { access: "custom", reason: "Signed-in slug-availability probe; reads only whether a workspace slug is taken, exposes no workspace data." },
  "POST /workspaces": { access: "self" },
  "GET /workspaces/:workspaceId": { access: "member", reason: "No plugin guard; workspaceService.getWorkspace requires the caller's active membership and a non-deleted workspace (404 otherwise)." },
  "PATCH /workspaces/:workspaceId": { access: "member", right: { capability: "access_settings" }, reason: "Route preHandler requireCapability(access_settings); workspaceService.updateWorkspace asks the same right (refuseWithoutRight)." },
  "DELETE /workspaces/:workspaceId": { access: "member", right: { minRole: "OWNER" }, reason: "The route's own check: active membership with role OWNER; the body confirmSlug must match; personal workspaces are refused." },
  "PATCH /workspaces/:workspaceId/members/:userId/profile": { access: "member", right: { capability: "manage_members" }, reason: "Enforced in updateMemberProfile (member-profile.service.ts): the right manage_members, a target who is a member of the same workspace, and nobody with more rights than the actor (refuseStrongerPerson)." },
  "GET /workspaces/:workspaceId/members": { access: "member", reason: "No plugin guard; workspaceService.listMembers requires the caller's active membership (403 otherwise)." },
  "POST /workspaces/:workspaceId/invite": { access: "member", right: { capability: "invite_members" }, reason: "Route preHandler requireCapability(invite_members); workspaceService.inviteWorkspaceMember asks the same right, and refuses a role with more rights than the inviter's." },
  "POST /workspaces/:workspaceId/members/:memberId/resend-invite": { access: "member", right: { capability: "invite_members" }, reason: "workspaceService.refuseManagingMember: invite_members or manage_members, 404 for a non-member, and nobody with more rights than the actor; the :memberId must be an open invitation of the URL workspace." },
  "DELETE /workspaces/:workspaceId/members/:memberId/invite": { access: "member", right: { capability: "invite_members" }, reason: "workspaceService.refuseManagingMember: invite_members or manage_members, 404 for a non-member, and nobody with more rights than the actor; the :memberId must be an open invitation of the URL workspace." },
  "POST /workspaces/:workspaceId/members/:memberId/deactivate": { access: "member", right: { capability: "manage_members" }, reason: "Route preHandler requireCapability(manage_members); workspaceService.refuseManagingMember asks it again and refuses somebody with more rights than the actor, and the :memberId must belong to the URL workspace." },
  "POST /workspaces/:workspaceId/members/:memberId/reactivate": { access: "member", right: { capability: "manage_members" }, reason: "Route preHandler requireCapability(manage_members); workspaceService.refuseManagingMember asks it again and refuses somebody with more rights than the actor, and the :memberId must belong to the URL workspace." },
  "DELETE /workspaces/:workspaceId/members/:memberId": { access: "member", right: { capability: "manage_members" }, reason: "Route preHandler requireCapability(manage_members); workspaceService.refuseManagingMember asks it again and refuses somebody with more rights than the actor, and the :memberId must belong to the URL workspace." },
  "POST /workspaces/:workspaceId/transfer-ownership": { access: "custom", right: { minRole: "OWNER" }, reason: "Signed-in PERSON only — request.authKind must be 'clerk', so assistant (ax_), internal and demo tokens get 403 (078 R35); enforced in the route. transferWorkspaceOwnership (workspace.service.ts) then requires the caller's active OWNER membership (403 otherwise) and a target who is an active, accepted member — a pending invitee, a deactivated member or an archived user is refused; the swap (target OWNER, former owner ADMIN, built-in roleIds moved) and the PermissionAuditLog ROLE_CHANGE row run in one transaction." },
  "POST /workspaces/:workspaceId/leave": { access: "member", reason: "No plugin guard; workspaceService.leaveWorkspace acts only on the caller's own active membership (no capability by design)." },

  // ── routes/projects.route.ts (15 routes) ──
  "GET /workspaces/:workspaceId/projects": { access: "member", reason: "Route preHandler requirePermission(PROJECT, VIEW) (active membership + permission level, services/permission-check.ts); projectService.listProjects re-checks active membership." },
  "POST /workspaces/:workspaceId/projects": { access: "member", right: { capability: "create_projects" }, reason: "Route preHandler requireCapability(create_projects)." },
  "GET /projects/:projectId": { access: "member", reason: "Route preHandler requirePermission(PROJECT, VIEW) on the URL project; projectService.getProject re-checks active membership of the project's workspace." },
  "GET /projects/:projectId/document": { access: "member", reason: "Route preHandler requirePermission(PROJECT, VIEW) on the URL project (workspace derived from the project)." },
  "PATCH /projects/:projectId/document": { access: "member", reason: "The project service opens the project with edit_projects." },
  "PATCH /projects/:projectId": { access: "member", reason: "projectService.updateProject opens the project with edit_projects, which refuses guests." },
  "DELETE /projects/:projectId": { access: "member", right: { capability: "delete_projects" }, reason: "Route preHandler requirePermission(PROJECT, VIEW); projectService.deleteProject opens the project with the right delete_projects, whose reach counts." },
  "POST /projects/:projectId/duplicate": { access: "member", right: { capability: "create_projects" }, reason: "Route preHandler requirePermission(PROJECT, VIEW); projectService.duplicateProject needs the open project and the right create_projects." },
  "GET /projects/:projectId/people": { access: "member", reason: "listProjectPeople (services/project-access/people.ts) asks the rule: whoever can open the project; closed, foreign and missing ids answer the same 404. Emails only with view_members." },
  "GET /projects/:projectId/members": { access: "member", right: { capability: "view_members" }, reason: "Route-level workspaceGuard (project decides the workspace, capability view_members); foreign and missing project ids answer the same 404." },
  "POST /projects/:projectId/members": { access: "custom", right: { minRole: "MEMBER" }, reason: "Route-level workspaceGuard (project decides the workspace, :memberId must belong to the project, minRole MEMBER) plus the preHandler requireProjectMemberManager, which calls canManageProjectMembers (project.service.ts): the workspace OWNER, the manage_members capability, or the caller's own OWNER/ADMIN role on that project (owner decision 2026-12-11)." },
  "PATCH /projects/:projectId/members/:memberId": { access: "custom", right: { minRole: "MEMBER" }, reason: "Route-level workspaceGuard (project decides the workspace, :memberId must belong to the project, minRole MEMBER) plus the preHandler requireProjectMemberManager, which calls canManageProjectMembers (project.service.ts): the workspace OWNER, the manage_members capability, or the caller's own OWNER/ADMIN role on that project (owner decision 2026-12-11)." },
  "DELETE /projects/:projectId/members/:memberId": { access: "custom", right: { minRole: "MEMBER" }, reason: "Route-level workspaceGuard (project decides the workspace, :memberId must belong to the project, minRole MEMBER) plus the preHandler requireProjectMemberManager, which calls canManageProjectMembers (project.service.ts): the workspace OWNER, the manage_members capability, or the caller's own OWNER/ADMIN role on that project (owner decision 2026-12-11)." },
  "GET /projects/:projectId/statuses": { access: "member", reason: "Route preHandler requirePermission(PROJECT, VIEW) on the URL project (a foreign or missing project answers 404 through the permission plugin); projectService.listProjectStatuses only counts the project's own tasks." },
  "GET /projects/:projectId/views": { access: "member", reason: "Route preHandler requirePermission(PROJECT, VIEW) on the URL project; projectViewService.listViews re-checks active membership." },
  "POST /projects/:projectId/views": { access: "member", reason: "projectViewService.createView refuses guests." },
  "PATCH /projects/:projectId/views/:viewId": { access: "member", reason: "projectViewService.updateView checks active non-guest membership of the workspace that owns the :viewId's project." },

  // ── routes/sections.route.ts (5 routes) ──
  "GET /projects/:projectId/sections": { access: "member" },
  "POST /projects/:projectId/sections": { access: "member" },
  "PATCH /sections/:sectionId": { access: "member" },
  "DELETE /sections/:sectionId": { access: "member" },
  "POST /projects/:projectId/sections/reorder": { access: "member" },

  // ── routes/tasks.route.ts (28 routes) ──
  "GET /workspaces/:workspaceId/tasks": { access: "member" },
  "GET /projects/:projectId/tasks": { access: "member" },
  "POST /tasks": { access: "member" },
  "GET /tasks/:taskId": { access: "member" },
  "PATCH /tasks/:taskId": { access: "member" },
  "DELETE /tasks/:taskId": { access: "member" },
  "POST /tasks/:taskId/move": { access: "member" },
  "POST /tasks/:taskId/duplicate": { access: "member" },
  "POST /tasks/:taskId/reopen": { access: "member" },
  "POST /projects/:projectId/tasks/reorder": { access: "member" },
  "POST /tasks/bulk": { access: "member" },
  "GET /tasks/:taskId/activity": { access: "member" },
  "POST /tasks/:taskId/links": { access: "member" },
  "DELETE /tasks/:taskId/links/:linkId": { access: "member" },
  "GET /tasks/:taskId/links": { access: "member" },
  "POST /tasks/:taskId/checklist": { access: "member" },
  "PATCH /tasks/:taskId/checklist/:itemId": { access: "member" },
  "DELETE /tasks/:taskId/checklist/:itemId": { access: "member" },
  "POST /tasks/:taskId/checklist/:itemId/flag": { access: "member" },
  "DELETE /tasks/:taskId/checklist/:itemId/flag": { access: "member" },
  "POST /tasks/:taskId/checklist/reorder": { access: "member" },
  "GET /tasks/:taskId/comments": { access: "member" },
  "POST /tasks/:taskId/comments": { access: "member" },
  "PATCH /tasks/:taskId/comments/:commentId": { access: "member" },
  "DELETE /tasks/:taskId/comments/:commentId": { access: "member" },
  "GET /tasks/:taskId/watchers": { access: "member", reason: "No plugin guard; taskWatcherService.listWatchers → viewableTask: active membership of the task's workspace, the task live, and its project visible to the caller (getProjectAccess); anyone else gets the standard 404." },
  "POST /tasks/:taskId/watchers": { access: "custom", reason: "No plugin guard; taskWatcherService.watchTask: the caller must see the task; watching for someone else needs edit access (not GUEST, PROJECT EDIT via checkPermission) and that person must see the task (else 422 CANNOT_SEE_TASK)." },
  "DELETE /tasks/:taskId/watchers/:userId": { access: "custom", reason: "No plugin guard; taskWatcherService.unwatchTask: yourself (active membership of the task's workspace), or another person with the task visible to you and edit access." },

  // ── routes/process-guidance.route.ts (2 routes) ──
  "GET /tasks/:taskId/guidance": { access: "member" },
  "PUT /tasks/:taskId/guidance": { access: "member" },

  // ── routes/process-templates.route.ts (12 routes) ──
  "POST /workspaces/:workspaceId/process-templates": { access: "member", right: { capability: "manage_processes" }, reason: "Route preHandler requireCapability(manage_processes); templateService.createTemplate checks it again for the assistant." },
  "GET /workspaces/:workspaceId/process-templates": { access: "member" },
  "GET /process-templates/:id": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "PATCH /process-templates/:id": { access: "member", right: { capability: "manage_processes" }, reason: "templateService.updateTemplate requires manage_processes reaching the person responsible for the process, or a workspace admin or a member of the process's owner team (canEditProcessTemplate); also for the assistant tool." },
  "DELETE /process-templates/:id": { access: "member", right: { capability: "delete_processes" }, reason: "templateService.deleteTemplate requires delete_processes, and beside it the rule of PATCH /process-templates/:id; also for the assistant tool." },
  "GET /process-templates/:id/owner-history": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "GET /workspaces/:workspaceId/responsibility-matrix": { access: "member" },
  "GET /process-templates/:id/dashboard": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "GET /process-templates/:id/queue": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "GET /process-templates/:id/changelog": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "GET /process-templates/:id/error-logs": { access: "member", right: { capability: "view_processes" }, reason: "openProcess (services/process/open-process.ts): view_processes, and the project of the process open to the caller; otherwise the 404 of a missing id." },
  "POST /process-templates/:id/clone": { access: "member", reason: "The service opens the process and its project and asks the right create_projects (spec 088)." },

  // ── routes/user-preferences.route.ts (6 routes) ──
  "GET /user-preferences/:key": { access: "self" },
  "PUT /user-preferences/:key": { access: "self" },
  "GET /users/me/email-preferences": { access: "self", reason: "Reads the CALLER's own email opt-out (spec 078 phase 9): the stored `email.optOut` preference, filtered to the opt-out-able categories, plus the always-on list; nothing else is served." },
  "PUT /users/me/email-preferences": { access: "self", reason: "Writes the CALLER's own email opt-out (spec 078 phase 9, R39). Signed-in PERSON only — request.authKind must be 'clerk', so assistant (ax_), internal and demo tokens get 403 — and the body schema rejects billing/security categories with 400 (the same validator guards the generic PUT /user-preferences/:key route)." },
  "GET /email/unsubscribe": { access: "public", reason: "Auth plugin PUBLIC_ROUTES (078 phase 9); the emailed unsubscribe link. CHANGES NOTHING by design — mail scanners follow GET links — it only redirects to the web confirmation page carrying the same token, and never verifies the token, so its answer reveals nothing. The signed token (HMAC over {userId, category} with a key derived from ENCRYPTION_KEY) is the credential." },
  "POST /email/unsubscribe": { access: "public", reason: "Auth plugin public POST list (078 phase 9); the one-click unsubscribe (List-Unsubscribe-Post target). The signed token is the credential; idempotent — a valid token always the same 200 (even for a user that no longer exists, so nothing is revealed), an invalid one 400; rate-limited 30/min per client address in the route; essential categories in a token unsubscribe nothing." },


  // ── routes/calendar.route.ts (16 routes) ──
  "GET /workspaces/:workspaceId/calendar/range": { access: "member" },
  "GET /workspaces/:workspaceId/sub-calendars": { access: "member" },
  "POST /workspaces/:workspaceId/sub-calendars": { access: "member" },
  "GET /sub-calendars/:subCalendarId": { access: "member" },
  "PATCH /sub-calendars/:subCalendarId": { access: "member" },
  "DELETE /sub-calendars/:subCalendarId": { access: "member" },
  "GET /sub-calendars/:subCalendarId/access": { access: "member" },
  "POST /sub-calendars/:subCalendarId/access": { access: "member" },
  "DELETE /sub-calendars/:subCalendarId/access/:accessId": { access: "member" },
  "GET /calendar/memberships/:entityType/:entityId": { access: "member" },
  "PUT /calendar/memberships/:entityType/:entityId": { access: "member" },
  "GET /sub-calendars/:subCalendarId/events": { access: "member" },
  "POST /sub-calendars/:subCalendarId/events": { access: "member" },
  "PATCH /calendar-events/:eventId": { access: "member" },
  "DELETE /calendar-events/:eventId": { access: "member" },
  "POST /calendar-events/:eventId/overrides/:occurrenceDate/reset": { access: "member" },

  // ── routes/apps.route.ts (28 routes) ──
  "GET /workspaces/:workspaceId/apps": { access: "member" },
  "POST /workspaces/:workspaceId/apps": { access: "member" },
  "GET /apps/:appId": { access: "member" },
  "PATCH /apps/:appId": { access: "member" },
  "GET /apps/:appId/deletion-preview": { access: "member", reason: "appService.appDeletionPreview: only an editor of the app (403), an app that is closed answers 404; what stays is named only when it is open to the caller." },
  "DELETE /apps/:appId": { access: "member", reason: "appService.deleteApp: only an editor of the app; each part goes with it only when the caller may delete it (services/apps/part-rights.ts)." },
  "POST /apps/:appId/duplicate": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in appService.duplicateApp (spec 086 FR-015: a guest makes nothing in the workspace); an app that is open to guests answers them 403." },
  "POST /apps/:appId/components": { access: "member" },
  "PATCH /apps/:appId/components/:componentId": { access: "member" },
  "DELETE /apps/:appId/components/:componentId": { access: "member" },
  "POST /apps/:appId/components:reorder": { access: "member" },
  "POST /apps/:appId/wires": { access: "member" },
  "PATCH /apps/:appId/wires/:wireId": { access: "member" },
  "DELETE /apps/:appId/wires/:wireId": { access: "member" },
  "GET /apps/:appId/instances": { access: "member" },
  "GET /apps/:appId/instances/:instanceId": { access: "member" },
  "POST /apps/:appId/instances": { access: "member" },
  "PATCH /apps/:appId/instances/:instanceId": { access: "member" },
  "POST /apps/:appId/instances/:instanceId/attach": { access: "member" },
  "GET /apps/:appId/instances/:instanceId/deletion-preview": { access: "member", reason: "instanceService.instanceDeletionPreview: only an editor of the app, as the deletion itself." },
  "DELETE /apps/:appId/instances/:instanceId": { access: "member", reason: "instanceService.deleteInstance: only an editor of the app; each part goes with it only when the caller may delete it (services/apps/part-rights.ts)." },
  "GET /apps/:appId/permissions": { access: "member", reason: "appService.loadAppForEdit: only an editor of the app (403); an app that is closed to the caller answers 404." },
  "POST /apps/:appId/permissions": { access: "member" },
  "DELETE /apps/:appId/permissions/:userId": { access: "member" },
  "GET /app-templates": { access: "member" },
  "GET /app-templates/:templateId": { access: "member" },
  "POST /app-templates/:templateId/install": { access: "member" },
  "GET /apps/:appId/wires/dispatch-preview": { access: "member", reason: "appService.loadAppForEdit: only an editor of the app (403); an app that is closed to the caller answers 404." },

  // ── routes/diagrams.route.ts (47 routes) ──
  "POST /pages/:pageId/whiteboards": { access: "member" },
  "POST /workspaces/:workspaceId/whiteboards-library": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in whiteboardService.createWhiteboardInLibrary, for the assistant tools too (spec 086 FR-015)." },
  "POST /workspaces/:workspaceId/diagrams-library": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in whiteboardService.createWhiteboardInLibrary, for the assistant tools too (spec 086 FR-015)." },
  "GET /workspaces/:workspaceId/diagrams-library": { access: "member" },
  "GET /whiteboards/:whiteboardId": { access: "member" },
  "PUT /whiteboards/:whiteboardId/thumbnail": { access: "member" },
  "PATCH /whiteboards/:whiteboardId": { access: "member" },
  "DELETE /whiteboards/:whiteboardId": { access: "member" },
  "PATCH /whiteboards/:whiteboardId/folder": { access: "member" },
  "POST /whiteboards/:whiteboardId/restore": { access: "member" },
  "POST /whiteboards/:whiteboardId/promote": { access: "member" },
  "POST /whiteboards/:whiteboardId/move-to-page": { access: "member" },
  "GET /whiteboards/:whiteboardId/embeds": { access: "member" },
  "GET /pages/:pageId/whiteboards": { access: "member" },
  "GET /workspaces/:workspaceId/whiteboards-library": { access: "member" },
  "GET /whiteboards/:whiteboardId/permissions": { access: "member" },
  "POST /whiteboards/:whiteboardId/permissions": { access: "member" },
  "DELETE /whiteboards/:whiteboardId/permissions/:permissionId": { access: "member" },
  "POST /whiteboards/:id/shapes": { access: "member" },
  "POST /whiteboards/:id/shapes/batch": { access: "member" },
  "PATCH /whiteboards/:id/shapes/:shapeId": { access: "member" },
  "DELETE /whiteboards/:id/shapes/:shapeId": { access: "member" },
  "POST /whiteboards/:id/shapes/delete-batch": { access: "member" },
  "POST /whiteboards/:id/connections": { access: "member" },
  "PATCH /whiteboards/:id/connections/:connectionId": { access: "member" },
  "DELETE /whiteboards/:id/connections/:connectionId": { access: "member" },
  "POST /whiteboards/:id/groups": { access: "member" },
  "DELETE /whiteboards/:id/groups/:groupId": { access: "member" },
  "POST /whiteboards/:id/layout": { access: "member" },
  "POST /whiteboards/:id/layout/align": { access: "member" },
  "POST /whiteboards/:id/layout/distribute": { access: "member" },
  "POST /whiteboards/:id/layout/z-order": { access: "member" },
  "PUT /whiteboards/:id/scene": { access: "member" },
  "POST /pages/:pageId/whiteboard-embeds": { access: "member" },
  "DELETE /pages/:pageId/whiteboard-embeds/:blockId": { access: "member" },
  "GET /whiteboards/:id/drawio": { access: "member" },
  "PUT /whiteboards/:id/drawio": { access: "member" },
  "DELETE /whiteboards/:id/drawio": { access: "member" },
  "POST /whiteboards/:id/drawio/pages": { access: "member" },
  "GET /whiteboards/:id/drawio/pages": { access: "member" },
  "POST /whiteboards/:id/export": { access: "member" },
  "GET /whiteboards/:id/transfer-preview": { access: "member" },
  "POST /whiteboards/:id/transfer": { access: "member" },
  "GET /whiteboard-folders/:id/transfer-preview": { access: "member" },
  "POST /whiteboard-folders/:id/transfer": { access: "member" },
  "GET /diagram-folders/:id/transfer-preview": { access: "member" },
  "POST /diagram-folders/:id/transfer": { access: "member" },

  // ── routes/library-folders.route.ts (7 routes) ──
  "GET /workspaces/:workspaceId/library/:kind/folders": { access: "member" },
  "POST /workspaces/:workspaceId/library/:kind/folders": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /library/:kind/folders/:folderId": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /library/:kind/folders/:folderId": { access: "member", right: { minRole: "MEMBER" } },
  "GET /library/:kind/folders/:folderId/permissions": { access: "member" },
  "PUT /library/:kind/folders/:folderId/permissions": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /library/:kind/folders/:folderId/permissions/:permissionId": { access: "member", right: { minRole: "MEMBER" } },

  // ── routes/all-work.route.ts (1 route) ──
  "GET /workspaces/:workspaceId/all-work": { access: "member" },

  // ── routes/reports.route.ts (16 routes) ──
  "POST /workspaces/:workspaceId/reports": { access: "member", right: { capability: "create_reports" } },
  "GET /workspaces/:workspaceId/reports": { access: "member", right: { capability: "view_reports" } },
  "GET /reports/:reportId": { access: "member", right: { capability: "view_reports" } },
  "PATCH /reports/:reportId": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports, plus reportService.updateReport → verifyCanEdit (report.service.ts): an active member who created the report, or an active OWNER or ADMIN." },
  "DELETE /reports/:reportId": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports, plus reportService.deleteReport → verifyCanEdit (report.service.ts): an active member who created the report, or an active OWNER or ADMIN." },
  "POST /reports/:reportId/duplicate": { access: "member", right: { capability: "create_reports" }, reason: "A copy is a new report, so it asks create_reports, as POST /workspaces/:workspaceId/reports does." },
  "POST /reports/:reportId/widgets": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports, plus widgetService.addWidget → verifyReportAccess (widget.service.ts): an active member who created the report, or an active OWNER or ADMIN." },
  "PATCH /reports/:reportId/widgets/:widgetId": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports (:widgetId must belong to the report), plus widgetService.updateWidget → verifyReportAccess: creator or active OWNER/ADMIN." },
  "DELETE /reports/:reportId/widgets/:widgetId": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports (:widgetId must belong to the report), plus widgetService.deleteWidget → verifyReportAccess: creator or active OWNER/ADMIN." },
  "PUT /reports/:reportId/widgets/layout": { access: "custom", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports, plus widgetService.batchUpdateLayout → verifyReportAccess: the report's creator or an active OWNER or ADMIN; every widget id in the body must belong to the report." },
  "POST /reports/:reportId/data": { access: "member", right: { capability: "view_reports" } },
  "POST /reports/:reportId/export/csv": { access: "member", right: { capability: "view_reports" } },
  "GET /workspaces/:workspaceId/report-templates": { access: "member", right: { capability: "view_reports" } },
  "POST /workspaces/:workspaceId/report-templates": { access: "member", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports; createTemplateFromReport also requires an active OWNER or ADMIN membership and a source report of the same workspace." },
  "POST /workspaces/:workspaceId/report-templates/:templateId/instantiate": { access: "member", right: { capability: "create_reports" }, reason: "It makes a new report, so it asks create_reports, as POST /workspaces/:workspaceId/reports does; instantiateTemplate refuses a template owned by another workspace with the same 404 as a missing template." },
  "DELETE /workspaces/:workspaceId/report-templates/:templateId": { access: "member", right: { capability: "manage_reports" }, reason: "Plugin guard capability manage_reports; deleteTemplate checks template ownership matches the URL workspace (404 otherwise), measures the reach of the right against the template's maker and requires an active OWNER or ADMIN membership (system templates refused)." },

  // ── routes/report-snapshots.route.ts (7 routes) ──
  "GET /reports/:reportId/schedule": { access: "member", right: { capability: "view_reports" } },
  "PUT /reports/:reportId/schedule": { access: "member", right: { capability: "manage_reports" } },
  "DELETE /reports/:reportId/schedule": { access: "member", right: { capability: "manage_reports" } },
  "GET /reports/:reportId/snapshots": { access: "member", right: { capability: "view_reports" }, reason: "The saved days only, no figure." },
  "POST /reports/:reportId/snapshots": { access: "member", right: { capability: "manage_reports" } },
  "GET /reports/:reportId/snapshots/:day": { access: "member", right: { capability: "view_reports" }, reason: "Plus visibleTiles (services/reports/snapshots/visible.ts): a figure that includes a project the viewer may not see is hidden." },
  "GET /reports/:reportId/history/:widgetId": { access: "member", right: { capability: "view_reports" }, reason: "Plus visibleTiles, as for a day. :widgetId can be a tile that was deleted; getTileHistory reads only rows of the report in the URL." },

  // ── routes/deleted-items.route.ts (3 routes) ──
  "GET /deleted-items": { access: "self" },
  "GET /workspaces/:workspaceId/deleted-items": { access: "member", right: { capability: "manage_deleted_items" } },
  "POST /deleted-items/:id/restore": { access: "self" },

  // ── routes/custom-fields.route.ts (7 routes) ──
  "GET /projects/:projectId/custom-fields": { access: "member", reason: "No plugin guard; cfService.getFieldsForProject → openProject: open to the caller by View Projects (spec 086)." },
  "POST /projects/:projectId/custom-fields": { access: "member", reason: "No plugin guard; cfService.createField → openProject: open to the caller by View Projects (spec 086)." },
  "PATCH /custom-fields/:fieldId": { access: "member", reason: "No plugin guard; cfService.updateField → openProject on the field's project: open to the caller by View Projects (spec 086)." },
  "DELETE /custom-fields/:fieldId": { access: "member", reason: "No plugin guard; cfService.deleteField → openProject on the field's project: open to the caller by View Projects (spec 086)." },
  "POST /projects/:projectId/custom-fields/reorder": { access: "member", reason: "No plugin guard; cfService.reorderFields → openProject; every field id in the body must belong to the URL project." },
  "PATCH /tasks/:taskId/custom-fields/:fieldId": { access: "member", reason: "No plugin guard; cfService.setValue → openTask: open to the caller by its project or an assignment (spec 086); the field must belong to the task's project." },
  "PATCH /custom-fields/:fieldId/values": { access: "member", reason: "No plugin guard; cfService.bulkSetValues → openProject on the field's project; every task id in the body must belong to that project." },

  // ── routes/tags.route.ts (5 routes) ──
  "GET /workspaces/:workspaceId/tags": { access: "member", reason: "No plugin guard; tagService.listTags requires active membership (403 otherwise)." },
  "POST /workspaces/:workspaceId/tags": { access: "member", right: { minRole: "MEMBER" }, reason: "No plugin guard; tagService.createTag requires active membership (403 otherwise) and refuses guests (spec 086 FR-015)." },
  "DELETE /tags/:tagId": { access: "member", right: { minRole: "MEMBER" }, reason: "No plugin guard; tagService.deleteTag requires active membership of the workspace of the tag and Edit Tasks for everybody: it leaves every task (spec 088)." },
  "POST /tasks/:taskId/tags/:tagId": { access: "member", reason: "Route-level workspaceGuard: the task decides the workspace, the :tagId must belong to it. tagService.addTagToTask → openTask refuses a guest once the task is open to them (spec 086)." },
  "DELETE /tasks/:taskId/tags/:tagId": { access: "member", reason: "No plugin guard; tagService.removeTagFromTask → openTask: open to the caller by its project or an assignment (spec 086)." },

  // ── routes/attachments.route.ts (7 routes) ──
  "GET /tasks/:taskId/attachments": { access: "member" },
  "POST /tasks/:taskId/attachments": { access: "member" },
  "POST /tasks/:taskId/attachments/from-url": { access: "member" },
  "POST /comments/:commentId/attachments": { access: "member" },
  "POST /comments/:commentId/attachments/from-url": { access: "member" },
  "POST /workspaces/:workspaceId/uploads": { access: "member" },
  "DELETE /attachments/:attachmentId": { access: "member" },

  // ── routes/file-settings.route.ts (3 routes) ──
  "GET /workspaces/:workspaceId/file-settings": { access: "member", right: { capability: "manage_integrations" } },
  "PUT /workspaces/:workspaceId/file-settings": { access: "member", right: { capability: "manage_integrations" } },
  "DELETE /workspaces/:workspaceId/file-settings": { access: "member", right: { capability: "manage_integrations" } },

  // ── routes/workspace-captcha-settings.route.ts (2 routes) ──
  "GET /workspaces/:workspaceId/captcha-settings": { access: "member", right: { capability: "access_settings" } },
  "PUT /workspaces/:workspaceId/captcha-settings": { access: "member", right: { capability: "access_settings" } },

  // ── routes/workflows.route.ts (8 routes) ──
  "GET /workspaces/:workspaceId/workflows": { access: "member", reason: "Route preHandler requirePermission(WORKFLOW, VIEW); workflowService.listWorkflows refuses a guest (403) and a non-member (403)." },
  "POST /workspaces/:workspaceId/workflows": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows); workflowService.createWorkflow refuses a guest, makes the caller the owner and creates the workflow off, with no workflow-count limit. A recipe ({ key, inputs }) is checked by its own settings schema before anything is written, then saved through the normal save path, and the empty workflow is removed again if that save is refused." },
  "GET /workspaces/:workspaceId/workflow-recipes": { access: "member", reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workspace (a non-member gets the same 404 as a missing workspace); listRecipes refuses a non-member and a guest with 403 and returns fixed recipe texts that read no workspace data." },
  "POST /workflows/:workflowId/duplicate": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow; duplicateWorkflow re-checks editableWorkflow (404 for a non-member, 403 for a guest or a member without the capability), copies only that workflow's own rules into its own workspace, owned by the caller, and answers 409 when a rule still needs converting." },
  "GET /workflows/:workflowId": { access: "member", reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workflow (workspace derived from it, non-member 404); workflowService.getWorkflowDetail refuses a guest (403)." },
  "PATCH /workflows/:workflowId": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow; updateWorkflow refuses a guest, lets only an admin or the owner change the owner, and nobody make somebody the owner who has more rights than they have." },
  "DELETE /workflows/:workflowId": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow (the editor rule); deleteWorkflow then allows only an admin or the owner, so a capable editor who is neither is refused 403." },
  "PUT /workflows/:workflowId/definition": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow; saveWorkflowDefinition checks every id against the workflow's workspace (writeWorkflowDefinition)." },
  "PATCH /workflows/:workflowId/rules/:ruleId/state": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow; setRuleState looks the rule up under that workflow only." },
  "POST /workflows/:workflowId/test": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow (the editor rule); dryRunRule re-checks through editableWorkflow (404 for a non-member, 403 for a guest or a member without the capability) and writes nothing (T065)." },

  // ── routes/workflow-usage.route.ts (1 route) ──
  "GET /workspaces/:workspaceId/workflow-approvals": { access: "member", right: { administrator: true }, reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workspace (a non-member gets the same 404 as a missing workspace); listApprovals refuses any member who is no administrator with 403, and returns only the approvals of this workspace's workflows." },
  "POST /workflows/:workflowId/addresses/:endpointId/confirm": { access: "member", right: { minRole: "MEMBER" }, reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workflow; confirmAddress (address-change.service.ts) lets only the workflow's owner or an administrator confirm, answers 404 for an endpoint that does not wait there, and 409 when the address is not the one in the request." },
  "POST /workflows/:workflowId/approvals/:approvalId/approve": { access: "member", right: { administrator: true }, reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workflow (manage_workflows is not enough: an approval lets steps go beyond the rights of the workflow's owner); approve looks the approval up under that workflow only (404 for another workflow's approval, so another workspace's approval id answers 404) and refuses a non-admin with 403 (decide: isAdministrator). A decided approval answers 409 APPROVAL_NOT_PENDING." },
  "POST /workflows/:workflowId/approvals/:approvalId/reject": { access: "member", right: { administrator: true }, reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workflow (no manage_workflows check, as for approve); reject looks the approval up under that workflow only (404 otherwise), refuses a non-admin with 403, and needs a reason of 1 to 500 characters (400 otherwise)." },
  "GET /workspaces/:workspaceId/workflow-usage": { access: "member", reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workspace; getWorkflowUsage refuses a non-member (403) and a guest (403), and returns only the two counts and their allowances." },

  // ── routes/workflow-runs.route.ts (3 routes) ──
  "GET /workflows/:workflowId/runs": { access: "member", reason: "Route preHandler requirePermission(WORKFLOW, VIEW) on the URL workflow; listWorkflowRuns re-checks through workflowForViewer (404 for a non-member, 403 for a guest)." },
  "GET /workflow-runs/:runId": { access: "custom", reason: "No workspace guard in the route: the run has no workflow id in its path. The handler's service getWorkflowRunDetail finds the run's workflow and checks workflowForViewer (404 for a non-member or a missing run, 403 for a guest), so the run is shown only to the viewers of its own workflow." },
  "POST /workflows/:workflowId/runs/:runId/cancel": { access: "member", right: { capability: "manage_workflows" }, reason: "Route preHandlers requirePermission(WORKFLOW, VIEW) and requireCapability(manage_workflows) on the URL workflow; cancelWorkflowRun re-checks editableWorkflow and answers 404 for another workflow's run and 409 RUN_NOT_WAITING for a run that is not waiting." },

  // ── routes/recurring.route.ts (6 routes) ──
  "POST /tasks/:taskId/recurring": { access: "member" },
  "PATCH /tasks/:taskId/recurring": { access: "member" },
  "DELETE /tasks/:taskId/recurring": { access: "member" },
  "POST /tasks/:taskId/recurring/pause": { access: "member" },
  "POST /tasks/:taskId/recurring/resume": { access: "member" },
  "GET /workspaces/:workspaceId/recurring": { access: "member" },

  // ── routes/integrations.route.ts (16 routes) ──
  "GET /workspaces/:workspaceId/integrations": { access: "member" },
  "POST /workspaces/:workspaceId/integrations": { access: "member" },
  "PATCH /integrations/:integrationId": { access: "member", right: { capability: "manage_integrations" } },
  "DELETE /integrations/:integrationId": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/:integrationId/test": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/:integrationId/sync": { access: "member", right: { capability: "manage_integrations" } },
  "GET /integrations/:integrationId/logs": { access: "member" },
  "GET /integrations/:integrationId/mappings": { access: "member" },
  "POST /integrations/:integrationId/mappings": { access: "member", right: { capability: "manage_integrations" } },
  "PATCH /integrations/:integrationId/mappings/:mappingId": { access: "member", right: { capability: "manage_integrations" } },
  "DELETE /integrations/:integrationId/mappings/:mappingId": { access: "member", right: { capability: "manage_integrations" } },
  "GET /workspaces/:workspaceId/webhook-endpoints": { access: "member", reason: "Route preHandler requirePermission(INTEGRATION, VIEW); enforced in integrationService.listWebhookEndpoints: an active member, and the plain signing secret is returned only to a caller with the manage_integrations capability (the check PATCH uses); every other caller gets secret: null and secretHidden: true." },
  "POST /workspaces/:workspaceId/webhook-endpoints": { access: "member" },
  "PATCH /webhook-endpoints/:endpointId": { access: "member", right: { capability: "manage_integrations" }, reason: "Enforced in integrationService.updateWebhookEndpoint: the manage_integrations capability; a non-member gets the same 404 as a missing id; a new URL is judged at save time (checkOutboundUrl)." },
  "DELETE /webhook-endpoints/:endpointId": { access: "member", right: { capability: "manage_integrations" }, reason: "Enforced in integrationService.deleteWebhookEndpoint: the manage_integrations capability; a non-member gets the same 404 as a missing id." },
  "GET /webhook-endpoints/:endpointId/deliveries": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in integrationService.getWebhookDeliveries: active membership of the endpoint's workspace, then the same INTEGRATION VIEW permission the endpoint list requires (route-level requirePermission there; checkPermission here — spec 078 T225), which also refuses guests (deliveries hold event payloads and response bodies); a non-member gets the same 404 as a missing id." },

  // ── routes/webhooks.route.ts (1 route) ──
  "POST /webhooks/inbound/:endpointId": { access: "public", reason: "Public prefix /webhooks/; per-endpoint requireSignature: an unsigned request is refused with 401 SIGNATURE_REQUIRED before the body is parsed or stored, a signature that is sent is always HMAC-verified over the raw body; legacy endpoints (requireSignature false) accept unsigned requests until the cut-over." },

  // ── routes/email-webhook.route.ts (1 route, spec 078 phase 9) ──
  "POST /webhooks/email": { access: "public", reason: "Public prefix /webhooks/; email-provider bounce/complaint webhook. Svix signature verified over the RAW body (route-scoped parser); a stale delivery is refused by the verification's timestamp window; 503 and no write when EMAIL_WEBHOOK_SECRET is unset; only a permanent bounce or a complaint upserts EmailSuppression (lowercased address, message id only — no address logged)." },

  // ── routes/templates.route.ts (12 routes) ──
  "GET /templates/gallery": { access: "custom", reason: "Signed-in only, no workspace: lists the global published project templates (isGlobal + isPublished), which no API route can set; serves no workspace's private data." },
  "GET /templates/gallery/:templateId": { access: "custom", reason: "Signed-in only, no workspace: serves one template only when it is global AND published (404 otherwise); a workspace template is never served here." },
  "POST /templates/gallery/:templateId/import": { access: "member", right: { capability: "create_projects" }, reason: "The route's own check on the TARGET workspace named in the body: a non-member gets 404, and anyone else needs create_projects, as for creating a project (membership is re-checked in instantiationService.instantiateTemplate); the template must be global and published." },
  "GET /workspaces/:workspaceId/templates": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) (active membership + permission level; guests have none by default); templateService.listTemplates re-checks active membership." },
  "GET /templates/:templateId": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template (workspace derived from the template)." },
  "GET /templates/:templateId/components": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template (workspace derived from the template)." },
  "POST /templates/:templateId/components": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template; templateService.addComponent re-checks active membership and refuses a child template of another workspace." },
  "PATCH /templates/:templateId/components/:componentId": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template; templateService.updateComponent checks active membership of the workspace that owns the :componentId's parent template." },
  "DELETE /templates/:templateId/components/:componentId": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template; templateService.deleteComponent lets administrators only and checks active membership of the workspace that owns the :componentId's parent template." },
  "POST /templates/:templateId/components/reorder": { access: "member", reason: "Route preHandler requirePermission(TEMPLATE, VIEW) on the URL template; templateService.reorderComponents re-checks active membership and that every component belongs to the template." },
  "POST /templates/:templateId/instantiate": { access: "member", reason: "Route-level workspaceGuard (the template decides the workspace; membership floor) plus requirePermission(TEMPLATE, VIEW); the body's target workspace is membership-checked in instantiationService.instantiateTemplate, which asks the right create_projects there (spec 088)." },
  "POST /templates/:templateId/instantiate/preview": { access: "member", reason: "Route-level workspaceGuard (the template decides the workspace; membership floor) plus requirePermission(TEMPLATE, VIEW); the body's target workspace is membership-checked in instantiationService.previewInstantiation." },


  // ── routes/invites.route.ts (3 routes, spec 078 T143) ──
  "GET /invites/:token": { access: "public", reason: "Auth plugin PUBLIC_ROUTE_PATTERNS (078 T143); the invitee clicks the emailed link before having an account. The 256-bit token in the path is the credential (only its SHA-256 hash is stored); the response carries a MASKED email, the workspace/company name, the inviter name (null until invites record who sent them) and the expiry — never the token, and identical for placeholders and real users so a caller cannot tell which emails have accounts. Rate-limited 20/min per client address in the route." },
  "POST /invites/:token/accept": { access: "custom", reason: "Signed-in PERSON only — request.authKind must be 'clerk', so assistant (ax_), internal and demo tokens get 403; enforced in the route. invite.service.acceptInvite then requires the caller's email to equal the invite's compared in lower case (403 INVITE_EMAIL_MISMATCH), refuses expired (410 INVITE_EXPIRED) and used/already-member (410 INVITE_USED) invites, and activates the membership in one transaction (moving it off a placeholder when needed)." },
  "POST /invites/:token/decline": { access: "custom", reason: "Signed-in PERSON only (authKind 'clerk', 403 otherwise), same email-equality rule as accept; invite.service.declineInvite removes the pending membership row, removes a placeholder left with no membership, and re-syncs seats." },
  "POST /companies/:companyId/members/:userId/resend-invite": { access: "company", reason: "Enforced in inviteService.resendCompanyInvite (spec 078 phase 8): the caller must be an active CompanyMember ADMIN or OWNER (company-member.service callerRole — same permission as inviting); the target must hold a still-pending invite. At most 3 resends a day per target (Redis counter in the route)." },

  // ── routes/notifications.route.ts (3 routes) ──
  "GET /optional-services": {
    access: "self",
    reason: "Signed-in person reads which optional installation capabilities (mail, Google Sheets, GitHub, Slack, Sentry) are configured via env; no secrets.",
  },
  "GET /notifications": { access: "self" },
  "PATCH /notifications/:notificationId/read": { access: "self" },
  "POST /notifications/read-all": { access: "self" },

  // ── routes/admin.route.ts (12 routes) ──
  "GET /admin/stats": { access: "admin" },
  "GET /admin/users": { access: "admin" },
  "PATCH /admin/users/:userId": { access: "admin" },
  "GET /admin/workspaces": { access: "admin" },
  "PATCH /admin/workspaces/:workspaceId": { access: "admin" },
  "GET /admin/settings": { access: "admin" },
  "POST /admin/settings": { access: "admin" },
  "GET /admin/mcp/audit": { access: "admin" },
  "GET /admin/mcp/stats": { access: "admin" },
  "GET /admin/mcp/stats/overview": { access: "admin" },
  "GET /admin/mcp/stats/timeseries": { access: "admin" },

  // ── routes/admin-user-archival.route.ts (5 routes) ──
  "GET /admin/users/:userId/holdings": { access: "admin" },
  "POST /admin/users/:userId/archive": { access: "admin" },
  "POST /admin/users/:userId/unarchive": { access: "admin" },
  "GET /admin/audit/user-archival": { access: "admin" },
  "GET /admin/users/:userId/reassignment-candidates": { access: "admin" },

  // ── routes/routines.route.ts (20 routes) ──
  "GET /workspaces/:workspaceId/routines": { access: "member", right: { capability: "view_routines" }, reason: "Plugin workspaceGuard (capability view_routines) followed by requirePermission(ROUTINE, VIEW)." },
  "GET /routines/:routineId": { access: "member", right: { capability: "view_routines" }, reason: "Plugin workspaceGuard (capability view_routines)." },
  "POST /workspaces/:workspaceId/routines": { access: "member", right: { capability: "create_routines" }, reason: "Plugin workspaceGuard (capability create_routines)." },
  "PATCH /routines/:routineId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines)." },
  "DELETE /routines/:routineId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines)." },
  "POST /routines/:routineId/tasks": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines)." },
  "PATCH /routines/:routineId/tasks/:taskId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines); routineService.updateTask requires :taskId to belong to the routine." },
  "DELETE /routines/:routineId/tasks/:taskId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines); routineService.deleteTask requires :taskId to belong to the routine." },
  "POST /routines/:routineId/tasks/reorder": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines)." },
  "POST /routines/:routineId/participants": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines)." },
  "DELETE /routines/:routineId/participants/:participantId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines); routineService.removeParticipant requires :participantId to belong to the routine." },
  "POST /routines/:routineId/runs": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines, its reach measured against the routine's maker)." },
  "GET /routines/:routineId/runs": { access: "member", right: { capability: "view_routines" }, reason: "Plugin workspaceGuard (capability view_routines) followed by requirePermission(ROUTINE, VIEW)." },
  "PATCH /routines/:routineId/runs/:runId/tasks/:runTaskId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (the routine decides the workspace; :runId and :runTaskId must belong to it; capability manage_routines)." },
  "DELETE /routines/:routineId/runs/:runId/tasks/:runTaskId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (:runId and :runTaskId must belong to the routine; capability manage_routines, its reach measured against the routine's maker)." },
  "DELETE /routines/:routineId/runs/:runId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (the routine decides the workspace; :runId must belong to it; capability manage_routines, its reach measured against the routine's maker)." },
  "POST /routines/:routineId/runs/:runId/skip": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (:runId must belong to the routine; capability manage_routines, its reach measured against the routine's maker)." },
  "GET /routines/:routineId/metrics": { access: "member", right: { capability: "view_routines" }, reason: "Plugin workspaceGuard (capability view_routines) followed by requirePermission(ROUTINE, VIEW)." },
  "POST /routines/:routineId/tasks/:taskId/dependencies": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines); routineService.addDependency requires both tasks to belong to the routine." },
  "DELETE /routines/:routineId/tasks/:taskId/dependencies/:dependsOnId": { access: "member", right: { capability: "manage_routines" }, reason: "Plugin workspaceGuard (capability manage_routines); routineService.removeDependency requires both tasks to belong to the routine." },

  // ── routes/teams.route.ts (11 routes) ──
  "GET /workspaces/:workspaceId/teams": { access: "member", reason: "No plugin guard; teamService.listTeams requires active membership (403 otherwise)." },
  "POST /workspaces/:workspaceId/teams": { access: "member", right: { capability: "manage_teams" }, reason: "No plugin guard; teamService.createTeam asks the right manage_teams." },
  "GET /teams/:teamId": { access: "member", reason: "No plugin guard; teamService.getTeam requires active membership of the team's workspace." },
  "PATCH /teams/:teamId": { access: "custom", reason: "No plugin guard; teamService.updateTeam: an active member of the team's workspace with the right manage_teams, or the team's lead; a new lead named in the body must be an active member of that workspace." },
  "DELETE /teams/:teamId": { access: "member", right: { capability: "manage_teams" }, reason: "No plugin guard; teamService.deleteTeam asks the right manage_teams in the team's workspace, and refuses a team whose role goes further than the actor's rights." },
  "POST /teams/:teamId/members": { access: "custom", reason: "No plugin guard; teamService.addMember: an active member of the team's workspace with the right manage_teams, or the team's lead; the added user must be an active member of that workspace." },
  "DELETE /teams/:teamId/members/:userId": { access: "custom", reason: "No plugin guard; teamService.removeMember: an active member of the team's workspace with the right manage_teams, or the team's lead." },
  "GET /teams/:teamId/dashboard": { access: "member", reason: "No plugin guard; teamDashboardService.getTeamDashboard → verifyTeamAccess: active membership of the team's workspace." },
  "GET /teams/:teamId/analytics": { access: "member", reason: "No plugin guard; teamDashboardService.getTeamAnalytics → verifyTeamAccess: active membership of the team's workspace." },
  "POST /teams/:teamId/pins": { access: "custom", right: { minRole: "MEMBER" }, reason: "Route-level workspaceGuard (the team decides the workspace; minRole MEMBER) plus teamDashboardService.pinTask: the right manage_teams, or a team member whose team role is LEAD; the body's task must belong to the team's workspace." },
  "DELETE /teams/:teamId/pins/:taskId": { access: "custom", reason: "No plugin guard; teamDashboardService.unpinTask: the right manage_teams, or a team member whose team role is LEAD (no guest)." },

  // ── routes/dashboard.route.ts (2 routes) ──
  "GET /dashboard": { access: "self" },
  "GET /dashboard/tasks": { access: "self" },

  // ── routes/permissions.route.ts (5 routes) ──
  "GET /workspaces/:workspaceId/permissions": { access: "member", right: { capability: "manage_members" } },
  "POST /workspaces/:workspaceId/permissions": { access: "member", reason: "permissionService.grantPermission: the right manage_members, or the lead of a team that holds MANAGE on the resource; no guest." },
  "DELETE /workspaces/:workspaceId/permissions/:permissionId": { access: "member", right: { capability: "manage_members" } },
  "GET /workspaces/:workspaceId/permissions/effective/:userId": { access: "member", right: { capability: "manage_members" } },
  "GET /workspaces/:workspaceId/permissions/audit": { access: "member", right: { capability: "view_audit_log" } },

  // ── routes/roles.route.ts (9 routes) ──
  "GET /workspaces/:workspaceId/roles": { access: "member", right: { capability: "view_members" }, reason: "Route-level workspaceGuard: active membership of the URL workspace plus capability view_members." },
  "POST /workspaces/:workspaceId/roles": { access: "member", right: { capability: "manage_roles" }, reason: "Route preHandler requireCapability(manage_roles)." },
  "GET /workspaces/:workspaceId/roles/:roleId": { access: "member", right: { capability: "view_members" }, reason: "Route-level workspaceGuard: the role decides the workspace (a disagreeing :workspaceId answers 404) plus capability view_members." },
  "PATCH /workspaces/:workspaceId/roles/:roleId": { access: "member", right: { capability: "manage_roles" }, reason: "Route preHandler requireCapability(manage_roles); roleService.updateRole requires the role to belong to the URL workspace." },
  "DELETE /workspaces/:workspaceId/roles/:roleId": { access: "member", right: { capability: "manage_roles" }, reason: "Route preHandler requireCapability(manage_roles); roleService.deleteRole requires the role to belong to the URL workspace." },
  "PATCH /workspaces/:workspaceId/members/:memberId/role": { access: "member", right: { capability: "manage_members" }, reason: "Route preHandler requireCapability(manage_members); roleService.assignRoleToMember requires the role and the member to belong to the URL workspace." },
  "PATCH /workspaces/:workspaceId/teams/:teamId/role": { access: "member", right: { capability: "manage_teams" }, reason: "Route preHandler requireCapability(manage_teams); roleService.assignRoleToTeam requires the team and the role to belong to the URL workspace." },
  "GET /workspaces/:workspaceId/permission-audit": { access: "member", right: { capability: "view_audit_log" }, reason: "Route preHandler requireCapability(view_audit_log)." },
  "GET /workspaces/:workspaceId/my-capabilities": { access: "self", reason: "No guard and no membership check: answers the CALLER's own effective capabilities in the URL workspace (roleService.getMyCapabilities → getEffectiveCapabilities); a non-member gets an empty map, the same answer as for a workspace that does not exist." },

  // ── routes/workspace-mcp-policy.route.ts (2 routes) ──
  "GET /workspaces/:workspaceId/mcp-policy": { access: "member" },
  "PATCH /workspaces/:workspaceId/mcp-policy": { access: "member" },

  // ── routes/thumbnails.route.ts (1 route) ──
  "GET /thumbnails/:whiteboardId.svg": { access: "public", reason: "Public prefix /thumbnails/; whiteboard preview keyed by a 25-char cuid, treated like a public avatar." },

  // ── routes/companies.route.ts (11 routes) ──
  "GET /companies": { access: "self" },
  "GET /companies/:companyId": { access: "company" },
  "PATCH /companies/:companyId": { access: "company" },
  "DELETE /companies/:companyId": { access: "company", right: { minRole: "OWNER" }, reason: "Enforced in deleteCompany (account-closure.service.ts): the caller is an active CompanyMember OWNER of the non-deleted company; the body confirmSlug must match; refused with SUBSCRIPTION_ACTIVE while a live subscription exists." },
  "GET /companies/:companyId/members": { access: "company" },
  "POST /companies/:companyId/members": { access: "company" },
  "PATCH /companies/:companyId/members/:userId": { access: "company" },
  "DELETE /companies/:companyId/members/:userId": { access: "company" },
  "POST /companies/:companyId/invite": { access: "company" },
  "POST /companies/:companyId/leave": { access: "company" },

  // ── routes/auth-policy.route.ts (2 routes) ──
  "GET /companies/:companyId/auth/policy": { access: "company" },
  "PUT /companies/:companyId/auth/policy": { access: "company" },

  // ── routes/workspace-duplicate.route.ts (2 routes) ──
  "POST /workspaces/:workspaceId/duplicate": { access: "custom", reason: "H3 compound rule: owner of the source workspace, or an administrator from whose role nothing was taken away (hasFullRights), admin of the target (non-deleted) company, demo accounts refused; the job id derives from actor + Idempotency-Key." },
  "GET /jobs/:jobId": { access: "self" },

  // ── routes/views.route.ts (5 routes) ──
  "GET /views/:viewId/columns": { access: "member" },
  "PUT /views/:viewId/columns": { access: "member" },
  "PUT /views/:viewId/columns/default": { access: "member" },
  "GET /workspaces/:workspaceId/board-defaults": { access: "member" },
  "PUT /workspaces/:workspaceId/board-defaults": { access: "member", right: { capability: "access_settings" } },

  // ── routes/time-tracking.route.ts (4 routes) ──
  "GET /tasks/:taskId/time-entries": { access: "member" },
  "POST /tasks/:taskId/time-entries": { access: "member" },
  "DELETE /time-entries/:entryId": { access: "member" },
  "GET /workspaces/:workspaceId/time-entries": { access: "member" },

  // ── routes/oauth.route.ts (10 routes) ──
  "GET /.well-known/oauth-authorization-server": { access: "public", reason: "Assistant-host allow-list; RFC 8414 discovery document, public by design." },
  "GET /.well-known/oauth-protected-resource": { access: "public", reason: "Assistant-host allow-list; RFC 9728 discovery document, public by design." },
  "GET /.well-known/oauth-protected-resource/mcp": { access: "public", reason: "Assistant-host allow-list; RFC 9728 discovery document for the /mcp resource URL suffix, public by design." },
  "GET /.well-known/openid-configuration": { access: "public", reason: "Assistant-host allow-list; explicit 404 (this server is not an OpenID provider), public by design." },
  "GET /oauth/.well-known/oauth-authorization-server": { access: "public", reason: "Public prefix /oauth/ + assistant-host allow-list; RFC 8414 discovery alias, public by design." },
  "GET /oauth/.well-known/oauth-protected-resource": { access: "public", reason: "Public prefix /oauth/ + assistant-host allow-list; RFC 9728 discovery alias, public by design." },
  "POST /register": { access: "public", reason: "Anonymous on the assistant-host allow-list; RFC 7591 dynamic client registration; at most 10 registrations an hour per client address (429 with Retry-After) and redirect-URI scheme validation (https, http on loopback only, reverse-DNS custom schemes; fragments and dangerous schemes refused)." },
  "GET /oauth/client-info": { access: "public", reason: "Public prefix /oauth/; consent-screen client lookup — only the public client record is served." },
  "GET /oauth/authorize": { access: "public", reason: "Public prefix /oauth/; PKCE authorize redirect — the sign-in happens at the identity provider." },
  "POST /internal/oauth-consent": { access: "custom", reason: "Signed-in consent submit for the web app; records the CALLER's consent for an OAuth client after validating the client and the workspace." },
  "POST /oauth/token": { access: "public", reason: "Public prefix /oauth/; token exchange authorized by authorization code + PKCE verifier or refresh token." },
  "POST /oauth/revoke": { access: "public", reason: "Public prefix /oauth/; RFC 7009 revocation authorized by the token being revoked." },

  // ── routes/oauth-client-admin.route.ts (1 route) ──
  "POST /admin/oauth-clients": { access: "admin" },

  // ── routes/mcp-whoami.route.ts (1 route) ──
  "GET /mcp/whoami": { access: "public", reason: "Public prefix /mcp/; the endpoint itself resolves and requires an AssistantConnection Bearer access token." },

  // ── routes/mcp-catalog.route.ts (1 route) ──
  "GET /mcp/catalog": { access: "public", reason: "Public prefix /mcp/; static tool catalog, deliberately serves no caller identity." },

  // ── routes/webhook-subscriptions.route.ts (2 routes) ──
  "POST /webhook-subscriptions": { access: "custom", reason: "Authenticates the assistant connection itself by its Bearer access token (getConnectionOr401) and acts on that connection's own workspace; not a Clerk-session route. T224: the assistant server's access gate (assertMcpAccess: workspace MCP switch + use_mcp_tools + revokedTools under the webhook_subscriptions name) and a write-scope requirement (at least one .write scope; read-only n8n connections are refused until they reconnect). With the DELETE below, the only ordinary routes an assistant token is accepted on (auth.plugin.ts)." },
  "DELETE /webhook-subscriptions/:endpointId": { access: "custom", reason: "Authenticates the assistant connection itself by its Bearer access token (getConnectionOr401); deletes only an event subscription of that connection's workspace — any other id (foreign, or not a subscription) answers the same 404 as a missing one; one that somebody else made needs manage_integrations (403). T224: the same assertMcpAccess gate + write-scope requirement as the POST above (authorizeSubscription). With the POST above, the only ordinary routes an assistant token is accepted on (auth.plugin.ts)." },

  // ── routes/mcp.route.ts (7 routes) ──
  "GET /": { access: "public", reason: "MCP JSON-RPC wire endpoint; anonymous only via the assistant-host allow-list — the endpoint requires an AssistantConnection Bearer access token." },
  "POST /": { access: "public", reason: "MCP JSON-RPC wire endpoint; anonymous only via the assistant-host allow-list — the endpoint requires an AssistantConnection Bearer access token." },
  "GET /:workspaceSlug": { access: "public", reason: "MCP per-workspace JSON-RPC endpoint; anonymous only via the assistant-host allow-list — the endpoint requires an AssistantConnection Bearer access token." },
  "POST /:workspaceSlug": { access: "public", reason: "MCP per-workspace JSON-RPC endpoint; anonymous only via the assistant-host allow-list — the endpoint requires an AssistantConnection Bearer access token." },
  "POST /mcp/rpc": { access: "public", reason: "MCP dev-fallback JSON-RPC endpoint; anonymous only via the assistant-host allow-list — the endpoint requires an AssistantConnection Bearer access token." },
  "POST /mcp": { access: "public", reason: "Auth plugin public route + assistant-host allow-list; the JSON-RPC endpoint requires an AssistantConnection Bearer access token." },
  "GET /mcp": { access: "public", reason: "Auth plugin public route + assistant-host allow-list; SSE probe answers 405 — no data is served." },

  // ── routes/assistant-connections.route.ts (4 routes) ──
  "GET /users/me/assistant-connections": { access: "self" },
  "DELETE /assistant-connections/:id": { access: "self" },
  "PATCH /assistant-connections/:id": { access: "self" },
  "GET /assistant-connections/:id/invocations": { access: "self" },

  // ── routes/base-tables.route.ts (7 routes) ──
  "GET /workspaces/:workspaceId/base-tables": { access: "member" },
  "GET /base-tables/:tableId": { access: "member" },
  "POST /workspaces/:workspaceId/base-tables": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /base-tables/:tableId": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /base-tables/:tableId": { access: "member", right: { administrator: true } },
  "POST /base-tables/:tableId/restore": { access: "member", right: { administrator: true }, reason: "Plugin guard `except`; route-level workspaceGuard with the any-state table resolver (a soft-deleted table still resolves for its members)." },
  "GET /workspaces/:workspaceId/base-tables/system-fields": { access: "member" },

  // ── routes/base-fields.route.ts (5 routes) ──
  "POST /base-tables/:tableId/fields": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /base-fields/:fieldId": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-tables/:tableId/fields/reorder": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /base-fields/:fieldId": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-fields/:fieldId/restore": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard `except`; route-level workspaceGuard with the any-state field resolver (a soft-deleted field still resolves for its members)." },

  // ── routes/base-records.route.ts (17 routes) ──
  "GET /base-records": { access: "member" },
  "GET /system-tables/:systemKey/records": { access: "member" },
  "GET /base-tables/:tableId/records": { access: "member" },
  "GET /base-records/:recordId": { access: "member" },
  "GET /base-records/:recordId/inverse-links": { access: "member" },
  "POST /base-records/:recordId/links": { access: "member", right: { minRole: "MEMBER" } },
  "GET /base-records/:recordId/links": { access: "member" },
  "DELETE /base-records/:recordId/links/:linkId": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-tables/:tableId/records": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /base-records/:recordId": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /base-records/:recordId": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-records/:recordId/restore": { access: "member", right: { minRole: "MEMBER" } },
  "GET /workspaces/:workspaceId/base-records/:recordId/activity": { access: "member" },
  "POST /base-records/bulk": { access: "member", right: { minRole: "MEMBER" } },
  "POST /system-tables/:systemKey/records": { access: "member" },
  "PATCH /system-tables/:systemKey/records/:recordId": { access: "member" },
  "DELETE /system-tables/:systemKey/records/:recordId": { access: "member" },

  // ── routes/base-table-rules.route.ts (4 routes) ──
  "GET /base-tables/:tableId/rules": { access: "member" },
  "POST /base-tables/:tableId/rules": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /base-table-rules/:ruleId": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /base-table-rules/:ruleId": { access: "member", right: { minRole: "MEMBER" } },

  // ── routes/data-table-apis.route.ts (13 routes) ──
  "GET /base-tables/:tableId/apis": { access: "member" },
  "POST /base-tables/:tableId/apis": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests)." },
  "GET /data-table-apis/:id": { access: "member" },
  "PATCH /data-table-apis/:id": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests); beyond that, canManageDataTableApi: the API's creator or an admin." },
  "DELETE /data-table-apis/:id": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests); beyond that, canManageDataTableApi: the API's creator or an admin." },
  "POST /data-table-apis/:id/keys": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests); beyond that, canManageDataTableApi: the API's creator or an admin." },
  "GET /data-table-apis/:id/keys": { access: "member" },
  "DELETE /data-table-apis/:id/keys/:keyId": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests); beyond that, canManageDataTableApi: the API's creator or an admin." },
  "GET /data-table-apis/:id/usage": { access: "member" },
  "GET /data-table-apis/:id/insights": { access: "member" },
  "POST /data-table-apis/:id/cache/purge": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in data-table-api.service.ts (spec 086 FR-015: no guests); beyond that, canManageDataTableApi: the API's creator or an admin." },
  "POST /data-table-apis/:id/take-over": { access: "member", right: { administrator: true }, reason: "Enforced in data-table-api.service.ts (isAdministrator); the API writes with the rights of the person who takes it over (spec 088)." },
  "GET /workspaces/:workspaceId/data-table-apis": { access: "member", right: { administrator: true } },

  // ── routes/data-table-api-public.route.ts (5 routes) ──
  "GET /data-apis/:token/records": { access: "public", reason: "Public prefix /data-apis/; gated by the opaque path token (+ per-endpoint Bearer API key in authenticated mode) + rate limit." },
  "GET /data-apis/:token/records/:recordId": { access: "public", reason: "Public prefix /data-apis/; gated by the opaque path token (+ per-endpoint Bearer API key in authenticated mode) + rate limit." },
  "POST /data-apis/:token/records": { access: "public", reason: "Public prefix /data-apis/; gated by the opaque path token (+ per-endpoint Bearer API key in authenticated mode) + rate limit." },
  "PATCH /data-apis/:token/records/:recordId": { access: "public", reason: "Public prefix /data-apis/; gated by the opaque path token (+ per-endpoint Bearer API key in authenticated mode) + rate limit." },
  "DELETE /data-apis/:token/records/:recordId": { access: "public", reason: "Public prefix /data-apis/; gated by the opaque path token (+ per-endpoint Bearer API key in authenticated mode) + rate limit." },

  // ── routes/formulas.route.ts (14 routes) ──
  "POST /formulas/preview": { access: "member" },
  "POST /workspaces/:id/formulas": { access: "member" },
  "GET /workspaces/:id/formulas": { access: "member" },
  "GET /formulas/:id": { access: "member" },
  "PATCH /formulas/:id": { access: "member" },
  "DELETE /formulas/:id": { access: "member" },
  "GET /formulas/:id/versions": { access: "member" },
  "POST /formulas/:id/publish": { access: "member" },
  "POST /formulas/:id/acknowledge-public": { access: "member" },
  "POST /formulas/:id/cache/purge": { access: "member" },
  "POST /formulas/:id/keys": { access: "member" },
  "GET /formulas/:id/keys": { access: "member" },
  "DELETE /formulas/:id/keys/:keyId": { access: "member" },
  "POST /formulas/:id/run": { access: "member" },


  // ── routes/formula-run-public.route.ts (1 route) ──
  "POST /formula-apis/:token/run": { access: "public", reason: "Public prefix /formula-apis/; pure public formulas run on the path token alone; data-reading formulas additionally require the endpoint's Bearer API key." },

  // ── routes/process-checklists.route.ts (9 routes) ──
  "GET /workspaces/:workspaceId/process-checklists": { access: "member", right: { capability: "view_processes" } },
  "POST /workspaces/:workspaceId/process-checklists": { access: "member", right: { capability: "edit_processes" }, reason: "Plugin guard capability edit_processes; createTemplate (process-checklist.service.ts) also requires an active OWNER or ADMIN membership (requireAdminOrOwner)." },
  "GET /process-checklists/:templateId": { access: "member", right: { capability: "view_processes" } },
  "PATCH /process-checklists/:templateId": { access: "member", right: { capability: "edit_processes" }, reason: "Plugin guard capability edit_processes, its reach measured against the checklist's maker; updateTemplate (process-checklist.service.ts) also requires an active OWNER or ADMIN membership (requireAdminOrOwner)." },
  "DELETE /process-checklists/:templateId": { access: "member", right: { capability: "delete_processes" }, reason: "Plugin guard capability delete_processes, its reach measured against the checklist's maker; deleteTemplate (process-checklist.service.ts) also requires an active OWNER or ADMIN membership (requireAdminOrOwner)." },
  "POST /process-checklists/:templateId/runs": { access: "member", right: { capability: "trigger_processes" } },
  "GET /workspaces/:workspaceId/process-checklist-runs": { access: "member", right: { capability: "view_processes" } },
  "GET /process-checklist-runs/:runId": { access: "member", right: { capability: "view_processes" } },
  "PATCH /process-checklist-run-items/:runItemId/status": { access: "custom", reason: "Plugin guard membership only (no guard right, spec 078 T225): an active member of the run's workspace, else the same 404 as a missing id. The compound right is enforced in setRunItemStatus (process-checklist.service.ts): the item's effective assignee may always act on their own item (the rule process steps apply in requireStageActor); anyone else needs act_on_process_stages at a scope (own / team / workspace) that reaches the assignee — an unassigned item belongs to the person who started the run (spec 078 T209); owners and admins are not limited." },

  // ── routes/work-feed.route.ts (1 route) ──
  "GET /workspaces/:workspaceId/work-feed": { access: "member" },

  // ── routes/notification-channels.route.ts (19 routes) ──
  "GET /admin/communication-channels": { access: "admin" },
  "PATCH /admin/communication-channels/:channelKey": { access: "admin" },
  "GET /workspaces/:workspaceId/communication-channels": { access: "member" },
  "GET /workspaces/:workspaceId/notification-rules": { access: "member", right: { capability: "access_settings" } },
  "PATCH /workspaces/:workspaceId/notification-rules/:typeKey": { access: "member", right: { capability: "access_settings" } },
  "DELETE /workspaces/:workspaceId/notification-rules/:typeKey": { access: "member", right: { capability: "access_settings" } },
  "GET /workspaces/:workspaceId/notification-rules/messages": { access: "member", right: { capability: "access_settings" } },
  "GET /workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey": { access: "member", right: { capability: "access_settings" } },
  "PATCH /workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey": { access: "member", right: { capability: "access_settings" } },
  "DELETE /workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey": { access: "member", right: { capability: "access_settings" } },
  "GET /admin/notification-rules": { access: "admin" },
  "PATCH /admin/notification-rules/:typeKey": { access: "admin" },
  "DELETE /admin/notification-rules/:typeKey": { access: "admin" },
  "GET /admin/notification-rules/messages": { access: "admin" },
  "GET /admin/notification-rules/:typeKey/messages/:channelKey": { access: "admin" },
  "PATCH /admin/notification-rules/:typeKey/messages/:channelKey": { access: "admin" },
  "DELETE /admin/notification-rules/:typeKey/messages/:channelKey": { access: "admin" },
  "POST /admin/notification-rules/:typeKey/test": { access: "admin" },
  "POST /workspaces/:workspaceId/notification-rules/:typeKey/test": { access: "member", right: { capability: "access_settings" } },

  // ── routes/base-views.route.ts (10 routes) ──
  "GET /workspaces/:workspaceId/base-views": { access: "member" },
  "GET /base-views/:viewId": { access: "member" },
  "POST /workspaces/:workspaceId/base-views": { access: "member", right: { minRole: "MEMBER" } },
  "PATCH /base-views/:viewId": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-views/:viewId/duplicate": { access: "member", right: { minRole: "MEMBER" } },
  "DELETE /base-views/:viewId": { access: "custom", reason: "Plugin guard membership floor (no guard right by design), plus viewService.deleteView (base-view.service.ts): only the view's creator or an administrator." },
  "POST /base-views/:viewId/publish": { access: "member", right: { minRole: "MEMBER" } },
  "POST /base-views/:viewId/unpublish": { access: "member", right: { minRole: "MEMBER" } },
  "GET /workspaces/:workspaceId/published-forms": { access: "member" },
  "POST /base-views/:viewId/restore": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard `except`; route-level workspaceGuard with the any-state view resolver (a soft-deleted view still resolves for its members)." },

  // ── routes/base-view-shares.route.ts (3 routes) ──
  "GET /base-views/:viewId/share": { access: "member", right: { administrator: true } },
  "POST /base-views/:viewId/share": { access: "member", right: { administrator: true } },
  "DELETE /base-views/:viewId/share": { access: "member", right: { administrator: true } },

  // ── routes/base-view-public.route.ts (1 route) ──
  "GET /v/:token": { access: "public", reason: "Public prefix /v/; BaseView share read gated by the opaque per-view token + rate limit." },

  // ── routes/base-form-views.route.ts (3 routes) ──
  "GET /forms/views/:token": { access: "public", reason: "Public prefix /forms/views/; public Form view gated by the per-view token + rate limit." },
  "POST /forms/views/:token/submit": { access: "public", reason: "Public prefix /forms/views/; public Form submission gated by the per-view token + rate limit." },
  "GET /forms/views/:token/relations/:fieldId": { access: "public", reason: "Public prefix /forms/views/; relation options for a public Form view, gated by the per-view token + rate limit." },

  // ── routes/buckets.route.ts (14 routes) ──
  "GET /buckets": { access: "self" },
  "POST /buckets": { access: "self" },
  "PATCH /buckets/:bucketId": { access: "self" },
  "DELETE /buckets/:bucketId": { access: "self" },
  "PUT /buckets/reorder": { access: "self" },
  "POST /buckets/assign": { access: "self" },
  "DELETE /buckets/assign": { access: "self" },
  "GET /buckets/assignments": { access: "self" },
  "GET /buckets/effective/:entityType/:entityId": { access: "self" },
  "GET /buckets/grouped": { access: "self" },
  "GET /buckets/rules": { access: "self" },
  "POST /buckets/rules": { access: "self" },
  "PATCH /buckets/rules/:ruleId": { access: "self" },
  "DELETE /buckets/rules/:ruleId": { access: "self" },

  // ── routes/radar.route.ts (6 routes) ──
  "GET /workspaces/:workspaceId/radar": { access: "member", right: { capability: "view_routines" } },
  "POST /workspaces/:workspaceId/radar/toggle": { access: "member", right: { capability: "manage_routines" }, reason: "The routine is in the body: toggleDailyCompletion allows who takes part, who holds the step and whom manage_routines reaches for the routine's maker; anyone else 403." },
  "GET /workspaces/:workspaceId/radar/presets": { access: "member", right: { capability: "view_routines" } },
  "POST /workspaces/:workspaceId/radar/presets": { access: "member", right: { capability: "manage_routines" } },
  "PATCH /workspaces/:workspaceId/radar/presets/:presetId": { access: "member", right: { capability: "manage_routines" }, reason: "The reach of the right is measured against the preset's maker." },
  "DELETE /workspaces/:workspaceId/radar/presets/:presetId": { access: "member", right: { capability: "manage_routines" }, reason: "The reach of the right is measured against the preset's maker." },

  // ── routes/my-work.route.ts (2 routes) ──
  "GET /my-work": { access: "self" },
  "GET /my-work/dashboard": { access: "self" },

  // ── routes/personal-workspace.route.ts (1 route) ──
  "GET /my-workspace": { access: "self" },

  // ── routes/gtd.route.ts (1 route) ──
  "GET /my-gtd": { access: "self" },

  // ── routes/integrations-google-oauth.route.ts (3 routes) ──
  "GET /integrations/google/oauth/start": { access: "member", right: { capability: "manage_integrations" } },
  "GET /integrations/google/oauth/callback": { access: "custom", reason: "Google OAuth callback; the signed state parameter is verified against the caller's own user id (verifyState), then mayConnectGoogleSheets asks manage_integrations again before anything is asked of Google." },
  "POST /integrations/google/oauth/disconnect": { access: "member" },

  // ── routes/integrations-google.route.ts (13 routes) ──
  "GET /integrations/google/spreadsheets": { access: "custom", reason: "Plugin guard `except`; findOwnActiveIntegration (google-sheets/oauth.service.ts): the caller must be an active member of the workspace named in the query AND the creator of its active Google Sheets integration, and hold manage_integrations." },
  "GET /integrations/google/tabs": { access: "custom", reason: "Plugin guard `except`; findOwnActiveIntegration (google-sheets/oauth.service.ts): the caller must be an active member of the workspace named in the query AND the creator of its active Google Sheets integration, and hold manage_integrations." },
  "POST /integrations/google/preview-pull": { access: "custom", reason: "Plugin guard `except`; findOwnActiveIntegration (google-sheets/oauth.service.ts): the caller must be an active member of the workspace named in the body AND the creator of its active Google Sheets integration, and hold manage_integrations." },
  "GET /integrations/google/integration": { access: "custom", reason: "Plugin guard `except`; findOwnActiveIntegration (google-sheets/oauth.service.ts): the caller must be an active member of the workspace named in the query AND the creator of its active Google Sheets integration, and hold manage_integrations." },
  "GET /integrations/google/mappings": { access: "member", right: { capability: "manage_integrations" }, reason: "Plugin guard `except` (the workspace id rides the query); mappingService.listMappings (google-sheets/mapping.service.ts) requires active membership of that workspace (404 otherwise) and capability manage_integrations (403)." },
  "GET /integrations/google/mappings/:mappingId": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/google/mappings": { access: "member", right: { capability: "manage_integrations" }, reason: "Plugin guard `except` (the workspace id rides the body); mappingService.createPullMapping (google-sheets/mapping.service.ts) requires active membership of that workspace (404 otherwise) and capability manage_integrations (403)." },
  "PATCH /integrations/google/mappings/:mappingId": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/google/mappings/:mappingId/pause": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/google/mappings/:mappingId/resume": { access: "member", right: { capability: "manage_integrations" } },
  "POST /integrations/google/mappings/:mappingId/sync-now": { access: "member", right: { capability: "manage_integrations" } },
  "DELETE /integrations/google/mappings/:mappingId": { access: "member", right: { capability: "manage_integrations" } },
  "GET /integrations/google/mappings/:mappingId/runs": { access: "member", right: { capability: "manage_integrations" } },

  // ── routes/cross-entity.route.ts (3 routes) ──
  "POST /cross-entity-links": { access: "custom", reason: "Plugin guard `except` (every id is in the body); assertCreateLinkAccess (base/cross-entity.service.ts): the caller must be an active member of the workspaces of the record, the field and the linked entity, and not a guest on the record side." },
  "GET /cross-entity-links": { access: "member", reason: "Plugin guard `except` (every id is in the query); assertListLinksByRecordAccess / assertListLinksByEntityAccess (base/cross-entity.service.ts): active membership of every workspace the query touches." },
  "DELETE /cross-entity-links/:linkId": { access: "member", right: { minRole: "MEMBER" } },

  // ── routes/spaces.route.ts (45 routes) ──
  "GET /workspaces/:workspaceId/spaces": { access: "member" },
  "POST /workspaces/:workspaceId/spaces": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in spaceService.createSpace, for the assistant tool too (spec 086 FR-015)." },
  "GET /spaces/:spaceId": { access: "member" },
  "GET /spaces/:spaceId/projects": { access: "member" },
  "POST /spaces/:spaceId/projects": { access: "member" },
  "DELETE /spaces/:spaceId/projects/:projectId": { access: "member" },
  "PATCH /spaces/:spaceId": { access: "member" },
  "DELETE /spaces/:spaceId": { access: "member" },
  "GET /spaces/:spaceId/entries": { access: "member" },
  "POST /spaces/:spaceId/entries": { access: "member" },
  "PATCH /spaces/:spaceId/entries/:entryId": { access: "member" },
  "DELETE /spaces/:spaceId/entries/:entryId": { access: "member" },
  "GET /spaces/:spaceId/entries/:entryId/comments": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/comments": { access: "member" },
  "PATCH /spaces/:spaceId/comments/:commentId": { access: "member" },
  "DELETE /spaces/:spaceId/comments/:commentId": { access: "member" },
  "GET /spaces/:spaceId/tags": { access: "member" },
  "POST /spaces/:spaceId/tags": { access: "member" },
  "DELETE /spaces/:spaceId/tags/:tagId": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/tags/:tagId": { access: "member" },
  "DELETE /spaces/:spaceId/entries/:entryId/tags/:tagId": { access: "member" },
  "GET /spaces/:spaceId/roles": { access: "member" },
  "PUT /spaces/:spaceId/roles": { access: "member" },
  "DELETE /spaces/:spaceId/roles/:roleId": { access: "member" },
  "GET /spaces/:spaceId/content-types": { access: "member" },
  "POST /spaces/:spaceId/content-types": { access: "member" },
  "PATCH /space-content-types/:contentTypeId": { access: "member" },
  "DELETE /space-content-types/:contentTypeId": { access: "member" },
  "GET /workspaces/:workspaceId/space-templates": { access: "member" },
  "POST /workspaces/:workspaceId/space-templates": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in the handler (spec 086 FR-015)." },
  "POST /spaces/:spaceId/entries/:entryId/links": { access: "member" },
  "GET /spaces/:spaceId/entries/:entryId/links": { access: "member" },
  "DELETE /spaces/:spaceId/entries/:entryId/links/:linkId": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/reactions": { access: "member" },
  "GET /spaces/:spaceId/entries/:entryId/reactions": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/vote": { access: "member" },
  "DELETE /spaces/:spaceId/entries/:entryId/vote": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/follow": { access: "member" },
  "GET /spaces/:spaceId/entries/:entryId/follow": { access: "member" },
  "POST /spaces/:spaceId/pins": { access: "member" },
  "GET /spaces/:spaceId/pins": { access: "member" },
  "DELETE /spaces/:spaceId/pins/:pinId": { access: "member" },
  "GET /spaces/:spaceId/activity": { access: "member" },
  "GET /spaces/:spaceId/members": { access: "member" },
  "POST /spaces/:spaceId/entries/:entryId/convert-to-task": { access: "member" },

  // ── routes/pages.route.ts (36 routes) ──
  "GET /workspaces/:workspaceId/pages": { access: "member" },
  "POST /workspaces/:workspaceId/pages": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in pageService.createPage, for the assistant tool too (spec 086 FR-015); the place of the page is asked there as well." },
  "GET /pages/:pageId": { access: "member" },
  "PATCH /pages/:pageId": { access: "member" },
  "DELETE /pages/:pageId": { access: "member" },
  "POST /pages/:pageId/move": { access: "member" },
  "POST /pages/:pageId/duplicate": { access: "member", right: { minRole: "MEMBER" }, reason: "Enforced in pageService.duplicatePage, for the assistant tool too (spec 086 FR-015); the page itself needs view access." },
  "POST /pages/:pageId/restore": { access: "member", reason: "Plugin guard `except`; route-level workspaceGuard with the any-state page resolver (the target page is soft-deleted), membership floor." },
  "POST /pages/:pageId/blocks": { access: "member" },
  "PATCH /pages/:pageId/blocks/:blockId": { access: "member" },
  "DELETE /pages/:pageId/blocks/:blockId": { access: "member" },
  "POST /pages/:pageId/blocks/reorder": { access: "member" },
  "POST /pages/:pageId/blocks/batch": { access: "member" },
  "PUT /pages/:pageId/document": { access: "member" },
  "GET /pages/:pageId/permissions": { access: "member" },
  "POST /pages/:pageId/permissions": { access: "member" },
  "DELETE /pages/:pageId/permissions/:permissionId": { access: "member" },
  "GET /pages/:pageId/backlinks": { access: "member" },
  "GET /workspaces/:workspaceId/pages/search": { access: "member" },
  "POST /workspaces/:workspaceId/pages/import": { access: "member" },
  "GET /pages/:pageId/export": { access: "member" },
  "GET /pages/:pageId/comments": { access: "member" },
  "POST /pages/:pageId/comments": { access: "member" },
  "DELETE /pages/:pageId/comments/:commentId": { access: "member" },
  "GET /pages/:pageId/embeds/:blockId/data": { access: "member" },
  "POST /pages/:pageId/blocks/sync": { access: "member" },
  "POST /pages/:pageId/blocks/sync-ref": { access: "member" },
  "PATCH /synced-blocks/:canonicalBlockId": { access: "member" },
  "GET /synced-blocks/:canonicalBlockId/hosts": { access: "member" },
  "POST /pages/:pageId/blocks/:blockId/execute": { access: "member" },
  "POST /pages/:pageId/subscribe": { access: "member" },
  "GET /pages/:pageId/subscribe": { access: "member" },
  "POST /pages/:pageId/comments/:commentId/resolve": { access: "member" },
  "POST /pages/:pageId/comments/:commentId/unresolve": { access: "member" },
  "POST /pages/:pageId/blocks/:blockId/submit": { access: "member" },
  "GET /pages/:pageId/blocks/:blockId/submissions": { access: "member", reason: "listSubmissions (services/page/page-form.service.ts) asks checkPageAccess(edit): the answers are for those who may edit the page." },
  "DELETE /pages/:pageId/blocks/:blockId/submissions/:submissionId": { access: "member", reason: "deleteSubmission (services/page/page-form.service.ts) asks checkPageAccess(edit), and the rules of the data table and its space for the record that goes with the answer." },

  // ── routes/page-templates.route.ts (15 routes) ──
  "POST /workspaces/:workspaceId/page-templates": { access: "member", right: { minRole: "MEMBER" }, reason: "createFromPage needs the right to edit the page." },
  "GET /workspaces/:workspaceId/page-templates": { access: "member" },
  "GET /page-templates/:templateId": { access: "custom", reason: "Plugin guard `except`; templateService.assertTemplateReadable (page/page-template.service.ts): an active member of the template's workspace; a GLOBAL library template (no owning workspace) is readable by any signed-in caller." },
  "PATCH /page-templates/:templateId": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard minRole MEMBER on the template's workspace. A GLOBAL library template (no owning workspace) does not resolve, so this write answers 404 for everyone. The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088); only an owner or an admin makes it public." },
  "DELETE /page-templates/:templateId": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard minRole MEMBER on the template's workspace. A GLOBAL library template (no owning workspace) does not resolve, so this write answers 404 for everyone. The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "POST /page-templates/:templateId/versions": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard minRole MEMBER on the template's workspace. A GLOBAL library template (no owning workspace) does not resolve, so this write answers 404 for everyone. The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088); a new version of a public one is for owners and admins." },
  "GET /page-templates/:templateId/versions": { access: "custom", reason: "Plugin guard `except`; templateService.assertTemplateReadable (page/page-template.service.ts): an active member of the template's workspace; a GLOBAL library template (no owning workspace) is readable by any signed-in caller." },
  "GET /page-templates/:templateId/versions/:v1/diff/:v2": { access: "custom", reason: "Plugin guard `except`; templateService.assertTemplateReadable (page/page-template.service.ts): an active member of the template's workspace; a GLOBAL library template (no owning workspace) is readable by any signed-in caller. Both version ids must belong to the URL template (assertVersionsBelongToTemplate)." },
  "POST /page-templates/:templateId/instantiate": { access: "custom", reason: "Plugin guard `except`; instantiateTemplate (page/page-instantiate.service.ts): the target workspace is the template's own, or for a GLOBAL template the body's (else the caller's first active membership); the caller must be an active member of the target other than a guest, and a body parentPageId must be a page of it. Each step of the template asks the right for what it makes (spec 088)." },
  "POST /page-templates/:templateId/preview": { access: "custom", reason: "Plugin guard `except`; templateService.assertTemplateReadable (page/page-template.service.ts): an active member of the template's workspace; a GLOBAL library template (no owning workspace) is readable by any signed-in caller." },
  "GET /pages/:pageId/template-instance": { access: "member" },
  "POST /pages/:pageId/template-instance/upgrade": { access: "member", right: { minRole: "MEMBER" }, reason: "The service needs the right to edit the page." },
  "POST /pages/:pageId/template-instance/dismiss": { access: "member", right: { minRole: "MEMBER" }, reason: "The service needs the right to edit the page." },
  "GET /page-template-categories": { access: "custom", reason: "Plugin guard `except`; signed-in only, no workspace: lists the gallery's template categories (galleryService.listCategories), no workspace data." },
  "GET /gallery/page-templates": { access: "custom", reason: "Plugin guard `except`; signed-in only, no workspace: galleryService.listGalleryTemplates serves only published templates that are public or global, never a workspace-private one." },

  // ── routes/page-automations.route.ts (5 routes) ──
  "POST /pages/:pageId/automations": { access: "member", right: { minRole: "MEMBER" }, reason: "The service needs the right to edit the page." },
  "GET /pages/:pageId/automations": { access: "member" },
  "PATCH /pages/:pageId/automations/:automationId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service needs the right to edit the page." },
  "DELETE /pages/:pageId/automations/:automationId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service needs the right to edit the page." },
  "GET /pages/:pageId/automations/:automationId/logs": { access: "member" },

  // ── routes/page-schedules.route.ts (5 routes) ──
  "POST /workspaces/:workspaceId/page-schedules": { access: "member", right: { minRole: "MEMBER" } },
  "GET /workspaces/:workspaceId/page-schedules": { access: "member" },
  "PATCH /page-schedules/:scheduleId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088); only its maker accepts a new version, and an owner or an admin takes over the schedule of somebody who left." },
  "DELETE /page-schedules/:scheduleId": { access: "member", right: { minRole: "MEMBER" }, reason: "Plugin guard `except`; route-level workspaceGuard (schedule decides the workspace, minRole MEMBER) without the template belongs-rule, so a schedule with a missing or foreign template stays deletable. The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "POST /page-schedules/:scheduleId/trigger": { access: "member", right: { minRole: "MEMBER" }, reason: "A use of the template: the place and every step ask the person who presses." },

  // ── routes/publishing.route.ts (9 routes) ──
  "POST /workspaces/:workspaceId/publish": { access: "member", right: { capability: "access_settings" } },
  "GET /public/:workspaceSlug/:pageSlug": { access: "public", reason: "Auth plugin PUBLIC_ROUTE_PATTERNS (078 T069); anonymous read of a published page by workspace+page slug — all not-there slugs answer one uniform 404; a password-protected page answers 401 PASSWORD_REQUIRED on GET, the password itself travels only in the POST body." },
  "POST /public/:workspaceSlug/:pageSlug": { access: "public", reason: "Auth plugin PUBLIC_ROUTE_PATTERNS (078 T069); anonymous unlock of a published page — the body carries the page password (Zod 1-200 chars); wrong guesses capped 10 per 10 minutes per client address + page slug (Redis, fail open), the slug pair resolves to one uniform 404." },
  "PATCH /published-pages/:id": { access: "member", right: { capability: "access_settings" } },
  "DELETE /published-pages/:id": { access: "member", right: { capability: "access_settings" } },
  "GET /workspaces/:workspaceId/published-pages": { access: "member" },
  "POST /workspaces/:workspaceId/domains": { access: "member", right: { capability: "access_settings" } },
  "POST /domains/:domainId/verify": { access: "member", right: { capability: "access_settings" } },
  "DELETE /domains/:domainId": { access: "member", right: { capability: "access_settings" } },
  "GET /workspaces/:workspaceId/domains": { access: "member" },

  // ── routes/wiki.route.ts (11 routes) ──
  "POST /workspaces/:workspaceId/wikis": { access: "member", right: { minRole: "MEMBER" } },
  "GET /workspaces/:workspaceId/wikis": { access: "member" },
  "GET /wikis/:wikiId": { access: "member" },
  "PATCH /wikis/:wikiId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "DELETE /wikis/:wikiId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "POST /wikis/:wikiId/pages": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "DELETE /wikis/:wikiId/pages/:pageId": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088)." },
  "POST /wikis/:wikiId/pages/:pageId/verify": { access: "member", right: { minRole: "MEMBER" }, reason: "The service lets only its maker, an owner or an admin change it (refuseNotMaker, spec 088); the expert of the page may verify it." },
  "GET /wikis/:wikiId/staleness": { access: "member" },
  "POST /workspaces/:workspaceId/pages/:pageId/export": { access: "member", right: { minRole: "MEMBER" }, reason: "Guard minRole MEMBER; the handler answers 410 NOT_AVAILABLE until the page-export worker is real (spec 078 T112, R23); GET /export-jobs/:jobId stays." },
  "GET /export-jobs/:jobId": { access: "self", reason: "Plugin guard `except`; exportService.getExportStatus looks the job up by id AND the caller's user id — only the person who requested the export can read it (404 otherwise)." },

  // ── routes/portal.route.ts (8 routes) ──
  "POST /workspaces/:workspaceId/portals": { access: "member", right: { capability: "access_settings" } },
  "GET /workspaces/:workspaceId/portals": { access: "member" },
  "GET /portals/:portalId": { access: "member" },
  "PATCH /portals/:portalId": { access: "member", right: { capability: "access_settings" } },
  "DELETE /portals/:portalId": { access: "member", right: { capability: "access_settings" } },
  "POST /portals/:portalId/guests": { access: "member", right: { capability: "access_settings" } },
  "DELETE /portals/:portalId/guests/:guestId": { access: "member", right: { capability: "access_settings" } },
  "GET /portals/:portalId/guests": { access: "member", right: { capability: "access_settings" }, reason: "It names the visitors with their addresses." },

  // ── routes/page-analytics.route.ts (11 routes) ──
  "POST /pages/:pageId/views": { access: "member" },
  "GET /pages/:pageId/analytics": { access: "member" },
  "GET /workspaces/:workspaceId/page-analytics": { access: "member" },
  "POST /pages/:pageId/pin": { access: "member" },
  "DELETE /pages/:pageId/pin": { access: "member" },
  "GET /users/me/page-pins": { access: "self" },
  "GET /users/me/recently-visited": { access: "self" },
  "GET /workspaces/:workspaceId/my-pages": { access: "member" },
  "GET /workspaces/:workspaceId/shared-pages": { access: "member" },
  "GET /users/me/pages-awaiting-review": { access: "self" },
  "POST /workspaces/:workspaceId/pages/search/advanced": { access: "member" },

  // ── routes/forms.route.ts (35 routes) ──
  "GET /workspaces/:workspaceId/forms": { access: "member", right: { capability: "view_forms" } },
  "GET /forms/:formId": { access: "member", reason: "Plugin guard membership floor; the handler allows view_forms or a caller who holds a process step whose form this is (services/form-process/step-holder-access.ts, spec 078 T251 kept when the Guest role lost view_forms, spec 081). Anyone else: 403 to a member." },
  "GET /workspaces/:workspaceId/forms/by-slug/:slug": { access: "member", right: { capability: "view_forms" } },
  "POST /workspaces/:workspaceId/forms": { access: "member", right: { capability: "create_forms" } },
  "POST /workspaces/:workspaceId/forms/from-schema": { access: "member", right: { capability: "create_forms" } },
  "POST /forms/validate-schema": { access: "custom", reason: "Plugin guard `except`; signed-in only, no workspace in the request: formService.validateFormSchema checks the field list in the request body and reads or writes no stored data." },
  "PATCH /forms/:formId": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId": { access: "member", right: { capability: "delete_forms" } },
  "POST /forms/:formId/publish": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/archive": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/draft": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/clone": { access: "member", right: { capability: "edit_forms" }, reason: "Needs BOTH edit_forms (plugin guard) and create_forms (route preHandler requireCapability)." },
  "GET /forms/:formId/public": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/public/enable": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/public/disable": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/public/rotate": { access: "member", right: { capability: "edit_forms" } },
  "GET /forms/public/:token": { access: "public", reason: "Public prefix /forms/public/; anonymous platform-Form read gated by the per-form token + rate limit." },
  "POST /forms/public/:token/submit": { access: "public", reason: "Public prefix /forms/public/; anonymous platform-Form submission gated by the per-form token + rate limit." },
  "POST /forms/:formId/fields": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/fields/:fieldKey": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/fields/:fieldKey": { access: "member", right: { capability: "delete_forms" } },
  "POST /forms/:formId/fields/reorder": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/links": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/links": { access: "member", right: { capability: "edit_forms" } },
  "GET /entity-forms/:entityType/:entityId": { access: "custom", right: { capability: "view_forms" }, reason: "Plugin guard `except` (no workspace id in the URL); formService.getLinkedForms: the caller sees only links whose form belongs to a workspace they are an active member of holding view_forms (403 without the right, 404 as a stranger to every linking workspace); an entity no form links to answers an empty list to any signed-in caller." },
  "POST /forms/:formId/submit": { access: "member", right: { capability: "submit_forms" }, reason: "formService.submitForm also asks whether the form is open to the person: view_forms, or a step of a process that holds it (404 otherwise)." },
  "GET /forms/:formId/submissions": { access: "member", right: { capability: "manage_form_submissions" } },
  "PATCH /submissions/:submissionId/values": { access: "member", right: { capability: "manage_form_submissions" } },
  "POST /submissions/:submissionId/transition": { access: "member", right: { capability: "manage_form_submissions" } },
  "GET /forms/:formId/submissions/export": { access: "member", right: { capability: "manage_form_submissions" } },
  "DELETE /forms/:formId/submissions/:submissionId": { access: "member", right: { capability: "manage_form_submissions" } },
  "GET /forms/:formId/automations": { access: "member", right: { capability: "view_forms" } },
  "POST /forms/:formId/automations": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /form-automations/:automationId": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /form-automations/:automationId": { access: "member", right: { capability: "delete_forms" } },

  // ── routes/form-elements.route.ts (31 routes) ──
  "POST /forms/:formId/sections": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/sections/:blockId": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/sections/:blockId": { access: "member", right: { capability: "delete_forms" } },
  "POST /forms/:formId/sections/reorder": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/page-breaks": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/rich-text-blocks": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/dividers": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/column-layout": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/sections/:sectionId/visibility": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/cascade-rules": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/cascade-rules": { access: "member", right: { capability: "delete_forms" } },
  "GET /forms/:formId/cascade-rules": { access: "member", right: { capability: "view_forms" } },
  "POST /forms/:formId/cascade-rules/test": { access: "member" },
  "POST /forms/:formId/conditional-rules": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/conditional-rules": { access: "member", right: { capability: "delete_forms" } },
  "GET /forms/:formId/conditional-rules": { access: "member", right: { capability: "view_forms" } },
  "POST /forms/test-expression": { access: "custom", reason: "Plugin guard `except`; signed-in only, no workspace in the request: elemService.testExpression evaluates the rule and values in the request body and reads or writes no stored data." },
  "POST /forms/:formId/table-groups/:groupKey/subfields": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/table-groups/:groupKey": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/checklists/:checklistKey/items": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/checklists/:checklistKey/items/:itemIndex": { access: "member", right: { capability: "edit_forms" } },
  "POST /forms/:formId/checklists/:checklistKey/items/reorder": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/checklists/:checklistKey/items/:itemIndex": { access: "member", right: { capability: "delete_forms" } },
  "POST /forms/:formId/approval-steps": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /forms/:formId/approval-steps/:fieldKey": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /forms/:formId/approval-steps/:fieldKey": { access: "member", right: { capability: "delete_forms" } },
  "GET /forms/:formId/translations/coverage": { access: "member", right: { capability: "view_forms" } },
  "POST /forms/:formId/translations/import": { access: "member", right: { capability: "edit_forms" } },
  "GET /forms/:formId/translations/export": { access: "member", right: { capability: "view_forms" } },

  // ── routes/option-sources.route.ts (6 routes) ──
  "GET /workspaces/:workspaceId/option-sources": { access: "member", right: { capability: "view_forms" } },
  "GET /option-sources/:sourceId": { access: "member", right: { capability: "view_forms" } },
  "POST /workspaces/:workspaceId/option-sources": { access: "member", right: { capability: "edit_forms" } },
  "PATCH /option-sources/:sourceId": { access: "member", right: { capability: "edit_forms" } },
  "DELETE /option-sources/:sourceId": { access: "member", right: { capability: "delete_forms" } },
  "GET /option-sources/:sourceId/resolve": { access: "member", reason: "Plugin guard membership floor; the handler allows view_forms or a caller who holds a process step whose form takes its choices from this list (services/form-process/step-holder-access.ts, spec 081). Anyone else: 403 to a member." },

  // ── routes/form-process.route.ts (28 routes) ──
  "GET /workspaces/:workspaceId/form-process-templates": { access: "member", right: { capability: "view_processes" } },
  "GET /form-process-templates/:templateId": { access: "member", right: { capability: "view_processes" } },
  "POST /workspaces/:workspaceId/form-process-templates/from-spec": { access: "member", right: { capability: "create_processes" } },
  "PATCH /form-process-templates/:templateId/from-spec": { access: "member", right: { capability: "edit_processes" } },
  "POST /form-process-templates/:templateId/publish": { access: "member", right: { capability: "manage_process_status" } },
  "POST /form-process-templates/:templateId/archive": { access: "member", right: { capability: "manage_process_status" } },
  "PATCH /form-process-templates/:templateId/status": { access: "member", right: { capability: "manage_process_status" } },
  "POST /form-process-templates/:templateId/clone": { access: "member", right: { capability: "create_processes" } },
  "POST /form-process-templates/:templateId/nodes": { access: "member", right: { capability: "edit_processes" } },
  "PATCH /form-process-templates/:templateId/nodes/:nodeRef": { access: "member", right: { capability: "edit_processes" } },
  "DELETE /form-process-templates/:templateId/nodes/:nodeRef": { access: "member", right: { capability: "edit_processes" } },
  "POST /form-process-templates/:templateId/edges": { access: "member", right: { capability: "edit_processes" } },
  "DELETE /form-process-templates/:templateId/edges": { access: "member", right: { capability: "edit_processes" } },
  "GET /workspaces/:workspaceId/form-process-instances": { access: "member", right: { capability: "view_processes" } },
  "GET /workspaces/:workspaceId/form-process-instances/export.csv": { access: "member", right: { capability: "view_processes" } },
  "GET /me/form-process-instances": { access: "self", reason: "Self-scoped across the caller's active workspaces: all instances where they hold view_processes, plus — in workspaces where they don't (a guest can still be assigned a step) — exactly the instances where they are assigned a step (spec 078 T223, T251)." },
  "GET /form-process-instances/:instanceId": { access: "member", reason: "Plugin guard membership floor; engineService.requireInstanceReader allows view_processes or a caller who holds a step of this instance (spec 078 T251). Anyone else: 403 to a member." },
  "POST /form-process-instances/:instanceId/resume": { access: "member", reason: "Plugin guard membership floor, no capability; engineService.resumeRejected additionally allows only the person who started the instance (403 otherwise)." },
  "PATCH /form-process-instances/:instanceId/working-values": { access: "custom", reason: "Plugin guard `except`; engine.service.requireStageActor: an active member who is the step's assignee, a workspace owner or admin, or holds act_on_process_stages (scoped: own / team / workspace); or the step's assigned participant who has no membership row at all. Anyone else: 404 to a non-member, 403 to a member. Checked for every step named in the body." },
  "POST /form-process-instances/:instanceId/actions/:actionType": { access: "custom", reason: "Plugin guard `except`; engine.service.requireStageActor: an active member who is the step's assignee, a workspace owner or admin, or holds act_on_process_stages (scoped: own / team / workspace); or the step's assigned participant who has no membership row at all. Anyone else: 404 to a non-member, 403 to a member." },
  "POST /form-process-templates/:templateId/trigger": { access: "member", right: { capability: "trigger_processes" } },
  "POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills": { access: "custom", reason: "Plugin guard `except`; engine.service.requireStageActor: an active member who is the step's assignee, a workspace owner or admin, or holds act_on_process_stages (scoped: own / team / workspace); or the step's assigned participant who has no membership row at all. Anyone else: 404 to a non-member, 403 to a member." },
  "POST /form-process-instances/:instanceId/nodes/:nodeRef/submit": { access: "custom", reason: "Plugin guard `except`; engine.service.requireStageActor: an active member who is the step's assignee, a workspace owner or admin, or holds act_on_process_stages (scoped: own / team / workspace); or the step's assigned participant who has no membership row at all. Anyone else: 404 to a non-member, 403 to a member." },
  "POST /form-process-instances/:instanceId/reject": { access: "custom", reason: "Plugin guard `except`; engine.service.requireStageActor: an active member who is the step's assignee, a workspace owner or admin, or holds act_on_process_stages (scoped: own / team / workspace); or the step's assigned participant who has no membership row at all. Anyone else: 404 to a non-member, 403 to a member. Checked on the body's fromNodeRef." },
  "POST /form-process-instances/:instanceId/cancel": { access: "member", right: { capability: "manage_process_status" }, reason: "engine.service.cancelInstanceBy also asks act_on_process_stages, its reach measured against the run's starter and the maker of its process." },
  "POST /form-process-templates/:templateId/simulate": { access: "member", right: { capability: "view_processes" } },
  "GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf": { access: "member", right: { capability: "view_processes" } },
  "POST /form-process-instances/:instanceId/comments": { access: "member", reason: "Plugin guard membership floor; engineService.requireInstanceReader: whoever may open the run may write a note. Anyone else: 403 to a member." },

  // ── routes/process-attachments.route.ts (2 routes) ──
  "GET /form-process-instances/:instanceId/attachments": { access: "member", reason: "Plugin guard membership floor; engineService.requireInstanceReader allows view_processes or a caller who holds a step of this instance (spec 078 T251). Anyone else: 403 to a member." },
  "POST /form-process-instances/:instanceId/attachments": { access: "member", reason: "Plugin guard membership floor; engineService.requireStageActor for the step in the body: whoever may fill in the step may add a file to it. Anyone else: 403 to a member." },

  // ── routes/process-review-documents.route.ts (2 routes) ──
  "GET /workspaces/:workspaceId/templates/:templateId/review-document": { access: "member", right: { capability: "view_processes" }, reason: "Asked in the handler; without it, and for a foreign or missing process, the same 404." },
  "GET /process-review-documents/:instanceId": { access: "member", reason: "engineService.requireInstanceReader: view_processes, or a caller who holds a step of the run. Anyone else gets the 404 of a missing id." },

  // ── routes/process-instance-drafts.route.ts (11 routes) ──
  "GET /workspaces/:workspaceId/drafts": { access: "member", right: { capability: "trigger_processes" } },
  "POST /workspaces/:workspaceId/templates/:templateId/draft/new": { access: "member", right: { capability: "trigger_processes" } },
  "GET /drafts/:draftId": { access: "member", right: { capability: "trigger_processes" } },
  "PATCH /drafts/:draftId/fields": { access: "member", right: { capability: "trigger_processes" } },
  "DELETE /drafts/:draftId": { access: "member", right: { capability: "trigger_processes" } },
  "POST /drafts/:draftId/submit": { access: "member", right: { capability: "trigger_processes" } },
  "POST /workspaces/:workspaceId/templates/:templateId/draft/save-as-template": { access: "member", right: { capability: "trigger_processes" } },
  "GET /workspaces/:workspaceId/templates/:templateId/draft-templates": { access: "member", right: { capability: "trigger_processes" } },
  "POST /workspaces/:workspaceId/templates/:templateId/draft-templates/:dtId/instantiate": { access: "member", right: { capability: "trigger_processes" } },
  "DELETE /workspaces/:workspaceId/draft-templates/:dtId": { access: "member", right: { capability: "trigger_processes" } },
  "POST /drafts/:draftId/transfer-to/:targetTemplateId": { access: "member", right: { capability: "trigger_processes" } },

  // ── routes/process-instance-draft-revisions.route.ts (4 routes) ──
  "GET /drafts/:draftId/revisions": { access: "member", right: { capability: "trigger_processes" } },
  "GET /drafts/:draftId/revisions/:version/diff": { access: "member", right: { capability: "trigger_processes" } },
  "POST /drafts/:draftId/revisions/:version/restore": { access: "member", right: { capability: "trigger_processes" } },
  "PATCH /drafts/:draftId/revisions/:version/note": { access: "member", right: { capability: "trigger_processes" } },

  // ── routes/versions.route.ts (6 routes) ──
  "GET /:entityType/:entityId/versions": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise." },
  "GET /:entityType/:entityId/versions/:snapshotId": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise. The snapshot must belong to the URL entity." },
  "POST /:entityType/:entityId/versions": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise." },
  "POST /versions/:snapshotId/restore": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise. The entity is the snapshot's own (looked up from the snapshot id)." },
  "PATCH /versions/:snapshotId": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise. The entity is the snapshot's own (looked up from the snapshot id)." },
  "DELETE /versions/:snapshotId": { access: "custom", reason: "No workspace guard; the handler's own check canEditEntity (services/entity-snapshot/permissions.ts): edit access to the entity — a page through checkPageAccess(edit), a whiteboard or diagram through canEditWhiteboard (both need active membership of the owning workspace), a workflow needs an active OWNER, ADMIN or MEMBER (not a guest) who also holds the manage_workflows capability. 403 otherwise. The entity is the snapshot's own (looked up from the snapshot id)." },

};

/** Core manifest plus entries from loaded edition modules (spec 081). */
export function accessManifest(): Record<string, ManifestEntry> {
  const { manifestEntries } = getLoadedEdition();
  const merged: Record<string, ManifestEntry> = { ...ACCESS_MANIFEST };
  for (const [key, entry] of Object.entries(manifestEntries)) {
    if (key in merged) {
      throw new Error(`Duplicate access-manifest key "${key}" from a loaded edition module`);
    }
    merged[key] = entry;
  }
  return merged;
}
