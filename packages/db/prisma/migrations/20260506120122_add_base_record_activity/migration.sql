-- 058 US 12 — per-record activity feed for BaseRecord.
CREATE TABLE "BaseRecordActivity" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "actorId" TEXT,
    "verb" TEXT NOT NULL,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BaseRecordActivity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BaseRecordActivity_recordId_createdAt_idx"
    ON "BaseRecordActivity"("recordId", "createdAt");

ALTER TABLE "BaseRecordActivity"
    ADD CONSTRAINT "BaseRecordActivity_recordId_fkey"
        FOREIGN KEY ("recordId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
