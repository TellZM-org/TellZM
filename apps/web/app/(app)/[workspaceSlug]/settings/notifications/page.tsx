"use client";

import { useMemo, useState, use } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, Loader2, Send, AlertTriangle, CheckCircle2, MessageSquare, ChevronDown, ChevronRight, Plus, Trash2, Save, RotateCcw } from "lucide-react";
import { CHANNEL_MESSAGE_HINTS, type ChannelKey } from "@axon/shared-types";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { api } from "../../../../../src/lib/api-client";
import { ServiceMissing } from "../../../../../src/components/optional-services/ServiceMissing";

type Channel = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isEnabled: boolean;
};

type Rule = {
  notificationTypeKey: string;
  name: string;
  description: string;
  category: "work" | "process" | "membership" | "system";
  defaultChannels: string[];
  channels: string[];
  isEnabled: boolean;
  isCustom: boolean;
};

type MessageTemplate = {
  id: string;
  workspaceId: string;
  typeKey: string;
  channelKey: ChannelKey;
  subject: string | null;
  body: string | null;
  templateId: string | null;
  variables: unknown;
  isEnabled: boolean;
};

const CATEGORY_LABEL: Record<Rule["category"], string> = {
  work: "Work",
  process: "Process engine",
  membership: "Membership",
  system: "System",
};

