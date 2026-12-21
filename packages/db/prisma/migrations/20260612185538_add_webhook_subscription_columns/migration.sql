-- Feature 060 — n8n nodes for platform modules.
-- Extends WebhookEndpoint with typed-event-subscription columns + reliability
-- counters used by the outbound-events worker. All additions are nullable /
-- default-zero so existing inbound rows are unaffected.

BEGIN;

ALTER TABLE "WebhookEndpoint" ADD COLUMN "subscriptionEventType" TEXT;
ALTER TABLE "WebhookEndpoint" ADD COLUMN "subscriptionFilters" JSONB;
ALTER TABLE "WebhookEndpoint" ADD COLUMN "failureCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WebhookEndpoint" ADD COLUMN "disabledAt" TIMESTAMP(3);

-- Partial index — used by the event-bus dispatcher to look up "which outbound
-- subscriptions match (workspaceId, eventType)".
CREATE INDEX "WebhookEndpoint_subscriptionEventType_idx"
  ON "WebhookEndpoint"("subscriptionEventType");

CREATE INDEX "WebhookEndpoint_workspaceId_subscriptionEventType_idx"
  ON "WebhookEndpoint"("workspaceId", "subscriptionEventType");

COMMIT;
