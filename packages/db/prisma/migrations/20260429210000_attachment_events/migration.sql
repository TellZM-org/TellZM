-- Append-only audit log of every attachment add / remove / replace event on a
-- process instance. The Status view's history reads from here; rows are never
-- deleted (cascading only when the instance itself is hard-deleted).

CREATE TABLE "ProcessAttachmentEvent" (
    "id"          TEXT        NOT NULL,
    "instanceId"  TEXT        NOT NULL,
    "stageRef"    TEXT        NOT NULL,
    "fieldKey"    TEXT        NOT NULL,
    "action"      TEXT        NOT NULL,
    "fileId"      TEXT        NOT NULL,
    "fileName"    TEXT        NOT NULL,
    "mimeType"    TEXT        NOT NULL,
    "size"        INTEGER     NOT NULL,
    "dataUrl"     TEXT,
    "storageUrl"  TEXT,
    "byUserId"    TEXT,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessAttachmentEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProcessAttachmentEvent_instanceId_idx" ON "ProcessAttachmentEvent"("instanceId");
CREATE INDEX "ProcessAttachmentEvent_instanceId_stageRef_fieldKey_idx" ON "ProcessAttachmentEvent"("instanceId", "stageRef", "fieldKey");

ALTER TABLE "ProcessAttachmentEvent"
    ADD CONSTRAINT "ProcessAttachmentEvent_instanceId_fkey"
    FOREIGN KEY ("instanceId") REFERENCES "FormProcessInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProcessAttachmentEvent"
    ADD CONSTRAINT "ProcessAttachmentEvent_byUserId_fkey"
    FOREIGN KEY ("byUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
