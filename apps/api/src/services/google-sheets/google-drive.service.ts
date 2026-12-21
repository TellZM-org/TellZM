/**
 * Google Drive v3 facade — only used to list the user's spreadsheets for the wizard picker.
 */
import type { OAuth2Client } from "google-auth-library";
import type { SpreadsheetSummary } from "@axon/shared-types";
import { getDriveClient } from "./client.js";

const SPREADSHEET_MIME = "application/vnd.google-apps.spreadsheet";

export async function listSpreadsheets(
  oauth2Client: OAuth2Client,
  opts: { q?: string; pageToken?: string; pageSize?: number },
): Promise<{ items: SpreadsheetSummary[]; nextPageToken: string | null }> {
  const drive = getDriveClient(oauth2Client);
  const pageSize = Math.min(opts.pageSize ?? 50, 100);

  const queryParts = [`mimeType='${SPREADSHEET_MIME}'`, "trashed=false"];
  if (opts.q && opts.q.trim().length > 0) {
    const escaped = opts.q.replace(/'/g, "\\'");
    queryParts.push(`name contains '${escaped}'`);
  }

  const res = await drive.files.list({
    q: queryParts.join(" and "),
    pageSize,
    pageToken: opts.pageToken,
    fields: "nextPageToken, files(id, name, modifiedTime, webViewLink)",
    orderBy: "modifiedTime desc",
  });

  const items: SpreadsheetSummary[] = (res.data.files ?? []).map((f) => ({
    id: f.id ?? "",
    name: f.name ?? "Untitled",
    modifiedTime: f.modifiedTime ?? new Date().toISOString(),
    webViewLink: f.webViewLink ?? "",
  }));

  return { items, nextPageToken: res.data.nextPageToken ?? null };
}
