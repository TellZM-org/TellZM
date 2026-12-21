"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/**
 * Wrapper around the <pre> output from react-markdown's code blocks. Adds a
 * language chip + copy button. The inner <code> is already syntax-highlighted
 * by rehype-highlight (hljs class names).
 */
export function CodeBlock({
  language,
  children,
  raw,
}: {
  language?: string;
  children: React.ReactNode;
  raw: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative my-6 rounded-lg border border-border bg-surface-2/60 overflow-hidden">
      {(language || true) && (
        <div className="flex items-center justify-between px-4 py-1.5 border-b border-border bg-surface/60 text-[11px]">
          <span className="font-mono text-text-muted uppercase tracking-wider">
            {language || "text"}
          </span>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(raw).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            aria-label="Copy code"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      )}
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed font-mono">{children}</pre>
    </div>
  );
}
