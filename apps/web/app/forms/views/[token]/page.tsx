"use client";

// 058 US 10 — public Form view page. Outside (app)/ so no Clerk + no sidebar.
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import type { FieldValue, PublicFormSchema } from "@axon/shared-types";
import { Loader2, FileText } from "lucide-react";
import { FormView } from "../../../../src/components/base/FormView";
import { API_URL } from "../../../../src/lib/api-url";

type FormSchema = PublicFormSchema;

// Fields that point to other records or to people load their choices with React Query, and this page stands
// outside (app)/, so it brings its own client.
export default function PublicFormPage() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <PublicForm />
    </QueryClientProvider>
  );
}

function PublicForm() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<FormSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // "we updated your earlier answer" is a different message from "thanks for
  // your submission", and the submitter is entitled to know which happened.
  const [outcome, setOutcome] = useState<"created" | "updated" | null>(null);

  useEffect(() => {
    if (!params?.token) return;
    void (async () => {
      try {
        const r = await fetch(`${API_URL}/forms/views/${params.token}`);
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

  const submit = async (values: Record<string, FieldValue>, captchaToken?: string) => {
    if (!params?.token) throw new Error("Missing token");
    const r = await fetch(`${API_URL}/forms/views/${params.token}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values, captchaToken }),
    });
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
      };
      // A submitter who has already submitted, or who hit a rate limit, is not
      // in the same situation as one who made a mistake. Telling all three
      // "Submit failed" is what makes a public form feel broken (FR-020, FR-010).
      if (r.status === 409) {
        throw new Error(
          body.error?.message ?? "You have already submitted this form.",
        );
      }
      if (r.status === 429) {
        throw new Error("Too many submissions just now — please wait a moment and try again.");
      }
      throw new Error(body.error?.message ?? "Submit failed");
    }
    const body = (await r.json().catch(() => ({}))) as {
      data?: { outcome?: "created" | "updated" };
    };
    if (body.data?.outcome === "updated") {
      setOutcome("updated");
    }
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

  const onceOnly =
    data.form.identifierFieldId !== undefined && data.form.repeatPolicy !== "allow";

  return (
    <div className="min-h-screen bg-bg text-text py-12 px-4">
      {/* Said BEFORE the form, not after a rejected submission — someone who
          has just typed a long report should not learn only then that it will
          be refused. */}
      {onceOnly && (
        <p className="max-w-xl mx-auto mb-3 text-[11px] text-text-muted text-center">
          {data.form.repeatPolicy === "update"
            ? "Submitting again with the same details will update your earlier response."
            : "Only one submission is accepted per person."}
        </p>
      )}
      <FormView
        title={data.form.title ?? data.view.name}
        description={data.form.description}
        submitLabel={data.form.submitLabel}
        successMessage={
          outcome === "updated"
            ? "Thanks — we've updated your earlier submission."
            : data.form.successMessage
        }
        fields={data.form.fields}
        fieldHelpText={data.form.fieldHelpText}
        publicFormToken={params.token}
        captcha={data.captcha}
        onSubmit={submit}
      />
    </div>
  );
}
