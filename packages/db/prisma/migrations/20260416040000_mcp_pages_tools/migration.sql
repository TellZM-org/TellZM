-- AlterTable: AssistantConnection
ALTER TABLE "AssistantConnection" ADD COLUMN "revokedTools" TEXT[] DEFAULT '{}';
ALTER TABLE "AssistantConnection" ADD COLUMN "resourceFilter" JSONB;

-- AlterTable: MCPToolInvocation
ALTER TABLE "MCPToolInvocation" ADD COLUMN "idempotencyKey" TEXT;
ALTER TABLE "MCPToolInvocation" ADD COLUMN "resultPayload" JSONB;

-- CreateIndex: idempotency
CREATE UNIQUE INDEX "MCPToolInvocation_connectionId_toolName_idempotencyKey_key" ON "MCPToolInvocation"("connectionId", "toolName", "idempotencyKey");
