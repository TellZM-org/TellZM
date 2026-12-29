"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Loader2,
  Save,
  Trash2,
  Upload,
  AlertCircle,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  KeyRound,
} from "lucide-react";
import { InputVariableDeclSchema, type FormulaDTO, type InputVariableDecl } from "@axon/shared-types";
import {
  useDeleteFormula,
  useFormulaKeys,
  useFormulaVersions,
  useIssueFormulaKey,
  usePublishFormula,
  usePurgeFormulaCache,
  useRevokeFormulaKey,
  useUpdateFormula,
} from "../../hooks/useFormulas";
import { useReach } from "../../hooks/useCapabilities";
import { errorText } from "../../lib/api-client";
import { ViewOnlyNotice } from "../ui/ViewOnlyNotice";
import { FormulaPlayground, sampleVariables } from "./FormulaPlayground";

type FormulaManagePanelProps = {
  formula: FormulaDTO;
  workspaceId: string;
  currentUserId?: string;
  onDeleted?: () => void;
};

function formatInputs(inputs: InputVariableDecl[]): string {
  return JSON.stringify(inputs, null, 2);
}

/**
 * Feature 074 US2 — edit a saved formula, view versions, publish.
 * Mirrors ApiManagePanel trust/safety tone; edit affordances hidden for viewers.
 */
