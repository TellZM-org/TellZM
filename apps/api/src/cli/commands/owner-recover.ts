import { parseArgs } from "node:util";
import type { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { ownerRecover } from "../../services/auth/owner-recover.service.js";
import type { Command, CommandResult } from "../command.js";

function redisForCommand(): Redis | null {
  const url = process.env["REDIS_URL"];
  if (!url) return null;
  const redis = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });
  redis.on("error", () => {}); // The command works without it, and must not print it.
  return redis;
}

const USAGE = `Usage: tellzm owner-recover --email <address> [--make-owner [--company <slug>]]

Lets an owner sign in again: prints a link, valid once for one hour, to choose a
new password. Turns the person's two-step sign-in off and ends their sessions.

  --email <address>   the owner's e-mail address
  --make-owner        make this member an owner first, when the owner has left
  --company <slug>    which company, when the person belongs to more than one`;

async function run(db: PrismaClient, args: string[]): Promise<CommandResult> {
  let values: { email?: string; "make-owner"?: boolean; company?: string };
  try {
    ({ values } = parseArgs({
      args,
      options: { email: { type: "string" }, "make-owner": { type: "boolean" }, company: { type: "string" } },
    }));
  } catch (err) {
    return { exitCode: 2, stderr: `${err instanceof Error ? err.message : String(err)}\n\n${USAGE}` };
  }
  if (!values.email) return { exitCode: 2, stderr: `--email is missing.\n\n${USAGE}` };

  const redis = redisForCommand();
  let redisUsable: Redis | null = null;
  if (redis) {
    try {
      await redis.connect();
      redisUsable = redis;
    } catch {
      redis.disconnect();
    }
  }
  try {
    const result = await ownerRecover(
      db,
      {
        email: values.email,
        makeOwner: values["make-owner"] ?? false,
        ...(values.company ? { companySlug: values.company } : {}),
      },
      redisUsable,
    );
    if ("error" in result) return { exitCode: 1, stderr: result.message };
    return finishOk(result);
  } finally {
    redisUsable?.disconnect();
  }
}

function finishOk(result: { resetUrl: string; madeOwnerOf: string | null }): CommandResult {
  return {
    exitCode: 0,
    stdout: result.resetUrl,
    stderr: [
      ...(result.madeOwnerOf ? [`This person is now an owner of ${result.madeOwnerOf}. Other owners keep their role.`] : []),
      "Two-step sign-in is off and all sessions have ended. The link works once, for one hour:",
    ].join("\n"),
  };
}

export const ownerRecoverCommand: Command = { summary: "Let an owner sign in again", usage: USAGE, run };
