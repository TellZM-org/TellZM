/**
 * Spec 079, fix round 4 of phases 10-11, item 1: a database failure is one that will not pass only by its SQLSTATE
 * field (class 22), never by a token found somewhere in its message. A transient failure taken for a permanent one
 * resets the page and loses what was typed.
 *
 * The errors below have the shape PostgreSQL 15 and Prisma 5.22 gave on a real database (a throwaway container;
 * the probe is named in the round's report): the same statements, the message of each copied.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { isPermanentFailure } from "../failure-kind.js";

const clientVersion = "5.22.0";

/** A raw query's failure: Prisma code P2010, the database's SQLSTATE in `meta.code`. */
function rawFailure(sqlstate: string, databaseMessage: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `\nInvalid \`prisma.$executeRawUnsafe()\` invocation:\n\n\nRaw query failed. Code: \`${sqlstate}\`. Message: \`${databaseMessage}\``,
    { code: "P2010", clientVersion, meta: { code: sqlstate, message: databaseMessage } },
  );
}

/** A model query's failure Prisma has no code for: the connector's error printed in the message. */
function unrecognisedFailure(fields: { code: string; message: string; severity?: string; detail?: string; hint?: string }): Prisma.PrismaClientUnknownRequestError {
  const some = (value: string | undefined): string => (value === undefined ? "None" : `Some(${JSON.stringify(value)})`);
  return new Prisma.PrismaClientUnknownRequestError(
    "\nInvalid `prisma.pageBlock.update()` invocation:\n\n\nError occurred during query execution:\n" +
      `ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: ${JSON.stringify(fields.code)}, ` +
      `message: ${JSON.stringify(fields.message)}, severity: ${JSON.stringify(fields.severity ?? "ERROR")}, detail: ${some(fields.detail)}, column: None, hint: ${some(fields.hint)} }), transient: false })`,
    { clientVersion },
  );
}

// Transaction ids of five digits starting with 22, as on any database that has run for a while.
const DEADLOCK_DETAIL =
  "Process 94 waits for ShareLock on transaction 22052; blocked by process 95.\nProcess 95 waits for ShareLock on transaction 22051; blocked by process 94.";
const DEADLOCK_HINT = "See server log for query details.";

describe("isPermanentFailure: failures that can pass", () => {
  it("a deadlock (40P01) whose detail names transaction 22052, from a raw query", () => {
    const err = rawFailure("40P01", `ERROR: deadlock detected\nDETAIL: ${DEADLOCK_DETAIL}\nHINT: ${DEADLOCK_HINT}`);
    expect(err.message).toContain("22052");
    expect(isPermanentFailure(err)).toBe(false);
  });

  it("a deadlock (40P01) whose detail names transaction 22052, from a model query (unrecognised)", () => {
    const err = unrecognisedFailure({ code: "40P01", message: "deadlock detected", detail: DEADLOCK_DETAIL, hint: DEADLOCK_HINT });
    expect(err.message).toContain("22052");
    expect(isPermanentFailure(err)).toBe(false);
  });

  it.each([
    ["57014 statement timeout", "57014", "canceling statement due to statement timeout", "ERROR"],
    ["55P03 lock timeout", "55P03", "canceling statement due to lock timeout", "ERROR"],
    ["57P01 connection terminated", "57P01", "terminating connection due to administrator command", "FATAL"],
  ])("%s, in both shapes", (_label, sqlstate, message, severity) => {
    expect(isPermanentFailure(rawFailure(sqlstate, `${severity}: ${message}`))).toBe(false);
    expect(isPermanentFailure(unrecognisedFailure({ code: sqlstate, message, severity }))).toBe(false);
  });

  it("P2034 (a write conflict or a deadlock inside a transaction)", () => {
    const err = new Prisma.PrismaClientKnownRequestError("Transaction failed due to a write conflict or a deadlock. Please retry your transaction", {
      code: "P2034",
      clientVersion,
    });
    expect(isPermanentFailure(err)).toBe(false);
  });

  it("a failure that only quotes data-exception words or codes in its text", () => {
    // The text of another failure, with everything the old search looked for, and a SQLSTATE that can pass.
    const quoted = 'while locking tuple in relation "PageBlock": invalid input syntax, invalid byte sequence, code: "22P02", 22021';
    expect(isPermanentFailure(rawFailure("40001", `ERROR: could not serialize access due to concurrent update\nDETAIL: ${quoted}`))).toBe(false);
    expect(isPermanentFailure(unrecognisedFailure({ code: "40001", message: "could not serialize access due to concurrent update", detail: quoted }))).toBe(false);
  });

  it("a raw query failure with no SQLSTATE field", () => {
    const err = new Prisma.PrismaClientKnownRequestError("Raw query failed. Code: `22P02`. Message: `ERROR: invalid input syntax`", { code: "P2010", clientVersion });
    expect(isPermanentFailure(err)).toBe(false);
    const odd = new Prisma.PrismaClientKnownRequestError("Raw query failed.", { code: "P2010", clientVersion, meta: { code: 22021 } });
    expect(isPermanentFailure(odd)).toBe(false);
  });

  it("an error that is not Prisma's", () => {
    expect(isPermanentFailure(new Error('PostgresError { code: "22P02" }'))).toBe(false);
  });
});

describe("isPermanentFailure: failures that will not pass", () => {
  it.each([
    ["22P02", "invalid input syntax for type integer: \"x\"", undefined],
    ["22021", "invalid byte sequence for encoding \"UTF8\": 0x00", undefined],
    ["22P05", "unsupported Unicode escape sequence", "\\u0000 cannot be converted to text."],
  ])("a data exception %s, in both shapes", (sqlstate, message, detail) => {
    expect(isPermanentFailure(rawFailure(sqlstate, `ERROR: ${message}`))).toBe(true);
    expect(isPermanentFailure(unrecognisedFailure({ code: sqlstate, message, detail }))).toBe(true);
  });

  it("the request codes about the data, and a validation error, as before", () => {
    expect(isPermanentFailure(new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", { code: "P2003", clientVersion }))).toBe(true);
    expect(isPermanentFailure(new Prisma.PrismaClientValidationError("Argument `content` is missing.", { clientVersion }))).toBe(true);
  });
});
