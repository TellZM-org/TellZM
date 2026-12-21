CREATE TABLE "CrossEntityLink" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrossEntityLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CrossEntityLink_recordId_fieldId_entityType_entityId_key" ON "CrossEntityLink"("recordId", "fieldId", "entityType", "entityId");
CREATE INDEX "CrossEntityLink_recordId_fieldId_idx" ON "CrossEntityLink"("recordId", "fieldId");
CREATE INDEX "CrossEntityLink_entityType_entityId_idx" ON "CrossEntityLink"("entityType", "entityId");

ALTER TABLE "CrossEntityLink" ADD CONSTRAINT "CrossEntityLink_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrossEntityLink" ADD CONSTRAINT "CrossEntityLink_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "BaseField"("id") ON DELETE CASCADE ON UPDATE CASCADE;
