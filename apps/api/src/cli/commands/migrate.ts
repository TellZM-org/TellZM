import { checkInstallation, migrateInstallation } from "../../services/migrate-installation.service.js";
import type { Command } from "../command.js";

const USAGE = `Usage: tellzm migrate [--check]

Brings the database to the structure of this version. \`docker compose up\` runs it before TellZM starts.
It changes nothing when the database belongs to a newer version or when an upgrade stopped halfway.
It also stops when people would lose projects by the upgrade, and lists them. PROJECT_LIMITS_CONFIRMED=true in .env lets it go on.

  --check   Only print the people who would lose projects. Changes nothing.`;

export const migrateCommand: Command = {
  summary: "Bring the database to the structure of this version",
  usage: USAGE,
  // Its own connection, which keeps the lock, and not the one of the other commands.
  async run(_db, args) {
    const unknown = args.find((arg) => arg !== "--check");
    if (unknown !== undefined) return { exitCode: 2, stderr: `Unknown option: ${unknown}\n\n${USAGE}` };
    const databaseUrl = process.env["DATABASE_URL"];
    if (!databaseUrl) return { exitCode: 1, stderr: "DATABASE_URL is not set." };
    if (args.includes("--check")) {
      const { ok, message } = await checkInstallation(databaseUrl);
      return ok ? { exitCode: 0, stdout: message } : { exitCode: 1, stderr: message };
    }
    const projectLimitsConfirmed = process.env["PROJECT_LIMITS_CONFIRMED"]?.trim().toLowerCase() === "true";
    const { ok, message } = await migrateInstallation({ databaseUrl, projectLimitsConfirmed });
    return { exitCode: ok ? 0 : 1, stderr: message };
  },
};
