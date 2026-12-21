"use client";

/**
 * FormRenderer — Multi-step form viewer with sections, columns, and page breaks.
 *
 * Used when a respondent fills out a standalone form. The builder uses the same
 * layout data but renders with edit controls (see FormBuilderCanvas).
 */

import { useEffect, useState, useMemo, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Check, Loader2, AlertCircle, CheckCircle, Plus, Trash2, CheckSquare, Square, Shield, Calculator, Database } from "lucide-react";
import type { FormFieldDef, FormFieldType, FormLayoutBlock, TableGroupConfig, ChecklistConfig, ApprovalConfig } from "@axon/shared-types";
import { computeFieldStates, evaluateRule, type FieldState } from "../../lib/form-conditions";
import { useResolvedOptions } from "../../hooks/useOptionSources";
import { evalFormula, formatFormulaValue } from "../../lib/form-formula";
import { resolveWidth, widthToColClass } from "../../lib/form-width";
import { buildFormPagesFromCanvas } from "../../lib/form-canvas-order";
import { formRendererUi, type FormRendererUi } from "./form-renderer-i18n";

type FormSettings = {
  submitLabel?: string;
  successMessage?: string;
  defaultLanguage?: "en" | "ar";
};

type Props = {
  fields: FormFieldDef[];
  layout: FormLayoutBlock[];
  settings: FormSettings;
  onSubmit: (values: Record<string, unknown>) => Promise<void>;
  /** When true, the final submit button stays disabled (e.g. pending CAPTCHA). */
  submitDisabled?: boolean;
  /** Rendered above the submit row — used for visible CAPTCHA widgets on public forms. */
  beforeSubmit?: ReactNode;
  /** When set, debounce-persist form state to localStorage for anonymous draft resume. */
  draftKey?: string;
  /** When true, show a secondary "Clear form" button beside submit. */
  allowClear?: boolean;
};

type DraftPayload = {
  values: Record<string, unknown>;
  currentPage: number;
  lang: "en" | "ar";
};

const DRAFT_PREFIX = "axon.formdraft.";

function draftStorageKey(draftKey: string): string {
  return `${DRAFT_PREFIX}${draftKey}`;
}

