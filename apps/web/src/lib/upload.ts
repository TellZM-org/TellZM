/**
 * Workspace file upload — the one place that talks to
 * `POST /workspaces/:id/uploads`, shared by the media cell and the rich-text
 * editor so both report failures the same way.
 *
 * The error wording matters here. When a corporate proxy (Netskope, Zscaler,
 * and friends) applies a DLP rule to file uploads, it answers the POST itself
 * with a 403 that carries no CORS headers. The browser refuses to expose that
 * response to JS and `fetch` rejects with a bare "Failed to fetch" — so the
 * user sees a generic failure for something no amount of retrying will fix.
 * We can't read the status, but a rejected fetch on a request the server never
 * logged means the request died in transit, and naming that saves the next
 * person the network-capture archaeology it cost us on 2026-07-28.
 */

import { API_URL, getAuthHeader } from "./api-client";
import { notifyPlanLimitFromApi } from "@edition/client-events";
import { reportWorkRefusal } from "./work-refusal";

export type UploadedFile = {
  attachmentId: string;
  url: string;
  filename: string;
  sizeBytes: number;
  mimeType: string;
};

export type UploadOutcome = { data: UploadedFile } | { error: string };

const BLOCKED_BY_NETWORK =
  "Upload blocked by your network. A proxy or VPN is stopping file uploads to this site — try a different network, or ask IT to allow uploads to this domain.";

const OFFLINE = "You appear to be offline — the file never left your device.";

export async function uploadWorkspaceFile(
  workspaceId: string,
  file: File,
): Promise<UploadOutcome> {
  const form = new FormData();
  form.append("file", file);

  const headers: Record<string, string> = {};
  try {
    const auth = await getAuthHeader();
    if (auth) headers.Authorization = auth;
  } catch {
    return { error: "Your session expired — reload the page and try again." };
  }

  let resp: Response;
  try {
    resp = await fetch(`${API_URL}/workspaces/${workspaceId}/uploads`, {
      method: "POST",
      body: form,
      headers,
    });
  } catch {
    // fetch only rejects when no usable response came back at all: offline,
    // DNS/TLS failure, or an intercepting proxy replying without CORS headers.
    // The browser hides which on purpose, so describe the common cause.
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { error: OFFLINE };
    }
    return { error: BLOCKED_BY_NETWORK };
  }

  if (!resp.ok) {
    // Our API always answers with { success, error: { message } }. Anything
    // else on an error status came from something in front of it.
    try {
      const json = await resp.json();
      const code = json?.error?.code;
      const message = json?.error?.message;
      if (typeof code === "string" && typeof message === "string") {
        notifyPlanLimitFromApi(code, message, json?.error?.details);
        reportWorkRefusal(message);
      }
      if (typeof message === "string" && message) return { error: message };
    } catch {
      /* not our envelope — fall through */
    }
    if (resp.status === 403) return { error: BLOCKED_BY_NETWORK };
    return { error: `Upload failed (${resp.status}).` };
  }

  const json = await resp.json();
  if (!json?.success || !json.data) return { error: "Upload failed." };
  return {
    data: {
      attachmentId: json.data.id,
      url: json.data.url,
      filename: json.data.name,
      sizeBytes: json.data.sizeBytes,
      mimeType: json.data.mimeType,
    },
  };
}
