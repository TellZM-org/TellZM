"use client";

import { useId, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Zap } from "lucide-react";
import { z } from "zod";
import type { ZodType, ZodTypeDef } from "zod";
import type { workflowV2 } from "@axon/shared-types";
import { useWorkflowRecipes, type WorkflowRecipeView } from "../../hooks/useWorkflowRecipes";
import type { WorkflowCreateInput } from "../../hooks/useWorkflowMutation";
import { SettingsForm } from "./settings/SettingsForm";

// The new-workflow dialog (spec 080, T111). It replaces CreateWorkflowModal. A workflow starts
// blank or from a recipe; a recipe's inputs are asked with the same settings form a step uses.
// A workflow is always created off, so the dialog says so instead of asking.

/**
 * A recipe's inputs have no Zod schema on the server. The settings form reads the schema only for
 * the stored shape of a key, and `z.unknown()` gives it none, so each input is drawn from its
 * descriptor alone.
 */
const RECIPE_INPUTS_SCHEMA: ZodType<unknown, ZodTypeDef, unknown> = z.unknown();

/** The recipe as a settings definition: its inputs are the fields, and nothing else is needed for the form. */
function recipeDefinition(recipe: WorkflowRecipeView): workflowV2.ActionDefinition {
  return {
    type: recipe.key,
    label: recipe.name,
    category: "recipe",
    configSchema: RECIPE_INPUTS_SCHEMA,
    configFields: recipe.inputs,
    outsideEffect: false,
    describe: () => recipe.description,
  };
}

/** The required inputs that have no value. Keyed by input key, the shape the settings form shows. */
export function missingRequiredInputs(recipe: WorkflowRecipeView, inputs: Record<string, unknown>): Record<string, string> {
  const missing: Record<string, string> = {};
  for (const field of recipe.inputs) {
    if (!field.required) continue;
    const value = inputs[field.key];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
      missing[field.key] = `${field.label} is needed.`;
    }
  }
  return missing;
}

export type NewWorkflowDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  /** Called with the create body. The page navigates to the new workflow when it is made. */
  onCreate: (input: WorkflowCreateInput) => void;
  submitting?: boolean;
};

export function NewWorkflowDialog({ open, onOpenChange, workspaceId, onCreate, submitting = false }: NewWorkflowDialogProps) {
  const recipes = useWorkflowRecipes(workspaceId, { enabled: open });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // `null` is a blank workflow.
  const [recipeKey, setRecipeKey] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, unknown>>({});
  const [tried, setTried] = useState(false);
  const nameId = useId();
  const descriptionId = useId();

  const recipe = recipeKey === null ? null : (recipes.data?.find((item) => item.key === recipeKey) ?? null);
  const nameProblem = tried && name.trim() === "" ? "Give the workflow a name." : null;
  const missing: Record<string, string> = recipe === null ? {} : missingRequiredInputs(recipe, inputs);

  const reset = () => {
    setName("");
    setDescription("");
    setRecipeKey(null);
    setInputs({});
    setTried(false);
  };

  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const submit = () => {
    setTried(true);
    if (submitting || name.trim() === "") return;
    if (recipe !== null && Object.keys(missingRequiredInputs(recipe, inputs)).length > 0) return;
    const trimmedDescription = description.trim();
    onCreate({
      name: name.trim(),
      ...(trimmedDescription !== "" ? { description: trimmedDescription } : {}),
      ...(recipe !== null ? { recipe: { key: recipe.key, inputs } } : {}),
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <Dialog.Title className="text-lg font-semibold text-text">New workflow</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="Close" className="rounded p-1 text-text-muted hover:bg-surface-2 hover:text-text">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="px-6 pt-4 text-sm text-text-muted">
            Start blank, or pick a recipe and fill in its inputs. The workflow is created turned off, so you can check it first.
          </Dialog.Description>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-4"
          >
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-text">Start from</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <RecipeCard
                  name="Blank workflow"
                  description="Build the rules yourself."
                  selected={recipeKey === null}
                  onSelect={() => {
                    setRecipeKey(null);
                    setInputs({});
                  }}
                />
                {(recipes.data ?? []).map((item) => (
                  <RecipeCard
                    key={item.key}
                    name={item.name}
                    description={item.description}
                    selected={recipeKey === item.key}
                    onSelect={() => {
                      setRecipeKey(item.key);
                      setInputs({});
                    }}
                  />
                ))}
              </div>
              {recipes.isLoading && <p className="text-xs text-text-muted">Loading recipes…</p>}
              {recipes.error !== null && (
                <p role="alert" className="text-xs text-danger">
                  The recipes could not be loaded. You can still start a blank workflow.
                </p>
              )}
            </fieldset>

            <div>
              <label htmlFor={nameId} className="mb-1.5 block text-sm font-medium text-text">
                Name
              </label>
              <input
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Tell the team when a task is late"
                aria-invalid={nameProblem !== null}
                autoFocus
                className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text placeholder:text-text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/50"
              />
              {nameProblem !== null && (
                <p role="alert" className="mt-1 text-xs text-danger">
                  {nameProblem}
                </p>
              )}
            </div>

            <div>
              <label htmlFor={descriptionId} className="mb-1.5 block text-sm font-medium text-text">
                Description <span className="text-text-muted">(optional)</span>
              </label>
              <textarea
                id={descriptionId}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What does this workflow do?"
                rows={2}
                className="w-full resize-none rounded-md border border-border bg-bg px-3 py-2 text-sm text-text placeholder:text-text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/50"
              />
            </div>

            {recipe !== null && (
              <section aria-label={`${recipe.name} inputs`} className="space-y-3 rounded-lg border border-border bg-bg/40 p-4">
                <h3 className="text-sm font-medium text-text">{recipe.name}</h3>
                <p className="text-xs text-text-muted">{recipe.description}</p>
                <SettingsForm
                  key={recipe.key}
                  definition={recipeDefinition(recipe)}
                  value={inputs}
                  onChange={setInputs}
                  workspaceId={workspaceId}
                  serverErrors={tried ? missing : {}}
                />
              </section>
            )}

            <div className="flex justify-end gap-2 border-t border-border pt-4">
              <Dialog.Close asChild>
                <button type="button" className="rounded-md px-4 py-2 text-sm text-text-muted transition-colors hover:bg-surface-2 hover:text-text">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={submitting}
                className="flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Zap size={14} />
                {submitting ? "Creating…" : "Create workflow"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RecipeCard({
  name,
  description,
  selected,
  onSelect,
}: {
  name: string;
  description: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`rounded-lg border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
        selected ? "border-accent bg-accent/10" : "border-border bg-surface hover:bg-surface-2"
      }`}
    >
      <span className="block text-sm font-medium text-text">{name}</span>
      <span className="mt-0.5 block text-xs text-text-muted">{description}</span>
    </button>
  );
}
