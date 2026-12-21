"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Loader2, Plus, Users, X } from "lucide-react";
import { PLAN_LIMIT_EXCEEDED, type PlanLimitExceededDetails } from "@axon/shared-types";
import { ApiError } from "../../../src/lib/api-client";
import { useMyCompanies, useCreateCompany } from "../../../src/hooks/useCompanies";
import { closeLimitDialog } from "@edition/client-events";
import { product } from "@edition/product";
import { CreateCompanySubscribeOffer } from "@edition/shell";

export default function CompaniesIndexPage() {
  const router = useRouter();
  const { data: companies, isLoading } = useMyCompanies();
  const [showCreate, setShowCreate] = useState(false);
  const onlyCompany = !product.severalCompanies && companies?.length === 1 ? companies[0]?.slug : undefined;

  useEffect(() => {
    if (onlyCompany) router.replace(`/companies/${onlyCompany}/settings/general`);
  }, [onlyCompany, router]);

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-text">Companies</h1>
          <p className="mt-1 text-sm text-text-muted">
            A Company is the parent entity for one or more workspaces. Use it to group
            related workspaces and grant cross-tenant access to agencies.
          </p>
        </div>
        {product.severalCompanies && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover"
          >
            <Plus size={14} />
            New Company
          </button>
        )}
      </header>

      {isLoading || onlyCompany ? (
        <div className="flex items-center justify-center p-12">
          <Loader2 size={20} className="animate-spin text-text-muted" />
        </div>
      ) : !companies || companies.length === 0 ? (
        <div className="border border-border rounded-xl bg-surface p-12 text-center">
          <Building2 size={28} className="mx-auto text-text-muted mb-3" />
          <div className="text-sm text-text-muted">
            You aren't a member of any Company yet.
          </div>
        </div>
      ) : (
        <div className="border border-border rounded-xl overflow-hidden bg-surface divide-y divide-border">
          {companies.map((c) => (
            <Link
              key={c.id}
              href={`/companies/${c.slug}/settings/general`}
              className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2 no-underline"
            >
              <div className="size-9 rounded-md bg-surface-2 border border-border flex items-center justify-center shrink-0">
                <Building2 size={16} className="text-text-muted" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-text truncate">{c.name}</div>
                <div className="text-xs text-text-muted truncate">
                  {product.plans ? `${c.slug} · ${c.plan}` : c.slug}
                </div>
              </div>
              <div className="flex items-center gap-4 text-xs text-text-muted shrink-0">
                <span className="inline-flex items-center gap-1">
                  <Building2 size={12} />
                  {c.workspaceCount} workspace{c.workspaceCount === 1 ? "" : "s"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Users size={12} />
                  {c.memberCount}
                </span>
                {c.callerRole && (
                  <span className="px-1.5 py-0.5 rounded bg-surface-2 text-text uppercase tracking-wide text-[10px]">
                    {c.callerRole}
                  </span>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}

      {showCreate && (
        <CreateCompanyDialog
          onClose={() => setShowCreate(false)}
          onCreated={(slug, opts) => {
            setShowCreate(false);
            router.push(
              opts?.subscribe
                ? `/companies/${slug}/settings/billing`
                : `/companies/${slug}/settings/general`,
            );
          }}
        />
      )}
    </div>
  );
}

function CreateCompanyDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (slug: string, opts?: { subscribe?: boolean }) => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [touchedSlug, setTouchedSlug] = useState(false);
  const [offerSubscribe, setOfferSubscribe] = useState(false);
  const create = useCreateCompany();

  function slugify(v: string) {
    return v
      .toLowerCase()
      .replace(/[^a-z0-9-\s]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 80);
  }

  function onNameChange(v: string) {
    setName(v);
    if (!touchedSlug) setSlug(slugify(v));
  }

  async function onSubmit(e: React.FormEvent, intent?: "subscribe") {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) return;
    setOfferSubscribe(false);
    try {
      const c = await create.mutateAsync({
        name: name.trim(),
        slug: slug.trim(),
        ...(intent ? { intent } : {}),
      });
      onCreated(c.slug, intent ? { subscribe: true } : undefined);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === PLAN_LIMIT_EXCEEDED &&
        err.details &&
        typeof err.details === "object" &&
        (err.details as PlanLimitExceededDetails).resource === "company"
      ) {
        closeLimitDialog();
        setOfferSubscribe(true);
      }
    }
  }

  const err =
    create.error instanceof ApiError && offerSubscribe
      ? null
      : (create.error as { message?: string } | null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-surface border border-border rounded-xl w-full max-w-md shadow-xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text">New Company</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-text-muted hover:text-text"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={(e) => onSubmit(e)} className="p-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              required
              autoFocus
              className="w-full px-2.5 py-1.5 bg-surface-2 border border-border rounded text-sm text-text focus:outline-none focus:border-accent"
              placeholder="Acme Holdings"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">
              Slug
            </label>
            <input
              type="text"
              value={slug}
              onChange={(e) => {
                setTouchedSlug(true);
                setSlug(e.target.value.toLowerCase());
              }}
              required
              minLength={2}
              maxLength={80}
              pattern="[a-z0-9\-]+"
              className="w-full px-2.5 py-1.5 bg-surface-2 border border-border rounded text-sm text-text font-mono focus:outline-none focus:border-accent"
              placeholder="acme-holdings"
            />
            <div className="mt-1 text-[11px] text-text-muted">
              Used in URLs. Lowercase letters, digits, hyphens only.
            </div>
          </div>
          {offerSubscribe && (
            <CreateCompanySubscribeOffer
              pending={create.isPending}
              name={name}
              slug={slug}
              onSubscribe={(e) => void onSubmit(e, "subscribe")}
            />
          )}
          {err?.message && (
            <div className="text-xs text-danger border border-danger/40 bg-danger/10 rounded px-2 py-1.5">
              {err.message}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={create.isPending || !name.trim() || !slug.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {create.isPending && <Loader2 size={12} className="animate-spin" />}
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
