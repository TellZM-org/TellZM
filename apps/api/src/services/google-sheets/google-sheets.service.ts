/**
 * Thin wrapper around the Google Sheets v4 API.
 *
 * Every function takes an OAuth2 client + typed params and returns a typed result.
 * Handles 429 with 3-attempt exponential backoff (500ms → 1s → 2s). Never catches
 * auth errors — those bubble up to the worker job handler.
 */
import type { OAuth2Client } from "google-auth-library";
import type { TabSummary } from "@axon/shared-types";
import { getSheetsClient } from "./client.js";

export class RateLimitedError extends Error {
  constructor() {
    super("Google API rate limit exceeded after retries");
    this.name = "RateLimitedError";
  }
}

const RETRY_DELAYS = [500, 1000, 2000];

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = (err as { code?: number; status?: number })?.code ??
        (err as { code?: number; status?: number })?.status;
      if (status !== 429) throw err;
      if (attempt < RETRY_DELAYS.length) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      }
    }
  }
  throw new RateLimitedError();
}

export async function listTabs(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
): Promise<{ spreadsheetName: string; tabs: TabSummary[] }> {
  const sheets = getSheetsClient(oauth2Client);
  const res = await withRetry(() =>
    sheets.spreadsheets.get({
      spreadsheetId,
      fields: "properties(title),sheets(properties(sheetId,title,gridProperties))",
    }),
  );
  const spreadsheetName = res.data.properties?.title ?? "Untitled";
  const tabs: TabSummary[] = (res.data.sheets ?? []).map((s) => ({
    sheetId: s.properties?.sheetId ?? 0,
    title: s.properties?.title ?? "Untitled",
    rowCount: s.properties?.gridProperties?.rowCount ?? 0,
    columnCount: s.properties?.gridProperties?.columnCount ?? 0,
  }));
  return { spreadsheetName, tabs };
}

export async function readValues(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  range: string,
): Promise<string[][]> {
  const sheets = getSheetsClient(oauth2Client);
  const res = await withRetry(() =>
    sheets.spreadsheets.values.get({
      spreadsheetId,
      range,
      valueRenderOption: "UNFORMATTED_VALUE",
      dateTimeRenderOption: "FORMATTED_STRING",
    }),
  );
  return (res.data.values ?? []) as string[][];
}

/** Read the entire grid of a tab by title. First row is headers. */
export async function readTab(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  tabTitle: string,
  maxRows: number,
): Promise<{ headers: string[]; rows: string[][] }> {
  const range = `'${tabTitle.replace(/'/g, "''")}'!A1:ZZ${maxRows + 1}`;
  const values = await readValues(oauth2Client, spreadsheetId, range);
  if (values.length === 0) return { headers: [], rows: [] };
  const [headers, ...rows] = values;
  return { headers: headers ?? [], rows: rows };
}

export async function writeValues(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  range: string,
  values: (string | number | boolean | null)[][],
): Promise<void> {
  const sheets = getSheetsClient(oauth2Client);
  await withRetry(() =>
    sheets.spreadsheets.values.update({
      spreadsheetId,
      range,
      valueInputOption: "RAW",
      requestBody: { values },
    }),
  );
}

export async function batchUpdateValues(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  updates: Array<{ range: string; values: (string | number | boolean | null)[][] }>,
): Promise<void> {
  if (updates.length === 0) return;
  const sheets = getSheetsClient(oauth2Client);
  await withRetry(() =>
    sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: updates.map((u) => ({ range: u.range, values: u.values })),
      },
    }),
  );
}

export async function appendValues(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  range: string,
  values: (string | number | boolean | null)[][],
): Promise<void> {
  if (values.length === 0) return;
  const sheets = getSheetsClient(oauth2Client);
  await withRetry(() =>
    sheets.spreadsheets.values.append({
      spreadsheetId,
      range,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values },
    }),
  );
}

export async function addTab(
  oauth2Client: OAuth2Client,
  spreadsheetId: string,
  title: string,
): Promise<TabSummary> {
  const sheets = getSheetsClient(oauth2Client);
  const res = await withRetry(() =>
    sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [{ addSheet: { properties: { title } } }],
      },
    }),
  );
  const added = res.data.replies?.[0]?.addSheet?.properties;
  return {
    sheetId: added?.sheetId ?? 0,
    title: added?.title ?? title,
    rowCount: added?.gridProperties?.rowCount ?? 1000,
    columnCount: added?.gridProperties?.columnCount ?? 26,
  };
}

/** Convert a 0-indexed column number to A1 notation (0 → A, 25 → Z, 26 → AA). */
export function columnIndexToLetter(index: number): string {
  let n = index;
  let result = "";
  while (n >= 0) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}
