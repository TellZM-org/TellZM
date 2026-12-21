"use client";

export default function ReportErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 p-8">
      <div className="text-danger text-lg font-semibold">Report failed to load</div>
      <pre className="text-xs text-text-muted bg-surface border border-border rounded p-4 max-w-lg overflow-auto max-h-48">
        {error.message}
        {"\n\n"}
        {error.stack}
      </pre>
      <button
        onClick={reset}
        className="px-4 py-2 text-sm bg-accent text-white rounded hover:bg-accent-hover"
      >
        Try again
      </button>
    </div>
  );
}
