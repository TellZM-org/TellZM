-- Feature 060: guest-demo sandbox. Lets unauthenticated visitors land on a
-- fresh, pre-seeded workspace via POST /demo/sandbox and browse/edit it for
-- the lifetime of an opaque server-issued session token. Cleanup on expiry
-- deletes the session, the workspace (cascade), and the demo user.

-- Flags so the rest of the app can identify demo entities without joining
-- the DemoSession table on every query.
ALTER TABLE "User"      ADD COLUMN "isDemoUser"    BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "Workspace" ADD COLUMN "isDemoSandbox" BOOLEAN NOT NULL DEFAULT FALSE;

-- One row per active demo session. The auth plugin parses tokens prefixed
-- `demo:` and looks them up here; demo users have no Clerk identity.
CREATE TABLE "DemoSession" (
  "id"          TEXT PRIMARY KEY,
  "token"       TEXT NOT NULL,
  "userId"      TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "expiresAt"   TIMESTAMP(3) NOT NULL,
  "ipHash"      TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "DemoSession_token_key" ON "DemoSession"("token");

ALTER TABLE "DemoSession"
  ADD CONSTRAINT "DemoSession_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE;
ALTER TABLE "DemoSession"
  ADD CONSTRAINT "DemoSession_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;

CREATE INDEX "DemoSession_expiresAt_idx"          ON "DemoSession"("expiresAt");
CREATE INDEX "DemoSession_ipHash_createdAt_idx"   ON "DemoSession"("ipHash", "createdAt");
