"use client";

import { useState, useCallback } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  X,
  Github,
  MessageSquare,
  Globe,
  Plug,
  CheckCircle,
  AlertCircle,
  Loader2,
} from "lucide-react";
import { api, ApiError } from "../../lib/api-client";

type Provider = "GITHUB" | "GENERIC_REST" | "SLACK";

type ProviderOption = {
  id: Provider;
  label: string;
  description: string;
  icon: typeof Plug;
};

const PROVIDERS: ProviderOption[] = [
  {
    id: "GITHUB",
    label: "GitHub",
    description: "Sync issues from GitHub repositories as tasks",
    icon: Github,
  },
  {
    id: "GENERIC_REST",
    label: "REST API",
    description: "Connect to any REST API with configurable endpoints",
    icon: Globe,
  },
  {
    id: "SLACK",
    label: "Slack",
    description: "Send notifications and updates to Slack channels",
    icon: MessageSquare,
  },
];

type FormState = {
  name: string;
  // GitHub
  owner: string;
  repo: string;
  accessToken: string;
  // REST
  baseUrl: string;
  endpoint: string;
  authType: "bearer" | "api_key" | "basic";
  apiKey: string;
  username: string;
  password: string;
  dataPath: string;
  idField: string;
  entityName: string;
  // Slack
  slackToken: string;
  channel: string;
};

const initialFormState: FormState = {
  name: "",
  owner: "",
  repo: "",
  accessToken: "",
  baseUrl: "",
  endpoint: "",
  authType: "bearer",
  apiKey: "",
  username: "",
  password: "",
  dataPath: "",
  idField: "id",
  entityName: "record",
  slackToken: "",
  channel: "",
};

type TestResult = {
  status: "idle" | "testing" | "success" | "error";
  message: string;
};

type ConnectIntegrationModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId?: string;
  onCreated?: () => void;
};