export function FormulaManagePanel({
  formula,
  workspaceId,
  currentUserId,
  onDeleted,
}: FormulaManagePanelProps) {
  const refused = useReach(workspaceId, "edit_formulas", "formulas")(formula.createdBy.id);
  const canEdit = refused === undefined;
  const canDelete = useReach(workspaceId, "delete_formulas", "formulas")(formula.createdBy.id) === undefined;
  const canPublish = canEdit;

  const [name, setName] = useState(formula.name);
  const [description, setDescription] = useState(formula.description ?? "");
  const [template, setTemplate] = useState(formula.template ?? "");
  const [declaredInputsJson, setDeclaredInputsJson] = useState(
    formatInputs(formula.declaredInputs),
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [playgroundMode, setPlaygroundMode] = useState(false);
  const [urlCopied, setUrlCopied] = useState(false);
  const [cacheTtlMinutes, setCacheTtlMinutes] = useState(
    Math.round(formula.cacheTtlSeconds / 60),
  );
  const [newKeyName, setNewKeyName] = useState("");
  const [issuedSecret, setIssuedSecret] = useState<{
    keyId: string;
    secret: string;
    name: string | null;
  } | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null);

  const needsApiKey =
    formula.accessMode === "authenticated" || formula.readsPlatformData;
  const updateFormula = useUpdateFormula(workspaceId);
  const deleteFormula = useDeleteFormula(workspaceId);
  const publishFormula = usePublishFormula(workspaceId);
  const purgeCache = usePurgeFormulaCache(workspaceId);
  const versions = useFormulaVersions(formula.id);
  const activeKeys = useFormulaKeys(formula.id, canEdit && needsApiKey);
  const issueKey = useIssueFormulaKey(formula.id);
  const revokeKey = useRevokeFormulaKey();
  const runUrl = formula.endpointUrl;

  const curlExample = useMemo(() => {
    if (!runUrl) return null;
    const body = JSON.stringify({ variables: sampleVariables(formula.declaredInputs) }, null, 2);
    const auth = needsApiKey ? "  -H 'Authorization: Bearer YOUR_API_KEY' \\\n" : "";
    return `curl -X POST '${runUrl}' \\\n${auth}  -H 'Content-Type: application/json' \\\n  -d @- <<'EOF'\n${body}\nEOF`;
  }, [runUrl, formula.declaredInputs, needsApiKey]);

  useEffect(() => {
    setName(formula.name);
    setDescription(formula.description ?? "");
    setTemplate(formula.template ?? "");
    setDeclaredInputsJson(formatInputs(formula.declaredInputs));
    setCacheTtlMinutes(Math.round(formula.cacheTtlSeconds / 60));
  }, [formula]);

  async function copyUrl() {
    if (!runUrl) return;
    try {
      await navigator.clipboard.writeText(runUrl);
      setUrlCopied(true);
      setTimeout(() => setUrlCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  }

  async function handlePurgeCache() {
    setSaveError(null);
    try {
      await purgeCache.mutateAsync(formula.id);
    } catch (err) {
      setSaveError(errorText(err, "Failed to purge cache."));
    }
  }

  async function handleIssueKey() {
    setSaveError(null);
    try {
      const result = await issueKey.mutateAsync(
        newKeyName.trim() ? { name: newKeyName.trim() } : {},
      );
      setIssuedSecret({ keyId: result.keyId, secret: result.secret, name: result.name });
      setNewKeyName("");
    } catch (err) {
      setSaveError(errorText(err, "Failed to issue a key."));
    }
  }

  async function handleRevokeKey(keyId: string) {
    setSaveError(null);
    setRevokingKeyId(keyId);
    try {
      await revokeKey.mutateAsync({ formulaId: formula.id, keyId });
      if (issuedSecret?.keyId === keyId) setIssuedSecret(null);
    } catch (err) {
      setSaveError(errorText(err, "Failed to revoke the key."));
    } finally {
      setRevokingKeyId(null);
    }
  }

  async function copySecret() {
    if (!issuedSecret) return;
    try {
      await navigator.clipboard.writeText(issuedSecret.secret);
      setSecretCopied(true);
      setTimeout(() => setSecretCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  }

  async function handleSaveCacheTtl() {
    if (!canEdit) return;
    setSaveError(null);
    const seconds = cacheTtlMinutes <= 0 ? 0 : Math.max(5, cacheTtlMinutes) * 60;
    try {
      await updateFormula.mutateAsync({
        id: formula.id,
        data: { cacheTtlSeconds: seconds },
      });
    } catch (err) {
      setSaveError(errorText(err, "Failed to update cache TTL."));
    }
  }

  const parseDeclaredInputs = useCallback((): InputVariableDecl[] | null => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(declaredInputsJson);
    } catch {
      setSaveError('Declared inputs must be valid JSON, e.g. [{"key": "name", "type": "string"}].');
      return null;
    }
    if (!Array.isArray(parsed)) {
      setSaveError('Declared inputs must be a JSON array, e.g. [{"key": "name", "type": "string"}].');
      return null;
    }
    const checked = InputVariableDeclSchema.array().safeParse(parsed);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      const [at, ...field] = issue?.path ?? [];
      const where = typeof at === "number" ? `entry ${at + 1}${field.length > 0 ? `, "${field.join(".")}"` : ""}: ` : "";
      setSaveError(`Declared inputs, ${where}${issue?.message ?? "not valid"}. Expected e.g. [{"key": "name", "type": "string"}].`);
      return null;
    }
    return checked.data;
  }, [declaredInputsJson]);

  const handleSave = async () => {
    if (!canEdit) return;
    setSaveError(null);
    const decls = parseDeclaredInputs();
    if (!decls) return;

    try {
      await updateFormula.mutateAsync({
        id: formula.id,
        data: {
          name: name.trim(),
          description: description.trim() || undefined,
          template,
          declaredInputs: decls,
        },
      });
    } catch (err) {
      setSaveError(errorText(err, "Failed to save formula."));
    }
  };

  const handlePublish = async () => {
    if (!canPublish) return;
    setSaveError(null);
    try {
      await publishFormula.mutateAsync(formula.id);
    } catch (err) {
      setSaveError(errorText(err, "Failed to publish formula."));
    }
  };

  const handleDelete = async () => {
    if (!canDelete) return;
    try {
      await deleteFormula.mutateAsync(formula.id);
      onDeleted?.();
    } catch (err) {
      setSaveError(errorText(err, "Failed to delete formula."));
    }
  };

  const statusLabel = useMemo(() => {
    if (formula.status === "published") return "Published";
    if (formula.status === "archived") return "Archived";
    return "Draft";
  }, [formula.status]);

  if (playgroundMode && canEdit) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-text">Edit in Playground</h2>
          <button
            type="button"
            onClick={() => setPlaygroundMode(false)}
            className="text-sm text-accent hover:text-accent-hover focus:outline-none focus:ring-2 focus:ring-accent/50 rounded px-2 py-1"
          >
            Back to settings
          </button>
        </div>
        <FormulaPlayground
          formulaId={formula.id}
          initialTemplate={formula.template ?? ""}
          initialVariablesJson={JSON.stringify(sampleVariables(formula.declaredInputs), null, 2)}
        />
        <p className="text-xs text-text-muted">
          Copy your template from the Playground, then paste it into the template field in settings
          and save to create a new version.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium text-text">{formula.name}</h2>
          <p className="text-xs text-text-muted mt-0.5">
            v{formula.currentVersion} · {statusLabel}
            {formula.readsPlatformData ? " · reads platform data" : " · input-only"}
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setPlaygroundMode(true)}
            className="text-sm text-accent hover:text-accent-hover focus:outline-none focus:ring-2 focus:ring-accent/50 rounded px-2 py-1"
          >
            Open Playground editor
          </button>
        )}
      </div>

      {!canEdit && <ViewOnlyNotice what="formula" reason={refused} />}

      {saveError && (
        <p className="text-sm text-danger flex items-center gap-1.5" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          {saveError}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label htmlFor="formula-name" className="block text-sm font-medium text-text mb-1">
            Name
          </label>
          <input
            id="formula-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={!canEdit}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text disabled:opacity-60"
          />
        </div>
        <div>
          <label htmlFor="formula-desc" className="block text-sm font-medium text-text mb-1">
            Description
          </label>
          <input
            id="formula-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={!canEdit}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text disabled:opacity-60"
          />
        </div>
      </div>

      <div>
        <label htmlFor="formula-template" className="block text-sm font-medium text-text mb-1">
          Template
        </label>
        <textarea
          id="formula-template"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          disabled={!canEdit}
          rows={10}
          spellCheck={false}
          className="w-full px-3 py-2 text-sm font-mono bg-bg border border-border rounded-md text-text disabled:opacity-60 resize-y min-h-[8rem]"
        />
      </div>

      <div>
        <label htmlFor="formula-inputs" className="block text-sm font-medium text-text mb-1">
          Declared inputs (JSON)
        </label>
        <textarea
          id="formula-inputs"
          value={declaredInputsJson}
          onChange={(e) => setDeclaredInputsJson(e.target.value)}
          disabled={!canEdit}
          rows={6}
          spellCheck={false}
          className="w-full px-3 py-2 text-sm font-mono bg-bg border border-border rounded-md text-text disabled:opacity-60 resize-y"
        />
      </div>

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={updateFormula.isPending}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            {updateFormula.isPending ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Save size={14} aria-hidden="true" />
            )}
            Save changes
          </button>
          {canPublish && formula.status !== "published" && (
            <button
              type="button"
              onClick={() => void handlePublish()}
              disabled={publishFormula.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-text bg-surface-2 border border-border hover:bg-surface rounded-md disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent/50"
            >
              <Upload size={14} aria-hidden="true" />
              Publish
            </button>
          )}
          {canDelete && (
            confirmDelete ? (
              <div className="flex items-center gap-2">
                <span className="text-sm text-danger">Delete this formula?</span>
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className="px-3 py-1.5 text-sm font-medium text-white bg-danger rounded-md focus:outline-none focus:ring-2 focus:ring-danger/50"
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-danger hover:bg-danger/10 rounded-md focus:outline-none focus:ring-2 focus:ring-danger/50"
              >
                <Trash2 size={14} aria-hidden="true" />
                Delete
              </button>
            )
          )}
        </div>
      )}

      <div>
        <h3 className="text-sm font-medium text-text mb-2">Version history</h3>
        {versions.isLoading ? (
          <p className="text-sm text-text-muted">Loading versions…</p>
        ) : versions.data && versions.data.length > 0 ? (
          <ul className="divide-y divide-border border border-border rounded-md">
            {versions.data.map((v) => (
              <li key={v.id} className="px-3 py-2 text-sm flex items-center justify-between gap-2">
                <span className="font-mono text-text">v{v.version}</span>
                <span className="text-xs text-text-muted truncate">
                  {v.createdBy.name} · {new Date(v.createdAt).toLocaleString()}
                  {v.readsPlatformData ? " · data reads" : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-text-muted">No versions recorded yet.</p>
        )}
      </div>

      {runUrl && (
        <div className="rounded-md border border-border bg-surface-2/40 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-muted uppercase tracking-wider">
              API endpoint
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void copyUrl()}
                className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
              >
                {urlCopied ? <Check size={12} /> : <Copy size={12} />}{" "}
                {urlCopied ? "Copied" : "Copy"}
              </button>
              {canEdit ? (
                <button
                  type="button"
                  onClick={() => setPlaygroundMode(true)}
                  className="flex items-center gap-1 px-2 py-1 text-xs text-accent hover:text-accent-hover border border-border rounded-md hover:bg-surface-2 transition-colors"
                >
                  <ExternalLink size={12} /> Open
                </button>
              ) : null}
            </div>
          </div>
          <code className="block w-full text-[11px] text-text bg-bg border border-border rounded px-2 py-1.5 break-all">
            {runUrl}
          </code>
          {curlExample ? (
            <div className="space-y-1 pt-1">
              <span className="text-xs font-medium text-text-muted uppercase tracking-wider">
                Example call
              </span>
              <pre className="text-[11px] text-text bg-bg border border-border rounded px-2 py-1.5 overflow-x-auto whitespace-pre-wrap">
                {curlExample}
              </pre>
            </div>
          ) : null}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label htmlFor="formula-cache-ttl" className="text-xs text-text-muted">
                Cache TTL (minutes, min 5, 0 = off)
              </label>
              <input
                id="formula-cache-ttl"
                type="number"
                min={0}
                value={cacheTtlMinutes}
                onChange={(e) => setCacheTtlMinutes(Number.parseInt(e.target.value, 10) || 0)}
                className="w-20 px-2 py-1 text-xs bg-bg border border-border rounded-md text-text"
              />
              <button
                type="button"
                onClick={() => void handleSaveCacheTtl()}
                disabled={updateFormula.isPending}
                className="px-2 py-1 text-xs text-text border border-border rounded-md hover:bg-surface-2 disabled:opacity-50"
              >
                Save TTL
              </button>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-xs text-text-muted">
              {formula.cacheTtlSeconds > 0
                ? `Cached for ${Math.round(formula.cacheTtlSeconds / 60)} min`
                : "Caching off"}
              {formula.cachePurgedAt
                ? ` · last purged ${new Date(formula.cachePurgedAt).toLocaleString()}`
                : ""}
            </span>
            {canEdit && formula.cacheTtlSeconds > 0 && (
              <button
                type="button"
                onClick={() => void handlePurgeCache()}
                disabled={purgeCache.isPending}
                className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50"
              >
                <RefreshCw size={12} className={purgeCache.isPending ? "animate-spin" : ""} /> Purge
                cache
              </button>
            )}
          </div>
        </div>
      )}

      {canEdit && needsApiKey && (
        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex items-center gap-1.5 text-sm font-medium text-text">
            <KeyRound size={14} aria-hidden="true" />
            API keys
          </div>
          <p className="text-xs text-text-muted">
            Authenticated and data-reading formulas require a Bearer key on the
            public run endpoint. Pure public formulas do not.
          </p>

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
                    onClick={() => void handleRevokeKey(key.id)}
                    disabled={revokingKeyId === key.id}
                    className="shrink-0 flex items-center gap-1 text-xs font-medium text-danger hover:underline disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-danger/50 rounded"
                  >
                    <Trash2 size={12} aria-hidden="true" />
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
              Issuing a key does not affect any other active key. The secret is
              shown here once — copy it now.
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
                onClick={() => void handleIssueKey()}
                disabled={issueKey.isPending}
                className="px-3 py-1.5 text-sm font-medium text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50 whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-accent/50"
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
                  aria-label="Issued API key secret"
                  className="flex-1 px-3 py-2 text-sm bg-bg border border-border rounded-md text-text font-mono"
                />
                <button
                  type="button"
                  onClick={() => void copySecret()}
                  className="p-2 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/50"
                  aria-label="Copy API key"
                >
                  {secretCopied ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!canEdit && needsApiKey && (
        <p className="text-xs text-text-muted border-t border-border pt-4">
          This formula requires a Bearer API key for authenticated calls. Ask a
          formula editor to issue one.
        </p>
      )}
    </div>
  );
}
