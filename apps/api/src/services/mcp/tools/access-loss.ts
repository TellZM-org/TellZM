import { isServiceError } from "../../../lib/service-result.js";
import { isAccessLoss, type AccessLossRefusal } from "../../project-access/index.js";

// A tool that can close projects to people first answers with the overview, like the routes (spec 086 FR-012,
// contracts/api.md): the assistant shows it, and the same call with `confirm_access_loss` makes the change.

export const CONFIRM_ACCESS_LOSS = {
  type: "string",
  description:
    "Only when an earlier call answered with needsConfirmation: the value of confirm_access_loss from that answer. Show the person who would lose which projects and get their yes first.",
} as const;

export function confirmationArg(args: Record<string, unknown>): string | undefined {
  const value = args["confirm_access_loss"];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The tool's answer: what `answer` makes of the saved data, or the overview when nothing was changed yet. */
export function answerOrOverview<T>(
  result: { data: T } | AccessLossRefusal | { error: string; message: string },
  answer: (data: NonNullable<T>) => unknown = (data) => data,
): unknown {
  if (isAccessLoss(result)) {
    const { fingerprint, ...overview } = result.details;
    return { needsConfirmation: true, message: `Nothing was changed yet. ${result.message}.`, ...overview, confirm_access_loss: fingerprint };
  }
  if (isServiceError(result)) throw new Error(result.message);
  return answer(result.data as NonNullable<T>);
}
