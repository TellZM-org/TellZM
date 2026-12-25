"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, ChevronRight, X } from "lucide-react";
import { Button } from "../ui/Button";
import type { GuideChapter } from "./chapters";

type Props = {
  chapters: GuideChapter[];
  /** Ids of the chapters the person has finished. */
  done: string[];
  /** It opened by itself, for somebody new. */
  isWelcome: boolean;
  onStart: (chapter: GuideChapter) => void;
};

export function GuideList({ chapters, done, isWelcome, onStart }: Props) {
  const finished = chapters.filter(({ id }) => done.includes(id)).length;
  const next = chapters.find(({ id }) => !done.includes(id));
  return (
    <>
      <div className="flex items-start justify-between gap-3 px-6 pt-6">
        <div>
          <Dialog.Title className="text-lg font-semibold text-text">
            {isWelcome ? "Welcome to TellZM" : "Show me around"}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-text-muted">
            {isWelcome
              ? "Short chapters show you what is where. Start with the first one, or pick what you need. You find this guide again under Help, at the bottom of the menu."
              : next
                ? `${finished} of ${chapters.length} chapters done. Each one opens the real screens and explains them.`
                : "You have seen every chapter. Open one again whenever you like."}
          </Dialog.Description>
        </div>
        <Dialog.Close type="button" aria-label="Close" className="rounded p-1 text-text-muted hover:text-text">
          <X size={18} />
        </Dialog.Close>
      </div>

      <ul className="mt-4 flex-1 space-y-1 overflow-y-auto px-4">
        {chapters.map((chapter) => {
          const isDone = done.includes(chapter.id);
          return (
            <li key={chapter.id}>
              <button
                type="button"
                onClick={() => onStart(chapter)}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                  <chapter.icon size={16} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-text">{chapter.title}</span>
                  <span className="block text-xs text-text-muted">{chapter.summary}</span>
                </span>
                {isDone ? (
                  <span className="shrink-0 text-success">
                    <CheckCircle2 size={16} aria-hidden />
                    <span className="sr-only">Done</span>
                  </span>
                ) : (
                  <ChevronRight size={16} className="shrink-0 text-text-muted" aria-hidden />
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-2 flex items-center justify-end gap-2 border-t border-border px-6 py-4">
        <Dialog.Close asChild>
          <Button variant="ghost">{isWelcome ? "Not now" : "Close"}</Button>
        </Dialog.Close>
        {next && (
          <Button data-main onClick={() => onStart(next)}>
            {isWelcome || finished === 0 ? "Start" : `Next: ${next.title}`}
          </Button>
        )}
      </div>
    </>
  );
}
