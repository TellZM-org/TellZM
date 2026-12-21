CREATE TABLE "BaseRecordLink" (
    "id" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "sourceRecordId" TEXT NOT NULL,
    "targetRecordId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BaseRecordLink_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BaseRecordLink_fieldId_idx" ON "BaseRecordLink"("fieldId");
CREATE INDEX "BaseRecordLink_sourceRecordId_idx" ON "BaseRecordLink"("sourceRecordId");
CREATE INDEX "BaseRecordLink_targetRecordId_idx" ON "BaseRecordLink"("targetRecordId");
CREATE UNIQUE INDEX "BaseRecordLink_fieldId_sourceRecordId_targetRecordId_key" ON "BaseRecordLink"("fieldId", "sourceRecordId", "targetRecordId");

ALTER TABLE "BaseRecordLink" ADD CONSTRAINT "BaseRecordLink_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "BaseField"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BaseRecordLink" ADD CONSTRAINT "BaseRecordLink_sourceRecordId_fkey" FOREIGN KEY ("sourceRecordId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BaseRecordLink" ADD CONSTRAINT "BaseRecordLink_targetRecordId_fkey" FOREIGN KEY ("targetRecordId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
