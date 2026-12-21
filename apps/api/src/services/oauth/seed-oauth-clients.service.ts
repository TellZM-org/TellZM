import type { PrismaClient } from "@prisma/client";

function readUris(envVar: string, fallback: string[]): string[] {
  const raw = process.env[envVar];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The assistants that are known from the start. Others register themselves. */
function builtInClients() {
  return [
    {
      name: "Claude",
      vendor: "claude",
      clientId: "axon_claude_v1",
      redirectUris: readUris("CLAUDE_REDIRECT_URIS", ["https://claude.ai/api/mcp/callback"]),
    },
    {
      name: "ChatGPT",
      vendor: "chatgpt",
      clientId: "axon_chatgpt_v1",
      redirectUris: readUris("CHATGPT_REDIRECT_URIS", ["https://chat.openai.com/api/mcp/callback"]),
    },
  ].map((client) => ({ ...client, isPublic: true, isEnabled: true }));
}

/** Adds the ones that are missing. What an administrator changed or switched off stays as it is. */
export async function addBuiltInOAuthClients(db: PrismaClient): Promise<void> {
  await db.oAuthClient.createMany({ data: builtInClients(), skipDuplicates: true });
}

/** Puts every one back to these values, for the seed script that is run by hand. */
export async function resetBuiltInOAuthClients(db: PrismaClient): Promise<void> {
  for (const { clientId, ...values } of builtInClients()) {
    await db.oAuthClient.upsert({
      where: { clientId },
      update: values,
      create: { clientId, ...values },
    });
  }
}
