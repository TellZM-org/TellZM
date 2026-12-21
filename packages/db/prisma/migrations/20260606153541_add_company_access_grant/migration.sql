-- Phase C: cross-tenant access grants (feature: agencies).
-- A grant lets members of an agency Company hold a mapped WorkspaceRole on
-- one of the client Company's workspaces.

BEGIN;

CREATE TABLE "CompanyAccessGrant" (
  id                TEXT PRIMARY KEY,
  "clientCompanyId" TEXT NOT NULL REFERENCES "Company"(id)   ON DELETE CASCADE,
  "agencyCompanyId" TEXT NOT NULL REFERENCES "Company"(id)   ON DELETE CASCADE,
  "workspaceId"     TEXT NOT NULL REFERENCES "Workspace"(id) ON DELETE CASCADE,
  "roleMappings"    JSONB NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"       TIMESTAMP(3)
);
CREATE UNIQUE INDEX "CompanyAccessGrant_clientCompanyId_agencyCompanyId_workspaceId_key"
  ON "CompanyAccessGrant"("clientCompanyId", "agencyCompanyId", "workspaceId");
CREATE INDEX "CompanyAccessGrant_agencyCompanyId_idx" ON "CompanyAccessGrant"("agencyCompanyId");
CREATE INDEX "CompanyAccessGrant_workspaceId_idx"     ON "CompanyAccessGrant"("workspaceId");

COMMIT;
