-- CreateTable
CREATE TABLE "Formula" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "template" TEXT NOT NULL,
    "declaredInputs" JSONB NOT NULL DEFAULT '[]',
    "readsPlatformData" BOOLEAN NOT NULL DEFAULT false,
    "dataDependencies" JSONB,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "accessMode" TEXT NOT NULL DEFAULT 'authenticated',
    "token" TEXT NOT NULL,
    "publicAcknowledgedAt" TIMESTAMP(3),
    "cacheTtlSeconds" INTEGER NOT NULL DEFAULT 600,
    "cachePurgedAt" TIMESTAMP(3),
    "rateLimitPerMin" INTEGER,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "lastAccessedAt" TIMESTAMP(3),
    "ownerId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Formula_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormulaVersion" (
    "id" TEXT NOT NULL,
    "formulaId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "template" TEXT NOT NULL,
    "declaredInputs" JSONB NOT NULL,
    "readsPlatformData" BOOLEAN NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormulaVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormulaExecutionLog" (
    "id" TEXT NOT NULL,
    "formulaId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "cache" TEXT,
    "durationMs" INTEGER,
    "callerId" TEXT,
    "errorCode" TEXT,
    "ip" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormulaExecutionLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Formula_token_key" ON "Formula"("token");

-- CreateIndex
CREATE INDEX "Formula_workspaceId_idx" ON "Formula"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Formula_workspaceId_slug_key" ON "Formula"("workspaceId", "slug");

-- CreateIndex
CREATE INDEX "FormulaVersion_formulaId_idx" ON "FormulaVersion"("formulaId");

-- CreateIndex
CREATE UNIQUE INDEX "FormulaVersion_formulaId_version_key" ON "FormulaVersion"("formulaId", "version");

-- CreateIndex
CREATE INDEX "FormulaExecutionLog_formulaId_idx" ON "FormulaExecutionLog"("formulaId");

-- CreateIndex
CREATE INDEX "FormulaExecutionLog_formulaId_at_idx" ON "FormulaExecutionLog"("formulaId", "at");

-- AddForeignKey
ALTER TABLE "Formula" ADD CONSTRAINT "Formula_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Formula" ADD CONSTRAINT "Formula_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Formula" ADD CONSTRAINT "Formula_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormulaVersion" ADD CONSTRAINT "FormulaVersion_formulaId_fkey" FOREIGN KEY ("formulaId") REFERENCES "Formula"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormulaVersion" ADD CONSTRAINT "FormulaVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormulaExecutionLog" ADD CONSTRAINT "FormulaExecutionLog_formulaId_fkey" FOREIGN KEY ("formulaId") REFERENCES "Formula"("id") ON DELETE CASCADE ON UPDATE CASCADE;
