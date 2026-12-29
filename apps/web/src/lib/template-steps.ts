import type { ActionResultDTO } from "@axon/shared-types";

const STEP: Record<string, string> = {
  create_project: "Create a project",
  create_table: "Create a data table",
  create_routine: "Create a routine",
  create_records: "Create records",
  create_tasks: "Create tasks",
  bind_embeds: "Connect the embedded content",
  add_members: "Add people",
  schedule_routine: "Schedule a routine",
};

/** The steps of a used template that were not done, or not for everybody, one line each (spec 088). */
export function stepsNotDone(actions: readonly ActionResultDTO[] | undefined): string[] {
  return (actions ?? []).flatMap(({ type, status, output, error, code }) => {
    const step = STEP[type] ?? type;
    // The text of a step that failed for another reason is not written for people.
    if (status === "error") return [`${step}: ${code === "FORBIDDEN" && error ? error : "this did not work."}`];
    const leftOut = typeof output === "object" && output !== null && "leftOut" in output ? Number(output.leftOut) : 0;
    if (!(leftOut > 0)) return [];
    return [`${step}: ${leftOut === 1 ? "1 person was" : `${leftOut} people were`} left out, because they are no active members of this workspace.`];
  });
}
