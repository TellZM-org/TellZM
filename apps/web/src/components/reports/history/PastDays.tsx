"use client";

import Link from "next/link";
import { useReportDays } from "../../../hooks/useReportHistory";
import { Button } from "../../ui/Button";
import { formatDay } from "./days";
import { HistoryDialog, Loaded } from "./HistoryDialog";

type Props = { reportId: string; hrefOf: (day: string) => string; onClose: () => void };

/** The days on which the report was saved, newest first. */
export function PastDays({ reportId, hrefOf, onClose }: Props) {
  const days = useReportDays(reportId);
  const all = days.data?.pages.flat() ?? [];

  return (
    <HistoryDialog title="Past days" description="Open the report as it was saved on a day." onClose={onClose}>
      <Loaded query={days}>
        {all.length === 0 ? (
          <p className="py-8 text-center text-sm text-text-muted">No day is saved yet. “Save history” starts it.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {all.map(({ day }) => (
              <li key={day}>
                <Link href={hrefOf(day)} onClick={onClose} className="block px-3 py-2 text-sm text-text hover:bg-surface-2">
                  {formatDay(day)}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {days.hasNextPage && (
          <Button size="sm" variant="secondary" className="mt-3" isLoading={days.isFetchingNextPage} onClick={() => void days.fetchNextPage()}>
            Show older days
          </Button>
        )}
      </Loaded>
    </HistoryDialog>
  );
}
