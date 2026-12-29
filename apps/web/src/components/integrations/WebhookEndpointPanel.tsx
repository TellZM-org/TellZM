"use client";

import { useState, useCallback } from "react";
import type { KeyboardEvent } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  Webhook,
  Plus,
  Copy,
  Eye,
  EyeOff,
  Trash2,
  CheckCircle,
  XCircle,
  ChevronDown,
  ShieldCheck,
  ShieldAlert,
} from "lucide-react";

import { Refused } from "../access/ViewOnly";

export type WebhookEndpoint = {
  id: string;
  name: string;
  /** The plain signing secret. The list sends null when it hides it. */
  secret: string | null;
  /** true when the list withheld the secret: the caller may not edit integrations. */
  secretHidden?: boolean;
  url: string | null;
  events: string[];
  isInbound: boolean;
  isActive: boolean;
  requireSignature: boolean;
  createdAt: string;
};

type WebhookDelivery = {
  id: string;
  event: string;
  statusCode: number | null;
  response?: string | null;
  /** The person cannot open what was sent, so content and answer are left out (spec 086). */
  contentHidden?: true;
  attempt: number;
  deliveredAt: string | null;
  createdAt: string;
};

export type WebhookEndpointPanelProps = {
  endpoints?: WebhookEndpoint[];
  deliveries?: Record<string, WebhookDelivery[]>;
  baseUrl?: string;
  /** meta.signatureCutoverDate from the endpoints list API — the announced
   * date unsigned inbound requests stop being accepted (null/undefined =
   * not announced yet). */
  signatureCutoverDate?: string | null;
  onCreateEndpoint?: (data: {
    name: string;
    events: string[];
    isInbound: boolean;
    url?: string;
  }) => void | Promise<void>;
  createError?: string | null;
  onToggleActive?: (id: string, active: boolean) => void;
  onDelete?: (id: string) => void;
  onLoadDeliveries?: (endpointId: string) => void;
  /** Why this person may only look; nothing = they may change all. */
  refusal?: string;
};

/** Render an ISO cut-over timestamp as a plain date for the warning sentence. */
function formatCutoverDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}T/.test(iso) ? iso.slice(0, 10) : iso;
}

/**
 * One-line signing example. The secret is NEVER interpolated — senders set
 * their own SECRET variable; the example carries the $SECRET placeholder only.
 */
function signingExample(webhookUrl: string): string {
  return (
    `curl -X POST ${webhookUrl} -H 'content-type: application/json' --data-binary @payload.json ` +
    `-H "x-axon-signature: sha256=$(openssl dgst -sha256 -hmac "$SECRET" < payload.json | sed 's/^.* //')"`
  );
}

