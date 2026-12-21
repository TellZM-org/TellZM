// Tiny inline logotype. Replace with an SVG asset if the brand mark ever
// gets formalized; until then keep the docs lightweight by avoiding image
// requests for a 5-character wordmark.

export function TellzmLogo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center font-semibold tracking-tight ${className ?? ""}`}>
      <span className="text-accent">●</span>
      <span className="ml-1.5 text-text">TellZM</span>
    </span>
  );
}
