import type { PrismaClient } from "@prisma/client";
import { reportError } from "../lib/instrument.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";

// Something that works by itself (a form action, a step of an app, an integration) stops when a person behind it loses a
// right (spec 088). The people who can repair it are told, and not again for every answer or sync that follows.

const QUIET_DAYS = 7;

export type StoppedNotice = {
  typeKey: "form.action_stopped" | "app.step_stopped" | "integration.stopped";
  /** What stopped: one notice for each person and key in a week. */
  key: string;
  userIds: readonly string[];
  workspaceId: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
};

/** Never throws: the work that found out goes on. */
export async function tellStopped(prisma: PrismaClient, notice: StoppedNotice): Promise<void> {
  const { typeKey, key, userIds, workspaceId, title, body, data } = notice;
  const since = new Date(Date.now() - QUIET_DAYS * 24 * 60 * 60 * 1000);
  try {
    await prisma.$transaction(
      async (tx) => {
        // Many answers can arrive at once: whoever does not get the lock leaves the telling to the one who has it.
        const [lock] = await tx.$queryRaw<{ got: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`${typeKey}:${key}`}, 0)) AS "got"`;
        if (lock?.got !== true) return;
        for (const userId of new Set(userIds)) {
          const told = await tx.notification.count({
            where: { userId, type: typeKey, createdAt: { gte: since }, data: { path: ["stopped"], equals: key } },
          });
          if (told > 0) continue;
          await dispatchNotification(prisma, { typeKey, userId, workspaceId, about: { workspaceId }, title, body, data: { ...data, stopped: key } });
        }
      },
      { timeout: 20_000 },
    );
  } catch (err) {
    reportError(err, { tags: { area: "stopped-notice", type: typeKey } });
  }
}
