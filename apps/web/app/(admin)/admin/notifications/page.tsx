"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Send,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Save,
  Plus,
  Trash2,
  RotateCcw,
} from "lucide-react";
import { CHANNEL_MESSAGE_HINTS, type ChannelKey } from "@axon/shared-types";
import { api } from "../../../../src/lib/api-client";
import { ServiceMissing } from "../../../../src/components/optional-services/ServiceMissing";
import { product } from "@edition/product";

/** Never sent by an installation without plans. */
const ABOUT_PLANS = /^(billing\.|workflow\.usage_)/;

type Channel = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isEnabled: boolean;
};

type SystemRule = {
  notificationTypeKey: string;
  name: string;
  description: string;
  category: "work" | "process" | "membership" | "system";
  codeDefaultChannels: string[];
  channels: string[];
  isEnabled: boolean;
  isCustom: boolean;
};

type SystemMessageTemplate = {
  id: string;
  typeKey: string;
  channelKey: ChannelKey;
  subject: string | null;
  body: string | null;
  templateId: string | null;
  variables: unknown;
  isEnabled: boolean;
};

const CATEGORY_LABEL: Record<SystemRule["category"], string> = {
  work: "Work",
  process: "Process engine",
  membership: "Membership",
  system: "System",
};

export default function AdminNotificationsPage() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [rules, setRules] = useState<SystemRule[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [chs, rs] = await Promise.all([
        api.get<Channel[]>("/admin/communication-channels"),
        api.get<SystemRule[]>("/admin/notification-rules"),
      ]);
      setChannels(chs);
      setRules(rs);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const grouped = useMemo(() => {
    const map = new Map<SystemRule["category"], SystemRule[]>();
    for (const r of rules ?? []) {
      if (!product.plans && ABOUT_PLANS.test(r.notificationTypeKey)) continue;
      const arr = map.get(r.category) ?? [];
      arr.push(r);
      map.set(r.category, arr);
    }
    return Array.from(map.entries());
  }, [rules]);

  const handleRuleSave = useCallback(
    async (typeKey: string, patch: { channels?: string[]; isEnabled?: boolean }) => {
      const updated = await api.patch<{ notificationTypeKey: string }>(
        `/admin/notification-rules/${typeKey}`,
        patch,
      );
      setRules((prev) =>
        prev
          ? prev.map((r) =>
              r.notificationTypeKey === typeKey
                ? { ...r, ...patch, isCustom: true }
                : r,
            )
          : prev,
      );
      return updated;
    },
    [],
  );

  const handleRuleReset = useCallback(async (rule: SystemRule) => {
    await api.delete(`/admin/notification-rules/${rule.notificationTypeKey}`);
    // After reset, the rule reverts to code defaults.
    setRules((prev) =>
      prev
        ? prev.map((r) =>
            r.notificationTypeKey === rule.notificationTypeKey
              ? {
                  ...r,
                  channels: r.codeDefaultChannels,
                  isEnabled: true,
                  isCustom: false,
                }
              : r,
          )
        : prev,
    );
  }, []);

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
      <header className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
          <Bell size={20} className="text-accent" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold text-text">System notifications</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Org-wide defaults every workspace inherits. Each row is one notification type — pick
            which channels fire by default and author the wording. Workspaces can override on
            their own settings page or reset back to these system defaults.
          </p>
        </div>
      </header>

      <ServiceMissing service="mail">
        This installation sends no email yet, so the email channel delivers nothing.
      </ServiceMissing>

      {error && (
        <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading || !rules || !channels ? (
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
                  <SystemRuleRow
                    key={rule.notificationTypeKey}
                    rule={rule}
                    channels={channels}
                    onSave={handleRuleSave}
                    onReset={handleRuleReset}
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

function SystemRuleRow({
  rule,
  channels,
  onSave,
  onReset,
}: {
  rule: SystemRule;
  channels: Channel[];
  onSave: (typeKey: string, patch: { channels?: string[]; isEnabled?: boolean }) => Promise<unknown>;
  onReset: (rule: SystemRule) => Promise<void>;
}) {
  const [savingChannel, setSavingChannel] = useState<string | null>(null);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [testResult, setTestResult] = useState<{
    channelsSent: string[];
    channelsSkipped: { channel: string; reason: string }[];
  } | null>(null);
  const [testing, setTesting] = useState(false);

  const toggleChannel = async (key: string) => {
    setSavingChannel(key);
    try {
      const next = rule.channels.includes(key)
        ? rule.channels.filter((c) => c !== key)
        : [...rule.channels, key];
      await onSave(rule.notificationTypeKey, { channels: next });
    } finally {
      setSavingChannel(null);
    }
  };

  const toggleEnabled = async () => {
    setSavingChannel("__rule__");
    try {
      await onSave(rule.notificationTypeKey, { isEnabled: !rule.isEnabled });
    } finally {
      setSavingChannel(null);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.post<{
        channelsSent: string[];
        channelsSkipped: { channel: string; reason: string }[];
      }>(`/admin/notification-rules/${rule.notificationTypeKey}/test`, {});
      setTestResult(r);
    } catch (e) {
      setTestResult({
        channelsSent: [],
        channelsSkipped: [{ channel: "(test)", reason: e instanceof Error ? e.message : "Failed" }],
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-text">{rule.name}</span>
            <code className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
              {rule.notificationTypeKey}
            </code>
            {rule.isCustom ? (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent">
                custom
              </span>
            ) : (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
                code default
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
            title="Edit per-channel system messages"
          >
            {messagesOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
            <MessageSquare size={10} />
            Messages
          </button>
          {rule.isCustom && (
            <button
              type="button"
              onClick={() => void onReset(rule)}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded text-text-muted hover:text-text hover:bg-surface-2"
              title="Drop the custom override and revert to code defaults"
            >
              <RotateCcw size={10} /> Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => void toggleEnabled()}
            disabled={savingChannel === "__rule__"}
            className="px-2 py-1 text-[11px] rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-40"
          >
            {rule.isEnabled ? "Mute" : "Unmute"}
          </button>
          <button
            type="button"
            onClick={() => void sendTest()}
            disabled={testing || !rule.isEnabled || rule.channels.length === 0}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-border text-text-muted hover:text-text disabled:opacity-40"
            title="Send yourself a sample using these system defaults"
          >
            {testing ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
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
                disabled={disabled || savingChannel === c.key}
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
        <SystemMessagesPanel rule={rule} channels={channels} />
      )}
    </div>
  );
}

function SystemMessagesPanel({
  rule,
  channels,
}: {
  rule: SystemRule;
  channels: Channel[];
}) {
  const [templates, setTemplates] = useState<SystemMessageTemplate[] | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await api.get<SystemMessageTemplate[]>(
        `/admin/notification-rules/messages?typeKey=${rule.notificationTypeKey}`,
      );
      setTemplates(rows);
    } finally {
      setLoading(false);
    }
  }, [rule.notificationTypeKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Show one card per channel actually selected on this system rule.
  const activeChannelKeys = rule.channels.filter((k) =>
    channels.some((c) => c.key === k && c.isEnabled),
  ) as ChannelKey[];

  if (rule.channels.length === 0) {
    return (
      <div className="mt-3 px-3 py-2 text-[11px] text-text-muted bg-surface-2/40 border border-border rounded">
        Pick at least one channel above to author system messages for it.
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-2">
      <p className="text-[10px] text-text-muted">
        System defaults — workspaces inherit these unless they author their own override. Use{" "}
        <code className="px-1 rounded bg-surface-2">{"{{user.name}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{workspace.name}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{title}}"}</code>,{" "}
        <code className="px-1 rounded bg-surface-2">{"{{body}}"}</code>, or{" "}
        <code className="px-1 rounded bg-surface-2">{"{{data.foo}}"}</code> placeholders.
      </p>
      {loading ? (
        <div className="text-[11px] text-text-muted flex items-center gap-1">
          <Loader2 size={10} className="animate-spin" /> Loading…
        </div>
      ) : (
        activeChannelKeys.map((channelKey) => {
          const channel = channels.find((c) => c.key === channelKey);
          const existing = templates?.find((t) => t.channelKey === channelKey);
          return (
            <SystemMessageTemplateCard
              key={channelKey}
              typeKey={rule.notificationTypeKey}
              channelKey={channelKey}
              channelName={channel?.name ?? channelKey}
              template={existing ?? null}
              onAfterSave={() => void refresh()}
            />
          );
        })
      )}
    </div>
  );
}

function SystemMessageTemplateCard({
  typeKey,
  channelKey,
  channelName,
  template,
  onAfterSave,
}: {
  typeKey: string;
  channelKey: ChannelKey;
  channelName: string;
  template: SystemMessageTemplate | null;
  onAfterSave: () => void;
}) {
  const hint = CHANNEL_MESSAGE_HINTS[channelKey];
  const [subject, setSubject] = useState<string>(template?.subject ?? "");
  const [body, setBody] = useState<string>(template?.body ?? "");
  const [templateId, setTemplateId] = useState<string>(template?.templateId ?? "");
  const [variables, setVariables] = useState<string[]>(
    Array.isArray(template?.variables)
      ? (template?.variables as unknown[]).map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
      : [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.patch(`/admin/notification-rules/${typeKey}/messages/${channelKey}`, {
        subject: hint.fields.includes("subject") ? subject || null : undefined,
        body: hint.fields.includes("body") ? body || null : undefined,
        templateId: hint.fields.includes("templateId") ? templateId || null : undefined,
        variables: hint.fields.includes("variables") ? variables : undefined,
      });
      onAfterSave();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.delete(`/admin/notification-rules/${typeKey}/messages/${channelKey}`);
      setSubject("");
      setBody("");
      setTemplateId("");
      setVariables([]);
      onAfterSave();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reset failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="border border-border rounded bg-surface-2/40">
      <header className="flex items-center justify-between px-3 py-1.5 border-b border-border">
        <h4 className="text-xs font-semibold text-text">
          {channelName} <code className="ml-1 text-[10px] text-text-muted">{channelKey}</code>
          {!template && (
            <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
              not set
            </span>
          )}
        </h4>
        <div className="flex items-center gap-1">
          {template && (
            <button
              type="button"
              onClick={() => void reset()}
              disabled={saving}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
              title="Clear this system template (workspaces will fall through to caller-provided text)"
            >
              <RotateCcw size={10} /> Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {saving ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />}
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
                      onClick={() => setVariables((vs) => vs.filter((_, i) => i !== idx))}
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
