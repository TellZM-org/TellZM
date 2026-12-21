-- Feature 074 US3 — API keys for authenticated formula run endpoints.
CREATE TABLE "FormulaApiKey" (
    "id" TEXT NOT NULL,
    "formulaId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "name" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "FormulaApiKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FormulaApiKey_keyHash_key" ON "FormulaApiKey"("keyHash");
CREATE INDEX "FormulaApiKey_formulaId_idx" ON "FormulaApiKey"("formulaId");

ALTER TABLE "FormulaApiKey" ADD CONSTRAINT "FormulaApiKey_formulaId_fkey" FOREIGN KEY ("formulaId") REFERENCES "Formula"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FormulaApiKey" ADD CONSTRAINT "FormulaApiKey_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