function loadDraft(draftKey: string): DraftPayload | null {
  try {
    const raw = localStorage.getItem(draftStorageKey(draftKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftPayload;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      values: parsed.values ?? {},
      currentPage: typeof parsed.currentPage === "number" ? parsed.currentPage : 0,
      lang: parsed.lang === "ar" ? "ar" : "en",
    };
  } catch {
    return null;
  }
}

function saveDraft(draftKey: string, payload: DraftPayload): void {
  try {
    localStorage.setItem(draftStorageKey(draftKey), JSON.stringify(payload));
  } catch {
    // private mode / quota
  }
}

function clearDraft(draftKey: string): void {
  try {
    localStorage.removeItem(draftStorageKey(draftKey));
  } catch {
    // ignore
  }
}

function isFieldValueFilled(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

function computeRequiredCompletion(
  fields: FormFieldDef[],
  fieldStates: Map<string, FieldState>,
  values: Record<string, unknown>,
): { filled: number; total: number; percent: number } {
  let total = 0;
  let filled = 0;
  for (const field of fields) {
    if (field.hidden) continue;
    const state = fieldStates.get(field.key);
    if (!state?.visible || !state.required) continue;
    total++;
    if (isFieldValueFilled(values[field.key])) filled++;
  }
  const percent = total > 0 ? Math.round((filled / total) * 100) : 100;
  return { filled, total, percent };
}

type Page = {
  label: string;
  sections: { block: FormLayoutBlock | null; fields: FormFieldDef[] }[];
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/.+/;

/**
 * Picks the label to display for a resolved option.
 * When `displayExtra` is set and the option has a non-empty string at
 * `extra[displayExtra]`, return that; otherwise fall back to the primary label.
 */
function pickLabel(o: { label: string; extra?: Record<string, unknown> }, displayExtra?: string): string {
  if (displayExtra && o.extra && typeof o.extra[displayExtra] === "string" && (o.extra[displayExtra] as string).length > 0) {
    return o.extra[displayExtra] as string;
  }
  return o.label;
}

export function FormRenderer({
  fields,
  layout,
  settings,
  onSubmit,
  submitDisabled,
  beforeSubmit,
  draftKey,
  allowClear = false,
}: Props) {
  const initialDraft = draftKey ? loadDraft(draftKey) : null;
  const [values, setValues] = useState<Record<string, unknown>>(() => initialDraft?.values ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [currentPage, setCurrentPage] = useState(() => initialDraft?.currentPage ?? 0);
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lang, setLang] = useState<"en" | "ar">(() => initialDraft?.lang ?? settings.defaultLanguage ?? "en");
  const [draftNotice, setDraftNotice] = useState<"restored" | "saved" | null>(
    () => (initialDraft ? "restored" : null),
  );
  const skipDraftSave = useRef(!draftKey);
  const draftSaveTimerRef = useRef<number | null>(null);
  const draftSaveCancelledRef = useRef(false);

  const cancelPendingDraftSave = () => {
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
  };
  const isRTL = lang === "ar";
  const ui = formRendererUi(lang);
  // The author's own words stand; the stored English defaults follow the language.
  const own = (text: string | undefined, standard: string) => (text && text !== standard ? text : undefined);
  const submitLabel = own(settings.submitLabel, formRendererUi("en").submit) ?? ui.submit;
  const successMessage = own(settings.successMessage, formRendererUi("en").successDefault) ?? ui.successDefault;
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!draftKey) return;
    if (draftSaveCancelledRef.current) return;
    if (skipDraftSave.current) {
      skipDraftSave.current = false;
      return;
    }
    cancelPendingDraftSave();
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      if (draftSaveCancelledRef.current) return;
      saveDraft(draftKey, { values, currentPage, lang });
      setDraftNotice("saved");
    }, 500);
    return () => cancelPendingDraftSave();
  }, [draftKey, values, currentPage, lang]);

  // Build pages from layout blocks
  const pages = useMemo(() => buildFormPagesFromCanvas(fields, layout), [fields, layout]);

  const handleChange = (key: string, value: unknown, pickedExtra?: Record<string, unknown>) => {
    setValues(prev => {
      const next = { ...prev, [key]: value };
      // For each field that depends on `key`:
      //   - PREFILL cascade: read the picked option's extra[<alias>] and set
      //     this field's value (skip filter clearing).
      //   - FILTER cascade: clear the dependent field's value so the user
      //     re-picks from the now-narrowed options.
      for (const f of fields) {
        const cascades = (f as any).cascadeRules as Array<{ parentFieldKey: string; prefillFromExtra?: string }> | undefined;
        if (!cascades?.length) continue;
        for (const c of cascades) {
          if (c.parentFieldKey !== key) continue;
          const isPrefill = c.prefillFromExtra !== undefined;
          if (isPrefill) {
            const alias = c.prefillFromExtra ?? "";
            if (alias && pickedExtra && alias in pickedExtra) {
              next[f.key] = pickedExtra[alias] as unknown;
            } else if (value === "" || value === null || value === undefined) {
              next[f.key] = f.type === "multi_select" ? [] : "";
            }
          } else {
            next[f.key] = f.type === "multi_select" ? [] : "";
          }
        }
      }
      return next;
    });
    setErrors(prev => { const n = { ...prev }; delete n[key]; return n; });
  };

  const handleMultiToggle = (key: string, option: string) => {
    const current = (values[key] as string[] | undefined) ?? [];
    const next = current.includes(option) ? current.filter(o => o !== option) : [...current, option];
    handleChange(key, next);
  };

  const validatePage = (pageIdx: number): boolean => {
    const pg = pages[pageIdx];
    if (!pg) return true;
    const newErrors: Record<string, string> = {};
    for (const section of pg.sections) {
      // Skip hidden sections
      if (section.block?.visibilityRule && !evaluateRule(section.block.visibilityRule, values)) continue;
      for (const field of section.fields) {
        const state = fieldStates.get(field.key);
        if (state && !state.visible) continue; // Skip hidden fields
        const v = values[field.key];
        const isRequired = state?.required ?? field.required;
        const fieldLabel = (lang === "ar" && (field as { labelAr?: string }).labelAr) || field.label;
        if (isRequired && (v === undefined || v === "" || (Array.isArray(v) && v.length === 0))) {
          newErrors[field.key] = `${fieldLabel} ${ui.required}`;
        }
        if (field.type === "email" && v && typeof v === "string" && !EMAIL_RE.test(v)) {
          newErrors[field.key] = ui.invalidEmail;
        }
        if (field.type === "url" && v && typeof v === "string" && !URL_RE.test(v)) {
          newErrors[field.key] = ui.invalidUrl;
        }
        if (state?.validationError) newErrors[field.key] = state.validationError;
      }
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(prev => ({ ...prev, ...newErrors }));
      return false;
    }
    return true;
  };

  const handleNext = () => {
    if (!validatePage(currentPage)) return;
    const checklistBlock = checklistBlockingError(currentPage);
    if (checklistBlock) {
      setErrors((prev) => ({ ...prev, [checklistBlock.key]: checklistBlock.message }));
      document.getElementById(`field-${checklistBlock.key}`)?.focus();
      return;
    }
    setCurrentPage(p => Math.min(p + 1, pages.length - 1));
  };

  const handleBack = () => setCurrentPage(p => Math.max(p - 1, 0));

  const handleClearForm = () => {
    cancelPendingDraftSave();
    draftSaveCancelledRef.current = false;
    setValues({});
    setErrors({});
    setCurrentPage(0);
    setSubmitError(null);
    if (draftKey) clearDraft(draftKey);
    setDraftNotice(null);
  };

  // Compute field states (visibility, required, disabled) based on current values
  // NOTE: must be before any early returns to satisfy React's rules of hooks
  const fieldStates = useMemo(() => computeFieldStates(fields as any, values), [fields, values]);

  const checklistBlockingError = (pageIdx: number): { key: string; message: string } | null => {
    const pg = pages[pageIdx];
    if (!pg) return null;
    for (const section of pg.sections) {
      if (section.block?.visibilityRule && !evaluateRule(section.block.visibilityRule, values)) continue;
      for (const field of section.fields) {
        const state = fieldStates.get(field.key);
        if (state && !state.visible) continue;
        if (field.type !== "checklist" || !field.checklistConfig?.blockSubmitUntilComplete) continue;
        const mandatory = field.checklistConfig.items.filter((i) => i.mandatory);
        if (mandatory.length === 0) continue;
        const checked = (values[field.key] as Record<string, boolean> | undefined) ?? {};
        const missing = mandatory.find((i) => !checked[i.label]);
        if (missing) {
          return {
            key: field.key,
            message: ui.mandatoryProgress(
              mandatory.filter((i) => checked[i.label]).length,
              mandatory.length,
            ),
          };
        }
      }
    }
    return null;
  };

  const handleSubmit = async () => {
    if (!validatePage(currentPage)) return;
    const checklistBlock = checklistBlockingError(currentPage);
    if (checklistBlock) {
      setErrors((prev) => ({ ...prev, [checklistBlock.key]: checklistBlock.message }));
      const el = document.getElementById(`field-${checklistBlock.key}`);
      el?.focus();
      return;
    }
    cancelPendingDraftSave();
    setStatus("loading");
    setSubmitError(null);
    try {
      // Apply returnExtraColumn transforms for select/multi_select fields
      // bound to an OptionSource. Cache key shape (from useResolvedOptions):
      //   ["option-sources", "resolved", sourceId, filters]
      // filters vary per render, so we match by prefix and merge all matching
      // entries — the (value → extra) shape is stable across filter sets.
      const transformed: Record<string, unknown> = { ...values };
      for (const field of fields) {
        const ext = field.returnExtraColumn;
        if (!ext || !field.optionSourceId) continue;
        if (field.type !== "select" && field.type !== "multi_select") continue;
        const submitted = transformed[field.key];
        if (submitted === undefined || submitted === null || submitted === "") continue;
        // Gather every cached resolution for this option source.
        const cached = queryClient.getQueriesData<
          Array<{ value: string; extra?: Record<string, unknown> }> | undefined
        >({ queryKey: ["option-sources", "resolved", field.optionSourceId] });
        const opts: Array<{ value: string; extra?: Record<string, unknown> }> = [];
        for (const [, data] of cached) {
          if (Array.isArray(data)) opts.push(...data);
        }
        if (opts.length === 0) continue;
        const resolve = (v: unknown): unknown => {
          const match = opts.find((o) => o.value === v);
          if (match && match.extra && ext in match.extra) {
            return match.extra[ext];
          }
          return v; // Fall back to primary value if no matching extra column.
        };
        if (Array.isArray(submitted)) {
          transformed[field.key] = submitted.map(resolve);
        } else {
          transformed[field.key] = resolve(submitted);
        }
      }
      await onSubmit({ ...transformed, _submissionLang: lang });
      draftSaveCancelledRef.current = true;
      cancelPendingDraftSave();
      if (draftKey) clearDraft(draftKey);
      setStatus("success");
    } catch (e) {
      draftSaveCancelledRef.current = false;
      setStatus("error");
      const message = e instanceof Error ? e.message : ui.submitFailed;
      setSubmitError(message);
      const fieldKey =
        e !== null && typeof e === "object" && "fieldKey" in e && typeof (e as { fieldKey?: unknown }).fieldKey === "string"
          ? (e as { fieldKey: string }).fieldKey
          : undefined;
      if (fieldKey) {
        setErrors((prev) => ({ ...prev, [fieldKey]: message }));
      }
    }
  };

  if (status === "success") {
    return (
      <div className="flex flex-col items-center gap-2 py-12 px-4">
        <CheckCircle size={28} className="text-success" />
        <p className="text-sm text-text">
          {successMessage}
        </p>
        <button type="button" onClick={() => { draftSaveCancelledRef.current = false; setStatus("idle"); setValues({}); setCurrentPage(0); }}
          className="text-xs text-accent hover:underline mt-2">{ui.submitAnother}</button>
      </div>
    );
  }

  const page = pages[currentPage];
  if (!page) return null;
  const isLastPage = currentPage === pages.length - 1;
  const isMultiPage = pages.length > 1;
  const completion = !isMultiPage
    ? computeRequiredCompletion(fields, fieldStates, values)
    : null;

  const getLabel = (en: string | undefined, ar: string | undefined) => (lang === "ar" && ar) ? ar : (en ?? "");

  return (
    <div dir={isRTL ? "rtl" : "ltr"}>
      {/* Language switcher */}
      <div className={`flex ${isRTL ? "justify-start" : "justify-end"} mb-3`}>
        <div className="flex items-center bg-surface-2 rounded-lg p-0.5">
          <button type="button" onClick={() => setLang("en")}
            className={`px-2.5 py-1 text-[10px] font-medium rounded ${lang === "en" ? "bg-accent text-white" : "text-text-muted hover:text-text"}`}>
            EN
          </button>
          <button type="button" onClick={() => setLang("ar")}
            className={`px-2.5 py-1 text-[10px] font-medium rounded ${lang === "ar" ? "bg-accent text-white" : "text-text-muted hover:text-text"}`}>
            AR
          </button>
        </div>
      </div>

      {/* Progress bar for multi-page forms */}
      {isMultiPage && (
        <div className="mb-6">
          <div className="flex items-center gap-1 mb-2">
            {pages.map((p, i) => (
              <button key={i} type="button" onClick={() => i < currentPage && setCurrentPage(i)}
                className={`flex items-center gap-1.5 px-2 py-1 text-[10px] rounded transition-colors ${
                  i === currentPage ? "bg-accent/10 text-accent font-medium"
                  : i < currentPage ? "text-success cursor-pointer hover:bg-surface-2"
                  : "text-text-muted"
                }`}>
                {i < currentPage && <Check size={10} />}
                <span>{i + 1}. {p.label}</span>
              </button>
            ))}
          </div>
          <div className="h-1 bg-surface-2 rounded-full overflow-hidden">
            <div className="h-full bg-accent rounded-full transition-all" style={{ width: `${((currentPage + 1) / pages.length) * 100}%` }} />
          </div>
        </div>
      )}

      {/* Completion indicator for single-page forms */}
      {completion && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] text-text-muted">
              {completion.total > 0
                ? ui.requiredFields(completion.filled, completion.total)
                : ui.noRequiredFields}
            </span>
            <span className="text-[10px] text-text-muted">{completion.percent}%</span>
          </div>
          <div className="h-1 bg-surface-2 rounded-full overflow-hidden">
            <div
              className="h-full bg-accent rounded-full transition-all"
              style={{ width: `${completion.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Page content */}
      <div className="space-y-6">
        {page.sections.map((section, si) => {
          // Check section-level visibility
          if (section.block?.visibilityRule && !evaluateRule(section.block.visibilityRule, values)) {
            return null;
          }

          // Filter visible fields (a field is hidden when condition rules
          // hide it OR `field.hidden` is set). Hidden compute fields still
          // need to mount so their useEffects update the values bag.
          const allFieldsForSection = section.fields;
          const isFieldHidden = (f: FormFieldDef) => {
            if ((f as { hidden?: boolean }).hidden === true) return true;
            const state = fieldStates.get(f.key);
            return !!state && !state.visible;
          };
          const visibleFields = allFieldsForSection.filter(f => !isFieldHidden(f));
          const hiddenFields = allFieldsForSection.filter(f => isFieldHidden(f));

          return (
            <div key={si}>
              {section.block && section.block.type === "section" && (
                <div className="mb-4">
                  <h2 className="text-sm font-semibold text-text">{getLabel(section.block.label, section.block.labelAr)}</h2>
                  {(section.block.description || section.block.descriptionAr) && (
                    <p className="text-xs text-text-muted mt-0.5">{getLabel(section.block.description, section.block.descriptionAr)}</p>
                  )}
                </div>
              )}
              {section.block && section.block.type === "divider" && (
                <div className="flex items-center gap-3 my-4">
                  <div className="flex-1 h-px bg-border" />
                  {section.block.label && <span className="text-[10px] text-text-muted uppercase">{section.block.label}</span>}
                  <div className="flex-1 h-px bg-border" />
                </div>
              )}
              {section.block && section.block.type === "richtext" && (
                <div className="px-4 py-3 bg-surface-2/50 border border-border rounded-lg text-xs text-text-muted leading-relaxed">
                  {section.block.description}
                </div>
              )}

              {/* Hidden compute-only fields — mount so their useEffects run
                  and write computed values into the values bag, but render
                  nothing visible. */}
              {hiddenFields.map(field => (
                <div key={field.key} className="hidden">
                  {renderField(field, values, handleChange, handleMultiToggle, null, undefined, lang, ui)}
                </div>
              ))}

              {/* Fields grid */}
              {visibleFields.length > 0 && (
                <div className="grid grid-cols-12 gap-x-4 gap-y-4">
                  {visibleFields.map(field => {
                    const state = fieldStates.get(field.key);
                    const isRequired = state?.required ?? field.required;
                    const isDisabled = state?.disabled ?? false;
                    const colClass = widthToColClass(resolveWidth(field as { width?: "full" | "1/2" | "1/3" | "1/4"; columnSpan?: number }));
                    const fieldId = `field-${field.key}`;
                    const errorId = `${fieldId}-error`;
                    const describedBy = [
                      state?.validationError || errors[field.key] ? errorId : null,
                    ].filter(Boolean).join(" ") || undefined;
                    const fieldLabel = getLabel(field.label, (field as { labelAr?: string }).labelAr);
                    const usesOptionGroup = field.type === "select" && field.display === "radio" || field.type === "multi_select";
                    return (
                      <div key={field.key} className={`${colClass} transition-all duration-200`}>
                        {!usesOptionGroup && (
                          <label htmlFor={fieldId} className="block text-xs font-medium text-text mb-1">
                            {fieldLabel}
                            {isRequired && <span className="text-danger ml-1" aria-hidden="true">*</span>}
                          </label>
                        )}
                        {usesOptionGroup && (
                          <div className="block text-xs font-medium text-text mb-1">
                            {fieldLabel}
                            {isRequired && <span className="text-danger ml-1" aria-hidden="true">*</span>}
                          </div>
                        )}
                        <div className={isDisabled ? "opacity-50 pointer-events-none" : ""}>
                          {renderField(field, values, handleChange, handleMultiToggle, getCascadeHint(field, values, ui), {
                            fieldId,
                            isRequired,
                            ariaDescribedBy: describedBy,
                            fieldLabel,
                          }, lang, ui)}
                        </div>
                        {state?.validationError && (
                          <p id={errorId} className="text-xs text-danger mt-1" role="alert">{state.validationError}</p>
                        )}
                        {errors[field.key] && !state?.validationError && (
                          <p id={errorId} className="text-xs text-danger mt-1" role="alert">{errors[field.key]}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {beforeSubmit}

      {/* Error banner */}
      {status === "error" && (
        <div className="flex items-center gap-2 mt-4 px-3 py-2 bg-danger/10 border border-danger/20 rounded-lg">
          <AlertCircle size={14} className="text-danger" />
          <span className="text-xs text-danger">{submitError ?? ui.submitFailed}</span>
        </div>
      )}

      {/* Navigation + Submit */}
      <div className="mt-6 pt-4 border-t border-border space-y-2">
        {draftKey && draftNotice && (
          <p className="text-[10px] text-text-muted text-right" aria-live="polite">
            {draftNotice === "restored" ? ui.draftRestored : ui.draftSaved}
          </p>
        )}
        <div className="flex items-center justify-between">
          <div>
            {isMultiPage && currentPage > 0 && (
              <button type="button" onClick={handleBack}
                className="flex items-center gap-1 px-3 py-2 text-sm text-text-muted hover:text-text rounded hover:bg-surface-2">
                <ChevronLeft size={14} /> {ui.back}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {allowClear && isLastPage && (
              <button
                type="button"
                onClick={handleClearForm}
                disabled={status === "loading"}
                className="px-4 py-2.5 text-sm text-text-muted border border-border rounded-lg hover:text-text hover:bg-surface-2 disabled:opacity-50"
              >
                {ui.clearForm}
              </button>
            )}
            {isLastPage ? (
              <button type="button" onClick={handleSubmit} disabled={status === "loading" || submitDisabled}
                className="flex items-center gap-2 px-5 py-2.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50">
                {status === "loading" && <Loader2 size={14} className="animate-spin" />}
                {submitLabel}
              </button>
            ) : (
              <button type="button" onClick={handleNext}
                className="flex items-center gap-1 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover">
                {ui.next} <ChevronRight size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Field renderer ──────────────────────────────────────────

function getCascadeHint(field: FormFieldDef, values: Record<string, unknown>, ui: FormRendererUi): string | null {
  const cascades = (field as any).cascadeRules as { parentFieldKey: string; emptyParentBehavior: string }[] | undefined;
  if (!cascades || cascades.length === 0) return null;
  for (const c of cascades) {
    const parentVal = values[c.parentFieldKey];
    if ((parentVal === undefined || parentVal === "" || parentVal === null) && c.emptyParentBehavior === "disable") {
      return ui.pickFirst(c.parentFieldKey);
    }
  }
  return null;
}

const inputClass = "w-full px-3 py-2 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent";

type FieldA11yProps = {
  fieldId: string;
  isRequired: boolean;
  ariaDescribedBy?: string;
  fieldLabel: string;
};

function renderField(
  field: FormFieldDef,
  values: Record<string, unknown>,
  onChange: (key: string, value: unknown, pickedExtra?: Record<string, unknown>) => void,
  onMultiToggle: (key: string, option: string) => void,
  cascadeHint: string | null | undefined,
  a11y: FieldA11yProps | undefined,
  lang: "en" | "ar",
  ui: FormRendererUi,
) {
  const fieldId = a11y?.fieldId ?? `field-${field.key}`;
  const ariaRequired = a11y?.isRequired ? true : undefined;
  const ariaDescribedBy = a11y?.ariaDescribedBy;
  const fieldLabel = a11y?.fieldLabel ?? field.label;
  if (cascadeHint) {
    return (
      <div className="px-3 py-2 text-xs text-text-muted bg-surface-2/50 border border-border rounded-lg italic">
        {cascadeHint}
      </div>
    );
  }
  const val = values[field.key];
  // Prefill targets: read-only, value comes from parent's selected option.
  const cascadeRules = ((field as unknown as { cascadeRules?: Array<{ prefillFromExtra?: string }> }).cascadeRules) ?? [];
  const isPrefillMode = cascadeRules.some(c => c.prefillFromExtra !== undefined);
  const roProps = isPrefillMode
    ? { readOnly: true, className: `${inputClass} bg-surface-2/40 text-text-muted cursor-not-allowed`, title: ui.autofillTitle }
    : { className: inputClass };

  if (field.type === "table_group" && field.tableGroupConfig) {
    return (
      <TableGroupField fieldKey={field.key} config={field.tableGroupConfig} values={values} onChange={onChange} ui={ui} />
    );
  }
  if (field.type === "checklist" && field.checklistConfig) {
    return (
      <ChecklistField fieldKey={field.key} config={field.checklistConfig} values={values} onChange={onChange} ui={ui} />
    );
  }
  if (field.type === "approval" && field.approvalConfig) {
    return <ApprovalField fieldKey={field.key} config={field.approvalConfig} values={values} onChange={onChange} />;
  }
  if (field.type === "lookup") {
    return <LookupField field={field} values={values} onResolved={(v) => onChange(field.key, v)} />;
  }
  if (field.type === "formula") {
    return <FormulaField field={field} values={values} onResolved={(v) => onChange(field.key, v)} />;
  }
  if (field.type === "variable") {
    return <VariableField field={field} values={values} onResolved={(v) => onChange(field.key, v)} />;
  }
  if (field.type === "steps") {
    return (
      <StepsField
        fieldKey={field.key}
        config={field.stepsConfig ?? {}}
        value={(val as string[] | undefined) ?? null}
        onChange={onChange}
        ui={ui}
      />
    );
  }
  if (field.type === "attachment") {
    return (
      <AttachmentInputField
        fieldKey={field.key}
        config={field.attachmentConfig}
        value={(val as Array<Record<string, unknown>> | undefined) ?? []}
        onChange={onChange}
        ui={ui}
      />
    );
  }

  switch (field.type) {
    case "textarea":
      return <textarea id={fieldId} value={(val as string) ?? ""} onChange={e => onChange(field.key, e.target.value)}
        placeholder={field.placeholder ?? ""} rows={3}
        readOnly={isPrefillMode}
        aria-required={ariaRequired}
        aria-describedby={ariaDescribedBy}
        className={isPrefillMode ? `${inputClass} resize-y min-h-[60px] bg-surface-2/40 text-text-muted cursor-not-allowed` : `${inputClass} resize-y min-h-[60px]`} />;
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-sm text-text cursor-pointer min-h-[44px]">
          <input
            id={fieldId}
            type="checkbox"
            checked={!!val}
            onChange={e => onChange(field.key, e.target.checked)}
            aria-required={ariaRequired}
            aria-describedby={ariaDescribedBy}
            className="accent-accent w-4 h-4"
          />
          {field.placeholder || field.label}
        </label>
      );
    case "multi_select":
      return (
        <MultiSelectInput
          field={field}
          value={(val as string[] | undefined) ?? []}
          onToggle={(opt) => onMultiToggle(field.key, opt)}
          allValues={values}
          fieldLabel={fieldLabel}
          isRequired={!!ariaRequired}
          ariaDescribedBy={ariaDescribedBy}
          lang={lang}
          ui={ui}
        />
      );
    case "select":
      return (
        <SelectInput
          field={field}
          value={(val as string | undefined) ?? ""}
          onChange={(v, extra) => onChange(field.key, v, extra)}
          allValues={values}
          fieldId={fieldId}
          fieldLabel={fieldLabel}
          isRequired={!!ariaRequired}
          ariaDescribedBy={ariaDescribedBy}
          lang={lang}
          ui={ui}
        />
      );
    default: {
      const typeMap: Record<string, string> = { text: "text", number: "number", email: "email", date: "date", url: "url", phone: "tel" };
      return <input id={fieldId} type={typeMap[field.type] ?? "text"} value={(val as string) ?? ""}
        onChange={e => onChange(field.key, field.type === "number" ? Number(e.target.value) : e.target.value)}
        placeholder={field.placeholder ?? ""}
        aria-required={ariaRequired}
        aria-describedby={ariaDescribedBy}
        {...roProps} />;
    }
  }
}

// ─── Select / Multi-Select with option-source resolution ─────

type CascadeShape = { parentFieldKey?: string; filterColumn?: string; prefillFromExtra?: string; emptyParentBehavior?: string };

function buildCascadeFilters(
  field: FormFieldDef,
  allValues: Record<string, unknown>,
): { filters: Record<string, unknown>; blocked: boolean } {
  const cs = ((field as unknown as { cascadeRules?: CascadeShape[] }).cascadeRules) ?? [];
  const filters: Record<string, unknown> = {};
  let blocked = false;
  for (const c of cs) {
    if (c.prefillFromExtra !== undefined) continue;
    if (!c.parentFieldKey || !c.filterColumn) continue;
    const pv = allValues[c.parentFieldKey];
    if (pv === undefined || pv === null || pv === "") {
      if (c.emptyParentBehavior !== "show_all") blocked = true;
      continue;
    }
    filters[c.filterColumn] = pv;
  }
  return { filters, blocked };
}

function isPrefillField(field: FormFieldDef): boolean {
  const cs = (field as unknown as { cascadeRules?: Array<{ prefillFromExtra?: string }> }).cascadeRules ?? [];
  return cs.some(c => c.prefillFromExtra !== undefined);
}

/** Static-option label in the active language; the option VALUE stays the
 *  English `options[i]` so conditional rules + stored data are language-stable. */
function staticItems(field: FormFieldDef, lang: "en" | "ar"): Array<{ value: string; label: string }> {
  // Static options come in two shapes: the canonical `string[]` (with an
  // index-aligned `optionsAr` for Arabic labels), OR an object-per-option
  // `{value,label,labelAr}[]` — the shape forms_create_from_schema accepts and
  // stores verbatim. Normalize both; rendering an option object as a React child
  // (the old code did `label: o`) throws "Objects are not valid as a React child".
  const opts = (field.options as Array<string | { value?: string; label?: string; labelAr?: string }> | undefined) ?? [];
  const ar = field.optionsAr;
  return opts.map((o, i) => {
    if (o !== null && typeof o === "object") {
      const value = String(o.value ?? o.label ?? "");
      const en = String(o.label ?? o.value ?? "");
      return { value, label: lang === "ar" && o.labelAr ? o.labelAr : en };
    }
    return { value: o, label: lang === "ar" && ar?.[i] ? ar[i]! : o };
  });
}

function SelectInput({ field, value, onChange, allValues, fieldId, fieldLabel, isRequired, ariaDescribedBy, lang, ui }: {
  field: FormFieldDef;
  value: string;
  onChange: (v: string, pickedExtra?: Record<string, unknown>) => void;
  allValues: Record<string, unknown>;
  fieldId: string;
  fieldLabel: string;
  isRequired: boolean;
  ariaDescribedBy?: string;
  lang: "en" | "ar";
  ui: FormRendererUi;
}) {
  const { filters, blocked } = buildCascadeFilters(field, allValues);
  const { data: resolvedRaw } = useResolvedOptions(
    blocked ? undefined : field.optionSourceId,
    Object.keys(filters).length > 0 ? filters : undefined,
  );
  const resolved = (resolvedRaw as Array<{ value: string; label: string; extra?: Record<string, unknown> }> | undefined) ?? null;
  const isPrefill = isPrefillField(field);
  const items: Array<{ value: string; label: string; extra?: Record<string, unknown> }> = resolved
    ?? staticItems(field, lang);
  const isHorizontal = field.optionsLayout === "horizontal";

  if (field.display === "radio") {
    const layoutClass = isHorizontal ? "flex flex-wrap gap-2" : "space-y-1";
    return (
      <fieldset>
        <legend className="sr-only">{fieldLabel}</legend>
        {field.optionSourceId && !resolved && (
          <p className="text-xs text-text-muted italic">{ui.loadingOptions}</p>
        )}
        <div className={layoutClass}>
          {items.map(opt => (
            <label
              key={opt.value}
              className={`flex items-center gap-2 min-h-[44px] px-1 text-sm ${
                isPrefill ? "text-text-muted cursor-not-allowed" : "text-text cursor-pointer"
              }`}
              title={isPrefill ? ui.autofillTitle : undefined}
            >
              <input
                type="radio"
                name={field.key}
                value={opt.value}
                checked={value === opt.value}
                disabled={isPrefill}
                aria-required={isRequired || undefined}
                aria-describedby={ariaDescribedBy}
                onChange={() => onChange(opt.value, opt.extra)}
                className="accent-accent w-4 h-4 shrink-0"
              />
              {pickLabel(opt, field.displayExtraColumn)}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  return (
    <select
      id={fieldId}
      value={value}
      disabled={isPrefill}
      title={isPrefill ? ui.autofillTitle : undefined}
      aria-required={isRequired || undefined}
      aria-describedby={ariaDescribedBy}
      onChange={e => {
        const v = e.target.value;
        const picked = resolved?.find(o => o.value === v);
        onChange(v, picked?.extra);
      }}
      className={isPrefill ? `${inputClass} bg-surface-2/40 text-text-muted cursor-not-allowed` : inputClass}
    >
      <option value="">{field.optionSourceId && !resolved ? ui.loadingOptions : ui.selectPlaceholder}</option>
      {resolved
        ? resolved.map(o => <option key={o.value} value={o.value}>{pickLabel(o, field.displayExtraColumn)}</option>)
        : items.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function MultiSelectInput({ field, value, onToggle, allValues, fieldLabel, isRequired, ariaDescribedBy, lang, ui }: {
  field: FormFieldDef;
  value: string[];
  onToggle: (opt: string) => void;
  allValues: Record<string, unknown>;
  fieldLabel: string;
  isRequired: boolean;
  ariaDescribedBy?: string;
  lang: "en" | "ar";
  ui: FormRendererUi;
}) {
  const { filters, blocked } = buildCascadeFilters(field, allValues);
  const { data: resolvedRaw } = useResolvedOptions(
    blocked ? undefined : field.optionSourceId,
    Object.keys(filters).length > 0 ? filters : undefined,
  );
  const resolved = (resolvedRaw as Array<{ value: string; label: string; extra?: Record<string, unknown> }> | undefined) ?? null;
  const items: Array<{ value: string; label: string; extra?: Record<string, unknown> }> = resolved
    ?? staticItems(field, lang);
  const isPrefill = isPrefillField(field);
  const maxSelect = field.maxSelect != null && field.maxSelect > 0 ? field.maxSelect : null;
  const atCap = maxSelect !== null && value.length >= maxSelect;
  const isHorizontal = field.optionsLayout === "horizontal";
  const layoutClass = isHorizontal ? "flex flex-wrap gap-2" : "space-y-1";

  return (
    <fieldset>
      <legend className="sr-only">{fieldLabel}</legend>
      {field.optionSourceId && !resolved && (
        <p className="text-xs text-text-muted italic">{ui.loadingOptions}</p>
      )}
      {maxSelect !== null && (
        <p className="text-xs text-text-muted mb-1.5">{ui.chooseUpTo(maxSelect)}</p>
      )}
      <div className={layoutClass}>
        {items.map(opt => {
          const isChecked = value.includes(opt.value);
          const optionDisabled = isPrefill || (atCap && !isChecked);
          return (
            <label
              key={opt.value}
              className={`flex items-center gap-2 min-h-[44px] px-1 text-sm ${
                optionDisabled && !isChecked
                  ? "text-text-muted/60 cursor-not-allowed"
                  : isPrefill
                    ? "text-text-muted cursor-not-allowed"
                    : "text-text cursor-pointer"
              }`}
              title={isPrefill ? ui.autofillTitle : undefined}
            >
              <input
                type="checkbox"
                checked={isChecked}
                disabled={optionDisabled}
                aria-required={isRequired || undefined}
                aria-describedby={ariaDescribedBy}
                onChange={() => onToggle(opt.value)}
                className="accent-accent w-4 h-4 shrink-0"
              />
              {pickLabel(opt, field.displayExtraColumn)}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// ─── Variable field — visible chip; computes its value into the values bag ─

function VariableField({ field, values, onResolved }: {
  field: FormFieldDef;
  values: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.variableConfig ?? { mode: "text" as const, value: "" };
  const isFormula = cfg.mode === "formula";
  const result = isFormula
    ? evalFormula(cfg.value ?? "", values)
    : { ok: true as const, value: 0 };
  const computed: unknown = isFormula
    ? (result.ok ? result.value : null)
    : (cfg.value ?? "");
  const current = values[field.key];
  useEffect(() => {
    if (computed !== current) onResolved(computed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computed, current]);
  const display = isFormula
    ? (result.ok ? formatFormulaValue(result, {}) : `⚠ ${result.error}`)
    : String(cfg.value ?? "");
  return (
    <div className={`flex items-center gap-1.5 px-3 py-2 text-sm border rounded-lg ${isFormula && !result.ok ? "bg-danger/5 border-danger/30 text-danger" : "bg-surface-2/40 border-border text-text-muted"}`}>
      {isFormula
        ? <Calculator size={12} className="opacity-70 shrink-0" />
        : <Database size={12} className="opacity-70 shrink-0" />}
      <span className="text-text">{display}</span>
    </div>
  );
}

// ─── Attachment field (form-fill view, no audit hook) ─────────────────

import { AttachmentInput, type AttachmentItem } from "./AttachmentInput";

function AttachmentInputField({ fieldKey, config, value, onChange, ui }: {
  fieldKey: string;
  config?: { maxFiles?: number; maxFileSizeMB?: number; accept?: string };
  value: Array<Record<string, unknown>>;
  onChange: (key: string, value: unknown, pickedExtra?: Record<string, unknown>) => void;
  ui: FormRendererUi;
}) {
  return (
    <AttachmentInput
      value={value as unknown as AttachmentItem[]}
      config={config}
      emptyLabel={ui.noAttachments}
      attachLabel={ui.attach}
      onChange={(arr) => onChange(fieldKey, arr)}
    />
  );
}

// ─── Steps — repeating text inputs in a grid ────────────────────────

function StepsField({ fieldKey, config, value, onChange, ui }: {
  fieldKey: string;
  config: { defaultCount?: number; perRow?: number; itemPlaceholder?: string };
  value: string[] | null;
  onChange: (key: string, value: unknown, pickedExtra?: Record<string, unknown>) => void;
  ui: FormRendererUi;
}) {
  const defaultCount = Math.max(1, config.defaultCount ?? 3);
  const perRow = Math.max(1, Math.min(6, config.perRow ?? 3));
  useEffect(() => {
    if (!value) onChange(fieldKey, new Array(defaultCount).fill(""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const items = value ?? new Array(defaultCount).fill("");
  const colClass =
    perRow === 1 ? "col-span-12"
      : perRow === 2 ? "col-span-12 sm:col-span-6"
      : perRow === 3 ? "col-span-12 sm:col-span-4"
      : perRow === 4 ? "col-span-12 sm:col-span-3"
      : "col-span-12 sm:col-span-2";
  const update = (i: number, s: string) => {
    const next = items.slice();
    next[i] = s;
    onChange(fieldKey, next);
  };
  const remove = (i: number) => onChange(fieldKey, items.filter((_, j) => j !== i));
  const add = () => onChange(fieldKey, [...items, ""]);
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-12 gap-2">
        {items.map((item, i) => (
          <div key={i} className={`${colClass} flex items-start sm:items-center gap-1.5 min-w-0`}>
            <span className="text-[10px] text-text-muted shrink-0 w-5 sm:w-4 text-right pt-2 sm:pt-0">{i + 1}.</span>
            <input type="text" value={item} placeholder={config.itemPlaceholder ?? ui.stepPlaceholder(i + 1)}
              onChange={(e) => update(i, e.target.value)}
              className="flex-1 min-w-0 text-sm bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
            <button type="button" onClick={() => remove(i)} disabled={items.length <= 1}
              className="p-0.5 text-text-muted hover:text-danger disabled:opacity-30 disabled:cursor-not-allowed" title={ui.removeStep}>
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={add} className="inline-flex items-center gap-1 text-[11px] text-accent hover:text-accent-hover">
        <Plus size={11} /> {ui.addStep}
      </button>
    </div>
  );
}

// ─── Lookup field — live read-only value pulled from an OptionSource ─

function LookupField({ field, values, onResolved }: {
  field: FormFieldDef;
  values: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.lookupConfig ?? { optionSourceId: "", keyFieldKey: "", column: "label" };
  const keyValue = cfg.keyFieldKey ? values[cfg.keyFieldKey] : undefined;
  const { data: rawOpts } = useResolvedOptions(cfg.optionSourceId);
  const opts = (rawOpts as Array<{ value: string; label: string; extra?: Record<string, unknown> }> | undefined) ?? null;
  const match = (keyValue !== undefined && keyValue !== null && keyValue !== "")
    ? opts?.find((o) => o.value === keyValue) ?? null
    : null;
  let display: unknown = "";
  if (match) {
    const col = cfg.column ?? "label";
    if (col === "value") display = match.value;
    else if (col === "label") display = match.label;
    else display = match.extra?.[col] ?? "";
  }
  const current = values[field.key];
  useEffect(() => {
    if (display !== current) onResolved(display);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, current]);
  return (
    <div className="flex items-center gap-1.5 px-3 py-2 text-sm bg-surface-2/40 border border-border rounded-lg text-text-muted">
      <Database size={12} className="opacity-70 shrink-0" />
      {opts === null && cfg.optionSourceId
        ? <span className="italic">Loading…</span>
        : keyValue === undefined || keyValue === null || keyValue === ""
          ? <span className="italic">Pick {cfg.keyFieldKey ? `"${cfg.keyFieldKey}"` : "key field"} first</span>
          : !match
            ? <span className="italic">No match</span>
            : <span className="text-text">{String(display ?? "")}</span>}
    </div>
  );
}

// ─── Formula field — computed read-only value from sibling fields ─────

function FormulaField({ field, values, onResolved }: {
  field: FormFieldDef;
  values: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.formulaConfig ?? { expression: "" };
  const expr = cfg.expression ?? "";
  const result = expr ? evalFormula(expr, values) : { ok: false as const, error: "No formula" };
  const numericValue = result.ok ? result.value : null;
  const display = formatFormulaValue(result, cfg);
  const current = values[field.key];
  useEffect(() => {
    if (numericValue !== current) onResolved(numericValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numericValue, current]);
  return (
    <div className={`flex items-center gap-1.5 px-3 py-2 text-sm border rounded-lg ${result.ok ? "bg-surface-2/40 border-border text-text" : "bg-danger/5 border-danger/30 text-danger"}`}>
      <Calculator size={12} className="opacity-70 shrink-0" />
      <span>{display}</span>
    </div>
  );
}

// ─── Table Group Field ───────────────────────────────────────

function TableGroupField({ fieldKey, config, values, onChange, ui }: {
  fieldKey: string;
  config: TableGroupConfig;
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  ui: FormRendererUi;
}) {
  const rows = (values[fieldKey] as Record<string, unknown>[] | undefined) ?? Array.from({ length: config.defaultRows }, () =>
    Object.fromEntries(config.subFields.map(sf => [sf.key, ""]))
  );

  const updateRow = (rowIdx: number, colKey: string, value: unknown) => {
    const newRows = rows.map((r, i) => i === rowIdx ? { ...r, [colKey]: value } : r);
    onChange(fieldKey, newRows);
  };

  const addRow = () => {
    if (rows.length >= config.maxRows) return;
    const empty = Object.fromEntries(config.subFields.map(sf => [sf.key, ""]));
    onChange(fieldKey, [...rows, empty]);
  };

  const removeRow = (idx: number) => {
    if (rows.length <= config.minRows) return;
    onChange(fieldKey, rows.filter((_, i) => i !== idx));
  };

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-surface-2 border-b border-border">
              {config.subFields.map(sf => (
                <th key={sf.key} className="px-2 py-1.5 text-left font-medium text-text-muted whitespace-nowrap">
                  {sf.label}{sf.required && <span className="text-danger ml-0.5">*</span>}
                </th>
              ))}
              {config.allowAddRemove && <th className="w-8" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className="border-b border-border last:border-0">
                {config.subFields.map(sf => (
                  <td key={sf.key} className="px-1 py-1">
                    {sf.type === "select" ? (
                      <select value={String(row[sf.key] ?? "")} onChange={e => updateRow(ri, sf.key, e.target.value)}
                        className="w-full text-xs bg-bg border border-border rounded px-1.5 py-1 text-text focus:outline-none focus:border-accent">
                        <option value="">—</option>
                        {(sf.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : sf.type === "checkbox" ? (
                      <input type="checkbox" checked={!!row[sf.key]} onChange={e => updateRow(ri, sf.key, e.target.checked)} className="accent-accent" />
                    ) : (
                      <input type={sf.type === "number" ? "number" : sf.type === "date" ? "date" : "text"}
                        value={String(row[sf.key] ?? "")}
                        onChange={e => updateRow(ri, sf.key, sf.type === "number" ? Number(e.target.value) : e.target.value)}
                        placeholder={sf.placeholder ?? ""}
                        className="w-full text-xs bg-bg border border-border rounded px-1.5 py-1 text-text focus:outline-none focus:border-accent" />
                    )}
                  </td>
                ))}
                {config.allowAddRemove && (
                  <td className="px-1">
                    <button type="button" onClick={() => removeRow(ri)} disabled={rows.length <= config.minRows}
                      className="p-0.5 text-text-muted hover:text-danger disabled:opacity-30"><Trash2 size={11} /></button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {config.allowAddRemove && rows.length < config.maxRows && (
        <button type="button" onClick={addRow}
          className="flex items-center gap-1 w-full px-2 py-1.5 text-[10px] text-accent hover:bg-surface-2 border-t border-border">
          <Plus size={10} /> {ui.addRow(rows.length, config.maxRows)}
        </button>
      )}
    </div>
  );
}

// ─── Checklist Field ─────────────────────────────────────────

function ChecklistField({ fieldKey, config, values, onChange, ui }: {
  fieldKey: string; config: ChecklistConfig; values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  ui: FormRendererUi;
}) {
  const checked = (values[fieldKey] as Record<string, boolean> | undefined) ?? {};
  const toggle = (label: string) => {
    onChange(fieldKey, { ...checked, [label]: !checked[label] });
  };

  const total = config.items.filter(i => i.mandatory).length;
  const done = config.items.filter(i => i.mandatory && checked[i.label]).length;

  return (
    <div id={`field-${fieldKey}`} tabIndex={-1} className="grid grid-cols-12 gap-1.5 outline-none">
      {config.items.map((item, i) => {
        const colClass = widthToColClass(((item as { width?: "full" | "1/2" | "1/3" | "1/4" }).width) ?? "full");
        return (
          <button key={i} type="button" onClick={() => toggle(item.label)}
            className={`${colClass} flex items-center gap-2 text-left px-2 py-1.5 rounded hover:bg-surface-2 text-sm`}>
            {checked[item.label] ? (
              <CheckSquare size={16} className="text-success flex-shrink-0" />
            ) : (
              <Square size={16} className="text-text-muted flex-shrink-0" />
            )}
            <span className={`${checked[item.label] ? "text-text-muted line-through" : "text-text"} flex-1`}>
              {item.label}
            </span>
            {item.mandatory && !checked[item.label] && (
              <span className="text-[9px] text-danger">{ui.requiredBadge}</span>
            )}
            {item.owner && (
              <span className="text-[9px] text-text-muted" title={`Owner: ${item.owner}`}>
                {item.owner}
              </span>
            )}
          </button>
        );
      })}
      {config.blockSubmitUntilComplete && total > 0 && (
        <div className="col-span-12 text-[10px] text-text-muted mt-1 px-2">
          {ui.mandatoryProgress(done, total)}
        </div>
      )}
    </div>
  );
}

// ─── Approval Field ──────────────────────────────────────────

function ApprovalField({ fieldKey, config, values, onChange }: {
  fieldKey: string; config: ApprovalConfig; values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  const approval = (values[fieldKey] as { action?: string; comment?: string } | undefined) ?? {};
  const actions = config.actions ?? ["approve", "reject"];

  return (
    <div className="border border-warning/20 rounded-lg p-4 bg-warning/5 space-y-3">
      <div className="flex items-center gap-2">
        <Shield size={16} className="text-warning" />
        <span className="text-xs font-medium text-text">Approval Required</span>
        {approval.action && (
          <span className={`text-[10px] px-2 py-0.5 rounded font-medium ml-auto ${
            approval.action === "approve" ? "bg-success/10 text-success"
            : approval.action === "reject" ? "bg-danger/10 text-danger"
            : "bg-warning/10 text-warning"
          }`}>
            {approval.action === "approve" ? "Approved" : approval.action === "reject" ? "Rejected" : "Changes Requested"}
          </span>
        )}
      </div>
      <textarea
        value={approval.comment ?? ""}
        onChange={e => onChange(fieldKey, { ...approval, comment: e.target.value })}
        placeholder="Add a comment (optional)..."
        rows={2}
        className="w-full px-3 py-2 text-xs bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
      />
      <div className="flex gap-2">
        {actions.includes("approve") && (
          <button type="button" onClick={() => onChange(fieldKey, { ...approval, action: "approve" })}
            className={`flex-1 px-3 py-2 text-xs rounded-lg ${approval.action === "approve" ? "bg-success text-white" : "bg-success/10 text-success hover:bg-success/20"}`}>
            Approve
          </button>
        )}
        {actions.includes("reject") && (
          <button type="button" onClick={() => onChange(fieldKey, { ...approval, action: "reject" })}
            className={`flex-1 px-3 py-2 text-xs rounded-lg ${approval.action === "reject" ? "bg-danger text-white" : "bg-danger/10 text-danger hover:bg-danger/20"}`}>
            Reject
          </button>
        )}
        {actions.includes("request_changes") && (
          <button type="button" onClick={() => onChange(fieldKey, { ...approval, action: "request_changes" })}
            className={`flex-1 px-3 py-2 text-xs rounded-lg ${approval.action === "request_changes" ? "bg-warning text-white" : "bg-warning/10 text-warning hover:bg-warning/20"}`}>
            Request Changes
          </button>
        )}
      </div>
    </div>
  );
}
