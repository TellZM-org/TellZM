"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Tailwind-styled markdown renderer used by the project document editor's
// preview pane and the read-only Document view. GFM is on (tables, task lists,
// strikethrough, autolinks). Raw HTML is NOT rendered — react-markdown drops
// it by default, which is what we want for user-authored content.
export function Markdown({ source, className }: { source: string; className?: string }) {
  return (
    <div className={`markdown-body ${className ?? ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (p) => <h1 className="text-xl font-semibold text-text mt-4 mb-2" {...p} />,
          h2: (p) => <h2 className="text-lg font-semibold text-text mt-4 mb-2" {...p} />,
          h3: (p) => <h3 className="text-base font-semibold text-text mt-3 mb-1.5" {...p} />,
          h4: (p) => <h4 className="text-sm font-semibold text-text mt-3 mb-1" {...p} />,
          p:  (p) => <p className="text-sm text-text leading-relaxed my-2" {...p} />,
          a:  (p) => (
            <a
              {...p}
              target="_blank"
              rel="noreferrer"
              className="text-accent underline-offset-2 hover:underline"
            />
          ),
          ul: (p) => <ul className="list-disc pl-5 my-2 space-y-1 text-sm text-text" {...p} />,
          ol: (p) => <ol className="list-decimal pl-5 my-2 space-y-1 text-sm text-text" {...p} />,
          li: (p) => <li className="leading-relaxed" {...p} />,
          blockquote: (p) => (
            <blockquote className="border-l-2 border-border pl-3 my-2 text-text-muted italic" {...p} />
          ),
          hr: () => <hr className="my-3 border-border" />,
          code: ({ className, children, ...rest }) => {
            // Inline vs block — react-markdown sets className on block code via
            // the parent <pre>; the bare <code> here is inline.
            const isBlock = (className ?? "").includes("language-");
            if (isBlock) {
              return (
                <code className={`${className ?? ""} text-xs`} {...rest}>
                  {children}
                </code>
              );
            }
            return (
              <code className="px-1 py-0.5 rounded bg-surface-2 text-text text-[0.85em] font-mono" {...rest}>
                {children}
              </code>
            );
          },
          pre: (p) => (
            <pre
              className="my-2 p-2 rounded bg-surface-2 border border-border overflow-x-auto text-xs font-mono text-text"
              {...p}
            />
          ),
          table: (p) => (
            <div className="my-2 overflow-x-auto">
              <table className="text-sm border-collapse w-full" {...p} />
            </div>
          ),
          thead: (p) => <thead className="bg-surface-2" {...p} />,
          th: (p) => <th className="border border-border px-2 py-1 text-left font-semibold text-text" {...p} />,
          td: (p) => <td className="border border-border px-2 py-1 text-text align-top" {...p} />,
          strong: (p) => <strong className="font-semibold text-text" {...p} />,
          em: (p) => <em className="italic" {...p} />,
          input: (p) =>
            p.type === "checkbox" ? (
              <input {...p} disabled className="mr-1 align-middle" />
            ) : (
              <input {...p} />
            ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
