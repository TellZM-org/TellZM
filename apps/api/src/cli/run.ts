import type { PrismaClient } from "@prisma/client";
import type { Command, CommandResult } from "./command.js";
import { migrateCommand } from "./commands/migrate.js";
import { ownerRecoverCommand } from "./commands/owner-recover.js";
import { schedulesCommand } from "./commands/schedules.js";
import { setupCodeCommand } from "./commands/setup-code.js";
import { versionCommand } from "./commands/version.js";

const COMMANDS: Record<string, Command> = {
  migrate: migrateCommand,
  "owner-recover": ownerRecoverCommand,
  schedules: schedulesCommand,
  "setup-code": setupCodeCommand,
  version: versionCommand,
};

const USAGE = `Usage: tellzm <command> [options]

${Object.entries(COMMANDS)
  .map(([name, command]) => `  ${name.padEnd(16)}${command.summary}`)
  .join("\n")}

tellzm <command> --help explains one command.`;

const isHelp = (arg: string | undefined): boolean => arg === "--help" || arg === "-h";

/** Exit codes: 0 done, 1 refused or failed, 2 called in a wrong way. */
export async function runCli(db: PrismaClient, argv: string[]): Promise<CommandResult> {
  const [name, ...args] = argv;
  if (isHelp(name)) return { exitCode: 0, stdout: USAGE };
  if (!name) return { exitCode: 2, stderr: USAGE };
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) return { exitCode: 2, stderr: `Unknown command: ${name}\n\n${USAGE}` };
  if (args.some(isHelp)) return { exitCode: 0, stdout: command.usage };
  return command.run(db, args);
}
