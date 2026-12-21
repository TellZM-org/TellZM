import type { DbClient } from "./session.service.js";

export type SecurityEventType =
  | "setup_completed"
  | "invitation_link_created"
  | "password_reset_by_admin"
  | "two_step_reset_by_admin"
  | "two_step_requirement_on"
  | "two_step_requirement_off"
  | "owner_restored_from_server"
  | "sign_in_blocked_too_many_attempts";

export type RecordSecurityEventInput = {
  type: SecurityEventType;
  actorId: string | null;
  subjectUserId: string | null;
  ipAddress: string | null;
};

/** LOG_RETENTION_DAYS, or 90 when it is unset or not a number of days: a typing mistake must not delete everything. */
export function readLogRetentionDays(): number {
  const days = Number.parseInt(process.env["LOG_RETENTION_DAYS"] ?? "", 10);
  return days > 0 ? days : 90;
}

const MS_DAY = 24 * 60 * 60 * 1000;

export async function recordSecurityEvent(
  db: DbClient,
  input: RecordSecurityEventInput,
): Promise<void> {
  await db.securityEvent.create({
    data: {
      type: input.type,
      actorId: input.actorId,
      subjectUserId: input.subjectUserId,
      ipAddress: input.ipAddress,
    },
  });
}
