import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { ToastProvider } from "../../../ui/Toast";
import { api } from "../../../../lib/api-client";

export type Answers = Record<string, unknown>;

/** Answers `api.get` by the longest matching start of the path; an Error is thrown. */
export function serve(answers: Answers) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    const key = Object.keys(answers).filter((k) => path.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    const answer = key === undefined ? new Error(`no answer for ${path}`) : answers[key];
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

export function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { client, ...render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>) };
}

export const ON = {
  on: true, frequency: "daily", timeZone: "UTC", state: "active", pausedReason: null,
  runAs: { id: "me", name: "Alex" }, lastSavedAt: "2026-05-04T00:01:00.000Z", nextAt: "2099-05-05T00:00:00.000Z", missedInRow: 0, keptForYears: 2,
} as const;
export const OFF = { on: false, keptForYears: 2 } as const;
