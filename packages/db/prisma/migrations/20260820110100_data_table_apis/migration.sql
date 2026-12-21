-- CreateTable
CREATE TABLE "DataTableApi" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "token" TEXT NOT NULL,
    "accessMode" TEXT NOT NULL,
    "exposedFieldIds" TEXT[],
    "queryableFieldIds" TEXT[],
    "rowFilter" JSONB,
    "status" TEXT NOT NULL DEFAULT 'active',
    "disabledReason" TEXT,
    "publicAcknowledgedAt" TIMESTAMP(3),
    "maxPageSize" INTEGER,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "lastAccessedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DataTableApi_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataTableApiKey" (
    "id" TEXT NOT NULL,
    "apiId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "DataTableApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataTableApiAccessLog" (
    "id" TEXT NOT NULL,
    "apiId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "keyId" TEXT,
    "ip" TEXT,
    "recordsReturned" INTEGER,

    CONSTRAINT "DataTableApiAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DataTableApi_token_key" ON "DataTableApi"("token");

-- CreateIndex
CREATE INDEX "DataTableApi_tableId_idx" ON "DataTableApi"("tableId");

-- CreateIndex
CREATE INDEX "DataTableApi_workspaceId_idx" ON "DataTableApi"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "DataTableApiKey_keyHash_key" ON "DataTableApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "DataTableApiKey_apiId_idx" ON "DataTableApiKey"("apiId");

-- CreateIndex
CREATE INDEX "DataTableApiAccessLog_apiId_idx" ON "DataTableApiAccessLog"("apiId");

-- CreateIndex
CREATE INDEX "DataTableApiAccessLog_apiId_at_idx" ON "DataTableApiAccessLog"("apiId", "at");

-- AddForeignKey
ALTER TABLE "DataTableApi" ADD CONSTRAINT "DataTableApi_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataTableApi" ADD CONSTRAINT "DataTableApi_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataTableApi" ADD CONSTRAINT "DataTableApi_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataTableApiKey" ADD CONSTRAINT "DataTableApiKey_apiId_fkey" FOREIGN KEY ("apiId") REFERENCES "DataTableApi"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataTableApiKey" ADD CONSTRAINT "DataTableApiKey_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataTableApiAccessLog" ADD CONSTRAINT "DataTableApiAccessLog_apiId_fkey" FOREIGN KEY ("apiId") REFERENCES "DataTableApi"("id") ON DELETE CASCADE ON UPDATE CASCADE;
