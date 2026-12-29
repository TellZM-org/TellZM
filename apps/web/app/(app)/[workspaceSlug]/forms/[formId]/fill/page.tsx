"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import type { FormFieldDef, FormLayoutBlock } from "@axon/shared-types";
import { useFillRefusal, useForm, useSubmitStandaloneForm } from "../../../../../../src/hooks/useForms";
import { FormRenderer } from "../../../../../../src/components/forms/FormRenderer";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

type FillableForm = {
  workspaceId: string;
  status: string;
  name: string;
  fields: FormFieldDef[];
  layout: FormLayoutBlock[];
  settings: { submitLabel?: string; successMessage?: string };
};

/** A form to fill in, inside the program. Opened from an app (`?app=`), it leads back there. */
export default function FormFillPage() {
  const params = useParams<{ workspaceSlug: string; formId: string }>();
  const router = useRouter();
  const app = useSearchParams()?.get("app");
  const companySlug = useCompanySlug();
  const formId = params?.formId ?? "";
  const { data, isLoading } = useForm(formId);
  const submitForm = useSubmitStandaloneForm(formId);
  const form = data as FillableForm | undefined;
  const refused = useFillRefusal(form);

  const base = `${companySlug ? `/${companySlug}` : ""}/${params?.workspaceSlug ?? ""}`;
  const back = app ? `${base}/apps/${encodeURIComponent(app)}` : `${base}/forms`;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="animate-spin text-text-muted" size={24} />
      </div>
    );
  }

  if (!form) {
    return <p className="p-6 text-text-muted">Form not found.</p>;
  }

  return (
    <div className="flex flex-col h-full overflow-auto">
      <div className="px-6 py-4 border-b border-border flex items-center gap-3">
        <Link href={back} aria-label="Back" className="text-text-muted hover:text-text">
          <ArrowLeft size={18} />
        </Link>
        <h1 className="text-lg font-semibold text-text">{form.name}</h1>
      </div>
      <div className="flex-1 max-w-2xl mx-auto w-full p-6">
        {refused !== undefined ? <p role="note" className="text-sm text-text-muted">{refused}</p> : <FormRenderer
          fields={form.fields}
          layout={form.layout}
          settings={form.settings}
          onSubmit={async (values) => {
            await submitForm.mutateAsync({ values });
            if (app) router.push(`${back}?sent=1`);
          }}
        />}
      </div>
    </div>
  );
}
