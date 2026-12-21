-- 071 data-api-writes: additive write-config columns (no destructive changes)
ALTER TABLE "DataTableApi" ADD COLUMN     "anonymousWriteAcknowledgedAt" TIMESTAMP(3),
ADD COLUMN     "lastWriteAt" TIMESTAMP(3),
ADD COLUMN     "requiredWritableFieldIds" TEXT[],
ADD COLUMN     "writableFieldIds" TEXT[],
ADD COLUMN     "writeCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "writeOperations" TEXT[];

ALTER TABLE "DataTableApiAccessLog" ADD COLUMN     "operation" TEXT,
ADD COLUMN     "recordId" TEXT;
