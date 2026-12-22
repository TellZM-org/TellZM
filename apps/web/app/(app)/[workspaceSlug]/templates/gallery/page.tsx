"use client";

import { useState, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Search, ArrowLeft, Download, Globe, Wand2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useGalleryTemplates, useTemplateCategories, usePageTemplate, useInstantiateTemplate } from "../../../../../src/hooks/usePageTemplates";
import TemplateWizard from "../../../../../src/components/pages/templates/TemplateWizard";
import type { TemplateVariableDef } from "@axon/shared-types";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

type GalleryItem = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  installCount: number;
  authorName: string | null;
  locale: string | null;
  category: string | null;
};

type Category = {
  id: string;
  name: string;
  slug: string;
};

export default function TemplateGalleryPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [locale, setLocale] = useState<string | null>(null);
  const [wizardTemplateId, setWizardTemplateId] = useState<string | null>(null);

  const { data: wizardTemplate } = usePageTemplate(wizardTemplateId ?? undefined);
  const instantiate = useInstantiateTemplate(wizardTemplateId ?? "");

  const wizardData = wizardTemplate as Record<string, unknown> | undefined;
  const versionData = wizardData?.currentVersionData as Record<string, unknown> | undefined;
  const wizardVariables = (versionData?.variables ?? []) as TemplateVariableDef[];

  const handleInstantiate = (values: Record<string, unknown>) => {
    instantiate.mutate(
      { variableValues: values },
      {
        onSuccess: (result: unknown) => {
          setWizardTemplateId(null);
          const res = result as { page?: { id?: string } };
          if (res?.page?.id) {
            router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${res.page.id}`);
          }
        },
      },
    );
  };

  const filters: Record<string, string> = {};
  if (search) filters.search = search;
  if (selectedCategory) filters.category = selectedCategory;
  if (locale) filters.locale = locale;

  const galleryQuery = useGalleryTemplates(Object.keys(filters).length > 0 ? filters : undefined);
  const templates = (galleryQuery.data?.pages.flatMap((p) => p.items) ?? []) as GalleryItem[];
  const isLoading = galleryQuery.isLoading;
  const hasFilters = Object.keys(filters).length > 0;
  const { data: categories = [] } = useTemplateCategories() as {
    data: Category[];
    isLoading: boolean;
  };

  return (
    <div className="flex h-full">
      {/* Category sidebar */}
      <div className="w-56 flex-shrink-0 border-r border-border p-4 overflow-y-auto">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates`}
          className="flex items-center gap-1.5 text-sm text-text-muted hover:text-text mb-4 no-underline"
        >
          <ArrowLeft size={14} />
          Back
        </Link>
        <h2 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-3">Categories</h2>
        <button
          type="button"
          onClick={() => setSelectedCategory(null)}
          className={`block w-full text-left px-3 py-1.5 text-sm rounded-lg mb-1 transition-colors ${
            !selectedCategory ? "bg-surface-2 text-text" : "text-text-muted hover:text-text hover:bg-surface-2"
          }`}
        >
          All
        </button>
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCategory(cat.slug)}
            className={`block w-full text-left px-3 py-1.5 text-sm rounded-lg mb-1 transition-colors ${
              selectedCategory === cat.slug ? "bg-surface-2 text-text" : "text-text-muted hover:text-text hover:bg-surface-2"
            }`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
          <div className="relative flex-1 max-w-sm">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
            <input
              type="text"
              placeholder="Search gallery..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 bg-surface border border-border rounded-lg text-sm text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
            />
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setLocale(locale === "en" ? null : "en")}
              className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                locale === "en" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => setLocale(locale === "ar" ? null : "ar")}
              className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                locale === "ar" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
              }`}
            >
              Arabic
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 size={24} className="animate-spin text-text-muted" />
            </div>
          ) : templates.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
                <Globe size={24} className="text-text-muted" />
              </div>
              <h3 className="text-sm font-medium text-text mb-1">
                {hasFilters ? "Nothing matches" : "No templates found"}
              </h3>
              <p className="text-sm text-text-muted max-w-md">
                {hasFilters ? "Try different search or category filters." : "The gallery is empty."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {templates.map((template) => (
                <div
                  key={template.id}
                  className="group border border-border rounded-xl p-4 hover:border-accent/50 transition-colors flex flex-col"
                >
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center flex-shrink-0">
                      {template.icon ? (
                        <span className="text-xl">{template.icon}</span>
                      ) : (
                        <Download size={20} className="text-accent" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <Link href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates/${template.id}`} className="text-sm font-medium text-text truncate block no-underline hover:text-accent">
                        {template.name}
                      </Link>
                      {template.description && (
                        <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{template.description}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-auto pt-3 border-t border-border">
                    <div className="flex items-center gap-2 text-xs text-text-muted flex-1">
                      {template.authorName && <span>{template.authorName}</span>}
                      <span>{template.installCount ?? 0} installs</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWizardTemplateId(template.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
                    >
                      <Wand2 size={12} />
                      Use Template
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {galleryQuery.hasNextPage && (
            <div className="flex justify-center py-6">
              <button
                type="button"
                onClick={() => void galleryQuery.fetchNextPage()}
                disabled={galleryQuery.isFetchingNextPage}
                className="px-4 py-2 text-sm rounded-lg border border-border text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
              >
                {galleryQuery.isFetchingNextPage ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading…
                  </span>
                ) : (
                  "Show more"
                )}
              </button>
            </div>
          )}
        </div>
      </div>
      {wizardTemplateId && wizardData && (
        <TemplateWizard
          templateName={(wizardData.name as string) ?? "Template"}
          variables={wizardVariables}
          onSubmit={handleInstantiate}
          onClose={() => setWizardTemplateId(null)}
          isLoading={instantiate.isPending}
        />
      )}
    </div>
  );
}
