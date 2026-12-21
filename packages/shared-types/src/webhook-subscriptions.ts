import { z } from "zod";
import { TriggerFilterTreeSchema } from "./filter-tree.js";

// Schemas for the platform's webhook-subscription endpoints — called by the
// n8n AxonTrigger node on workflow activate/deactivate.
//
// See feature 060, FR-010 through FR-015.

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

export const SubscribeWebhookSchema = z.object({
  url: z.string().url(),
  eventType: z.enum(KNOWN_TRIGGER_EVENT_TYPES),
  filters: TriggerFilterTreeSchema.optional().nullable(),
});

export type SubscribeWebhookInput = z.input<typeof SubscribeWebhookSchema>;

export type SubscribedEndpointDTO = {
  endpointId: string;
  secret: string;        // n8n stores this to verify HMAC on inbound deliveries
  eventType: string;
  filters: unknown | null;
  url: string;
  createdAt: string;
};
