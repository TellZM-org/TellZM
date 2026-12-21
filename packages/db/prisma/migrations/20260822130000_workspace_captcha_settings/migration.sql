-- 072 workspace CAPTCHA settings (additive: one new table)
CREATE TABLE "WorkspaceCaptchaSettings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'none',
    "siteKey" TEXT,
    "secretKey" TEXT,
    "minScore" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "enabledForPublicForms" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkspaceCaptchaSettings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkspaceCaptchaSettings_workspaceId_key" ON "WorkspaceCaptchaSettings"("workspaceId");
ALTER TABLE "WorkspaceCaptchaSettings" ADD CONSTRAINT "WorkspaceCaptchaSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
