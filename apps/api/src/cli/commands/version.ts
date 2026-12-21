import type { PrismaClient } from "@prisma/client";
import { packageVersion } from "../../lib/version.js";
import type { Command, CommandResult } from "../command.js";

const USAGE = "Usage: tellzm version";

async function run(_db: PrismaClient): Promise<CommandResult> {
  return { exitCode: 0, stdout: packageVersion() };
}

export const versionCommand: Command = { summary: "Print the version of TellZM", usage: USAGE, run };
