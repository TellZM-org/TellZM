import type { PrismaClient } from "@prisma/client";
import { appUrl } from "../../lib/public-urls.js";
import { rotateSetupCode } from "../../services/setup-code.service.js";
import type { Command, CommandResult } from "../command.js";

const USAGE = `Usage: tellzm setup-code

Makes and prints a new setup code while the installation is not set up yet. The
codes before it stop working.`;

async function run(db: PrismaClient): Promise<CommandResult> {
  const result = await rotateSetupCode(db);
  if ("done" in result) {
    return { exitCode: 1, stderr: "This installation is already set up." };
  }
  return {
    exitCode: 0,
    stdout: result.code,
    stderr: `Open ${appUrl()}/setup and enter this code. Earlier codes no longer work.`,
  };
}

export const setupCodeCommand: Command = { summary: "Make a new setup code", usage: USAGE, run };
