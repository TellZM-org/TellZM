import { parseArgs } from "node:util";
import type { PrismaClient } from "@prisma/client";
import {
  inspectSchedules,
  type ScheduleDeps,
  type ScheduleFinding,
  type ScheduleReport,
} from "../../services/schedules/reconcile.service.js";
import type { Command, CommandResult } from "../command.js";

const USAGE = `Usage: tellzm schedules [--json]

Compares the repeating jobs stored in Redis with those that should exist. Changes nothing.

  --json   print the comparison as JSON`;

const UNREACHABLE =
  "The schedules could not be compared. Most likely Redis or the database cannot be reached. Nothing was changed.";

/** Exit codes: 0 everything is ok, 1 something is not ok or a service cannot be reached, 2 called in a wrong way. */
export async function runSchedules(db: PrismaClient, args: string[], deps: ScheduleDeps = {}): Promise<CommandResult> {
  let values: { json?: boolean };
  try {
    ({ values } = parseArgs({ args, options: { json: { type: "boolean" } } }));
  } catch (err) {
    return { exitCode: 2, stderr: `${messageOf(err)}\n\n${USAGE}` };
  }

  const redisUrl = deps.redisUrl ?? process.env["REDIS_URL"];
  if (!redisUrl) return { exitCode: 1, stderr: "REDIS_URL is not set, so the schedules cannot be compared." };

  let report: ScheduleReport;
  try {
    report = await inspectSchedules(db, { ...deps, redisUrl });
  } catch (err) {
    return { exitCode: 1, stderr: `${UNREACHABLE} (${reasonOf(err)})` };
  }

  const allOk = report.findings.every((finding) => finding.state === "ok");
  const stdout = values.json ? JSON.stringify(report, null, 2) : textOf(report);
  return { exitCode: allOk ? 0 : 1, stdout };
}

function textOf(report: ScheduleReport): string {
  const builtIn = report.findings.filter((finding) => finding.source.kind === "built-in").length;
  const sheets = report.findings.filter((finding) => finding.source.kind === "google-sheets").length;
  const shown = report.findings.filter((finding) => finding.state !== "ok");
  const { counts } = report;

  const lines = [`${builtIn} built-in schedules, ${sheets} Google Sheets syncs`, ""];
  if (shown.length > 0) lines.push(...table(shown.map(rowOf)), "");
  lines.push(
    `${counts.ok} ok, ${counts.incomplete} incomplete, ${counts.missing} missing, ${counts.unexpected} unexpected, ${counts.failed} failed`,
  );
  return lines.join("\n");
}

function rowOf(finding: ScheduleFinding): string[] {
  return [finding.state, finding.queue, finding.name, timingOf(finding), detailOf(finding)];
}

function timingOf(finding: ScheduleFinding): string {
  const { timing } = finding;
  if (!timing) return "";
  if ("pattern" in timing) return `pattern ${timing.pattern}`;
  return `every ${everyOf(timing.every)}`;
}

function everyOf(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms % 1000 === 0) return `${ms / 1000} s`;
  return `${ms} ms`;
}

function detailOf(finding: ScheduleFinding): string {
  if (finding.state === "failed" && finding.message) return finding.message;
  const parts: string[] = [];
  if (finding.source.kind === "google-sheets") parts.push(`sync ${finding.source.mappingId}`);
  if (finding.nextRun) parts.push(`next run ${finding.nextRun.slice(0, 16).replace("T", " ")} UTC`);
  return parts.join("  ");
}

/** Pads every column but the last to its widest cell. */
function table(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row
      .map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i] ?? 0) : cell))
      .join("  ")
      .trimEnd(),
  );
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The code or the kind of the error, never its text: that can hold the address or the password of a service. */
function reasonOf(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  if ("code" in err && typeof err.code === "string") return err.code;
  if ("errorCode" in err && typeof err.errorCode === "string") return err.errorCode;
  return err.name;
}

export const schedulesCommand: Command = {
  summary: "Compare the repeating jobs with their schedules",
  usage: USAGE,
  run: (db, args) => runSchedules(db, args),
};
