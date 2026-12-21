/**
 * Seed script for MCP OAuth clients.
 * Run: npx tsx apps/api/src/scripts/seed-oauth-clients.ts
 *
 * Puts the row of each assistant vendor back to its values. Other redirect URIs:
 *
 *   CLAUDE_REDIRECT_URIS="https://claude.ai/api/mcp/callback,..."
 *   CHATGPT_REDIRECT_URIS="https://chat.openai.com/..."
 */
import { PrismaClient } from "@prisma/client";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { resetBuiltInOAuthClients } from "../services/oauth/seed-oauth-clients.service.js";

const prisma = new PrismaClient();

async function main() {
  await resetBuiltInOAuthClients(prisma);
  console.log("upserted built-in OAuth clients");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => {
    fireAndForget(prisma.$disconnect(), "scripts:disconnect");
  });
