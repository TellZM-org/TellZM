import { z } from "zod";
import { createRecord } from "../../../services/base/base-record.service.js";
import type { WorkflowEvent } from "../../../services/workflow/events.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { priorEffect, recordEffect } from "./effect-once.js";
import { ValuesSchema, publishCollected, shapeRecordValues, tableWriteAccess } from "./record-common.js";
import { dryRunOutcome, failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// record.create (catalogue "Other actions"): write to the table; runs through createRecord as the owner, with the
// run's origin, so the change publishes like a person's and can chain. Created once per run step (effect row).

const Config = z.object({ tableId: IdSchema, values: ValuesSchema });

async function createOneRecord(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  // Checked at run time too: the owner's rights may have changed since the authority check.
  const access = await tableWriteAccess(ctx.prisma, ctx, config.tableId, ctx.approvedAuthority !== undefined);
  if (!access.allowed) return failed(access.reason);

  const shaped = await shapeRecordValues(ctx.prisma, config.tableId, config.values, ctx.context.timeZone);
  if (!shaped.ok) return failed(shaped.reason);
  if (dry) return dryRunOutcome({ tableId: config.tableId, values: shaped.value });

  const prior = await priorEffect(ctx, "recordId");
  if (prior !== null) return prior;

  const collected: WorkflowEvent[] = [];
  const result = await createRecord(ctx.prisma, {
    tableId: config.tableId,
    values: shaped.value,
    createdById: ctx.ownerId,
    actorId: ctx.ownerId,
    origin: ctx.source.origin,
    collect: collected,
  });
  if ("error" in result) return failed(result.message, { code: result.error, tableId: config.tableId });

  // The effect row goes first: a job lost after the publish then finds the record and does not create it again.
  await recordEffect(ctx, "record", result.data.id);
  const chainStopped = await publishCollected(ctx.prisma, collected, ctx.source.origin, "record.create");
  return {
    status: "succeeded",
    details: { tableId: config.tableId, recordId: result.data.id },
    outputs: { recordId: result.data.id },
    ...(chainStopped === undefined ? {} : { chainStopped }),
  };
}

export const recordCreate: ActionModule = {
  type: "record.create",
  authority: authorityFor,
  plan: (ctx) => createOneRecord(ctx, true),
  run: (ctx) => createOneRecord(ctx, false),
};

async function authorityFor(owner: OwnerContext, config: unknown): Promise<Authority> {
  const target = readConfig(Config.pick({ tableId: true }), config);
  if (target === null) {
    return { allowed: false, reason: SETTINGS_INVALID, requirement: "write to the table", kind: "boundary" };
  }
  return tableWriteAccess(owner.prisma, owner, target.tableId, false);
}
