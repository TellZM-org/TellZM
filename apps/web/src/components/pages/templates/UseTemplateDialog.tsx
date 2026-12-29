"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import type { TemplateVariableDef } from "@axon/shared-types";
import { useInstantiateTemplate } from "../../../hooks/usePageTemplates";
import { errorText } from "../../../lib/api-client";
import { stepsNotDone } from "../../../lib/template-steps";
import TemplateWizard from "./TemplateWizard";

type Props = {
  templateId: string;
  templateName: string;
  variables: TemplateVariableDef[];
  workspaceId: string | undefined;
  /** Address of the pages of this workspace; the id of the new one is added. */
  pagesHref: string;
  onClose: () => void;
};

/** Makes a page from a template and opens it. When steps of the template were not done, it names them first. */
export function UseTemplateDialog({ templateId, templateName, variables, workspaceId, pagesHref, onClose }: Props) {
  const router = useRouter();
  const instantiate = useInstantiateTemplate(templateId);
  const [made, setMade] = useState<{ pageId: string; notDone: string[] } | null>(null);

  const openPage = (pageId: string) => {
    onClose();
    router.push(`${pagesHref}/${pageId}`);
  };

  if (made !== null) {
    return (
      <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-surface p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-sm font-semibold text-text">The page was created, but not every step was done</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-text-muted">These steps of the template are missing:</Dialog.Description>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-text">
              {made.notDone.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
            <div className="mt-6 flex justify-end">
              <button type="button" onClick={() => openPage(made.pageId)} className="rounded-lg bg-accent px-4 py-2 text-sm text-white hover:bg-accent-hover">
                Open the page
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    <TemplateWizard
      templateName={templateName}
      variables={variables}
      onSubmit={(variableValues) =>
        instantiate.mutate({ variableValues, workspaceId }, {
          onSuccess: ({ page, actions }) => {
            const notDone = stepsNotDone(actions);
            if (notDone.length === 0) openPage(page.id);
            else setMade({ pageId: page.id, notDone });
          },
        })
      }
      onClose={onClose}
      isLoading={instantiate.isPending}
      error={instantiate.error ? errorText(instantiate.error, "The page was not created. Try again.") : undefined}
    />
  );
}
