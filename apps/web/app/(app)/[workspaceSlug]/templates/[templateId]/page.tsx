"use client";

import { useState, useCallback, useMemo, use } from "react";
import Link from "next/link";
import {
  Loader2, ArrowLeft, Save, Upload, FileText, Variable, Zap, GitBranch, Pencil, Settings, Wand2,
} from "lucide-react";
import { useIsGuest, useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import {
  usePageTemplate, useUpdateTemplate, usePublishVersion,
} from "../../../../../src/hooks/usePageTemplates";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { UseTemplateDialog } from "../../../../../src/components/pages/templates/UseTemplateDialog";
import { errorText } from "../../../../../src/lib/api-client";
import TemplateVariableEditor from "../../../../../src/components/pages/templates/TemplateVariableEditor";
import TemplateActionEditor from "../../../../../src/components/pages/templates/TemplateActionEditor";
import TemplateConditionEditor from "../../../../../src/components/pages/templates/TemplateConditionEditor";
import { TemplateBlockList } from "../../../../../src/components/pages/templates/TemplateBlockList";
import type { TemplateVariableDef, TemplateActionDef, ConditionalRule } from "@axon/shared-types";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

type Tab = "content" | "variables" | "actions" | "conditions" | "settings";

const TABS: { key: Tab; label: string; icon: typeof FileText }[] = [
  { key: "content", label: "Content", icon: FileText },
  { key: "variables", label: "Variables", icon: Variable },
  { key: "actions", label: "Actions", icon: Zap },
  { key: "conditions", label: "Conditions", icon: GitBranch },
  { key: "settings", label: "Settings", icon: Settings },
];

export default function TemplateEditorPage(props: { params: Promise<{ workspaceSlug: string; templateId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: template, isLoading } = usePageTemplate(params.templateId);
  const updateTemplate = useUpdateTemplate(params.templateId);
  const publishVersion = usePublishVersion(params.templateId);
  const isGuest = useIsGuest(workspace?.id);
  const [activeTab, setActiveTab] = useState<Tab>("content");
  const [editName, setEditName] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);
  const [settingsForm, setSettingsForm] = useState<{
    name: string; description: string; locale: string; visibility: string; tags: string;
  } | null>(null);

  const tpl = template as Record<string, unknown> | undefined;
  const versionData = tpl?.currentVersionData as Record<string, unknown> | undefined;

  // The server says what this person may do: change it as its author, an owner or an admin; make it public as one of the last two.
  const mayChange = tpl?.mayChange !== false;
  const mayMakePublic = tpl?.mayMakePublic !== false;
  const isPublic = tpl?.visibility === "public";
  const publishReason = isPublic && !mayMakePublic ? "This template is public. Only an owner or an admin can publish a new version of it." : undefined;
  const refusal = updateTemplate.error ?? publishVersion.error;

  const blocks = useMemo(() => (versionData?.blocks as Record<string, unknown>[] ?? []), [versionData]);
  const variables = useMemo(() => (versionData?.variables as TemplateVariableDef[] ?? []), [versionData]);
  const actions = useMemo(() => (versionData?.actions as TemplateActionDef[] ?? []), [versionData]);
  const conditions = useMemo(() => (versionData?.conditions as ConditionalRule[] ?? []), [versionData]);

  const [localVariables, setLocalVariables] = useState<TemplateVariableDef[] | null>(null);
  const [localActions, setLocalActions] = useState<TemplateActionDef[] | null>(null);
  const [localConditions, setLocalConditions] = useState<ConditionalRule[] | null>(null);

  const handleTabChange = useCallback((tab: Tab) => {
    setActiveTab(tab);
    if (tab === "settings" && tpl) {
      setSettingsForm({
        name: tpl.name as string, description: (tpl.description as string) ?? "",
        locale: (tpl.locale as string) ?? "en",
        visibility: (tpl.visibility as string) ?? "workspace", tags: ((tpl.tags as string[]) ?? []).join(", "),
      });
    }
    if (tab === "variables" && localVariables === null) setLocalVariables(variables);
    if (tab === "actions" && localActions === null) setLocalActions(actions);
    if (tab === "conditions" && localConditions === null) setLocalConditions(conditions);
  }, [tpl, variables, actions, conditions, localVariables, localActions, localConditions]);

  const handleSaveSettings = useCallback(() => {
    if (!settingsForm) return;
    updateTemplate.mutate({
      name: settingsForm.name, description: settingsForm.description || undefined,
      locale: settingsForm.locale || undefined,
      visibility: settingsForm.visibility as "workspace" | "organization" | "public",
      tags: settingsForm.tags.split(",").map((t: string) => t.trim()).filter(Boolean),
    });
  }, [updateTemplate, settingsForm]);

  const handlePublish = useCallback(() => {
    publishVersion.mutate({
      blocks: blocks as unknown as Record<string, unknown>[],
      variables: (localVariables ?? variables) as unknown as Record<string, unknown>[],
      actions: (localActions ?? actions) as unknown as Record<string, unknown>[],
      conditions: (localConditions ?? conditions) as unknown as Record<string, unknown>[],
    });
  }, [publishVersion, blocks, localVariables, variables, localActions, actions, localConditions, conditions]);

  const handleNameBlur = useCallback(() => {
    if (editName !== null && editName !== (tpl?.name as string)) updateTemplate.mutate({ name: editName });
    setEditName(null);
  }, [editName, tpl?.name, updateTemplate]);

  if (isLoading) return (
    <div className="flex items-center justify-center h-full"><Loader2 size={24} className="animate-spin text-text-muted" /></div>
  );
  if (!tpl) return (
    <div className="flex flex-col items-center justify-center h-full text-center">
      <h3 className="text-sm font-medium text-text mb-1">Template not found</h3>
      <Link href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates`} className="text-sm text-accent hover:text-accent-hover no-underline mt-2">Back to templates</Link>
    </div>
  );

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3 min-w-0">
          <Link href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates`} className="text-text-muted hover:text-text flex-shrink-0"><ArrowLeft size={18} /></Link>
          <span className="text-xl flex-shrink-0">{(tpl.icon as string) ?? "📄"}</span>
          {editName !== null ? (
            <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)} onBlur={handleNameBlur}
              onKeyDown={(e) => e.key === "Enter" && handleNameBlur()} aria-label="Template name"
              className="text-lg font-semibold text-text bg-transparent border-b border-accent focus:outline-none min-w-0" autoFocus />
          ) : (
            <>
              <h1 className="text-lg font-semibold text-text truncate">{tpl.name as string}</h1>
              {mayChange && (
                <button type="button" onClick={() => setEditName(tpl.name as string)} aria-label="Rename the template" className="p-1 rounded text-text-muted hover:text-text flex-shrink-0">
                  <Pencil size={14} />
                </button>
              )}
            </>
          )}
        </div>
        {mayChange && <Refused reason={publishReason}><button type="button" onClick={handlePublish} disabled={publishVersion.isPending || publishReason !== undefined}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors">
          {publishVersion.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
          Publish Version
        </button></Refused>}
        {!isGuest && <button type="button" onClick={() => setShowWizard(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-accent text-accent rounded-lg hover:bg-accent/10 transition-colors">
          <Wand2 size={14} />
          Use Template
        </button>}
      </div>
      {!mayChange && <p className="px-6 pt-3 text-sm text-text-muted">Only the person who made this template, an owner or an admin can change it.</p>}
      {refusal && <p role="alert" className="px-6 pt-3 text-sm text-danger">{errorText(refusal, "That was not saved. Try again.")}</p>}
      <div className="flex items-center gap-1 px-6 py-2 border-b border-border">
        {TABS.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" onClick={() => handleTabChange(key)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg transition-colors ${activeTab === key ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"}`}>
            <Icon size={14} />{label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-6">
        {activeTab === "content" && (
          <div className="space-y-2 max-w-2xl">
            <h2 className="text-sm font-medium text-text mb-3">Template Blocks ({blocks.length})</h2>
            <TemplateBlockList blocks={blocks} />
          </div>
        )}

        {activeTab === "variables" && (
          <fieldset disabled={!mayChange} className="max-w-2xl min-w-0">
            <h2 className="text-sm font-medium text-text mb-3">Variables ({(localVariables ?? variables).length})</h2>
            <TemplateVariableEditor
              variables={localVariables ?? variables}
              onChange={setLocalVariables}
            />
          </fieldset>
        )}

        {activeTab === "actions" && (
          <fieldset disabled={!mayChange} className="max-w-2xl min-w-0">
            <h2 className="text-sm font-medium text-text mb-3">Instantiation Actions ({(localActions ?? actions).length})</h2>
            <TemplateActionEditor
              actions={localActions ?? actions}
              onChange={setLocalActions}
            />
          </fieldset>
        )}

        {activeTab === "conditions" && (
          <fieldset disabled={!mayChange} className="max-w-2xl min-w-0">
            <h2 className="text-sm font-medium text-text mb-3">Conditional Sections ({(localConditions ?? conditions).length})</h2>
            <TemplateConditionEditor
              conditions={localConditions ?? conditions}
              variables={localVariables ?? variables}
              blockCount={blocks.length}
              onChange={setLocalConditions}
            />
          </fieldset>
        )}

        {activeTab === "settings" && settingsForm && (() => {
          const cls = "w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent";
          const upd = (k: string, v: string) => setSettingsForm({ ...settingsForm, [k]: v });
          return (
            <fieldset disabled={!mayChange} className="max-w-lg min-w-0 space-y-4">
              <div>
                <label htmlFor="template-name" className="block text-xs font-medium text-text-muted mb-1">Name</label>
                <input id="template-name" type="text" value={settingsForm.name} onChange={(e) => upd("name", e.target.value)} className={cls} />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Description</label>
                <textarea value={settingsForm.description} onChange={(e) => upd("description", e.target.value)} rows={3} className={`${cls} resize-none`} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-text-muted mb-1">Locale</label>
                  <select value={settingsForm.locale} onChange={(e) => upd("locale", e.target.value)} className={cls}>
                    <option value="en">English</option>
                    <option value="ar-SA">Arabic</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="template-visibility" className="block text-xs font-medium text-text-muted mb-1">Visibility</label>
                  <select id="template-visibility" aria-describedby={mayMakePublic ? undefined : "template-visibility-hint"} value={settingsForm.visibility} onChange={(e) => upd("visibility", e.target.value)} className={cls}>
                    <option value="workspace">Workspace</option>
                    <option value="public" disabled={!mayMakePublic && !isPublic}>Public</option>
                  </select>
                  {!mayMakePublic && <p id="template-visibility-hint" className="mt-1 text-xs text-text-muted">Only an owner or an admin can make a template public.</p>}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Tags (comma-separated)</label>
                <input type="text" value={settingsForm.tags} onChange={(e) => upd("tags", e.target.value)} placeholder="onboarding, marketing" className={cls} />
              </div>
              {mayChange && <button type="button" onClick={handleSaveSettings} disabled={updateTemplate.isPending}
                className="flex items-center gap-1.5 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors">
                {updateTemplate.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Settings
              </button>}
            </fieldset>
          );
        })()}
      </div>

      {showWizard && (
        <UseTemplateDialog
          templateId={params.templateId}
          templateName={(tpl?.name as string) ?? "Template"}
          variables={variables}
          workspaceId={workspace?.id}
          pagesHref={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages`}
          onClose={() => setShowWizard(false)}
        />
      )}
    </div>
  );
}
