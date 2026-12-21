import type { PrismaClient } from "@prisma/client";

/** Only the result itself goes to stdout, so that a script can use it; words go to stderr. */
export type CommandResult = { exitCode: 0 | 1 | 2; stdout?: string; stderr?: string };

export type Command = {
  summary: string;
  usage: string;
  run: (db: PrismaClient, args: string[]) => Promise<CommandResult>;
};
