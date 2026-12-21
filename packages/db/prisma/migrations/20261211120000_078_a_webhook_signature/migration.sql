-- AlterTable
ALTER TABLE "WebhookEndpoint" ADD COLUMN     "requireSignature" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "secretEnc" TEXT;

-- Data step (spec 078): existing inbound endpoints keep accepting unsigned
-- requests until the announced cut-over, at which point
-- scripts/backfill-webhook-secret-enc.ts --require-signature-all flips them.
UPDATE "WebhookEndpoint" SET "requireSignature" = false WHERE "isInbound" = true;
