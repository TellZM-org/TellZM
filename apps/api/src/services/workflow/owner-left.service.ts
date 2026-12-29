import type { Prisma, PrismaClient } from "@prisma/client";
import { reportError } from "../../lib/instrument.js";
import { administratorWhere } from "../administrators.js";
import { isPendingInvite } from "../invite.service.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { requestAfterOwnerChange } from "./approval.service.js";
import { publishWorkflowUpdated } from "./socket-emit.js";

// When a workflow's owner leaves (spec 080, T103, R6).
//
// A workflow's `ownerId` is the person whose authority its actions use, and `Workflow.owner` is
// `onDelete: Restrict`: a user row cannot be deleted while they own a workflow. So when someone leaves a
// workspace, is deactivated, closes their account or is archived, every workflow they own is handed on and
// its running rules are paused:
// - the rules get `pausedReason = "owner_left"`; a rule already paused for another reason keeps that reason;
// - the workflow's `ownerId` becomes the workspace's OWNER (or, when the leaving person is the owner, the
//   oldest active ADMIN). With no one to hand to, the owner is kept and the case is logged.
//
// `handleOwnerLeft` runs in the caller's transaction, so the membership change and the hand-over commit
// together. It returns one notice per workflow; the caller sends them with `notifyOwnerLeft` after the commit.

export type OwnerLeftReason = "left" | "deactivated" | "closed" | "archived";

export type OwnerLeftNotice = {
  workflowId: string;
  workflowName: string;
  workspaceId: string;
  reason: OwnerLeftReason;
  /** The person the workflow now belongs to, or null when none could be found and the owner was kept. */
  newOwnerId: string | null;
  /** The workflow's editor, as an absolute link; null when the workspace could not be read. */
  url: string | null;
  /** The active owners and admins of the workspace, the leaving person excluded. */
  recipientIds: string[];
  /** The person who leaves the workflow: the saver of the review its hand-over needs (fix round 32d, item 2). */
  leavingUserId: string;
};

export type HandleOwnerLeftInput = {
  /** Only this workspace's workflows (a leave, a deactivation). Omitted for account closure and archival, which touch every workspace. */
  workspaceId?: string;
  userId: string;
  reason: OwnerLeftReason;
};

const REASON_TEXT: Record<OwnerLeftReason, string> = {
  left: "The owner left the workspace",
  deactivated: "The owner was removed from the workspace",
  closed: "The owner closed their account",
  archived: "The owner was archived",
};

/** The app's own base URL, for the links a notice carries (the same source run.service uses). */
function appBaseUrl(): string {
  return (process.env["APP_URL"] ?? "http://localhost:3000").replace(/\/+$/, "");
}

/**
 * The active members of a workspace in the given roles, earliest joined first. The leaving person is left out,
 * and so is a pending invitee: an invite nobody has accepted is never a person a workflow can belong to.
 */
async function activeMembers(
  tx: Prisma.TransactionClient,
  where: Prisma.WorkspaceMemberWhereInput,
  leavingUserId: string,
): Promise<{ userId: string }[]> {
  const rows = await tx.workspaceMember.findMany({
    where: { AND: [where, { userId: { not: leavingUserId } }] },
    select: { userId: true, inviteTokenHash: true, user: { select: { clerkId: true } } },
    orderBy: { joinedAt: "asc" },
  });
  return rows.filter((row) => !isPendingInvite(row)).map((row) => ({ userId: row.userId }));
}

/** The person a workflow of this workspace is handed to: the workspace owner, else the oldest admin. Null when none. */
export async function successorOf(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  leavingUserId: string,
): Promise<string | null> {
  const [owner] = await activeMembers(tx, { workspaceId, role: "OWNER", isActive: true, user: { deletedAt: null } }, leavingUserId);
  if (owner) return owner.userId;
  const [admin] = await activeMembers(tx, administratorWhere(workspaceId), leavingUserId);
  return admin?.userId ?? null;
}

/**
 * Pauses the leaving person's rules and hands their workflows to the workspace owner. Returns one notice per
 * workflow (a workflow with two admins is still one notice; the caller sends one per admin).
 */
