"use client";

// 058 US 10 — Form view renders an auto-generated form using the visible
// fields' CellEditor inputs. Used both inside the app (authed) and via the
// public token route (anonymous).
import { useCallback, useRef, useState } from "react";
import type { BaseField, CaptchaProvider, FieldValue, PublicFormField } from "@axon/shared-types";
import { PUBLIC_FORM_HONEYPOT_FIELD_KEY } from "@axon/shared-types";
import { CellEditor } from "./CellEditor";
import { CaptchaWidget, type CaptchaConfig } from "./CaptchaWidget";
import { Loader2, Send, CheckCircle2, AlertTriangle } from "lucide-react";

type Props = {
  title?: string;
  description?: string;
  submitLabel?: string;
  successMessage?: string;
  fields: Array<BaseField | PublicFormField>;
  fieldHelpText?: Record<string, string>;
  /** When set, relation fields query the token-scoped public lookup endpoint. */
  publicFormToken?: string;
  captcha?: { provider: CaptchaProvider; siteKey: string } | null;
  onSubmit: (values: Record<string, FieldValue>, captchaToken?: string) => Promise<void>;
};

function toCaptchaConfig(
  captcha: { provider: CaptchaProvider; siteKey: string },
): CaptchaConfig | null {
  if (captcha.provider === "none") return null;
  return { provider: captcha.provider, siteKey: captcha.siteKey };
}

export function FormView({
  title,
  description,
  submitLabel,
  successMessage,
  fields,
  fieldHelpText,
  publicFormToken,
  captcha,
  onSubmit,
}: Props) {
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [honeypot, setHoneypot] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaLoadFailed, setCaptchaLoadFailed] = useState(false);
  const executeRecaptchaRef = useRef<(() => Promise<string | null>) | null>(null);

  const captchaConfig = captcha ? toCaptchaConfig(captcha) : null;
  const requiresVisibleCaptcha =
    captchaConfig !== null &&
    (captchaConfig.provider === "turnstile" || captchaConfig.provider === "hcaptcha");
  const submitBlocked =
    requiresVisibleCaptcha && !captchaLoadFailed && captchaToken === null;

  const handleCaptchaTokenChange = useCallback((token: string | null) => {
    setCaptchaToken(token);
  }, []);

  const handleExecuteReady = useCallback((execute: () => Promise<string | null>) => {
    executeRecaptchaRef.current = execute;
  }, []);

  const required = fields.filter((f) => (f as { required?: boolean }).required);

  const submit = async () => {
    setError(null);
    // Required-field check
    const missing = required.filter((f) => {
      const v = values[f.id];
      return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
    });
    if (missing.length > 0) {
      setError(`Required: ${missing.map((f) => f.name).join(", ")}`);
      return;
    }
    setSubmitting(true);
    try {
      let token: string | undefined;
      if (captchaConfig) {
        if (captchaConfig.provider === "recaptcha") {
          token = (await executeRecaptchaRef.current?.()) ?? undefined;
        } else if (!captchaLoadFailed) {
          token = captchaToken ?? undefined;
        }
      }
      await onSubmit({ ...values, [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: honeypot }, token);
      setDone(true);
      setValues({});
      setHoneypot("");
      setCaptchaToken(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Submit failed");
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <div className="border border-border rounded-xl bg-surface p-8 max-w-xl mx-auto text-center">
        <CheckCircle2 className="mx-auto mb-3 text-success" size={32} />
        <h2 className="text-lg font-semibold text-text mb-2">
          {successMessage ?? "Submitted — thank you."}
        </h2>
        <button
          type="button"
          onClick={() => setDone(false)}
          className="text-xs text-accent hover:underline"
        >
          Submit another
        </button>
      </div>
    );
  }

  return (
    <div className="border border-border rounded-xl bg-surface p-6 max-w-xl mx-auto space-y-4">
      {title && <h2 className="text-lg font-semibold text-text">{title}</h2>}
      {description && <p className="text-sm text-text-muted whitespace-pre-line">{description}</p>}
      {/* Honeypot — visually hidden; bots that fill every field trip server-side spam trap. */}
      <input
        type="text"
        name={PUBLIC_FORM_HONEYPOT_FIELD_KEY}
        value={honeypot}
        onChange={(e) => setHoneypot(e.target.value)}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="absolute -left-[9999px] w-px h-px overflow-hidden"
      />
      <div className="space-y-3">
        {fields.map((f) => {
          const isRequired = (f as { required?: boolean }).required;
          const help = fieldHelpText?.[f.id];
          return (
            <div key={f.id}>
              <label className="block text-xs font-medium text-text mb-1">
                {f.name}
                {isRequired && <span className="text-danger ml-0.5">*</span>}
              </label>
              <div className="border border-border rounded bg-bg">
                <CellEditor
                  field={f}
                  value={values[f.id] ?? null}
                  publicFormToken={publicFormToken}
                  onCommit={(v) => setValues((prev) => ({ ...prev, [f.id]: v }))}
                />
              </div>
              {help && <p className="text-[10px] text-text-muted mt-1">{help}</p>}
            </div>
          );
        })}
      </div>
      {error && (
        <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2 flex items-start gap-2">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {captchaConfig && (
        <CaptchaWidget
          config={captchaConfig}
          onTokenChange={handleCaptchaTokenChange}
          onExecuteReady={handleExecuteReady}
          onLoadError={() => setCaptchaLoadFailed(true)}
        />
      )}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting || submitBlocked}
          className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {submitting ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />}
          {submitLabel ?? "Submit"}
        </button>
      </div>
    </div>
  );
}