export function ConnectIntegrationModal({
  open,
  onOpenChange,
  workspaceId,
  onCreated,
}: ConnectIntegrationModalProps) {
  const [step, setStep] = useState<"pick" | "configure">("pick");
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [form, setForm] = useState<FormState>(initialFormState);
  const [testResult, setTestResult] = useState<TestResult>({
    status: "idle",
    message: "",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const resetState = useCallback(() => {
    setStep("pick");
    setSelectedProvider(null);
    setForm(initialFormState);
    setTestResult({ status: "idle", message: "" });
    setIsSubmitting(false);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) resetState();
      onOpenChange(nextOpen);
    },
    [onOpenChange, resetState],
  );

  const updateField = useCallback(
    <K extends keyof FormState>(field: K, value: FormState[K]) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  const handlePickProvider = useCallback(
    (provider: Provider) => {
      setSelectedProvider(provider);
      setStep("configure");
      updateField("name", PROVIDERS.find((p) => p.id === provider)?.label ?? "");
    },
    [updateField],
  );

  const handleSubmit = useCallback(async () => {
    if (!selectedProvider || !workspaceId) return;
    setIsSubmitting(true);

    try {
      let config: Record<string, unknown> = {};
      let credentials: Record<string, unknown> = {};

      switch (selectedProvider) {
        case "GITHUB":
          config = { owner: form.owner, repo: form.repo };
          credentials = { accessToken: form.accessToken };
          break;
        case "GENERIC_REST":
          config = {
            baseUrl: form.baseUrl,
            endpoint: form.endpoint,
            authType: form.authType,
            dataPath: form.dataPath,
            idField: form.idField,
            entityName: form.entityName,
          };
          if (form.authType === "bearer") {
            credentials = { accessToken: form.accessToken };
          } else if (form.authType === "api_key") {
            credentials = { apiKey: form.apiKey };
          } else if (form.authType === "basic") {
            credentials = { username: form.username, password: form.password };
          }
          break;
        case "SLACK":
          config = { channel: form.channel };
          credentials = { accessToken: form.slackToken };
          break;
      }

      const created = await api.post<{ id: string }>(`/workspaces/${workspaceId}/integrations`, {
        provider: selectedProvider,
        name: form.name,
        config,
        credentials,
      });

      // Only an integration that answers is kept; otherwise a second try would leave two of them.
      setTestResult({ status: "testing", message: "Testing connection…" });
      const test = await api
        .post<{ connected: boolean; message: string }>(`/integrations/${created.id}/test`, {})
        .catch((err: unknown) => ({ connected: false, message: err instanceof Error ? err.message : "" }));
      if (!test.connected) {
        await api.delete(`/integrations/${created.id}`).catch(() => onCreated?.());
        setTestResult({ status: "error", message: test.message || "The connection does not work. Check the details above." });
        return;
      }
      onCreated?.();
      handleOpenChange(false);
    } catch (err) {
      setTestResult({
        status: "error",
        message:
          err instanceof ApiError
            ? err.message
            : "Failed to create integration. Please check your configuration.",
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedProvider, workspaceId, form, onCreated, handleOpenChange]);

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg bg-surface border border-border rounded-xl shadow-xl z-50 max-h-[85vh] overflow-y-auto">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b border-border">
            <Dialog.Title className="text-sm font-semibold text-text">
              {step === "pick"
                ? "Connect Integration"
                : `Configure ${PROVIDERS.find((p) => p.id === selectedProvider)?.label ?? ""}`}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="p-4">
            {step === "pick" && (
              <div className="grid gap-2">
                {PROVIDERS.map((provider) => (
                  <button
                    key={provider.id}
                    onClick={() => handlePickProvider(provider.id)}
                    className="flex items-center gap-3 p-3 rounded-lg border border-border hover:border-accent/50 hover:bg-surface-2 transition-colors text-left"
                  >
                    <div className="w-10 h-10 rounded-lg bg-surface-2 flex items-center justify-center flex-shrink-0">
                      <provider.icon size={20} className="text-text" />
                    </div>
                    <div>
                      <div className="text-sm font-medium text-text">
                        {provider.label}
                      </div>
                      <div className="text-xs text-text-muted">
                        {provider.description}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {step === "configure" && (
              <div className="space-y-4">
                {/* Name field (all providers) */}
                <div>
                  <label className="block text-xs font-medium text-text-muted mb-1">
                    Integration Name
                  </label>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => updateField("name", e.target.value)}
                    placeholder="My Integration"
                    className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>

                {/* GitHub fields */}
                {selectedProvider === "GITHUB" && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          Owner
                        </label>
                        <input
                          type="text"
                          value={form.owner}
                          onChange={(e) => updateField("owner", e.target.value)}
                          placeholder="octocat"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          Repository
                        </label>
                        <input
                          type="text"
                          value={form.repo}
                          onChange={(e) => updateField("repo", e.target.value)}
                          placeholder="my-repo"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Personal Access Token
                      </label>
                      <input
                        type="password"
                        value={form.accessToken}
                        onChange={(e) =>
                          updateField("accessToken", e.target.value)
                        }
                        placeholder="ghp_..."
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                  </>
                )}

                {/* REST API fields */}
                {selectedProvider === "GENERIC_REST" && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Base URL
                      </label>
                      <input
                        type="url"
                        value={form.baseUrl}
                        onChange={(e) => updateField("baseUrl", e.target.value)}
                        placeholder="https://api.example.com"
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Endpoint Path
                      </label>
                      <input
                        type="text"
                        value={form.endpoint}
                        onChange={(e) =>
                          updateField("endpoint", e.target.value)
                        }
                        placeholder="/v1/items"
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Auth Type
                      </label>
                      <select
                        value={form.authType}
                        onChange={(e) =>
                          updateField(
                            "authType",
                            e.target.value as "bearer" | "api_key" | "basic",
                          )
                        }
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
                      >
                        <option value="bearer">Bearer Token</option>
                        <option value="api_key">API Key</option>
                        <option value="basic">Basic Auth</option>
                      </select>
                    </div>
                    {form.authType === "bearer" && (
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          Bearer Token
                        </label>
                        <input
                          type="password"
                          value={form.accessToken}
                          onChange={(e) =>
                            updateField("accessToken", e.target.value)
                          }
                          placeholder="Token"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                    )}
                    {form.authType === "api_key" && (
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          API Key
                        </label>
                        <input
                          type="password"
                          value={form.apiKey}
                          onChange={(e) =>
                            updateField("apiKey", e.target.value)
                          }
                          placeholder="Your API key"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                    )}
                    {form.authType === "basic" && (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-text-muted mb-1">
                            Username
                          </label>
                          <input
                            type="text"
                            value={form.username}
                            onChange={(e) =>
                              updateField("username", e.target.value)
                            }
                            className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-text-muted mb-1">
                            Password
                          </label>
                          <input
                            type="password"
                            value={form.password}
                            onChange={(e) =>
                              updateField("password", e.target.value)
                            }
                            className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                          />
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          Data Path
                        </label>
                        <input
                          type="text"
                          value={form.dataPath}
                          onChange={(e) =>
                            updateField("dataPath", e.target.value)
                          }
                          placeholder="data.items"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          ID Field
                        </label>
                        <input
                          type="text"
                          value={form.idField}
                          onChange={(e) =>
                            updateField("idField", e.target.value)
                          }
                          placeholder="id"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-text-muted mb-1">
                          Entity Name
                        </label>
                        <input
                          type="text"
                          value={form.entityName}
                          onChange={(e) =>
                            updateField("entityName", e.target.value)
                          }
                          placeholder="record"
                          className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* Slack fields */}
                {selectedProvider === "SLACK" && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Bot Token
                      </label>
                      <input
                        type="password"
                        value={form.slackToken}
                        onChange={(e) =>
                          updateField("slackToken", e.target.value)
                        }
                        placeholder="xoxb-..."
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">
                        Default Channel
                      </label>
                      <input
                        type="text"
                        value={form.channel}
                        onChange={(e) =>
                          updateField("channel", e.target.value)
                        }
                        placeholder="#general"
                        className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                  </>
                )}

                {/* Test result */}
                {testResult.status !== "idle" && (
                  <div
                    className={`flex items-center gap-2 p-3 rounded-lg text-sm ${
                      testResult.status === "success"
                        ? "bg-success/10 text-success"
                        : testResult.status === "error"
                          ? "bg-danger/10 text-danger"
                          : "bg-surface-2 text-text-muted"
                    }`}
                  >
                    {testResult.status === "testing" && (
                      <Loader2 size={16} className="animate-spin" />
                    )}
                    {testResult.status === "success" && (
                      <CheckCircle size={16} />
                    )}
                    {testResult.status === "error" && (
                      <AlertCircle size={16} />
                    )}
                    <span>{testResult.message}</span>
                  </div>
                )}

                {/* Actions */}
                <div className="flex items-center justify-between pt-2">
                  <button
                    onClick={() => {
                      setStep("pick");
                      setSelectedProvider(null);
                      setTestResult({ status: "idle", message: "" });
                    }}
                    className="text-sm text-text-muted hover:text-text transition-colors"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={!form.name || isSubmitting}
                    className="px-4 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50"
                  >
                    {isSubmitting ? "Connecting…" : "Connect"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
