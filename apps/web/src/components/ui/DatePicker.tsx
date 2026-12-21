"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { format, addMonths, subMonths, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, isSameMonth, getDay } from "date-fns";

type DatePickerProps = {
  value: Date | null;
  onChange: (date: Date | null) => void;
  placeholder?: string;
};

export function DatePicker({ value, onChange, placeholder = "Set date" }: DatePickerProps) {
  const [month, setMonth] = useState(value ?? new Date());
  const [open, setOpen] = useState(false);

  const start = startOfMonth(month);
  const end = endOfMonth(month);
  const days = eachDayOfInterval({ start, end });
  const startDay = getDay(start);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors">
          <Calendar size={14} />
          {value ? format(value, "MMM d, yyyy") : placeholder}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="bg-surface border border-border rounded-lg shadow-lg p-3 z-50 w-64" sideOffset={4}>
          <div className="flex items-center justify-between mb-2">
            <button onClick={() => setMonth(subMonths(month, 1))} className="p-1 rounded hover:bg-surface-2">
              <ChevronLeft size={14} />
            </button>
            <span className="text-sm font-medium text-text">{format(month, "MMMM yyyy")}</span>
            <button onClick={() => setMonth(addMonths(month, 1))} className="p-1 rounded hover:bg-surface-2">
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
              <div key={d} className="text-text-muted py-1">{d}</div>
            ))}
            {Array.from({ length: startDay }).map((_, i) => (
              <div key={`pad-${i}`} />
            ))}
            {days.map((day) => (
              <button
                key={day.toISOString()}
                onClick={() => { onChange(day); setOpen(false); }}
                className={`py-1 rounded text-sm transition-colors ${
                  value && isSameDay(day, value)
                    ? "bg-accent text-white"
                    : isSameMonth(day, month)
                      ? "text-text hover:bg-surface-2"
                      : "text-text-muted"
                }`}
              >
                {format(day, "d")}
              </button>
            ))}
          </div>
          {value && (
            <button
              onClick={() => { onChange(null); setOpen(false); }}
              className="w-full mt-2 text-xs text-text-muted hover:text-danger py-1"
            >
              Clear date
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
