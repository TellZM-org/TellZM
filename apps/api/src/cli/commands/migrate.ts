import { migrateInstallation } from "../../services/migrate-installation.service.js";
import type { Command } from "../command.js";

export const migrateCommand: Command = {
  summary: "Bring the database to the structure of this version",
  usage: `Usage: tellzm migrate

Brings the database to the structure of this version. \`docker compose up\` runs it before TellZM starts.
It changes nothing when the database belongs to a newer version or when an upgrade stopped halfway.`,
  // Its own connection, which keeps the lock, and not the one of the other commands.
  async run() {
    const databaseUrl = process.env["DATABASE_URL"];
    if (!databaseUrl) return { exitCode: 1, stderr: "DATABASE_URL is not set." };
    const { ok, message } = await migrateInstallation({ databaseUrl });
    return { exitCode: ok ? 0 : 1, stderr: message };
  },
};
