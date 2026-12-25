"use client";

import { useRef, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Loader2 } from "lucide-react";
import type { AccessLoss, AccessLossPerson } from "@axon/shared-types";
import { answerAccessLoss, currentAccessLoss, subscribeAccessLoss } from "../../lib/access-loss";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Person({ person, names }: { person: AccessLossPerson; names: Map<string, string> }) {
  const closing = person.closes.map((id) => names.get(id) ?? "A project without a name");
  if (person.closesHidden > 0) {
    closing.push(
      closing.length > 0
        ? `and ${person.closesHidden} more you cannot see`
        : `${count(person.closesHidden, "project")} you cannot see`,
    );
  }
  return (
    <li className="px-3 py-2.5">
      <p className="text-sm font-medium text-text break-words">{person.name ?? "Person without a name"}</p>
      {closing.length > 0 && (
        <p className="mt-0.5 text-xs text-text break-words">
          <span className="text-text-muted">Loses: </span>
          {closing.join(", ")}
        </p>
      )}
      <p className="mt-0.5 text-xs text-text-muted">
        {person.keeps === 0 ? "Keeps no project" : `Keeps ${count(person.keeps, "project")}`}
        {person.assignedTasksKept > 0 && `. Still sees ${count(person.assignedTasksKept, "assigned task")} in the lost projects`}
        {person.assignedTasksClosed > 0 &&
          `. No longer sees ${count(person.assignedTasksClosed, "assigned task")}, because the new role shows no projects at all`}
        .
      </p>
    </li>
  );
}

function summaryOf(loss: AccessLoss): string {
  const total = loss.projects.length + loss.hiddenProjects;
  if (total === 0) return "The change closes tasks that are assigned to them, but no project. Nothing is saved until you confirm.";
  const hidden = loss.hiddenProjects > 0 ? `, ${loss.hiddenProjects} of them you cannot see yourself` : "";
  return `The change affects ${count(total, "project")}${hidden}. Nothing is saved until you confirm.`;
}

/** Shows who would lose which projects before a change is saved. Mounted once, with the app's providers. */
export function AccessLossDialog() {
  const pending = useSyncExternalStore(subscribeAccessLoss, currentAccessLoss, () => null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  if (pending === null) return null;

  const { id, loss, changed, saving, returnFocus } = pending;
  const names = new Map(loss.projects.map((project) => [project.id, project.name]));
  return (
    <Dialog.Root open onOpenChange={(open) => !open && answerAccessLoss(id, false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/60" />
        <Dialog.Content
          role="alertdialog"
          aria-modal="true"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
          }}
          className="fixed left-1/2 top-1/2 z-[100] flex max-h-[85vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-surface p-6 shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="mb-2 text-base font-semibold text-text">
            {count(loss.people.length, "person", "people")} will lose access to {loss.projects.length + loss.hiddenProjects === 0 ? "assigned tasks" : "projects"}
          </Dialog.Title>
          <Dialog.Description className="text-sm text-text-muted">{summaryOf(loss)}</Dialog.Description>
          <p role="status" className={changed && !saving ? "mt-3 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning" : "sr-only"}>
            {changed && !saving && "Something changed in the meantime, and nothing was saved. This is the new list."}
            {saving && "Saving…"}
          </p>
          <ul
            tabIndex={0}
            aria-label="People who lose access"
            className="mt-4 min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {loss.people.map((person) => (
              <Person key={person.userId} person={person} names={names} />
            ))}
          </ul>
          <div className="mt-5 flex justify-end gap-2">
            {/* Not `disabled` while saving: the focus would leave the dialog. */}
            <button
              ref={cancelRef}
              type="button"
              aria-disabled={saving}
              onClick={() => answerAccessLoss(id, false)}
              className="rounded-md border border-border bg-surface-2 px-4 py-2 text-sm font-medium text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              aria-disabled={saving}
              onClick={() => answerAccessLoss(id, true)}
              className="flex items-center gap-2 rounded-md bg-danger px-4 py-2 text-sm font-medium text-white hover:bg-danger/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-50"
            >
              {saving && <Loader2 size={14} className="animate-spin" aria-hidden />}
              Remove access
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