export async function handleOwnerLeft(
  tx: Prisma.TransactionClient,
  input: HandleOwnerLeftInput,
): Promise<OwnerLeftNotice[]> {
  const workflows = await tx.workflow.findMany({
    where: {
      ownerId: input.userId,
      ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
    },
    select: { id: true, name: true, workspaceId: true },
    orderBy: { id: "asc" },
  });
  if (workflows.length === 0) return [];

  // Only rules that are running take `owner_left`; a rule paused for failures or the plan keeps its reason.
  await tx.workflowRule.updateMany({
    where: { workflowId: { in: workflows.map((workflow) => workflow.id) }, pausedReason: null },
    data: { pausedReason: "owner_left" },
  });

  const workspaceIds = [...new Set(workflows.map((workflow) => workflow.workspaceId))];
  const successorByWorkspace = new Map<string, string | null>();
  const recipientsByWorkspace = new Map<string, string[]>();
  const slugByWorkspace = new Map<string, string | null>();
  for (const workspaceId of workspaceIds) {
    successorByWorkspace.set(workspaceId, await successorOf(tx, workspaceId, input.userId));
    const admins = await activeMembers(tx, administratorWhere(workspaceId), input.userId);
    recipientsByWorkspace.set(workspaceId, admins.map((admin) => admin.userId));
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
    slugByWorkspace.set(workspaceId, workspace?.slug ?? null);
  }

  const notices: OwnerLeftNotice[] = [];
  for (const workflow of workflows) {
    const newOwnerId = successorByWorkspace.get(workflow.workspaceId) ?? null;
    if (newOwnerId === null) {
      // Kept on purpose: with no one to hand to, the workflow stays with its (inactive) owner and its rules
      // stay paused. Account closure of a personal workspace lands here, and that workspace is purged anyway.
      console.warn(
        `[owner-left] workflow ${workflow.id} keeps owner ${input.userId}: no owner or admin left in workspace ${workflow.workspaceId}`,
      );
    } else {
      await tx.workflow.updateMany({
        where: { id: workflow.id, ownerId: input.userId },
        data: { ownerId: newOwnerId },
      });
    }
    const slug = slugByWorkspace.get(workflow.workspaceId) ?? null;
    notices.push({
      workflowId: workflow.id,
      workflowName: workflow.name,
      workspaceId: workflow.workspaceId,
      reason: input.reason,
      newOwnerId,
      url: slug === null ? null : `${appBaseUrl()}/${slug}/workflows/${workflow.id}`,
      recipientIds: recipientsByWorkspace.get(workflow.workspaceId) ?? [],
      leavingUserId: input.userId,
    });
  }
  return notices;
}

/**
 * Sends the `workflow.owner_left` notices to the workspace admins, one per admin per workflow. Called after the
 * caller's transaction commits. A failed send is reported and never fails the caller.
 */
export async function notifyOwnerLeft(prisma: PrismaClient, notices: readonly OwnerLeftNotice[]): Promise<void> {
  for (const notice of notices) {
    // The hand-over and the pause committed with the caller's transaction; tell the workspace now (T125).
    publishWorkflowUpdated(notice.workspaceId, notice.workflowId);
    // The hand-over changed the owner, so the definition is reviewed for the new owner (fix round 32d, item 2). It runs
    // here, after the commit: the analysis needs the outer client, and the hand-over paused the workflow's rules in the
    // same commit, so nothing runs before the review. A failure is reported and does not stop the notices.
    if (notice.newOwnerId !== null) {
      try {
        await requestAfterOwnerChange(prisma, { workflowId: notice.workflowId, saverId: notice.leavingUserId });
      } catch (err) {
        reportError(err, { tags: { area: "workflow.owner-left-review" }, extra: { workflowId: notice.workflowId } });
      }
    }
    const title = `Owner left “${notice.workflowName}”`;
    const handover =
      notice.newOwnerId === null
        ? "No new owner could be found, so a workspace admin needs to take it over."
        : "The workflow now belongs to the workspace owner.";
    const body = `${REASON_TEXT[notice.reason]}, so the rules of “${notice.workflowName}” are paused until they are switched on again. ${handover}`;
    const data = {
      workflowId: notice.workflowId,
      workflowName: notice.workflowName,
      reason: notice.reason,
      newOwnerId: notice.newOwnerId,
      url: notice.url,
    };
    for (const userId of notice.recipientIds) {
      try {
        await dispatchNotification(prisma, {
          typeKey: "workflow.owner_left",
          userId,
          workspaceId: notice.workspaceId,
          about: { workspaceId: notice.workspaceId },
          title,
          body,
          data,
        });
      } catch (err) {
        reportError(err, { tags: { area: "workflow.owner-left" }, extra: { workflowId: notice.workflowId } });
      }
    }
  }
}
