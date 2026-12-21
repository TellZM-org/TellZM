// The catalog of trigger event types this node supports. Mirrors the
// platform's KNOWN_TRIGGER_EVENT_TYPES in @axon/shared-types — duplicated
// here so the n8n package has no peer-dep on shared-types at runtime
// (n8n's plugin loader prefers fully self-contained packages).

export const KNOWN_TRIGGER_EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.completed",
  "task.deleted",
  "project.created",
  "comment.added",
  "form.submitted",
  "process_instance.created",
  "process_instance.transitioned",
  "page.published",
  "routine.run.completed",
  "record.upserted",
  "calendar.event.created",
] as const;

export type KnownTriggerEventType = (typeof KNOWN_TRIGGER_EVENT_TYPES)[number];