export function WebhookEndpointPanel({
  endpoints = [],
  deliveries = {},
  baseUrl = "",
  signatureCutoverDate = null,
  onCreateEndpoint,
  onToggleActive,
  onDelete,
  onLoadDeliveries,
  createError = null,
  refusal,
}: WebhookEndpointPanelProps) {
  const [showCreate, setShowCreate] = useState(false);
  const [createDirection, setCreateDirection] = useState<"inbound" | "outbound">("inbound");
  const [createName, setCreateName] = useState("");
  const [createUrl, setCreateUrl] = useState("");
  const [createEvents, setCreateEvents] = useState("");
  const [expandedEndpoint, setExpandedEndpoint] = useState<string | null>(null);
  const [visibleSecrets, setVisibleSecrets] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [howToSignOpen, setHowToSignOpen] = useState<Set<string>>(new Set());

  const toggleSecret = useCallback((id: string) => {
    setVisibleSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleHowToSign = useCallback((id: string) => {
    setHowToSignOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const copyToClipboard = useCallback(
    (text: string, id: string) => {
      void navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    },
    [],
  );

  const handleCreate = useCallback(async () => {
    if (!createName.trim()) return;
    if (createDirection === "outbound" && !createUrl.trim()) return;
    const events = createEvents
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    try {
      await onCreateEndpoint?.({
        name: createName.trim(),
        events: events.length > 0 ? events : ["*"],
        isInbound: createDirection === "inbound",
        ...(createDirection === "outbound" ? { url: createUrl.trim() } : {}),
      });
      setCreateName("");
      setCreateUrl("");
      setCreateEvents("");
      setShowCreate(false);
    } catch {
      // Parent sets createError; keep the form open.
    }
  }, [createName, createUrl, createEvents, createDirection, onCreateEndpoint]);

  const toggleExpand = useCallback(
    (id: string) => {
      if (expandedEndpoint === id) {
        setExpandedEndpoint(null);
      } else {
        setExpandedEndpoint(id);
        onLoadDeliveries?.(id);
      }
    },
    [expandedEndpoint, onLoadDeliveries],
  );

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-medium text-text">Webhook Endpoints</h3>
        <Refused reason={refusal}><button
          onClick={() => setShowCreate(!showCreate)}
          disabled={refusal !== undefined}
          className="disabled:opacity-50 inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-accent text-white text-xs font-medium hover:bg-accent-hover transition-colors"
        >
          <Plus size={12} />
          New Endpoint
        </button></Refused>
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="p-4 mb-4 rounded-lg border border-border bg-surface-2 space-y-3">
          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">Direction</label>
            <fieldset className="flex flex-col gap-2 text-xs text-text border-0 p-0 m-0">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="webhook-direction"
                  checked={createDirection === "inbound"}
                  onChange={() => setCreateDirection("inbound")}
                  className="mt-0.5 accent-accent"
                />
                <span>
                  <span className="font-medium">Receive</span>
                  <span className="block text-text-muted">Another program calls TellZM</span>
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="webhook-direction"
                  checked={createDirection === "outbound"}
                  onChange={() => setCreateDirection("outbound")}
                  className="mt-0.5 accent-accent"
                />
                <span>
                  <span className="font-medium">Send</span>
                  <span className="block text-text-muted">TellZM calls another program</span>
                </span>
              </label>
            </fieldset>
          </div>
          {createDirection === "outbound" && (
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Destination URL</label>
              <input
                type="url"
                value={createUrl}
                onChange={(e) => setCreateUrl(e.target.value)}
                placeholder="https://example.com/webhook"
                className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">
              Endpoint Name
            </label>
            <input
              type="text"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="GitHub Webhooks"
              className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">
              Events (comma-separated, or * for all)
            </label>
            <input
              type="text"
              value={createEvents}
              onChange={(e) => setCreateEvents(e.target.value)}
              placeholder="issue.opened, issue.closed"
              className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          {createError && (
            <p className="text-xs text-danger" role="alert">
              {createError}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setShowCreate(false)}
              className="px-3 py-1.5 rounded-md text-sm text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleCreate}
              disabled={!createName.trim() || (createDirection === "outbound" && !createUrl.trim())}
              className="px-4 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50"
            >
              Create
            </button>
          </div>
        </div>
      )}

      {/* Endpoints list */}
      {endpoints.length === 0 && !showCreate ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="w-10 h-10 rounded-full bg-surface-2 flex items-center justify-center mb-3">
            <Webhook size={20} className="text-text-muted" />
          </div>
          <p className="text-sm text-text-muted">No webhook endpoints configured</p>
        </div>
      ) : (
        <div className="space-y-2">
          {endpoints.map((endpoint) => {
            const webhookUrl = `${baseUrl}/webhooks/inbound/${endpoint.id}`;
            const isExpanded = expandedEndpoint === endpoint.id;
            const endpointDeliveries = deliveries[endpoint.id] ?? [];
            // null when the API withheld the secret (secretHidden, or no secret sent).
            const secret = endpoint.secretHidden === true ? null : endpoint.secret;

            return (
              <div
                key={endpoint.id}
                className="rounded-lg border border-border bg-surface overflow-hidden"
              >
                {/* Endpoint header */}
                <div className="flex items-center gap-3 p-3">
                  <button
                    onClick={() => toggleExpand(endpoint.id)}
                    aria-label={`Toggle ${endpoint.name} details`}
                    className="p-0.5 text-text-muted hover:text-text transition-colors"
                  >
                    <ChevronDown
                      size={14}
                      className={`transition-transform ${isExpanded ? "" : "-rotate-90"}`}
                    />
                  </button>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-text truncate">
                        {endpoint.name}
                      </span>
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${
                          endpoint.isActive
                            ? "bg-success/10 text-success"
                            : "bg-surface-2 text-text-muted"
                        }`}
                      >
                        {endpoint.isActive ? "Active" : "Inactive"}
                      </span>
                      {endpoint.isInbound && endpoint.requireSignature && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-accent/10 text-accent">
                          <ShieldCheck size={12} />
                          Signature required
                        </span>
                      )}
                      {endpoint.isInbound && !endpoint.requireSignature && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-warning/10 text-warning">
                          <ShieldAlert size={12} />
                          Accepts unsigned requests
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-text-muted mt-0.5 truncate">
                      {endpoint.isInbound ? "Receive" : "Send"}
                      {endpoint.url ? ` · ${endpoint.url}` : ""}
                      {endpoint.isInbound ? ` · ${endpoint.events.join(", ")}` : ""}
                    </div>
                  </div>

                  <Refused reason={refusal}><fieldset disabled={refusal !== undefined} className="m-0 flex flex-shrink-0 items-center gap-1 border-0 p-0 disabled:opacity-50">
                    <button
                      onClick={() => onToggleActive?.(endpoint.id, !endpoint.isActive)}
                      className="px-2 py-1 rounded text-xs text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                    >
                      {endpoint.isActive ? "Disable" : "Enable"}
                    </button>
                    <button
                      onClick={() => onDelete?.(endpoint.id)}
                      aria-label={`Delete ${endpoint.name}`}
                      className="p-1.5 rounded text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </fieldset></Refused>
                </div>

                {/* Unsigned-request warning — visible without expanding */}
                {endpoint.isInbound && !endpoint.requireSignature && (
                  <div className="px-3 pb-3 -mt-1">
                    <p className="text-xs text-warning">
                      Unsigned requests will be refused from{" "}
                      {signatureCutoverDate
                        ? formatCutoverDate(signatureCutoverDate)
                        : "a date that will be announced"}
                      . Sign your requests before then.
                    </p>
                  </div>
                )}

                {/* Expanded content */}
                {isExpanded && (
                  <div className="border-t border-border p-3 space-y-3 bg-surface-2/50">
                    {/* URL */}
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Webhook URL
                      </label>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 px-2 py-1.5 bg-bg border border-border rounded text-xs text-text font-mono truncate">
                          {endpoint.isInbound ? webhookUrl : endpoint.url ?? "—"}
                        </code>
                        <button
                          onClick={() =>
                            copyToClipboard(
                              endpoint.isInbound ? webhookUrl : endpoint.url ?? "",
                              `url-${endpoint.id}`,
                            )
                          }
                          className="p-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                          title="Copy URL"
                        >
                          {copiedId === `url-${endpoint.id}` ? (
                            <CheckCircle size={14} className="text-success" />
                          ) : (
                            <Copy size={14} />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Secret — reveal and copy only where the API sent it */}
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Signing Secret
                      </label>
                      {secret === null ? (
                        <p className="text-xs text-text-muted">
                          Only people who can edit integrations can see the signing secret
                        </p>
                      ) : (
                        <div className="flex items-center gap-2">
                          <code className="flex-1 px-2 py-1.5 bg-bg border border-border rounded text-xs text-text font-mono truncate">
                            {visibleSecrets.has(endpoint.id)
                              ? secret
                              : "\u2022".repeat(32)}
                          </code>
                          <button
                            onClick={() => toggleSecret(endpoint.id)}
                            className="p-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                            title={
                              visibleSecrets.has(endpoint.id)
                                ? "Hide secret"
                                : "Show secret"
                            }
                          >
                            {visibleSecrets.has(endpoint.id) ? (
                              <EyeOff size={14} />
                            ) : (
                              <Eye size={14} />
                            )}
                          </button>
                          <button
                            onClick={() =>
                              copyToClipboard(secret, `secret-${endpoint.id}`)
                            }
                            className="p-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                            title="Copy secret"
                          >
                            {copiedId === `secret-${endpoint.id}` ? (
                              <CheckCircle size={14} className="text-success" />
                            ) : (
                              <Copy size={14} />
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* How to sign requests — collapsed by default */}
                    {endpoint.isInbound && (
                      <div>
                        <button
                          onClick={() => toggleHowToSign(endpoint.id)}
                          onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleHowToSign(endpoint.id);
                            }
                          }}
                          aria-expanded={howToSignOpen.has(endpoint.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-text-muted hover:text-text hover:bg-surface-2 border border-border transition-colors"
                        >
                          <ChevronDown
                            size={12}
                            className={`transition-transform ${howToSignOpen.has(endpoint.id) ? "" : "-rotate-90"}`}
                          />
                          How to sign requests
                        </button>
                        {howToSignOpen.has(endpoint.id) && (
                          <div className="mt-2 p-3 rounded-md border border-border bg-bg space-y-2">
                            <p className="text-xs text-text">
                              Send the header{" "}
                              <code className="px-1 py-0.5 rounded bg-surface-2 font-mono text-text">
                                x-axon-signature
                              </code>{" "}
                              with{" "}
                              <code className="px-1 py-0.5 rounded bg-surface-2 font-mono text-text">
                                sha256=&lt;hex HMAC-SHA256 of the raw request body, keyed with the
                                secret&gt;
                              </code>
                              .
                            </p>
                            <div className="flex items-start gap-2">
                              <code
                                data-testid="signing-example"
                                className="flex-1 px-2 py-1.5 bg-surface-2 border border-border rounded text-xs text-text font-mono break-all whitespace-normal"
                              >
                                {signingExample(webhookUrl)}
                              </code>
                              <button
                                onClick={() =>
                                  copyToClipboard(
                                    signingExample(webhookUrl),
                                    `sign-${endpoint.id}`,
                                  )
                                }
                                className="p-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors flex-shrink-0"
                                title="Copy signing example"
                              >
                                {copiedId === `sign-${endpoint.id}` ? (
                                  <CheckCircle size={14} className="text-success" />
                                ) : (
                                  <Copy size={14} />
                                )}
                              </button>
                            </div>
                            <p className="text-xs text-text-muted">
                              Replace $SECRET with this endpoint&apos;s signing secret before
                              running; payload.json holds the exact bytes you send.
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Delivery history */}
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-2">
                        Recent Deliveries
                      </label>
                      {endpointDeliveries.length === 0 ? (
                        <p className="text-xs text-text-muted">
                          No deliveries yet
                        </p>
                      ) : (
                        <div className="space-y-1">
                          {endpointDeliveries.slice(0, 10).map((delivery) => (
                            <div
                              key={delivery.id}
                              className="flex items-center gap-2 px-2 py-1.5 rounded bg-bg text-xs"
                            >
                              {delivery.statusCode !== null &&
                              delivery.statusCode >= 200 &&
                              delivery.statusCode < 300 ? (
                                <CheckCircle
                                  size={12}
                                  className="text-success flex-shrink-0"
                                />
                              ) : (
                                <XCircle
                                  size={12}
                                  className="text-danger flex-shrink-0"
                                />
                              )}
                              <span className="text-text-muted font-mono">
                                {delivery.event}
                              </span>
                              <span className="text-text-muted max-w-[12rem] truncate" title={delivery.response ?? undefined}>
                                {delivery.statusCode !== null
                                  ? delivery.statusCode
                                  : delivery.response ?? (delivery.contentHidden ? "Failed" : "Refused")}
                              </span>
                              {delivery.contentHidden && (
                                <span className="text-text-muted italic truncate">You cannot open what was sent</span>
                              )}
                              <span className="ml-auto text-text-muted">
                                {formatDistanceToNow(
                                  new Date(delivery.createdAt),
                                  { addSuffix: true },
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
