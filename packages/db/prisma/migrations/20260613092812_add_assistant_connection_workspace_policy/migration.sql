-- Feature 060 — n8n-nodes-tellzm. AssistantConnection becomes multi-workspace
-- aware. Existing connections are left untouched (NULL policy → legacy
-- single-workspace behavior bound to workspaceId). New connections may
-- specify include/exclude lists + a default policy for future workspaces.
ALTER TABLE "AssistantConnection" ADD COLUMN "workspacePolicyMode" TEXT;
ALTER TABLE "AssistantConnection" ADD COLUMN "workspacePolicyIds" TEXT[] NOT NULL DEFAULT '{}';
