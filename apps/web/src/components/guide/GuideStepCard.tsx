"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ExternalLink, X } from "lucide-react";
import { Button } from "../ui/Button";
import type { GuideChapter, GuideStep } from "./chapters";

type Props = { chapter: GuideChapter; step: GuideStep; index: number; onBack: () => void; onNext: () => void };

export function GuideStepCard({ chapter, step, index, onBack, onNext }: Props) {
  const isLast = index + 1 === chapter.steps.length;
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-3 text-xs text-text-muted">
        <span>
          {chapter.title} · {index + 1} of {chapter.steps.length}
        </span>
        <Dialog.Close type="button" aria-label="End the guide" className="rounded p-1 hover:text-text">
          <X size={16} />
        </Dialog.Close>
      </div>
      {/* The buttons keep the focus from step to step, so a screen reader is told about the new text. */}
      <div aria-live="polite">
        <Dialog.Title className="text-sm font-semibold text-text">{step.title}</Dialog.Title>
        <Dialog.Description className="mt-1 text-sm text-text-muted">{step.text}</Dialog.Description>
      </div>
      {isLast && chapter.more && (
        <a
          href={chapter.more.href}
          target="_blank"
          rel="noopener"
          className="mt-3 inline-flex items-center gap-1 text-sm text-accent hover:underline"
        >
          Read more: {chapter.more.title}
          <ExternalLink size={12} aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      )}
      <div className="mt-4 flex items-center justify-between gap-2">
        {index > 0 ? (
          <Button variant="ghost" size="sm" onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Button size="sm" data-main onClick={onNext}>
          {isLast ? "Done" : "Next"}
        </Button>
      </div>
    </>
  );
}
