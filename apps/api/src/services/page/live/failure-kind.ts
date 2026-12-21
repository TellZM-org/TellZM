/**
 * Whether a database failure will pass if tried again (spec 079, fix round 3 of phases 10-11, R3). A live document
 * that cannot store or keep what it holds waits and tries again only for a failure that can pass (the connection, a
 * timeout, a lock); one that cannot (the data itself is refused, a foreign key, a constraint) must not hold the
 * page for ever: the caller resets it (what could not be kept is reported as "lost").
 */
import { Prisma } from "@prisma/client";

/** Prisma request codes about the data, not the connection: trying again gives the same answer. */
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  "P2000", // value too long
  "P2003", // foreign key
  "P2004", // constraint
  "P2005", // invalid value for the field
  "P2006", // invalid value
  "P2007", // data validation
  "P2009", // query validation
  "P2011", // null constraint
  "P2012", // missing required value
  "P2019", // input error
  "P2020", // value out of range
  "P2023", // inconsistent column data
]);

/** A data exception (SQLSTATE class 22: invalid text, an untranslatable character): the value itself is refused. */
const isDataException = (sqlstate: unknown): boolean => typeof sqlstate === "string" && /^22[0-9A-Z]{3}$/.test(sqlstate);

/**
 * The SQLSTATE field of the database error an unrecognised failure prints (`PostgresError { code: "40P01", … }`).
 * Only that field: the rest of the message is the database's own words, which name process and transaction ids
 * ("waits for ShareLock on transaction 22052"), and quotes inside them are escaped, so they cannot spell the field.
 */
const PRINTED_SQLSTATE = /PostgresError\s*\{\s*code:\s*"([0-9A-Z]{5})"/;

/**
 * Only the SQLSTATE decides for a database error (fix round 4, item 1), never a token found in its message: a
 * failure that can pass taken for one that cannot resets the page and loses what was typed, so every doubt is
 * "can pass".
 */
export function isPermanentFailure(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientValidationError) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (PERMANENT_CODES.has(err.code)) return true;
    // A raw query: the database's SQLSTATE is `meta.code`.
    return err.code === "P2010" && isDataException(err.meta?.["code"]);
  }
  if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    return isDataException(PRINTED_SQLSTATE.exec(err.message)?.[1]);
  }
  return false;
}
