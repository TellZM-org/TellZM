/**
 * Internal print route for form-process instance documents.
 *
 * Used exclusively by the API's `/document.pdf` endpoint, which spawns a
 * Playwright Chromium, navigates it here, and captures the rendered DOM
 * as PDF. NOT linked from any user-facing UI.
 *
 * Auth: relies on a short-lived (60 s) HMAC token minted by the API and
 * passed in `?token=`. We forward that token as `Authorization: Bearer
 * internal:<token>` when fetching the instance — the API auth plugin
 * recognizes the `internal:` prefix and skips Clerk verification.
 *
 * The page is server-rendered (no client hooks at this level) and prints
 * the same `<InstanceDocument>` component that the screen tab uses, so
 * the PDF output is byte-identical to the on-screen preview.
 */

import { InstanceDocument } from "../../../../../src/components/form-process/document/InstanceDocument";
import "../../../../../src/components/form-process/document/instance-document.css";
import { serverApiUrl } from "../../../../../src/lib/api-url";

type SearchParams = { include?: string; token?: string };

export const dynamic = "force-dynamic";

export default async function PrintInstancePage({
  params,
  searchParams,
}: {
  params: Promise<{ instanceId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { instanceId } = await params;
  const sp = await searchParams;
  const include = sp.include === "all-revisions" ? "all-revisions" : "current";
  const token = sp.token;

  // The address of the API as this server sees it, not the one for browsers.
  const apiUrl = serverApiUrl();

  // The token from the API endpoint is already in `internal:<...>` form
  // (mintInternalToken returns it with the prefix). Don't prefix again —
  // a doubled `internal:internal:...` defeats the auth-plugin check.
  const res = await fetch(`${apiUrl}/form-process-instances/${instanceId}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    cache: "no-store",
  });

  if (!res.ok) {
    return (
      <div style={{ padding: "20mm", fontFamily: "Inter, sans-serif" }}>
        <h1>Unable to load instance</h1>
        <p>HTTP {res.status} from {apiUrl}</p>
      </div>
    );
  }

  const json = (await res.json()) as { success: boolean; data: any };
  if (!json.success || !json.data) {
    return (
      <div style={{ padding: "20mm", fontFamily: "Inter, sans-serif" }}>
        <h1>Unable to load instance</h1>
        <p>API returned an unsuccessful response.</p>
      </div>
    );
  }

  const i = json.data;
  // Shape the API payload into what InstanceDocument expects. Mirrors the
  // mapping done in the on-screen tab page.
  const documentInstance = {
    id: i.id,
    templateName: i.templateName,
    masterRecordValues: i.masterRecordValues ?? {},
    masterRecordName: i.masterRecordName ?? null,
    masterFields: i.masterFields ?? [],
    nodes: i.nodes ?? [],
    nodeStates: i.nodeStates ?? [],
    completedNodes: i.completedNodes ?? [],
    transitionLog: i.transitionLog ?? [],
    formsById: i.formsById ?? {},
    submissionsById: i.submissionsById ?? {},
    comments: i.comments ?? [],
    triggeredBy: i.triggeredBy ?? { id: "", name: "Unknown" },
    triggeredAt: i.triggeredAt,
    slaDeadline: i.slaDeadline,
    completedAt: i.completedAt,
    cancelledAt: i.cancelledAt,
    status: i.status,
    workspaceSlug: i.workspaceSlug ?? "",
    workspaceName: i.workspaceName ?? "",
  };

  return (
    <InstanceDocument instance={documentInstance} includeAllRevisions={include === "all-revisions"} />
  );
}