export default function WorkspaceNotificationsSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const qc = useQueryClient();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const workspaceId = workspace?.id;

  const { data: channels } = useQuery({
    queryKey: ["ws-channels", workspaceId ?? ""],
    queryFn: () => api.get<Channel[]>(`/workspaces/${workspaceId}/communication-channels`),
    enabled: !!workspaceId,
  });

  const { data: rules, isLoading } = useQuery({
    queryKey: ["ws-notification-rules", workspaceId ?? ""],
    queryFn: () => api.get<Rule[]>(`/workspaces/${workspaceId}/notification-rules`),
    enabled: !!workspaceId,
  });

  const updateMut = useMutation({
    mutationFn: (input: {
      typeKey: string;
      patch: { channels?: string[]; isEnabled?: boolean };
    }) =>
      api.patch(`/workspaces/${workspaceId}/notification-rules/${input.typeKey}`, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ws-notification-rules", workspaceId ?? ""] }),
  });

  // Reset a workspace rule to inherit the system default again.
  const resetMut = useMutation({
    mutationFn: (typeKey: string) =>
      api.delete(`/workspaces/${workspaceId}/notification-rules/${typeKey}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ws-notification-rules", workspaceId ?? ""] }),
  });

  const testMut = useMutation({
    mutationFn: (typeKey: string) =>
      api.post<{ channelsSent: string[]; channelsSkipped: { channel: string; reason: string }[] }>(
        `/workspaces/${workspaceId}/notification-rules/${typeKey}/test`,
        {},
      ),
  });

  const grouped = useMemo(() => {
    const map = new Map<Rule["category"], Rule[]>();
    for (const r of rules ?? []) {
      const arr = map.get(r.category) ?? [];
      arr.push(r);
      map.set(r.category, arr);
    }
    return Array.from(map.entries());
  }, [rules]);

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
      <header className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
          <Bell size={20} className="text-accent" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold text-text">Notifications</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Pick which channels each notification type uses for this workspace. Disabled channels
            are filtered out automatically. Hit <em>Test</em> on any row to send yourself a sample
            via the picked channels.
          </p>
        </div>
      </header>

      <ServiceMissing service="mail">
        This installation sends no email yet, so the email channel delivers nothing.
      </ServiceMissing>

      {isLoading || !rules || !channels ? (
        <div className="flex items-center justify-center py-12 text-sm text-text-muted">
          <Loader2 className="animate-spin mr-2" size={14} /> Loading…
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map(([category, categoryRules]) => (
            <section key={category} className="border border-border rounded-lg bg-surface overflow-hidden">
              <header className="px-4 py-2 border-b border-border bg-surface-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {CATEGORY_LABEL[category]}
                </h2>
              </header>
              <div className="divide-y divide-border">
                {categoryRules.map((rule) => (
                  <RuleRow
                    key={rule.notificationTypeKey}
                    rule={rule}
                    channels={channels}
                    workspaceId={workspaceId ?? ""}
                    onUpdate={(patch) =>
                      updateMut.mutateAsync({ typeKey: rule.notificationTypeKey, patch })
                    }
                    onReset={() => resetMut.mutateAsync(rule.notificationTypeKey)}
                    onTest={() => testMut.mutateAsync(rule.notificationTypeKey)}
                    isSaving={
                      updateMut.isPending &&
                      updateMut.variables?.typeKey === rule.notificationTypeKey
                    }
                    testResult={
                      testMut.variables === rule.notificationTypeKey
                        ? testMut.data ?? null
                        : null
                    }
                    isTesting={
                      testMut.isPending && testMut.variables === rule.notificationTypeKey
                    }
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function RuleRow({
  rule,
  channels,
  workspaceId,
  onUpdate,
  onReset,
  onTest,
  isSaving,
  testResult,
  isTesting,
}: {
  rule: Rule;
  channels: Channel[];
  workspaceId: string;
  onUpdate: (patch: { channels?: string[]; isEnabled?: boolean }) => Promise<unknown>;
  onReset: () => Promise<unknown>;
  onTest: () => Promise<unknown>;
  isSaving: boolean;
  testResult: { channelsSent: string[]; channelsSkipped: { channel: string; reason: string }[] } | null;
  isTesting: boolean;
}) {
  const [messagesOpen, setMessagesOpen] = useState(false);

  const toggleChannel = async (key: string) => {
    const next = rule.channels.includes(key)
      ? rule.channels.filter((c) => c !== key)
      : [...rule.channels, key];
    await onUpdate({ channels: next });
  };

  const toggleEnabled = async () => {
    await onUpdate({ isEnabled: !rule.isEnabled });
  };

  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-text">{rule.name}</span>
            {rule.isCustom ? (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent"
                title="This workspace has overridden the system default"
              >
                customized
              </span>
            ) : (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted"
                title="Inheriting system-wide default. Tweak any setting to customize."
              >
                inherits system
              </span>
            )}
            {!rule.isEnabled && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-warning/10 text-warning">
                muted
              </span>
            )}
          </div>
          <p className="text-[11px] text-text-muted mt-0.5">{rule.description}</p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMessagesOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded text-text-muted hover:text-text hover:bg-surface-2"
            title="Edit per-channel message templates for this notification type"
          >
            {messagesOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
            <MessageSquare size={10} />
            Messages
          </button>
          {rule.isCustom && (
            <button
              type="button"
              onClick={() => void onReset()}
              disabled={isSaving}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-40"
              title="Drop this workspace's override and inherit the system default again"
            >
              <RotateCcw size={10} /> Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => void toggleEnabled()}
            disabled={isSaving}
            className="px-2 py-1 text-[11px] rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-40"
            title={rule.isEnabled ? "Mute this notification type" : "Unmute"}
          >
            {rule.isEnabled ? "Mute" : "Unmute"}
          </button>
          <button
            type="button"
            onClick={() => void onTest()}
            disabled={isTesting || !rule.isEnabled || rule.channels.length === 0}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-border text-text-muted hover:text-text disabled:opacity-40"
            title="Send yourself a sample via the picked channels"
          >
            {isTesting ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
            Test
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-2">
        {channels.map((c) => {
          const checked = rule.channels.includes(c.key);
          const disabled = !c.isEnabled;
          return (
            <label
              key={c.key}
              className={`inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded border cursor-pointer transition-colors ${
                disabled
                  ? "border-border bg-surface-2/50 text-text-muted/60 cursor-not-allowed"
                  : checked
                    ? "border-accent/40 bg-accent/10 text-accent"
                    : "border-border text-text-muted hover:text-text hover:bg-surface-2"
              }`}
              title={disabled ? "Channel disabled by super admin" : c.description ?? c.name}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || isSaving}
                onChange={() => void toggleChannel(c.key)}
                className="w-3 h-3"
              />
              {c.name}
            </label>
          );
        })}
      </div>

      {testResult && (
        <div className="mt-2 text-[10px] flex flex-wrap items-center gap-2">
          {testResult.channelsSent.length > 0 && (
            <span className="inline-flex items-center gap-1 text-success">
              <CheckCircle2 size={10} /> sent: {testResult.channelsSent.join(", ")}
            </span>
          )}
          {testResult.channelsSkipped.length > 0 && (
            <span className="inline-flex items-center gap-1 text-warning">
              <AlertTriangle size={10} /> skipped:{" "}
              {testResult.channelsSkipped.map((s) => `${s.channel} (${s.reason})`).join(", ")}
            </span>
          )}
        </div>
      )}

      {messagesOpen && (
        <MessagesPanel
          workspaceId={workspaceId}
          rule={rule}
          channels={channels}
        />
      )}
    </div>
  );
}

// ─── Per-(type × channel) message editor ───────────────────
// Renders one card per channel currently selected on the rule. Each card lets
// the admin author the actual subject/body (or templateId+variables for
// WhatsApp) the dispatcher will render against {{user}}, {{workspace}},
// {{title}}, {{body}}, and {{data.…}} at send time.

function MessagesPanel({
  workspaceId,
  rule,
  channels,
}: {
  workspaceId: string;
  rule: Rule;
  channels: Channel[];
}) {
  const { data: templates, isLoading } = useQuery({
    queryKey: ["ws-msg-templates", workspaceId, rule.notificationTypeKey],
    queryFn: () =>
      api.get<MessageTemplate[]>(
        `/workspaces/${workspaceId}/notification-rules/messages?typeKey=${rule.notificationTypeKey}`,
      ),
    enabled: !!workspaceId,
  });

  // Show an editor per channel that's selected on this rule (we don't bother
  // with channels the admin hasn't picked — they're never sent anyway).
  const activeChannelKeys = rule.channels.filter((k) =>
    channels.some((c) => c.key === k && c.isEnabled),
  ) as ChannelKey[];

  if (rule.channels.length === 0) {
    return (
      <div className="mt-3 px-3 py-2 text-[11px] text-text-muted bg-surface-2/40 border border-border rounded">
        Pick at least one channel above to author messages for it.
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-2">
      <p className="text-[10px] text-text-muted">
        Per-channel messages. Use{" "}
        <code className="px-1 rounded bg-surface-2">{"{{user.name}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{workspace.name}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{title}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{body}}"}</code>, or{" "}
        <code className="px-1 rounded bg-surface-2">{"{{data.foo}}"}</code> to interpolate the
        event payload. Leave blank to fall back to the system default.
      </p>
      {isLoading ? (
        <div className="text-[11px] text-text-muted flex items-center gap-1">
          <Loader2 size={10} className="animate-spin" /> Loading templates…
        </div>
      ) : (
        activeChannelKeys.map((channelKey) => {
          const channel = channels.find((c) => c.key === channelKey);
          const existing = templates?.find((t) => t.channelKey === channelKey);
          return (
            <MessageTemplateCard
              key={channelKey}
              workspaceId={workspaceId}
              typeKey={rule.notificationTypeKey}
              channelKey={channelKey}
              channelName={channel?.name ?? channelKey}
              template={existing ?? null}
            />
          );
        })
      )}
    </div>
  );
}

function MessageTemplateCard({
  workspaceId,
  typeKey,
  channelKey,
  channelName,
  template,
}: {
  workspaceId: string;
  typeKey: string;
  channelKey: ChannelKey;
  channelName: string;
  template: MessageTemplate | null;
}) {
  const qc = useQueryClient();
  const hint = CHANNEL_MESSAGE_HINTS[channelKey];
  const [subject, setSubject] = useState<string>(template?.subject ?? "");
  const [body, setBody] = useState<string>(template?.body ?? "");
  const [templateId, setTemplateId] = useState<string>(template?.templateId ?? "");
  const [variables, setVariables] = useState<string[]>(
    Array.isArray(template?.variables)
      ? (template?.variables as unknown[]).map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
      : [],
  );
  const [error, setError] = useState<string | null>(null);

  const saveMut = useMutation({
    mutationFn: () =>
      api.patch(`/workspaces/${workspaceId}/notification-rules/${typeKey}/messages/${channelKey}`, {
        subject: hint.fields.includes("subject") ? subject || null : undefined,
        body: hint.fields.includes("body") ? body || null : undefined,
        templateId: hint.fields.includes("templateId") ? templateId || null : undefined,
        variables: hint.fields.includes("variables") ? variables : undefined,
      }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["ws-msg-templates", workspaceId, typeKey] });
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : "Save failed");
    },
  });

  // "Reset to system default" — drop the workspace's override row so the
  // dispatcher falls through to the system template.
  const resetMut = useMutation({
    mutationFn: () =>
      api.delete(`/workspaces/${workspaceId}/notification-rules/${typeKey}/messages/${channelKey}`),
    onSuccess: () => {
      setError(null);
      setSubject("");
      setBody("");
      setTemplateId("");
      setVariables([]);
      void qc.invalidateQueries({ queryKey: ["ws-msg-templates", workspaceId, typeKey] });
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : "Reset failed");
    },
  });

  return (
    <section className="border border-border rounded bg-surface-2/40">
      <header className="flex items-center justify-between px-3 py-1.5 border-b border-border">
        <h4 className="text-xs font-semibold text-text">
          {channelName} <code className="ml-1 text-[10px] text-text-muted">{channelKey}</code>
          {template ? (
            <span
              className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent"
              title="This workspace overrides the system template"
            >
              custom
            </span>
          ) : (
            <span
              className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted"
              title="Inheriting system default. Type something + Save to customize."
            >
              inherits system
            </span>
          )}
        </h4>
        <div className="flex items-center gap-1">
          {template && (
            <button
              type="button"
              onClick={() => resetMut.mutate()}
              disabled={resetMut.isPending}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
              title="Drop this workspace's override and use the system default"
            >
              {resetMut.isPending ? (
                <Loader2 size={10} className="animate-spin" />
              ) : (
                <RotateCcw size={10} />
              )}
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => saveMut.mutate()}
            disabled={saveMut.isPending}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {saveMut.isPending ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />}
            Save
          </button>
        </div>
      </header>
      <div className="p-3 space-y-2">
        <p className="text-[10px] text-text-muted">{hint.intro}</p>
        {hint.fields.includes("subject") && (
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-0.5">
              Subject / title
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g. {{title}} — {{workspace.name}}"
              className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            />
          </div>
        )}
        {hint.fields.includes("body") && (
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-0.5">
              Body
            </label>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={"Hi {{user.name}}, {{title}}\n{{body}}"}
              rows={3}
              className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent font-mono"
            />
          </div>
        )}
        {hint.fields.includes("templateId") && (
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-0.5">
              WhatsApp template name / id
              <span className="text-danger ml-0.5">*</span>
            </label>
            <input
              type="text"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              placeholder="tellzm_notification"
              className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            />
            <p className="text-[10px] text-text-muted mt-0.5">
              Must match a template approved for your WhatsApp Business / MyAlice account.
            </p>
          </div>
        )}
        {hint.fields.includes("variables") && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[10px] uppercase tracking-wide text-text-muted">
                Template variables (in order)
              </label>
              <button
                type="button"
                onClick={() => setVariables((vs) => [...vs, ""])}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded text-text-muted hover:text-text hover:bg-surface-2"
              >
                <Plus size={10} /> Add variable
              </button>
            </div>
            {variables.length === 0 ? (
              <p className="text-[10px] text-text-muted italic">
                No variables — the template will be sent as-is.
              </p>
            ) : (
              <ul className="space-y-1">
                {variables.map((v, idx) => (
                  <li key={idx} className="flex items-center gap-1">
                    <span className="text-[10px] text-text-muted w-8 shrink-0 text-right">
                      {`{{${idx + 1}}}`}
                    </span>
                    <input
                      type="text"
                      value={v}
                      onChange={(e) =>
                        setVariables((vs) => vs.map((x, i) => (i === idx ? e.target.value : x)))
                      }
                      placeholder={idx === 0 ? "{{user.name}}" : "{{title}}"}
                      className="flex-1 px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setVariables((vs) => vs.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-text-muted hover:text-danger"
                      title="Remove"
                    >
                      <Trash2 size={10} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {error && (
          <p className="text-[10px] text-danger flex items-center gap-1">
            <AlertTriangle size={10} /> {error}
          </p>
        )}
      </div>
    </section>
  );
}
