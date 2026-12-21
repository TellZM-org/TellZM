import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// SubCalendar + (optionally) CalendarEvent. Workspace-scoped sub-calendars
// only; PERSONAL/TEAM scopes follow the user's own ids and remain attached
// to those users/teams.
const mod: ClonerModule = {
  name: "calendars",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.calendars === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const subs = await t.subCalendar.findMany({
      where: { workspaceId: req.sourceWorkspaceId, isArchived: false },
    });
    for (const s of subs) {
      const created = await t.subCalendar.create({
        data: {
          workspaceId: newWorkspaceId,
          createdById: req.actorId,
          name: s.name,
          description: s.description,
          color: s.color,
          scope: s.scope,
        },
      });
      registry.set(s.id, created.id);

      if (req.entities.calendars === "with_events") {
        const events = await t.calendarEvent.findMany({ where: { subCalendarId: s.id } });
        for (const e of events) {
          await t.calendarEvent.create({
            data: {
              subCalendarId: created.id,
              createdById: req.actorId,
              title: e.title,
              description: e.description,
              colorOverride: e.colorOverride,
              allDay: e.allDay,
              startDate: e.startDate,
              endDate: e.endDate,
              startTime: e.startTime,
            },
          });
        }
      }
    }
  },
};
cloners.push(mod);
export default mod;
