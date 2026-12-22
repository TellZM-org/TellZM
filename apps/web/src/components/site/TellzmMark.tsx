/** The mark of TellZM with its name, as every public page shows it. */
export function TellzmMark() {
  return (
    <span className="inline-flex items-center gap-2.5" dir="ltr">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" className="shrink-0 text-accent">
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" opacity="0.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" opacity="0.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" opacity="0.25" />
      </svg>
      <span className="text-sm font-semibold tracking-tight text-text">TellZM</span>
    </span>
  );
}
