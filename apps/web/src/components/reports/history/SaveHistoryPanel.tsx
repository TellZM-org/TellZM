"use client";

import { useState } from "react";
import type { ReportScheduleFrequency, ReportSchedulePauseReason, ReportScheduleState } from "@axon/shared-types";
import {
  useReportSchedule,
  useSaveReportNow,
  useSetReportSchedule,
  useStopReportSchedule,
} from "../../../hooks/useReportHistory";
import { useMe } from "../../../hooks/useWorkspace";
import { ZONE_OPTIONS, browserZone } from "../../../lib/time-zones";
import { Button } from "../../ui/Button";
import { Combobox } from "../../ui/Combobox";
import { useToast } from "../../ui/Toast";
import { formatDay } from "./days";
import { HistoryDialog, Loaded } from "./HistoryDialog";

const FREQUENCIES: Array<{ value: ReportScheduleFrequency; label: string }> = [
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every Monday" },
];

const PAUSED_TEXT: Record<ReportSchedulePauseReason, string> = {
  person_left: "Paused: the person whose access was used is no longer in this workspace.",
  no_right: "Paused: the person whose access was used may no longer manage this report.",
  plan: "Paused: the plan does not include saving. It continues by itself when the plan includes it again.",
};

type OnState = Extract<ReportScheduleState, { on: true }>;

type Props = { reportId: string; mayManage: boolean; onClose: () => void };

export function SaveHistoryPanel({ reportId, mayManage, onClose }: Props) {
  const schedule = useReportSchedule(reportId);
  return (
    <HistoryDialog
      title="Save history"
      description="Saves the figures of this report at the start of the day, so that you can see later how they changed."
      onClose={onClose}
    >
      <Loaded query={schedule}>
        {schedule.data && (
          <div className="space-y-4 text-sm text-text">
            <State state={schedule.data} />
            {mayManage && <Settings reportId={reportId} state={schedule.data} />}
            <p className="border-t border-border pt-3 text-xs text-text-muted">
              Everyone who may open this report can see its history. A figure that includes a project a person cannot
              open stays hidden from that person. Saved figures are kept for {schedule.data.keptForYears} years.
            </p>
          </div>
        )}
      </Loaded>
    </HistoryDialog>
  );
}

function State({ state }: { state: ReportScheduleState }) {
  if (!state.on) return <p>Saving is off.</p>;
  return (
    <div className="space-y-2">
      {state.pausedReason ? (
        <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-2">{PAUSED_TEXT[state.pausedReason]}</p>
      ) : (
        <p>Saving is on.</p>
      )}
      {state.missedInRow > 0 && (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-2">
          {state.missedInRow === 1 ? "The last planned day was" : `The last ${state.missedInRow} planned days were`} not saved.
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <Fact name="How often">{FREQUENCIES.find((f) => f.value === state.frequency)?.label}, {state.timeZone}</Fact>
        <Fact name="Last saved">{moment(state.lastSavedAt, state.timeZone) ?? "Not yet"}</Fact>
        {state.nextAt && <Fact name="Next">{next(state.nextAt, state.timeZone)}</Fact>}
        <Fact name="Uses the access of">{state.runAs?.name ?? "Nobody"}</Fact>
      </dl>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-text-muted">{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

function moment(iso: string | null, timeZone: string): string | null {
  return iso && new Date(iso).toLocaleString(undefined, { timeZone, dateStyle: "medium", timeStyle: "short" });
}

function next(iso: string, timeZone: string): string | null {
  return Date.parse(iso) <= Date.now() ? "In a few minutes" : moment(iso, timeZone);
}

function Settings({ reportId, state }: { reportId: string; state: ReportScheduleState }) {
  const { toast } = useToast();
  const { data: me } = useMe();
  const set = useSetReportSchedule(reportId);
  const stop = useStopReportSchedule(reportId);
  const saveNow = useSaveReportNow(reportId);
  // Only what the person has changed here; the rest follows the server.
  const [draft, setDraft] = useState<{ frequency?: ReportScheduleFrequency; timeZone?: string }>({});

  const saved: OnState | null = state.on ? state : null;
  const frequency = draft.frequency ?? saved?.frequency ?? "daily";
  const timeZone = draft.timeZone ?? saved?.timeZone ?? me?.timezone ?? browserZone();
  const changed = saved !== null && (frequency !== saved.frequency || timeZone !== saved.timeZone);
  const stopped = saved?.pausedReason === "person_left" || saved?.pausedReason === "no_right";
  const starts = saved === null || stopped;
  const busy = set.isPending || stop.isPending || saveNow.isPending;
  const failure = set.error ?? stop.error ?? saveNow.error;

  const submit = () => {
    stop.reset();
    saveNow.reset();
    set.mutate({ frequency, timeZone }, {
      onSuccess: () => {
        setDraft({});
        toast("success", starts ? "Saving is on. The first figures are saved now." : "Changed");
      },
    });
  };

  return (
    <form
      className="space-y-3 border-t border-border pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) submit();
      }}
    >
      <fieldset disabled={busy}>
        <legend className="mb-1.5 text-sm font-medium">How often</legend>
        <div className="flex gap-4">
          {FREQUENCIES.map((option) => (
            <label key={option.value} className="flex items-center gap-2">
              <input
                type="radio"
                name="report-history-frequency"
                className="accent-[var(--color-accent)]"
                checked={frequency === option.value}
                onChange={() => setDraft((d) => ({ ...d, frequency: option.value }))}
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Combobox
        label="Time zone"
        labelVisible
        value={timeZone}
        options={ZONE_OPTIONS}
        disabled={busy}
        onChange={(zone: string | null) => { if (zone) setDraft((d) => ({ ...d, timeZone: zone })); }}
      />
      {starts && (
        <p className="text-xs text-text-muted">
          Your access is used to calculate the figures: they include every project that you can open.
        </p>
      )}
      {failure && <p role="alert" className="text-xs text-danger">{failure.message}</p>}
      <div className="flex flex-wrap gap-2">
        {(starts || changed) && (
          <Button type="submit" size="sm" disabled={busy} isLoading={set.isPending}>
            {stopped ? "Continue with my access" : starts ? "Start saving" : "Save changes"}
          </Button>
        )}
        <Button
          size="sm"
          type="button"
          variant="secondary"
          disabled={busy}
          isLoading={saveNow.isPending}
          onClick={() => {
            set.reset();
            stop.reset();
            saveNow.mutate(timeZone, { onSuccess: ({ day }) => toast("success", `Saved for ${formatDay(day)}`) });
          }}
        >
          Save once now
        </Button>
        {saved && (
          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={busy}
            isLoading={stop.isPending}
            onClick={() => {
              set.reset();
              saveNow.reset();
              setDraft({});
              stop.mutate(undefined, { onSuccess: () => toast("success", "Saving is off. The history stays.") });
            }}
          >
            Turn off
          </Button>
        )}
      </div>
    </form>
  );
}
