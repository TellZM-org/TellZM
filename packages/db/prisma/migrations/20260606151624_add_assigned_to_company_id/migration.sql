-- Phase B foundation: optional assignedToCompanyId on five top-level
-- workspace assets. Filter tag (not an access gate) — see spec §6.
-- ON DELETE SET NULL so removing a Company doesn't drop the entity.

BEGIN;

ALTER TABLE "Project"         ADD COLUMN "assignedToCompanyId" TEXT REFERENCES "Company"(id) ON DELETE SET NULL;
ALTER TABLE "BaseTable"       ADD COLUMN "assignedToCompanyId" TEXT REFERENCES "Company"(id) ON DELETE SET NULL;
ALTER TABLE "Page"            ADD COLUMN "assignedToCompanyId" TEXT REFERENCES "Company"(id) ON DELETE SET NULL;
ALTER TABLE "ProcessTemplate" ADD COLUMN "assignedToCompanyId" TEXT REFERENCES "Company"(id) ON DELETE SET NULL;
ALTER TABLE "Form"            ADD COLUMN "assignedToCompanyId" TEXT REFERENCES "Company"(id) ON DELETE SET NULL;

CREATE INDEX "Project_assignedToCompanyId_idx"         ON "Project"        ("assignedToCompanyId");
CREATE INDEX "BaseTable_assignedToCompanyId_idx"       ON "BaseTable"      ("assignedToCompanyId");
CREATE INDEX "Page_assignedToCompanyId_idx"            ON "Page"           ("assignedToCompanyId");
CREATE INDEX "ProcessTemplate_assignedToCompanyId_idx" ON "ProcessTemplate"("assignedToCompanyId");
CREATE INDEX "Form_assignedToCompanyId_idx"            ON "Form"           ("assignedToCompanyId");

COMMIT;
