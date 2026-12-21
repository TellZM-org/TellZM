"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Save, Bell, AlertTriangle, Eye, EyeOff } from "lucide-react";
import { CHANNEL_CONFIG_SCHEMAS, type ChannelKey, type ChannelConfigField } from "@axon/shared-types";
import { api } from "../../../../src/lib/api-client";
import { ServiceMissing } from "../../../../src/components/optional-services/ServiceMissing";

type Channel = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isEnabled: boolean;
  config: Record<string, unknown>;
};

export default function CommunicationChannelsAdminPage() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<Channel[]>("/admin/communication-channels");
      setChannels(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSave = useCallback(
    async (key: string, patch: { isEnabled?: boolean; config?: Record<string, unknown> }) => {
      const updated = await api.patch<Channel>(`/admin/communication-channels/${key}`, patch);
      setChannels((prev) => (prev ? prev.map((c) => (c.key === key ? updated : c)) : prev));
    },
    [],
  );

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
      <header className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
          <Bell size={20} className="text-accent" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold text-text">Communication channels</h1>
          <p className="text-sm text-text-muted mt-0.5">
            System-wide registry of how the app talks to users. Enable a channel here so workspace
            admins can pick it for their notification rules. Disabled channels are skipped by the
            dispatcher even if a workspace selects them.
          </p>
        </div>
      </header>

      {error && (
        <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading || !channels ? (
        <div className="flex items-center justify-center py-12 text-sm text-text-muted">
          <Loader2 className="animate-spin mr-2" size={14} /> Loading channels…
        </div>
      ) : (
        <div className="space-y-3">
          {channels.map((c) => (
            <ChannelRow key={c.key} channel={c} onSave={handleSave} />
          ))}
        </div>
      )}
    </div>
  );
}

function ChannelRow({
  channel,
  onSave,
}: {
  channel: Channel;
  onSave: (key: string, patch: { isEnabled?: boolean; config?: Record<string, unknown> }) => Promise<void>;
}) {
  const schema = CHANNEL_CONFIG_SCHEMAS[channel.key as ChannelKey] ?? { fields: [] };
  const [enabled, setEnabled] = useState(channel.isEnabled);
  const [values, setValues] = useState<Record<string, unknown>>(channel.config ?? {});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Re-sync when the parent pushes a fresh row.
  useEffect(() => {
    setEnabled(channel.isEnabled);
    setValues(channel.config ?? {});
  }, [channel]);

  const dirty =
    enabled !== channel.isEnabled ||
    JSON.stringify(values) !== JSON.stringify(channel.config ?? {});

  const handleSave = async () => {
    setError(null);
    // Validate required fields up front for clarity.
    const missing = schema.fields
      .filter((f) => f.required && (values[f.key] === undefined || values[f.key] === ""))
      .map((f) => f.label);
    if (missing.length > 0) {
      setError(`Required: ${missing.join(", ")}`);
      return;
    }
    setSaving(true);
    try {
      // Strip empty strings so the saved config stays clean.
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === null || v === "") continue;
        cleaned[k] = v;
      }
      await onSave(channel.key, { isEnabled: enabled, config: cleaned });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const setField = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <section className="border border-border rounded-lg bg-surface">
      <header className="flex items-center justify-between px-4 py-3 border-b border-border">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-text">{channel.name}</h2>
            <code className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
              {channel.key}
            </code>
          </div>
          {channel.description && (
            <p className="text-[11px] text-text-muted mt-0.5">{channel.description}</p>
          )}
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-text">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="cursor-pointer"
          />
          Enabled
        </label>
      </header>
      <div className="p-4 space-y-3">
        {schema.intro && (
          <p className="text-[11px] text-text-muted bg-surface-2/50 border border-border rounded px-2 py-1.5">
            {schema.intro}
          </p>
        )}
        {channel.key === "email" && (
          <ServiceMissing service="mail">
            This installation sends no email yet, also when this channel is on.
          </ServiceMissing>
        )}
        {schema.fields.length === 0 ? (
          <p className="text-[11px] text-text-muted italic">
            This channel has no settings — toggle <em>Enabled</em> above to use it.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {schema.fields.map((f) => (
              <FieldInput
                key={f.key}
                field={f}
                value={values[f.key]}
                onChange={(v) => setField(f.key, v)}
              />
            ))}
          </div>
        )}
        {error && (
          <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
            <AlertTriangle size={12} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            {dirty ? "Save changes" : "Saved"}
          </button>
        </div>
      </div>
    </section>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: ChannelConfigField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const colSpan = field.type === "textarea" ? "md:col-span-2" : "";
  const baseInput =
    "w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent";

  if (field.type === "boolean") {
    return (
      <div className={colSpan}>
        <label className="inline-flex items-center gap-2 text-sm text-text">
          <input
            type="checkbox"
            checked={!!value}
            onChange={(e) => onChange(e.target.checked)}
          />
          {field.label}
          {field.required && <span className="text-danger">*</span>}
        </label>
        {field.helpText && <p className="text-[10px] text-text-muted mt-0.5">{field.helpText}</p>}
      </div>
    );
  }

  if (field.type === "select") {
    return (
      <div className={colSpan}>
        <Label field={field} />
        <select
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          className={baseInput}
        >
          <option value="">— select —</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {field.helpText && <p className="text-[10px] text-text-muted mt-0.5">{field.helpText}</p>}
      </div>
    );
  }

  if (field.type === "textarea") {
    return (
      <div className={colSpan}>
        <Label field={field} />
        <textarea
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder}
          rows={3}
          className={baseInput + " font-mono text-xs"}
        />
        {field.helpText && <p className="text-[10px] text-text-muted mt-0.5">{field.helpText}</p>}
      </div>
    );
  }

  const inputType =
    field.type === "secret"
      ? revealed
        ? "text"
        : "password"
      : field.type === "number"
        ? "number"
        : field.type === "url"
          ? "url"
          : "text";

  return (
    <div className={colSpan}>
      <Label field={field} />
      <div className="relative">
        <input
          type={inputType}
          value={(value as string | number | undefined) ?? ""}
          onChange={(e) =>
            onChange(field.type === "number" ? (e.target.value ? Number(e.target.value) : undefined) : e.target.value)
          }
          placeholder={field.placeholder}
          className={baseInput + (field.secret ? " pr-8" : "")}
          autoComplete={field.secret ? "off" : undefined}
        />
        {field.secret && (
          <button
            type="button"
            onClick={() => setRevealed((r) => !r)}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
            tabIndex={-1}
          >
            {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
          </button>
        )}
      </div>
      {field.helpText && <p className="text-[10px] text-text-muted mt-0.5">{field.helpText}</p>}
    </div>
  );
}

function Label({ field }: { field: ChannelConfigField }) {
  return (
    <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">
      {field.label}
      {field.required && <span className="text-danger ml-0.5">*</span>}
    </label>
  );
}
