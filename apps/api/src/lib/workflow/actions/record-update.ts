import { z } from "zod";
import { patchRecord } from "../../../services/base/base-record.service.js";
import { spaceWriteRefusal } from "../../../services/space/space-permissions.service.js";
import type { WorkflowEvent } from "../../../services/workflow/events.js";
import { IdSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { ValuesSchema, OWN_ENTRIES_ONLY, RECORD_ELSEWHERE, publishCollected, shapeRecordValues, tableWriteAccess } from "./record-common.js";
import { dryRunOutcome, failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// record.update (catalogue "Other actions"): write to the table; runs through patchRecord as the owner, with the
// run's origin. `recordId` is a template (for example `{{record.id}}`), rendered by the runner before this runs.
// The record must be a row of `tableId`: patchRecord looks a record up by id alone, so the table is checked first.

const Config = z.object({ tableId: IdSchema, recordId: TemplateTextSchema, values: ValuesSchema });

async function updateOneRecord(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const access = await tableWriteAccess(ctx.prisma, ctx, config.tableId, ctx.approvedAuthority !== undefined);
  if (!access.allowed) return failed(access.reason);

  const row = await ctx.prisma.baseRecord.findFirst({
    where: { id: config.recordId, tableId: config.tableId, deletedAt: null },
    select: { id: true },
  });
  if (row === null) return failed(RECORD_ELSEWHERE, { recordId: config.recordId });
  if (
    ctx.approvedAuthority === undefined &&
    (await spaceWriteRefusal(ctx.prisma, config.tableId, ctx.ownerId, { kind: "edit", entryIds: [row.id] })) !== null
  ) {
    return failed(OWN_ENTRIES_ONLY, { recordId: row.id });
  }

  const shaped = await shapeRecordValues(ctx.prisma, config.tableId, config.values, ctx.context.timeZone);
  if (!shaped.ok) return failed(shaped.reason);
  if (dry) return dryRunOutcome({ tableId: config.tableId, recordId: row.id, values: shaped.value });

  const collected: WorkflowEvent[] = [];
  const result = await patchRecord(ctx.prisma, row.id, shaped.value, {
    actorId: ctx.ownerId,
    origin: ctx.source.origin,
    collect: collected,
  });
  if ("error" in result) return failed(result.message, { code: result.error, recordId: row.id });

  const chainStopped = await publishCollected(ctx.prisma, collected, ctx.source.origin, "record.update");
  return {
    status: "succeeded",
    details: { tableId: config.tableId, recordId: row.id },
    ...(chainStopped === undefined ? {} : { chainStopped }),
  };
}

async function authorityFor(owner: OwnerContext, config: unknown): Promise<Authority> {
  const target = readConfig(Config.pick({ tableId: true }), config);
  if (target === null) {
    return { allowed: false, reason: SETTINGS_INVALID, requirement: "write to the table", kind: "boundary" };
  }
  return tableWriteAccess(owner.prisma, owner, target.tableId, false);
}

export const recordUpdate: ActionModule = {
  type: "record.update",
  authority: authorityFor,
  plan: (ctx) => updateOneRecord(ctx, true),
  run: (ctx) => updateOneRecord(ctx, false),
};
