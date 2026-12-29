"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  Plug,
  RefreshCw,
  Settings,
  Trash2,
  Plus,
  Github,
  MessageSquare,
  Globe,
  Pause,
  Play,
  Archive,
  ArchiveRestore,
} from "lucide-react";
import { Refused } from "../access/ViewOnly";
import { ConnectIntegrationModal } from "./ConnectIntegrationModal";

type Integration = {
  id: string;
  provider: string;
  name: string;
  isActive: boolean;
  archivedAt?: string | null;
  lastSyncAt: string | null;
  syncStatus: string | null;
  config: Record<string, unknown>;
  mappings: Array<{
    id: string;
    sourceEntity: string;
    targetEntity: string;
    direction: string;
    isActive: boolean;
  }>;
};

type IntegrationListProps = {
  integrations?: Integration[];
  workspaceId?: string;
  showArchived?: boolean;
  onToggleShowArchived?: () => void;
  onSync?: (id: string) => void;
  onConfigure?: (id: string) => void;
  onDisconnect?: (id: string) => void;
  onTogglePause?: (id: string, nextActive: boolean) => void;
  onToggleArchive?: (id: string, nextArchived: boolean) => void;
  onCreated?: () => void;
  /** Why this person may only look; nothing = they may change all. */
  refusal?: string;
};

const PROVIDER_ICONS: Record<string, typeof Plug> = {
  GITHUB: Github,
  SLACK: MessageSquare,
  GENERIC_REST: Globe,
};

const PROVIDER_LABELS: Record<string, string> = {
  GITHUB: "GitHub",
  SLACK: "Slack",
  GENERIC_REST: "REST API",
  GITLAB: "GitLab",
  JIRA: "Jira",
  LINEAR: "Linear",
  NOTION: "Notion",
  ZAPIER: "Zapier",
  MAKE: "Make",
  GENERIC_WEBHOOK: "Webhook",
};

function StatusBadge({
  status,
  isActive,
  archived,
}: {
  status: string | null;
  isActive: boolean;
  archived?: boolean;
}) {
  if (archived) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-surface-2 text-text-muted">
        Archived
      </span>
    );
  }
  if (!isActive) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-warning/10 text-warning">
        Paused
      </span>
    );
  }

  switch (status) {
    case "success":
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-success/10 text-success">
          Connected
        </span>
      );
    case "partial":
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-warning/10 text-warning">
          Partial Sync
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-danger/10 text-danger">
          Failed
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-info/10 text-info">
          Ready
        </span>
      );
  }
}

export function IntegrationList({
  integrations = [],
  workspaceId,
  showArchived = false,
  onToggleShowArchived,
  onSync,
  onConfigure,
  onDisconnect,
  onTogglePause,
  onToggleArchive,
  onCreated,
  refusal,
}: IntegrationListProps) {
  const [modalOpen, setModalOpen] = useState(false);

  if (integrations.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="w-12 h-12 rounded-full bg-surface-2 flex items-center justify-center mb-4">
          <Plug size={24} className="text-text-muted" />
        </div>
        <h3 className="text-sm font-medium text-text mb-1">No integrations yet</h3>
        <p className="text-sm text-text-muted mb-4 max-w-sm">
          Connect external services to sync data, receive webhooks, and push notifications.
        </p>
        <Refused reason={refusal}><button
          onClick={() => setModalOpen(true)}
          disabled={refusal !== undefined}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50"
        >
          <Plus size={16} />
          Connect Integration
        </button></Refused>
        <ConnectIntegrationModal
          open={modalOpen}
          onOpenChange={setModalOpen}
          workspaceId={workspaceId}
          onCreated={() => {
            setModalOpen(false);
            onCreated?.();
          }}
        />
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <p className="text-sm text-text-muted">
          {integrations.length} integration{integrations.length === 1 ? "" : "s"}
          {showArchived ? " (including archived)" : ""}
        </p>
        <div className="flex items-center gap-2">
          {onToggleShowArchived && (
            <button
              onClick={onToggleShowArchived}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium transition-colors border border-border"
            >
              <Archive size={12} />
              {showArchived ? "Hide archived" : "Show archived"}
            </button>
          )}
          <Refused reason={refusal}><button
            onClick={() => setModalOpen(true)}
            disabled={refusal !== undefined}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50"
          >
            <Plus size={14} />
            Add
          </button></Refused>
        </div>
      </div>

      <div className="grid gap-3">
        {integrations.map((integration) => {
          const Icon = PROVIDER_ICONS[integration.provider] ?? Plug;
          const label = PROVIDER_LABELS[integration.provider] ?? integration.provider;
          const archived = !!integration.archivedAt;

          return (
            <div
              key={integration.id}
              className={`flex items-center gap-4 p-4 rounded-lg border border-border bg-surface hover:bg-surface-2 transition-colors ${archived ? "opacity-60" : ""}`}
            >
              <div className="w-10 h-10 rounded-lg bg-surface-2 flex items-center justify-center flex-shrink-0">
                <Icon size={20} className="text-text" />
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text truncate">
                    {integration.name}
                  </span>
                  <StatusBadge
                    status={integration.syncStatus}
                    isActive={integration.isActive}
                    archived={archived}
                  />
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs text-text-muted">{label}</span>
                  {integration.lastSyncAt && (
                    <>
                      <span className="text-xs text-text-muted">-</span>
                      <span className="text-xs text-text-muted">
                        Last synced{" "}
                        {formatDistanceToNow(new Date(integration.lastSyncAt), {
                          addSuffix: true,
                        })}
                      </span>
                    </>
                  )}
                  <span className="text-xs text-text-muted">-</span>
                  <span className="text-xs text-text-muted">
                    {integration.mappings.length} mapping{integration.mappings.length === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                {!archived && (
                  <>
                    <button
                      onClick={() => onSync?.(integration.id)}
                      disabled={refusal !== undefined || !integration.isActive}
                      className="p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      title={refusal ?? (integration.isActive ? "Sync now" : "Resume to sync")}
                    >
                      <RefreshCw size={16} />
                    </button>
                    <button
                      onClick={() => onTogglePause?.(integration.id, !integration.isActive)}
                      disabled={refusal !== undefined}
                      className="p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      title={refusal ?? (integration.isActive ? "Pause" : "Resume")}
                    >
                      {integration.isActive ? <Pause size={16} /> : <Play size={16} />}
                    </button>
                    <button
                      onClick={() => onConfigure?.(integration.id)}
                      className="p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                      title="Configure"
                    >
                      <Settings size={16} />
                    </button>
                  </>
                )}
                <button
                  onClick={() => onToggleArchive?.(integration.id, !archived)}
                  disabled={refusal !== undefined}
                  className="p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  title={refusal ?? (archived ? "Restore from archive" : "Archive (hide from list)")}
                >
                  {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                </button>
                <button
                  onClick={() => onDisconnect?.(integration.id)}
                  disabled={refusal !== undefined}
                  className="p-2 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  title={refusal ?? "Disconnect (delete)"}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <ConnectIntegrationModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        workspaceId={workspaceId}
        onCreated={() => {
          setModalOpen(false);
          onCreated?.();
        }}
      />
    </div>
  );
}
