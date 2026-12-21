"use client";

// 073 US2 — anonymous platform-form fill page. Outside (app)/ so no Clerk + no sidebar.
import { useCallback, useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import type { CaptchaProvider, PublicPlatformFormSchema } from "@axon/shared-types";
import { PUBLIC_FORM_HONEYPOT_FIELD_KEY } from "@axon/shared-types";
import { Loader2, FileText } from "lucide-react";
import { FormRenderer } from "../../../../src/components/forms/FormRenderer";
import { CaptchaWidget, type CaptchaConfig } from "../../../../src/components/base/CaptchaWidget";
import { API_URL } from "../../../../src/lib/api-url";

type FormSchema = PublicPlatformFormSchema;

type ApiErrorBody = {
  error?: { code?: string; message?: string; details?: { fieldId?: string } };
};

function toCaptchaConfig(
  captcha: { provider: CaptchaProvider; siteKey: string },
): CaptchaConfig | null {
  if (captcha.provider === "none") return null;
  return { provider: captcha.provider, siteKey: captcha.siteKey };
}

function submitError(message: string, fieldKey?: string): Error {
  const err = new Error(message) as Error & { fieldKey?: string };
  if (fieldKey) err.fieldKey = fieldKey;
  return err;
}

function PublicFormContent() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<FormSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [honeypot, setHoneypot] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaLoadFailed, setCaptchaLoadFailed] = useState(false);
  const executeRecaptchaRef = useRef<(() => Promise<string | null>) | null>(null);

  useEffect(() => {
    if (!params?.token) return;
    void (async () => {
      try {
        const r = await fetch(`${API_URL}/forms/public/${params.token}`);
        if (!r.ok) {
          setError(r.status === 404 ? "This form is not available." : "Failed to load form.");
          setLoading(false);
          return;
        }
        const body = (await r.json()) as { data: FormSchema };
        setData(body.data);
      } catch {
        setError("Failed to load form.");
      } finally {
        setLoading(false);
      }
    })();
  }, [params?.token]);

  const captchaConfig = data?.captcha ? toCaptchaConfig(data.captcha) : null;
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

  const handleSubmit = async (formValues: Record<string, unknown>) => {
    if (!params?.token) throw new Error("Missing token");

    const { _submissionLang, ...rest } = formValues;
    const language = _submissionLang === "ar" ? "ar" : "en";

    let token: string | undefined;
    if (captchaConfig) {
      if (captchaConfig.provider === "recaptcha") {
        token = (await executeRecaptchaRef.current?.()) ?? undefined;
      } else if (!captchaLoadFailed) {
        token = captchaToken ?? undefined;
      }
    }

    const r = await fetch(`${API_URL}/forms/public/${params.token}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        values: { ...rest, [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: honeypot },
        captchaToken: token,
        language,
      }),
    });

    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as ApiErrorBody;
      const code = body.error?.code;
      const message = body.error?.message;
      const fieldKey = body.error?.details?.fieldId;

      if (r.status === 429) {
        throw submitError(
          code === "FORM_SUBMISSION_QUOTA_EXCEEDED"
            ? (message ?? "This form has reached its daily submission limit. Try again tomorrow.")
            : (message ?? "Too many submissions just now — please wait a moment and try again."),
        );
      }
      if (r.status === 403 && code === "CAPTCHA_FAILED") {
        throw submitError(message ?? "CAPTCHA verification failed. Please try again.");
      }
      throw submitError(message ?? "Submit failed", fieldKey);
    }

    // outcome "discarded" (honeypot) is still HTTP 200 — treat as success.
    setHoneypot("");
    setCaptchaToken(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-bg text-text flex flex-col items-center justify-center gap-3 p-6">
        <FileText size={28} className="text-text-muted/50" />
        <p className="text-sm text-text-muted text-center max-w-sm">{error ?? "Not found"}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bg text-text py-12 px-4">
      <div className="max-w-2xl mx-auto border border-border rounded-xl bg-surface p-6">
        {data.name && <h1 className="text-lg font-semibold text-text mb-1">{data.name}</h1>}
        {data.description && (
          <p className="text-sm text-text-muted whitespace-pre-line mb-6">{data.description}</p>
        )}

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

        <FormRenderer
          fields={data.fields}
          layout={data.layout}
          settings={data.settings}
          draftKey={`public:${params.token}`}
          allowClear
          submitDisabled={submitBlocked}
          beforeSubmit={
            captchaConfig ? (
              <div className="mt-4">
                <CaptchaWidget
                  config={captchaConfig}
                  onTokenChange={handleCaptchaTokenChange}
                  onExecuteReady={handleExecuteReady}
                  onLoadError={() => setCaptchaLoadFailed(true)}
                />
              </div>
            ) : undefined
          }
          onSubmit={handleSubmit}
        />
      </div>
    </div>
  );
}

// FormRenderer relies on React Query (useQueryClient / useResolvedOptions), but
// this page lives outside (app)/ so the app-wide QueryClientProvider isn't in
// scope. Provide a self-contained client here (no Clerk/auth needed — public
// forms inline their option-source values server-side).
export default function PublicPlatformFormPage() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <PublicFormContent />
    </QueryClientProvider>
  );
}
