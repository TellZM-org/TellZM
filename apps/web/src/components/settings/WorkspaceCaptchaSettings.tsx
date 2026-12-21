"use client";

import { useEffect, useState } from "react";
import { Loader2, Shield, Trash2 } from "lucide-react";
import type { CaptchaProvider } from "@axon/shared-types";
import { ApiError } from "../../lib/api-client";
import {
  useUpdateWorkspaceCaptchaSettings,
  useWorkspaceCaptchaSettings,
} from "../../hooks/useWorkspaceCaptchaSettings";
import { useToast } from "../ui/Toast";

const PROVIDER_OPTIONS: Array<{ value: CaptchaProvider; label: string }> = [
  { value: "none", label: "None" },
  { value: "turnstile", label: "Cloudflare Turnstile" },
  { value: "hcaptcha", label: "hCaptcha" },
  { value: "recaptcha", label: "Google reCAPTCHA v3" },
];

type Props = {
  workspaceId: string;
};

export function WorkspaceCaptchaSettings({ workspaceId }: Props) {
  const { toast } = useToast();
  const settings = useWorkspaceCaptchaSettings(workspaceId);
  const update = useUpdateWorkspaceCaptchaSettings(workspaceId);

  const [provider, setProvider] = useState<CaptchaProvider>("none");
  const [siteKey, setSiteKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [minScore, setMinScore] = useState(0.5);
  const [enabledForPublicForms, setEnabledForPublicForms] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings.data) return;
    setProvider(settings.data.provider);
    setSiteKey(settings.data.siteKey ?? "");
    setMinScore(settings.data.minScore);
    setEnabledForPublicForms(settings.data.enabledForPublicForms);
    setSecretKey("");
    setClearSecret(false);
    setEnableError(null);
  }, [settings.data]);

  if (settings.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-text-muted py-4">
        <Loader2 className="animate-spin" size={14} />
        Loading CAPTCHA settings…
      </div>
    );
  }

  if (settings.isError) {
    const forbidden =
      settings.error instanceof ApiError && settings.error.status === 403;
    return (
      <p className="text-sm text-text-muted py-4">
        {forbidden ? "Admin access required to manage CAPTCHA settings." : "Failed to load CAPTCHA settings."}
      </p>
    );
  }

  const secretConfigured = settings.data?.secretConfigured ?? false;
  const showProviderFields = provider !== "none";

  async function handleSave() {
    setEnableError(null);
    const body: {
      provider: CaptchaProvider;
      siteKey?: string | null;
      secretKey?: string;
      minScore?: number;
      enabledForPublicForms: boolean;
    } = {
      provider,
      enabledForPublicForms,
    };

    if (showProviderFields) {
      body.siteKey = siteKey.trim() || null;
    } else {
      body.siteKey = null;
    }

    if (provider === "recaptcha") {
      body.minScore = minScore;
    }

    if (clearSecret) {
      body.secretKey = "";
    } else if (secretKey.trim().length > 0) {
      body.secretKey = secretKey.trim();
    }

    try {
      await update.mutateAsync(body);
      setSecretKey("");
      setClearSecret(false);
      toast("success", "CAPTCHA settings saved");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Failed to save CAPTCHA settings";
      if (msg.toLowerCase().includes("provider keys required")) {
        setEnableError("Provider, site key, and secret key are required to enable CAPTCHA for public forms.");
      } else {
        toast("error", msg);
      }
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Shield className="text-accent" />
        <div>
          <h2 className="text-sm font-semibold">CAPTCHA for public forms</h2>
          <p className="text-xs text-text-muted mt-0.5">
            Protect anonymous form submissions with a provider challenge. Site keys are public;
            secret keys are encrypted and never shown after save.
          </p>
        </div>
      </div>

      <div className="bg-surface-2 rounded-lg p-5 space-y-4 border border-border">
        <Field label="Provider">
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as CaptchaProvider)}
            className={inputCls}
          >
            {PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </Field>

        {showProviderFields && (
          <>
            <Field label="Site key">
              <input
                value={siteKey}
                onChange={(e) => setSiteKey(e.target.value)}
                className={inputCls}
                autoComplete="off"
                placeholder="Public site key from your provider dashboard"
              />
            </Field>

            <Field
              label="Secret key"
              hint={
                clearSecret
                  ? "Secret will be cleared on save."
                  : secretConfigured
                    ? "Configured. Leave blank to keep the existing secret, or enter a new one to replace it."
                    : "Required on first save."
              }
            >
              <div className="flex gap-2">
                <input
                  type="password"
                  value={secretKey}
                  onChange={(e) => {
                    setSecretKey(e.target.value);
                    if (e.target.value.length > 0) setClearSecret(false);
                  }}
                  className={inputCls}
                  autoComplete="off"
                  placeholder={secretConfigured && !clearSecret ? "••••••••" : ""}
                  disabled={clearSecret}
                />
                {secretConfigured && !clearSecret && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearSecret(true);
                      setSecretKey("");
                    }}
                    className="shrink-0 px-2 py-1.5 text-xs rounded border border-danger/40 text-danger hover:bg-danger/10 flex items-center gap-1"
                    title="Clear stored secret"
                  >
                    <Trash2 size={12} />
                    Clear
                  </button>
                )}
                {clearSecret && (
                  <button
                    type="button"
                    onClick={() => setClearSecret(false)}
                    className="shrink-0 px-2 py-1.5 text-xs rounded border border-border text-text-muted hover:text-text"
                  >
                    Undo
                  </button>
                )}
              </div>
            </Field>

            {provider === "recaptcha" && (
              <Field label="Minimum score (reCAPTCHA v3)" hint="0.0 (permissive) to 1.0 (strict). Default 0.5.">
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.1}
                  value={minScore}
                  onChange={(e) => setMinScore(Number(e.target.value))}
                  className={inputCls}
                />
              </Field>
            )}
          </>
        )}

        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={enabledForPublicForms}
            onChange={(e) => {
              setEnabledForPublicForms(e.target.checked);
              setEnableError(null);
            }}
          />
          Enable CAPTCHA on public forms
        </label>

        {enableError && (
          <p className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
            {enableError}
          </p>
        )}

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={update.isPending}
          className="px-4 py-2 bg-accent hover:bg-accent-hover text-white rounded-md text-sm font-medium disabled:opacity-50 flex items-center gap-2"
        >
          {update.isPending && <Loader2 className="animate-spin" size={14} />}
          Save CAPTCHA settings
        </button>
      </div>
    </div>
  );
}

const inputCls =
  "w-full px-3 py-1.5 bg-surface border border-border rounded-md text-sm focus:outline-none focus:border-accent";

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-text-muted mb-1">{label}</label>
      {children}
      {hint && <p className="text-xs text-text-muted mt-1">{hint}</p>}
    </div>
  );
}
