import { z } from "zod";
import { openPlace } from "../../../services/page/page-place.js";
import { createPage } from "../../../services/page/page.service.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import { IdSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { dryRunOutcome, failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// page.create (catalogue "Other actions"): creates a page of this workspace, as the owner. The write goes
// through createPage, the service the REST create route uses (membership check, billing gate, parent check).
//
// createPage publishes nothing, so the run's origin has no change to ride on and is not passed. A page made
// from a page template is not supported by this step yet: createPage has no template path (the REST route
// instantiates templates through page-instantiate.service), so such a step fails with a plain reason.
//
// The parent page and the project must be open to the owner, asked at save and before each run.

const Config = z.object({
  parentPageId: IdSchema.optional(),
  projectId: IdSchema.optional(),
  title: TemplateTextSchema,
  templateId: IdSchema.optional(),
});

const NOT_MEMBER = "The workflow's owner is not a member of this workspace";
const NO_TEMPLATE = "Creating a page from a page template is not available in this step yet";
const NOT_PARENT = "The parent page is not in this workspace";
const NOT_PROJECT = "The project is not in this workspace";

/** Why the owner cannot put a page there. A closed place reads like a missing one (spec 086). */
async function targetProblem(owner: OwnerContext, config: z.infer<typeof Config>): Promise<string | null> {
  const { parentPageId, projectId } = config;
  const place = await openPlace(owner.prisma, { workspaceId: owner.workspaceId, userId: owner.ownerId, parentPageId, projectId });
  if (!("error" in place)) return null;
  return parentPageId === undefined ? NOT_PROJECT : NOT_PARENT;
}

async function createPageStep(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  if (config.templateId !== undefined) return failed(NO_TEMPLATE);

  const problem = await targetProblem(ctx, config);
  if (problem !== null) return failed(problem);

  if (dry) return dryRunOutcome({ title: config.title, parentPageId: config.parentPageId ?? null, projectId: config.projectId ?? null });

  // At most once per run step (R8): a resumed step returns the page it already created.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    return { status: "succeeded", details: { pageId: prior.itemId, reused: true }, outputs: { pageId: prior.itemId } };
  }

  const result = await createPage(ctx.prisma, {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.ownerId,
    // CreatePageSchema caps a title at 500 characters; createPage does not check it.
    title: config.title.slice(0, 500),
    parentPageId: config.parentPageId,
    projectId: config.projectId,
  });
  if ("error" in result) return failed(result.message, { code: result.error });
  await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: "page", itemId: result.data.id });
  return {
    status: "succeeded",
    details: { pageId: result.data.id, title: result.data.title },
    outputs: { pageId: result.data.id },
  };
}

export const pageCreate: ActionModule = {
  type: "page.create",
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    if (!(await isActiveWorkspaceMember(owner.prisma, owner.workspaceId, owner.ownerId))) {
      return { allowed: false, reason: NOT_MEMBER, requirement: "workspace membership", kind: "boundary" };
    }
    const target = readConfig(Config, config);
    if (target === null) {
      return { allowed: false, reason: SETTINGS_INVALID, requirement: "workspace membership", kind: "boundary" };
    }
    const problem = await targetProblem(owner, target);
    if (problem !== null) return { allowed: false, reason: problem, requirement: "an open project", kind: "boundary" };
    return { allowed: true };
  },
  plan: (ctx) => createPageStep(ctx, true),
  run: (ctx) => createPageStep(ctx, false),
};
