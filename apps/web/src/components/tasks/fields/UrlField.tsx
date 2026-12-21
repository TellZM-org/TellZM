'use client';

import { type ChangeEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { safeLinkHref } from '../../../lib/public-page';

type UrlFieldProps = {
  value: string | null;
  mode: 'display' | 'edit';
  onChange: (v: string) => void;
};

export function UrlField({ value, mode, onChange }: UrlFieldProps) {
  if (mode === 'display') {
    if (!value) {
      return <span className="text-sm text-text-muted">—</span>;
    }
    const href = safeLinkHref(value);
    if (!href) {
      // Not an address that is safe to open: shown as text, not as a link.
      return <span className="text-sm text-text break-all">{value}</span>;
    }
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-sm text-accent hover:text-accent-hover underline"
      >
        {(() => {
          try {
            return new URL(href).hostname || value;
          } catch {
            return value;
          }
        })()}
        <ExternalLink className="h-3 w-3" />
      </a>
    );
  }

  return (
    <input
      type="url"
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      placeholder="https://..."
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    />
  );
}
