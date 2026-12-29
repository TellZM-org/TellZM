"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams } from "next/navigation";
import { IntegrationList } from "../../../../src/components/integrations/IntegrationList";
import { IntegrationMappingsDialog } from "../../../../src/components/integrations/IntegrationMappingsDialog";
import { ViewOnlyNotice } from "../../../../src/components/ui/ViewOnlyNotice";
import { WebhookEndpointPanel } from "../../../../src/components/integrations/WebhookEndpointPanel";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { NO_INTEGRATIONS } from "../../../../src/lib/right-reasons";
import { api, ApiError, errorText } from "../../../../src/lib/api-client";
import { useAccessMayHaveChanged } from "../../../../src/lib/useAccessMayHaveChanged";
import { absoluteApiUrl } from "../../../../src/lib/api-url";
import { withAccess } from "../../../../src/components/access/withAccess";

type Integration = {
  id: string;
  provider: string;
  name: string;
  isActive: boolean;
  archivedAt: string | null;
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

type WebhookEndpoint = {
  id: string;
  name: string;
  secret: string;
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
  attempt: number;
  deliveredAt: string | null;
  createdAt: string;
};

function IntegrationsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const workspaceId = workspace?.id;

  const { isSuccess, hasCapability } = useMyCapabilities(workspaceId);
  const refusal = isSuccess && !hasCapability("manage_integrations") ? NO_INTEGRATIONS : undefined;
  const [actionError, setActionError] = useState<string | null>(null);

  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [webhookEndpoints, setWebhookEndpoints] = useState<WebhookEndpoint[]>([]);
  const [signatureCutoverDate, setSignatureCutoverDate] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Record<string, WebhookDelivery[]>>({});
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [webhookCreateError, setWebhookCreateError] = useState<string | null>(null);

  const fetchIntegrations = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const qs = showArchived ? "?includeArchived=true" : "";
      const data = await api.get<Integration[]>(
        `/workspaces/${workspaceId}/integrations${qs}`
      );
      setIntegrations(data);
    } catch {
      // silently fail — list stays empty
    }
  }, [workspaceId, showArchived]);

  const fetchWebhookEndpoints = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const { data, meta } = await api.getWithMeta<WebhookEndpoint[]>(
        `/workspaces/${workspaceId}/webhook-endpoints`
      );
      setWebhookEndpoints(data);
      setSignatureCutoverDate(meta.signatureCutoverDate ?? null);
    } catch {
      // silently fail
    }
  }, [workspaceId]);

  useEffect(() => {
    void fetchIntegrations();
    void fetchWebhookEndpoints();
  }, [fetchIntegrations, fetchWebhookEndpoints]);

  // ─── Integration handlers ─────────────────────────────────────

  const handleSync = useCallback(async (id: string) => {
    setActionError(null);
    try {
      await api.post(`/integrations/${id}/sync`);
      await fetchIntegrations();
    } catch (err) {
      setActionError(errorText(err, "That did not work. Try again."));
    }
  }, [fetchIntegrations]);

  const handleDisconnect = useCallback(async (id: string) => {
    setActionError(null);
    try {
      await api.delete(`/integrations/${id}`);
      await fetchIntegrations();
    } catch (err) {
      setActionError(errorText(err, "That did not work. Try again."));
    }
  }, [fetchIntegrations]);

  const handleTogglePause = useCallback(
    async (id: string, nextActive: boolean) => {
      setActionError(null);
      try {
        await api.patch(`/integrations/${id}`, { isActive: nextActive });
        await fetchIntegrations();
      } catch (err) {
        setActionError(errorText(err, "That did not work. Try again."));
      }
    },
    [fetchIntegrations],
  );

  const handleToggleArchive = useCallback(
    async (id: string, nextArchived: boolean) => {
      setActionError(null);
      try {
        await api.patch(`/integrations/${id}`, {
          archivedAt: nextArchived ? new Date().toISOString() : null,
        });
        await fetchIntegrations();
      } catch (err) {
        setActionError(errorText(err, "That did not work. Try again."));
      }
    },
    [fetchIntegrations],
  );

  // ─── Webhook endpoint handlers ────────────────────────────────

  const handleCreateEndpoint = useCallback(
    async (data: { name: string; events: string[]; isInbound: boolean; url?: string }) => {
      if (!workspaceId) return;
      setWebhookCreateError(null);
      try {
        const created = await api.post<WebhookEndpoint>(`/workspaces/${workspaceId}/webhook-endpoints`, data);
        await fetchWebhookEndpoints();
        if (created.secret) {
          setWebhookEndpoints((prev) => {
            const rest = prev.filter((e) => e.id !== created.id);
            return [...rest, created];
          });
        }
      } catch (err) {
        setWebhookCreateError(err instanceof ApiError ? err.message : "Could not create that endpoint.");
        throw err;
      }
    },
    [workspaceId, fetchWebhookEndpoints],
  );

  const handleToggleWebhookActive = useCallback(
    async (id: string, active: boolean) => {
      setActionError(null);
      try {
        await api.patch(`/webhook-endpoints/${id}`, { isActive: active });
        await fetchWebhookEndpoints();
      } catch (err) {
        setActionError(errorText(err, "That did not work. Try again."));
      }
    },
    [fetchWebhookEndpoints]
  );

  const handleDeleteEndpoint = useCallback(
    async (id: string) => {
      setActionError(null);
      try {
        await api.delete(`/webhook-endpoints/${id}`);
        await fetchWebhookEndpoints();
      } catch (err) {
        setActionError(errorText(err, "That did not work. Try again."));
      }
    },
    [fetchWebhookEndpoints]
  );

  const handleLoadDeliveries = useCallback(async (endpointId: string) => {
    try {
      const data = await api.get<WebhookDelivery[]>(
        `/webhook-endpoints/${endpointId}/deliveries`
      );
      setDeliveries((prev) => ({ ...prev, [endpointId]: data }));
    } catch {
      // silently fail
    }
  }, []);

  // The answers in an open list can name what has closed since (spec 086): the lists are read again.
  useAccessMayHaveChanged(() => {
    setDeliveries({});
    for (const endpointId of Object.keys(deliveries)) void handleLoadDeliveries(endpointId);
  });

  const apiBaseUrl = absoluteApiUrl();

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold text-text">Integrations</h1>
      </div>
      <div className="flex-1 overflow-y-auto p-6 space-y-8">
        {refusal !== undefined && <ViewOnlyNotice what="page" reason={refusal} />}
        {actionError !== null && <p role="alert" className="text-sm text-danger">{actionError}</p>}

        {/* Connected integrations */}
        <section>
          <IntegrationList
            integrations={integrations}
            workspaceId={workspaceId}
            showArchived={showArchived}
            refusal={refusal}
            onToggleShowArchived={() => setShowArchived((s) => !s)}
            onSync={handleSync}
            onConfigure={setConfiguringId}
            onDisconnect={handleDisconnect}
            onTogglePause={handleTogglePause}
            onToggleArchive={handleToggleArchive}
            onCreated={fetchIntegrations}
          />
        </section>

        {/* Mapping editor (modal) */}
        <IntegrationMappingsDialog
          integration={
            configuringId
              ? (() => {
                  const found = integrations.find((i) => i.id === configuringId);
                  if (!found) return null;
                  return {
                    id: found.id,
                    provider: found.provider,
                    name: found.name,
                    config: found.config,
                    lastSyncAt: found.lastSyncAt,
                    syncStatus: found.syncStatus,
                  };
                })()
              : null
          }
          open={!!configuringId}
          onClose={() => setConfiguringId(null)}
          refusal={refusal}
          onChanged={fetchIntegrations}
        />

        {/* Webhook endpoints */}
        <section className="border-t border-border pt-6">
          <WebhookEndpointPanel
            endpoints={webhookEndpoints}
            deliveries={deliveries}
            baseUrl={apiBaseUrl}
            signatureCutoverDate={signatureCutoverDate}
            onCreateEndpoint={handleCreateEndpoint}
            createError={webhookCreateError}
            refusal={refusal}
            onToggleActive={handleToggleWebhookActive}
            onDelete={handleDeleteEndpoint}
            onLoadDeliveries={handleLoadDeliveries}
          />
        </section>
      </div>
    </div>
  );
}

export default withAccess({ notForGuests: true }, IntegrationsPage);
