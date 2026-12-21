-- Feature 060 — n8n-nodes-tellzm. Lets a single shared OAuth client accept
-- any n8n self-hosted callback URL without each user pre-registering their
-- callback. Flag-gated; existing strict-match clients are unaffected.
ALTER TABLE "OAuthClient" ADD COLUMN "allowAnyN8nCallback" BOOLEAN NOT NULL DEFAULT false;
