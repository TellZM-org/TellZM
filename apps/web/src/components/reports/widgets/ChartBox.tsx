import type { ReactElement, ReactNode } from "react";
import { ResponsiveContainer } from "recharts";

/**
 * A chart as large as its widget. Inside a page the widget has no height of its
 * own: then the chart has the least height at which it can be read.
 */
export function ChartBox({ heading, footer, children }: {
  heading?: ReactNode;
  footer?: ReactNode;
  children: ReactElement;
}) {
  return (
    <div className="flex h-full flex-col rounded-lg border border-border bg-surface p-2">
      {heading}
      <div className="relative min-h-[200px] flex-1">
        <div className="absolute inset-0">
          <ResponsiveContainer width="100%" height="100%">
            {children}
          </ResponsiveContainer>
        </div>
      </div>
      {footer}
    </div>
  );
}
