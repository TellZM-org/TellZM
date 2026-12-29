"use client";

import { useState } from "react";
import {
  Copy,
  Check,
  Trash2,
  Power,
  KeyRound,
  ShieldCheck,
  BarChart3,
  Pencil,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import type { DataTableApiDTO } from "@axon/shared-types";
import {
  useUpdateDataTableApi,
  useDeleteDataTableApi,
  useTakeOverDataTableApi,
  useDataTableApiKeys,
  useIssueApiKey,
  useRevokeApiKey,
  useDataTableApiUsage,
  usePurgeDataTableApiCache,
} from "../../hooks/useDataTableApis";
import { errorText } from "../../lib/api-client";
import { ViewOnlyNotice } from "../ui/ViewOnlyNotice";
import { useBaseTable } from "../../hooks/useBaseTables";
import { EditApiModal } from "./EditApiModal";
import { ApiInsightsSection } from "./ApiInsightsSection";

type ApiManagePanelProps = {
  api: DataTableApiDTO;
  /** Current caller's user id — used only to label "You" vs. the creator's name. */
  currentUserId?: string;
  onDeleted?: () => void;
  /** Why this person may not change the endpoint; nothing = they may. */
  refusal?: string;
  /** An owner or admin takes over an endpoint that stopped. */
  mayTakeOver?: boolean;
};

/**
 * Feature 069 US4 — the trust + safety layer: edit/disable/delete an
 * endpoint, and rotate/revoke its API key. The server enforces owner-or-admin
 * (VR-6) on every action here — a caller who isn't allowed sees the mutation
 * fail with a 403 and gets a toast-free inline error, since a plain
 * table-accessor with neither role should never reach this panel in the
 * first place (the caller decides whether to render it).
 */
export function ApiManagePanel({ api, currentUserId, onDeleted, refusal, mayTakeOver = false }: ApiManagePanelProps) {
  const [name, setName] = useState(api.name);
  const [description, setDescription] = useState(api.description ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState("");
  const [issuedSecret, setIssuedSecret] = useState<{
    keyId: string;
    secret: string;
    name: string | null;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null);

  const [urlCopied, setUrlCopied] = useState(false);
  const [rateLimitInput, setRateLimitInput] = useState(
    api.rateLimitPerMin != null ? String(api.rateLimitPerMin) : "",
  );
  const [edgeCacheInput, setEdgeCacheInput] = useState(
    api.edgeCacheSeconds != null ? String(api.edgeCacheSeconds) : "0",
  );
  const [allowedIps, setAllowedIps] = useState<string[]>(api.allowlistIps ?? []);
  const [newAllowedIp, setNewAllowedIp] = useState("");
  const updateApi = useUpdateDataTableApi(api.tableId);
  const deleteApi = useDeleteDataTableApi(api.tableId);
  const takeOver = useTakeOverDataTableApi();
  const purgeCache = usePurgeDataTableApiCache();
  const recordsUrl = api.endpointUrl; // already the full …/data-apis/<token>/records URL

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(recordsUrl);
      setUrlCopied(true);
      setTimeout(() => setUrlCopied(false), 1500);
    } catch {
      /* clipboard blocked — the link is still shown for manual copy */
    }
  }

  async function handlePurgeCache() {
    setError(null);
    try {
      await purgeCache.mutateAsync(api.id);
    } catch (err) {
      setError(errorText(err, "Failed to purge cache."));
    }
  }

  async function handleSaveEdgeCache() {
    setError(null);
    const trimmed = edgeCacheInput.trim();
    const n = trimmed === "" ? 0 : Number(trimmed);
    if (!Number.isInteger(n) || n < 0 || n > 600) {
      setError("Edge cache must be an integer from 0 (off) to 600 seconds.");
      return;
    }
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: { edgeCacheSeconds: n === 0 ? 0 : n },
      });
    } catch (err) {
      setError(errorText(err, "Failed to save edge cache."));
    }
  }

  async function handleSaveRateLimit() {
    setError(null);
    const trimmed = rateLimitInput.trim();
    if (trimmed !== "") {
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 1) {
        setError("Rate limit must be a positive integer.");
        return;
      }
      if (n > 10_000_000) {
        setError("Rate limit is too large (max 10,000,000 reads/min). Leave blank for the default.");
        return;
      }
    }
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: {
          rateLimitPerMin: trimmed === "" ? null : Number(trimmed),
        },
      });
    } catch (err) {
      setError(errorText(err, "Failed to save the rate limit."));
    }
  }

  async function handleSaveAllowlist() {
    setError(null);
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: {
          allowlistIps: allowedIps.length > 0 ? allowedIps : null,
        },
      });
    } catch (err) {
      setError(errorText(err, "Failed to update allowed IPs."));
    }
  }

  function addAllowedIp() {
    const trimmed = newAllowedIp.trim();
    if (!trimmed) return;
    if (allowedIps.includes(trimmed)) {
      setNewAllowedIp("");
      return;
    }
    setAllowedIps((prev) => [...prev, trimmed]);
    setNewAllowedIp("");
  }

  function removeAllowedIp(ip: string) {
    setAllowedIps((prev) => prev.filter((entry) => entry !== ip));
  }

  const allowlistDirty =
    JSON.stringify(allowedIps) !== JSON.stringify(api.allowlistIps ?? []);
  const isAuthenticated = api.accessMode === "authenticated";
  const activeKeys = useDataTableApiKeys(api.id, isAuthenticated && refusal === undefined);
  const issueKey = useIssueApiKey(api.id);
  const revokeKey = useRevokeApiKey();
  const usage = useDataTableApiUsage(api.id);
  const table = useBaseTable(api.tableId);

  const writeOps = api.writeOperations ?? [];
  const writableIds = api.writableFieldIds ?? [];
  const writableFieldNames = (table.data?.fields ?? [])
    .filter((f) => writableIds.includes(f.id))
    .map((f) => f.name);

  const isOwner = currentUserId != null && currentUserId === api.createdBy.id;
  const nameDirty = name.trim() !== api.name;
  const descriptionDirty = description.trim() !== (api.description ?? "");

  async function handleToggleStatus() {
    setError(null);
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: { status: api.status === "active" ? "disabled" : "active" },
      });
    } catch (err) {
      setError(errorText(err, "Failed to update status."));
    }
  }

  async function handleSaveConfig() {
    setError(null);
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: {
          ...(nameDirty ? { name: name.trim() } : {}),
          ...(descriptionDirty ? { description: description.trim() } : {}),
        },
      });
    } catch (err) {
      setError(errorText(err, "Failed to save changes."));
    }
  }

  async function handleTakeOver() {
    if (!confirm(`Take over "${api.name}"?\n\nIt writes again, in your name.`)) return;
    setError(null);
    try {
      await takeOver.mutateAsync(api.id);
    } catch (err) {
      setError(errorText(err, "Failed to take over the endpoint."));
    }
  }

  async function handleDelete() {
    setError(null);
    try {
      await deleteApi.mutateAsync(api.id);
      onDeleted?.();
    } catch (err) {
      setError(errorText(err, "Failed to delete endpoint."));
    }
  }

  async function handleIssueKey() {
    setError(null);
    try {
      const result = await issueKey.mutateAsync(
        newKeyName.trim() ? { name: newKeyName.trim() } : {},
      );
      setIssuedSecret({ keyId: result.keyId, secret: result.secret, name: result.name });
      setNewKeyName("");
    } catch (err) {
      setError(errorText(err, "Failed to issue a key."));
    }
  }

  async function handleRevoke(keyId: string) {
    setError(null);
    setRevokingKeyId(keyId);
    try {
      await revokeKey.mutateAsync({ apiId: api.id, keyId });
      if (issuedSecret?.keyId === keyId) setIssuedSecret(null);
    } catch (err) {
      setError(errorText(err, "Failed to revoke the key."));
    } finally {
      setRevokingKeyId(null);
    }
  }

  async function copySecret() {
    if (!issuedSecret) return;
    try {
      await navigator.clipboard.writeText(issuedSecret.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-5">
      {error && (
        <p className="text-sm text-danger bg-danger/10 border border-danger/20 rounded-md px-3 py-2">
          {error}
        </p>
      )}

      {refusal !== undefined && <ViewOnlyNotice what="endpoint" reason={refusal} />}

      {api.stopped && (
        <div className="flex items-center justify-between gap-3 text-xs text-warning bg-warning/10 border border-warning/20 rounded-md px-3 py-2">
          <p>{api.stopped.message} It writes nothing.</p>
          {mayTakeOver && (
            <button
              type="button"
              onClick={() => void handleTakeOver()}
              disabled={takeOver.isPending}
              className="shrink-0 px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              Take over
            </button>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full ${
                api.status === "active"
                  ? "bg-success/10 text-success"
                  : "bg-text-muted/10 text-text-muted"
              }`}
            >
              {api.status === "active" ? "Active" : "Disabled"}
            </span>
            {api.disabledReason && api.status === "disabled" && (
              <span className="text-xs text-text-muted">
                (
                {api.disabledReason === "access_lost"
                  ? "creator lost table access"
                  : api.disabledReason === "table_deleted"
                    ? "table was deleted"
                    : "disabled by owner"}
                )
              </span>
            )}
            {isOwner && <span className="text-xs text-text-muted">You created this</span>}
          </div>
          <p className="text-xs text-text-muted truncate">
            Created by {api.createdBy.name} · {new Date(api.createdAt).toLocaleDateString()}
          </p>
        </div>
        {refusal === undefined && <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
          >
            <Pencil size={14} />
            Edit
          </button>
          <button
            type="button"
            onClick={handleToggleStatus}
            disabled={updateApi.isPending}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50"
          >
            <Power size={14} />
            {api.status === "active" ? "Disable" : "Enable"}
          </button>
        </div>}
      </div>

      <EditApiModal open={editOpen} onOpenChange={setEditOpen} api={api} />

      {api.accessMode === "public" && !api.publicAcknowledged && (
        <p className="text-xs text-warning bg-warning/10 border border-warning/20 rounded-md px-3 py-2">
          This endpoint is set to public but has not been acknowledged, so it
          is not reachable. Editing accessMode again with acknowledgement
          required makes it live.
        </p>
      )}

      {/* Endpoint link + cache controls */}
      <div className="rounded-md border border-border bg-surface-2/40 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-text-muted uppercase tracking-wider">Endpoint</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={copyUrl}
              className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
            >
              {urlCopied ? <Check size={12} /> : <Copy size={12} />} {urlCopied ? "Copied" : "Copy"}
            </button>
            <a
              href={recordsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 px-2 py-1 text-xs text-accent hover:text-accent-hover border border-border rounded-md hover:bg-surface-2 no-underline transition-colors"
            >
              <ExternalLink size={12} /> Open
            </a>
          </div>
        </div>
        <code className="block w-full text-[11px] text-text bg-bg border border-border rounded px-2 py-1.5 break-all">
          {recordsUrl}
        </code>
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-text-muted">
            {api.cacheTtlSeconds > 0
              ? `Cached for ${Math.round(api.cacheTtlSeconds / 60)} min`
              : "Caching off"}
            {api.cachePurgedAt
              ? ` · last purged ${new Date(api.cachePurgedAt).toLocaleString()}`
              : ""}
          </span>
          {api.cacheTtlSeconds > 0 && refusal === undefined && (
            <button
              type="button"
              onClick={handlePurgeCache}
              disabled={purgeCache.isPending}
              className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50"
            >
              <RefreshCw size={12} className={purgeCache.isPending ? "animate-spin" : ""} /> Purge cache
            </button>
          )}
        </div>
        <fieldset disabled={refusal !== undefined} className="m-0 min-w-0 space-y-2 border-0 p-0">
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
          <label htmlFor="dtam-rate-limit" className="text-xs text-text-muted">
            Rate limit (reads/min)
          </label>
          <input
            id="dtam-rate-limit"
            type="number"
            min={1}
            placeholder="default"
            value={rateLimitInput}
            onChange={(e) => setRateLimitInput(e.target.value)}
            aria-describedby="dtam-rate-limit-hint"
            className="w-24 px-2 py-1 text-xs bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent"
          />
          <button
            type="button"
            onClick={() => void handleSaveRateLimit()}
            disabled={updateApi.isPending}
            className="px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            Save limit
          </button>
          <span id="dtam-rate-limit-hint" className="text-xs text-text-muted">
            {api.rateLimitPerMin != null
              ? `Effective: ${api.rateLimitPerMin} reads/min`
              : "default: 60 public / 300 authenticated"}
          </span>
        </div>
        <div className="flex flex-col gap-1.5 pt-2 border-t border-border/60">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="dtam-edge-cache" className="text-xs text-text-muted">
              Edge cache (CDN, seconds)
            </label>
            <input
              id="dtam-edge-cache"
              type="number"
              min={0}
              max={600}
              disabled={isAuthenticated}
              value={edgeCacheInput}
              onChange={(e) => setEdgeCacheInput(e.target.value)}
              aria-describedby="dtam-edge-cache-hint"
              className="w-24 px-2 py-1 text-xs bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => void handleSaveEdgeCache()}
              disabled={updateApi.isPending || isAuthenticated}
              className="px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              Save edge cache
            </button>
          </div>
          <p id="dtam-edge-cache-hint" className="text-xs text-text-muted">
            {isAuthenticated
              ? "Edge caching applies only to public endpoints — authenticated reads are never cached at the CDN."
              : api.edgeCacheSeconds != null && api.edgeCacheSeconds > 0
                ? `Public read responses may be cached at the CDN for up to ${api.edgeCacheSeconds}s. Writes do not purge the edge until TTL expires.`
                : "0 = off. When enabled (max 600s), public GET responses can be cached at Cloudflare; bounded staleness until expiry."}
          </p>
        </div>
        <div className="flex flex-col gap-2 pt-2 border-t border-border/60">
          <label htmlFor="dtam-allowed-ip" className="text-xs text-text-muted">
            Allowed IPs (empty = unrestricted)
          </label>
          {allowedIps.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Allowed client IPs">
              {allowedIps.map((ip) => (
                <li key={ip}>
                  <span className="inline-flex items-center gap-1 text-xs bg-surface-2 border border-border rounded-full pl-2 pr-1 py-0.5 font-mono text-text">
                    {ip}
                    <button
                      type="button"
                      onClick={() => removeAllowedIp(ip)}
                      className="p-0.5 rounded-full text-text-muted hover:text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                      aria-label={`Remove ${ip}`}
                    >
                      ×
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-text-muted">Any client IP can call this endpoint.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="dtam-allowed-ip"
              type="text"
              value={newAllowedIp}
              onChange={(e) => setNewAllowedIp(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addAllowedIp();
                }
              }}
              placeholder="203.0.113.10"
              className="flex-1 min-w-[10rem] px-2 py-1 text-xs bg-bg border border-border rounded-md text-text font-mono focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent"
            />
            <button
              type="button"
              onClick={addAllowedIp}
              className="px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
            >
              Add IP
            </button>
            <button
              type="button"
              onClick={() => void handleSaveAllowlist()}
              disabled={updateApi.isPending || !allowlistDirty}
              className="px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              Save allowlist
            </button>
          </div>
        </div>
        </fieldset>
      </div>

      <fieldset disabled={refusal !== undefined} className="m-0 min-w-0 space-y-3 border-0 p-0">
        <div>
          <label htmlFor="dtam-name" className="block text-sm font-medium text-text mb-1.5">
            Name
          </label>
          <input
            id="dtam-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
          />
        </div>
        <div>
          <label htmlFor="dtam-description" className="block text-sm font-medium text-text mb-1.5">
            Description
          </label>
          <textarea
            id="dtam-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
          />
        </div>
        {(nameDirty || descriptionDirty) && (
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setName(api.name);
                setDescription(api.description ?? "");
              }}
              className="px-3 py-1.5 text-sm font-medium text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={updateApi.isPending || name.trim().length === 0}
              className="px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}
      </fieldset>

      <div className="border-t border-border pt-4 space-y-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-text">
          <Pencil size={14} />
          Writes
        </div>
        {writeOps.length === 0 ? (
          <p className="text-xs text-text-muted">Writes are off for this endpoint.</p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs text-text-muted">
              Operations:{" "}
              <span className="text-text">{writeOps.join(", ")}</span>
            </p>
            <p className="text-xs text-text-muted">
              Writable fields:{" "}
              <span className="text-text">
                {writableFieldNames.length > 0
                  ? writableFieldNames.join(", ")
                  : writableIds.length > 0
                    ? `${writableIds.length} field${writableIds.length === 1 ? "" : "s"}`
                    : "none"}
              </span>
            </p>
          </div>
        )}
      </div>

      <div className="border-t border-border pt-4 space-y-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-text">
          <BarChart3 size={14} />
          Usage
        </div>
        {usage.isLoading ? (
          <p className="text-xs text-text-muted">Loading usage…</p>
        ) : usage.data ? (
          <div className="space-y-1">
            <p className="text-xs text-text-muted">
              {usage.data.requestCount.toLocaleString()} request
              {usage.data.requestCount === 1 ? "" : "s"} ·{" "}
              {usage.data.lastAccessedAt
                ? `last accessed ${new Date(usage.data.lastAccessedAt).toLocaleString()}`
                : "never accessed"}
            </p>
            <p className="text-xs text-text-muted">
              {(usage.data.writeCount ?? 0).toLocaleString()} write
              {(usage.data.writeCount ?? 0) === 1 ? "" : "s"} ·{" "}
              {usage.data.lastWriteAt
                ? `last write ${new Date(usage.data.lastWriteAt).toLocaleString()}`
                : "never written"}
            </p>
          </div>
        ) : (
          <p className="text-xs text-text-muted">Usage unavailable.</p>
        )}
      </div>

      {refusal === undefined && <ApiInsightsSection apiId={api.id} />}

      {isAuthenticated && refusal === undefined && (
        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex items-center gap-1.5 text-sm font-medium text-text">
            <KeyRound size={14} />
            API keys
          </div>

          {activeKeys.isLoading ? (
            <p className="text-xs text-text-muted">Loading keys…</p>
          ) : activeKeys.isError ? (
            <p className="text-xs text-danger">Failed to load keys.</p>
          ) : activeKeys.data && activeKeys.data.length > 0 ? (
            <ul className="divide-y divide-border border border-border rounded-md overflow-hidden">
              {activeKeys.data.map((key) => (
                <li
                  key={key.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="text-text truncate">{key.name ?? "Unnamed key"}</p>
                    <p className="text-xs text-text-muted font-mono truncate">
                      {key.keyPrefix}… · created {new Date(key.createdAt).toLocaleDateString()} ·{" "}
                      {key.lastUsedAt
                        ? `last used ${new Date(key.lastUsedAt).toLocaleDateString()}`
                        : "never used"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRevoke(key.id)}
                    disabled={revokingKeyId === key.id}
                    className="shrink-0 flex items-center gap-1 text-xs font-medium text-danger hover:underline disabled:opacity-50"
                  >
                    <Trash2 size={12} />
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-text-muted">No active keys yet.</p>
          )}

          <div className="space-y-2">
            <p className="text-xs text-text-muted">
              Issuing a key does not affect any other active key — multiple
              keys can be active at once. The secret is shown here once —
              copy it now.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Key name (optional)"
                className="flex-1 px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
              />
              <button
                type="button"
                onClick={handleIssueKey}
                disabled={issueKey.isPending}
                className="px-3 py-1.5 text-sm font-medium text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {issueKey.isPending ? "Issuing…" : "Issue key"}
              </button>
            </div>
          </div>

          {issuedSecret && (
            <div className="mt-2 space-y-2 bg-warning/10 border border-warning/30 rounded-md p-3">
              <p className="text-xs text-text">
                {issuedSecret.name ?? "Unnamed key"} — copy this secret now, it
                won&apos;t be shown again.
              </p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={issuedSecret.secret}
                  className="flex-1 px-3 py-2 text-sm bg-bg border border-border rounded-md text-text font-mono"
                />
                <button
                  type="button"
                  onClick={copySecret}
                  className="p-2 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                  aria-label="Copy API key"
                >
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {refusal === undefined && <div className="border-t border-border pt-4">
        {confirmDelete ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-text">Delete this endpoint permanently?</span>
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleteApi.isPending}
              className="px-3 py-1.5 text-sm font-medium text-white bg-danger hover:bg-danger/90 rounded-md transition-colors disabled:opacity-50"
            >
              Confirm delete
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="px-3 py-1.5 text-sm font-medium text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="flex items-center gap-1.5 text-sm font-medium text-danger hover:underline"
          >
            <Trash2 size={14} />
            Delete endpoint
          </button>
        )}
      </div>}
    </div>
  );
}

type AdminApiTableProps = {
  workspaceId: string;
  apis: Array<{
    id: string;
    name: string;
    accessMode: string;
    status: string;
    createdBy: { id: string; name: string };
    createdAt: string;
    requestCount: number;
  }>;
};

/**
 * Admin-wide view (FR-011): a flat table of every endpoint in the
 * workspace, for a workspace admin. Read-only listing — selecting a row is
 * expected to open `ApiManagePanel` for that endpoint's full detail.
 */
export function AdminApiTable({ apis }: AdminApiTableProps) {
  if (apis.length === 0) {
    return <p className="text-sm text-text-muted">No Data API endpoints in this workspace.</p>;
  }

  return (
    <div className="border border-border rounded-md overflow-hidden overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-surface-2 text-text-muted text-xs uppercase">
          <tr>
            <th className="text-left px-3 py-2 font-medium">Name</th>
            <th className="text-left px-3 py-2 font-medium">Creator</th>
            <th className="text-left px-3 py-2 font-medium">Mode</th>
            <th className="text-left px-3 py-2 font-medium">Status</th>
            <th className="text-left px-3 py-2 font-medium">Requests</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {apis.map((row) => (
            <tr key={row.id}>
              <td className="px-3 py-2 text-text">{row.name}</td>
              <td className="px-3 py-2 text-text-muted">{row.createdBy.name}</td>
              <td className="px-3 py-2 text-text-muted">
                {row.accessMode === "public" ? "Public" : "Authenticated"}
              </td>
              <td className="px-3 py-2">
                <span
                  className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full ${
                    row.status === "active"
                      ? "bg-success/10 text-success"
                      : "bg-text-muted/10 text-text-muted"
                  }`}
                >
                  {row.status === "active" ? <ShieldCheck size={10} /> : null}
                  {row.status === "active" ? "Active" : "Disabled"}
                </span>
              </td>
              <td className="px-3 py-2 text-text-muted">{row.requestCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
