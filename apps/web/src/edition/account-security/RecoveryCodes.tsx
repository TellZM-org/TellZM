"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { copyToClipboard } from "../../lib/copy-to-clipboard";
import { registerUnsavedWork } from "../../lib/unsaved-work";

type RecoveryCodesProps = {
  codes: string[];
  onClose: () => void;
  intro?: string;
};

export function RecoveryCodes({
  codes,
  onClose,
  intro = "These recovery codes are shown once. Store them somewhere safe. Each code works once if you lose access to your app.",
}: RecoveryCodesProps) {
  const [savedAck, setSavedAck] = useState(false);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const listId = useId();
  const plain = codes.join("\n");

  useEffect(() => {
    return registerUnsavedWork({
      pending: () => !savedAck,
      discard: () => setSavedAck(true),
    });
  }, [savedAck]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!savedAck) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [savedAck]);

  const selectPre = () => {
    const el = preRef.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  const runCopy = async () => {
    setCopyHint(null);
    const result = await copyToClipboard(() => plain, selectPre);
    setCopyHint(result.message);
  };

  return (
    <div className="space-y-4 max-w-md">
      <p className="text-sm text-text-muted">{intro}</p>
      <pre
        id={listId}
        ref={preRef}
        className="text-xs font-mono bg-surface-2 border border-border rounded-md p-3 text-left whitespace-pre-wrap select-all"
      >
        {plain}
      </pre>
      {copyHint ? (
        <p className="text-xs text-text-muted" role="status">
          {copyHint}
        </p>
      ) : null}
      <div className="flex gap-2 flex-wrap">
        <Button type="button" variant="secondary" onClick={() => void runCopy()}>
          Copy
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            const blob = new Blob([`${plain}\n`], { type: "text/plain" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "tellzm-recovery-codes.txt";
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download
        </Button>
      </div>
      <label className="flex items-start gap-2 text-sm text-text cursor-pointer">
        <input
          type="checkbox"
          checked={savedAck}
          onChange={(e) => setSavedAck(e.target.checked)}
          className="mt-1"
        />
        I have saved these codes
      </label>
      <Button type="button" disabled={!savedAck} onClick={onClose} className="w-full">
        Done
      </Button>
    </div>
  );
}
