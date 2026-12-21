"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useAuth } from "@edition/auth";
import { Loader2, ArrowRight, Check, AlertCircle, LayoutTemplate, ArrowLeft, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Providers } from "../../src/lib/providers";
import { api, ApiError } from "../../src/lib/api-client";
import { PLAN_LIMIT_EXCEEDED } from "@axon/shared-types";
import { API_URL } from "../../src/lib/api-url";

const ROLES = ["Marketing", "Product", "Engineering", "Operations", "Other"];


type SlugState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "ok"; slug: string }
  | { status: "error"; reason: "taken" | "invalid" | "length" | "empty" | "network"; message: string };

type GalleryTemplate = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
};

function OnboardingFlow() {
  // The active company is carried as ?company=<id> by the workspace switcher.
  // Read it client-side (no useSearchParams → no Suspense/prerender constraint).
  const [companyId] = useState<string | undefined>(() =>
    typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search).get("company") ?? undefined,
  );
  const [step, setStep] = useState(1);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceSlug, setWorkspaceSlug] = useState("");
  const [role, setRole] = useState("");
  const [projectChoice, setProjectChoice] = useState<"blank" | "template">("blank");
  const [inviteEmails, setInviteEmails] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [slugState, setSlugState] = useState<SlugState>({ status: "idle" });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { getToken } = useAuth();

  // Template gallery (spec 078 T148): the "Start from template" choice opens
  // the gallery (GET /templates/gallery) and the completion step imports the
  // selection (POST /templates/gallery/:templateId/import).
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<GalleryTemplate | null>(null);

  const generateSlug = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  const authFetch = useCallback(async (url: string, options: RequestInit = {}) => {
    const token = await getToken();
    return fetch(url, {
      ...options,
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers as Record<string, string> | undefined),
      },
    });
  }, [getToken]);

  // Debounced slug availability check
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (checkTimer.current) clearTimeout(checkTimer.current);
    if (!workspaceSlug) {
      setSlugState({ status: "idle" });
      return;
    }
    setSlugState({ status: "checking" });
    checkTimer.current = setTimeout(async () => {
      try {
        const resp = await authFetch(
          `${API_URL}/workspaces/check-slug?slug=${encodeURIComponent(workspaceSlug)}`,
        );
        const json = (await resp.json()) as {
          success: boolean;
          data?: {
            slug: string;
            available: boolean;
            reason: "taken" | "invalid" | "length" | "empty" | null;
          };
        };
        if (!json.success || !json.data) {
          setSlugState({
            status: "error",
            reason: "network",
            message: "Couldn't check availability",
          });
          return;
        }
        if (json.data.available) {
          setSlugState({ status: "ok", slug: json.data.slug });
        } else {
          const reason = json.data.reason ?? "taken";
          const messages: Record<typeof reason & string, string> = {
            taken: "That URL is already taken — pick a different one.",
            invalid:
              "URLs can only use lowercase letters, numbers, and hyphens.",
            length: "URL must be between 2 and 40 characters.",
            empty: "URL can't be empty.",
          };
          setSlugState({
            status: "error",
            reason,
            message: messages[reason] ?? "That URL isn't available.",
          });
        }
      } catch {
        setSlugState({
          status: "error",
          reason: "network",
          message: "Couldn't check availability",
        });
      }
    }, 350);

    return () => {
      if (checkTimer.current) clearTimeout(checkTimer.current);
    };
  }, [workspaceSlug, authFetch]);

  const canProceedStep1 =
    workspaceName.trim().length > 0 && slugState.status === "ok";

  // The gallery list is server state: loaded by React Query the first time
  // the gallery opens, and kept for the rest of the visit.
  const gallery = useQuery({
    queryKey: ["templates", "gallery"],
    queryFn: () => api.get<GalleryTemplate[]>("/templates/gallery"),
    enabled: galleryOpen,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const galleryLoading = galleryOpen && gallery.isPending;
  const galleryError = gallery.isError
    ? "Couldn't load the template gallery. You can start from a blank project instead."
    : null;
  const galleryTemplates = gallery.data ?? [];
  const openGallery = () => setGalleryOpen(true);

  const chooseTemplate = (t: GalleryTemplate) => {
    setSelectedTemplate(t);
    setProjectChoice("template");
    setGalleryOpen(false);
  };

  const clearTemplateChoice = () => {
    setSelectedTemplate(null);
    setProjectChoice("blank");
  };

  // The role answer (spec 078 T148, research R37) is stored under the
  // onboarding.role user preference through the existing preference API.
  // Non-blocking: a preference failure must not stall onboarding.
  const saveRolePreference = (answer: string) => {
    if (!answer) return;
    api
      .put(`/user-preferences/${encodeURIComponent("onboarding.role")}`, { value: answer })
      .catch(() => {
        // Preference is a nice-to-have signal; onboarding continues either way.
      });
  };

  const goNext = () => {
    if (step === 2) saveRolePreference(role);
    setStep(step + 1);
  };

  const handleComplete = async () => {
    setIsLoading(true);
    setSubmitError(null);
    try {
      // Create workspace
      const wsResp = await authFetch(`${API_URL}/workspaces`, {
        method: "POST",
        body: JSON.stringify({ name: workspaceName, slug: workspaceSlug, ...(companyId ? { companyId } : {}) }),
      });
      const wsJson = (await wsResp.json()) as {
        success: boolean;
        data?: { id: string; slug: string };
        error?: { code: string; message: string };
      };

      if (!wsJson.success || !wsJson.data) {
        if (wsJson.error?.code === "CONFLICT") {
          setSlugState({
            status: "error",
            reason: "taken",
            message: "That URL was just taken — pick a different one.",
          });
          setSubmitError(
            "Your workspace URL is already taken. Go back to step 1 to pick a different one.",
          );
          setStep(1);
        } else {
          setSubmitError(
            wsJson.error?.message ?? "Something went wrong creating the workspace.",
          );
        }
        setIsLoading(false);
        return;
      }

      const workspaceId = wsJson.data.id;
      const slug = wsJson.data.slug ?? workspaceSlug;

      // Blank project, or import the chosen gallery template
      let projectId = "";
      if (projectChoice === "template" && selectedTemplate) {
        try {
          const imported = await api.post<{ rootProject: { id: string } }>(
            `/templates/gallery/${encodeURIComponent(selectedTemplate.id)}/import`,
            { workspaceId },
          );
          projectId = imported.rootProject?.id ?? "";
        } catch (e) {
          if (e instanceof ApiError && e.code === PLAN_LIMIT_EXCEEDED) {
            // The plan-limit dialog is already on screen (the api client
            // raised it) — back to the template step so a blank start remains
            // possible. Never a raw error, and onboarding is not failed.
            setStep(3);
            setIsLoading(false);
            return;
          }
          setSubmitError(
            e instanceof ApiError ? e.message : "Couldn't import the template.",
          );
          setIsLoading(false);
          return;
        }
      } else if (projectChoice === "blank") {
        const projResp = await authFetch(
          `${API_URL}/workspaces/${workspaceId}/projects`,
          {
            method: "POST",
            body: JSON.stringify({ name: "My First Project" }),
          },
        );
        const projJson = (await projResp.json()) as {
          data?: { id: string };
        };
        projectId = projJson.data?.id ?? "";

        if (projectId) {
          for (const name of ["To Do", "In Progress", "Done"]) {
            await authFetch(`${API_URL}/projects/${projectId}/sections`, {
              method: "POST",
              body: JSON.stringify({ name }),
            });
          }
        }
      }

      // Send invites
      const inviteFailures: string[] = [];
      if (inviteEmails.trim()) {
        const emails = inviteEmails
          .split(",")
          .map((e) => e.trim())
          .filter(Boolean);
        for (const email of emails) {
          try {
            const resp = await authFetch(
              `${API_URL}/workspaces/${workspaceId}/invite`,
              {
                method: "POST",
                body: JSON.stringify({ email }),
              },
            );
            if (!resp.ok) {
              const json = (await resp
                .json()
                .catch(() => null)) as { error?: { message?: string } } | null;
              inviteFailures.push(
                `${email}: ${json?.error?.message ?? `HTTP ${resp.status}`}`,
              );
            }
          } catch (e) {
            inviteFailures.push(
              `${email}: ${e instanceof Error ? e.message : "network error"}`,
            );
          }
        }
      }

      // Stash any invite failures so the destination page can surface them.
      // We don't block the redirect — workspace creation succeeded and the
      // user should see it; failed invites can be retried from settings.
      if (inviteFailures.length > 0) {
        try {
          sessionStorage.setItem(
            "onboarding:invite_failures",
            JSON.stringify(inviteFailures),
          );
        } catch {
          // ignore
        }
      }

      const destination = projectId
        ? `/${slug}/projects/${projectId}/board`
        : `/${slug}`;
      window.location.href =
        inviteFailures.length > 0
          ? `${destination}?inviteErrors=${inviteFailures.length}`
          : destination;
    } catch {
      setSubmitError("Network error. Please try again.");
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--color-bg)]">
      <div className="w-[480px] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-8">
        <div className="mb-6">
          <p className="text-xs text-[var(--color-text-muted)] mb-1">Step {step} of 4</p>
          <div className="flex gap-1">
            {[1, 2, 3, 4].map((s) => (
              <div
                key={s}
                className={`h-1 flex-1 rounded-full ${s <= step ? "bg-[var(--color-accent)]" : "bg-[var(--color-surface-2)]"}`}
              />
            ))}
          </div>
        </div>

        {step === 1 && (
          <div>
            <h2 className="text-lg font-semibold text-[var(--color-text)] mb-4">
              What&apos;s your workspace called?
            </h2>
            <div className="space-y-3">
              <input
                type="text"
                value={workspaceName}
                onChange={(e) => {
                  setWorkspaceName(e.target.value);
                  setWorkspaceSlug(generateSlug(e.target.value));
                }}
                placeholder="My Company"
                className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
              />
              <div>
                <label className="text-xs text-[var(--color-text-muted)]">URL slug</label>
                <div className="relative">
                  <input
                    type="text"
                    value={workspaceSlug}
                    onChange={(e) =>
                      setWorkspaceSlug(e.target.value.toLowerCase())
                    }
                    className={`w-full pl-3 pr-9 py-2 rounded-md border bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none transition-colors ${
                      slugState.status === "error"
                        ? "border-[var(--color-danger)] focus:border-[var(--color-danger)]"
                        : slugState.status === "ok"
                          ? "border-[var(--color-success)] focus:border-[var(--color-success)]"
                          : "border-[var(--color-border)] focus:border-[var(--color-accent)]"
                    }`}
                  />
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2">
                    {slugState.status === "checking" && (
                      <Loader2
                        size={14}
                        className="animate-spin text-[var(--color-text-muted)]"
                      />
                    )}
                    {slugState.status === "ok" && (
                      <Check size={14} className="text-[var(--color-success)]" />
                    )}
                    {slugState.status === "error" && (
                      <AlertCircle
                        size={14}
                        className="text-[var(--color-danger)]"
                      />
                    )}
                  </div>
                </div>
                <p
                  className={`text-xs mt-1.5 min-h-[1em] ${
                    slugState.status === "error"
                      ? "text-[var(--color-danger)]"
                      : slugState.status === "ok"
                        ? "text-[var(--color-success)]"
                        : "text-[var(--color-text-muted)]"
                  }`}
                >
                  {slugState.status === "ok" &&
                    `${window.location.host}/${slugState.slug} is available`}
                  {slugState.status === "error" && slugState.message}
                  {slugState.status === "checking" && "Checking availability…"}
                  {slugState.status === "idle" &&
                    "Your workspace URL — will be auto-generated from the name"}
                </p>
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <h2 className="text-lg font-semibold text-[var(--color-text)] mb-4">
              What best describes your role?
            </h2>
            <div className="flex flex-wrap gap-2">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRole(r)}
                  className={`px-4 py-2 rounded-full text-sm border transition-colors ${role === r ? "border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]" : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"}`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 3 && !galleryOpen && (
          <div>
            <h2 className="text-lg font-semibold text-[var(--color-text)] mb-4">
              Start with a template or from scratch?
            </h2>
            <div className="space-y-3">
              <button
                type="button"
                onClick={clearTemplateChoice}
                className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${projectChoice === "blank" ? "border-[var(--color-accent)] bg-[var(--color-accent)]/5" : "border-[var(--color-border)] hover:border-[var(--color-accent)]/50"}`}
              >
                <p className="text-sm font-medium text-[var(--color-text)]">Blank project</p>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  Start with To Do, In Progress, Done sections
                </p>
              </button>
              {selectedTemplate ? (
                <div className="w-full text-left px-4 py-3 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent)]/5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[var(--color-text)] flex items-center gap-2">
                        <LayoutTemplate size={14} className="text-[var(--color-accent)]" />
                        {selectedTemplate.name}
                      </p>
                      {selectedTemplate.description && (
                        <p className="text-xs text-[var(--color-text-muted)] mt-0.5 line-clamp-2">
                          {selectedTemplate.description}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={clearTemplateChoice}
                      aria-label="Clear template choice"
                      className="p-1 rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={openGallery}
                  className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${projectChoice === "template" ? "border-[var(--color-accent)] bg-[var(--color-accent)]/5" : "border-[var(--color-border)] hover:border-[var(--color-accent)]/50"}`}
                >
                  <p className="text-sm font-medium text-[var(--color-text)]">Start from template</p>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                    Choose from the template gallery
                  </p>
                </button>
              )}
            </div>
          </div>
        )}

        {step === 3 && galleryOpen && (
          <div>
            <div className="flex items-center gap-2 mb-4">
              <button
                type="button"
                onClick={() => setGalleryOpen(false)}
                className="flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              >
                <ArrowLeft size={14} /> Back
              </button>
              <h2 className="text-lg font-semibold text-[var(--color-text)]">
                Template gallery
              </h2>
            </div>
            {galleryLoading && (
              <div className="flex items-center justify-center py-12">
                <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
              </div>
            )}
            {galleryError && (
              <div className="px-3 py-2 rounded-md border border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-xs text-[var(--color-danger)]">
                {galleryError}
              </div>
            )}
            {!galleryLoading && !galleryError && galleryTemplates.length === 0 && (
              <p className="text-sm text-[var(--color-text-muted)] py-8 text-center">
                No published templates yet — start from a blank project.
              </p>
            )}
            <div className="max-h-72 overflow-y-auto space-y-2">
              {galleryTemplates.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => chooseTemplate(t)}
                  className="w-full text-left px-4 py-3 rounded-lg border border-[var(--color-border)] hover:border-[var(--color-accent)]/50 transition-colors"
                >
                  <p className="text-sm font-medium text-[var(--color-text)] flex items-center gap-2">
                    <LayoutTemplate size={14} className="text-[var(--color-accent)]" />
                    {t.name}
                  </p>
                  {t.description && (
                    <p className="text-xs text-[var(--color-text-muted)] mt-0.5 line-clamp-2">
                      {t.description}
                    </p>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 4 && (
          <div>
            <h2 className="text-lg font-semibold text-[var(--color-text)] mb-4">Invite your team</h2>
            <textarea
              value={inviteEmails}
              onChange={(e) => setInviteEmails(e.target.value)}
              placeholder="email1@company.com, email2@company.com"
              rows={3}
              className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)] resize-none"
            />
            <p className="text-xs text-[var(--color-text-muted)] mt-1">
              Separate emails with commas. You can skip this step.
            </p>
          </div>
        )}

        {submitError && (
          <div className="mt-4 px-3 py-2 rounded-md border border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-xs text-[var(--color-danger)] flex gap-2">
            <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
            <span>{submitError}</span>
          </div>
        )}

        <div className="mt-6 flex justify-between">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
            >
              Back
            </button>
          ) : (
            <div />
          )}
          {step < 4 ? (
            <button
              type="button"
              onClick={goNext}
              disabled={step === 1 && !canProceedStep1}
              className="flex items-center gap-1 px-4 py-2 rounded-md bg-[var(--color-accent)] text-white text-sm font-medium hover:bg-[var(--color-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Next <ArrowRight size={14} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleComplete()}
              disabled={isLoading || slugState.status !== "ok"}
              className="flex items-center gap-1 px-4 py-2 rounded-md bg-[var(--color-accent)] text-white text-sm font-medium hover:bg-[var(--color-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isLoading ? <Loader2 size={14} className="animate-spin" /> : null}
              Get started
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The onboarding route sits outside the (app) group, so nothing above it
 * supplies the app's providers. The Providers wrapper is required for two of
 * this page's pieces (spec 078 T148): the api client's Clerk token bridge,
 * and the mounted LimitReachedDialog that shows a plan-limited template
 * import. Same pattern as app/page.tsx wrapping its signed-in redirect.
 */
export default function OnboardingPage() {
  return (
    <Providers>
      <OnboardingFlow />
    </Providers>
  );
}
