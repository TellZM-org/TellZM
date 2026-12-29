import { useMemo } from "react";
import { personName } from "../../../lib/person-name";
import { useProjects } from "../../../hooks/useProjects";
import { useWorkspaceMembers } from "../../../hooks/useWorkspace";
import { useSections } from "../../../hooks/useSections";
import type { workflowV2 } from "@axon/shared-types";
import type { RuleNames } from "./sentences";

// The names the summary shows for a workspace's ids (brief 40b). Built from the same lists the
// settings' pickers load, so a project or a person reads as the name the picker showed.
// Sections load per project: the sections of the project the rules' first "move to section" step names
// are named; a section of another project keeps the neutral word.

type ProjectRow = { id: string; name: string };
type MemberRow = { status: string; user: { id: string; name?: string | null; email: string } };
type SectionRow = { id: string; name: string };
/** What the lookup reads of a rule: its steps (a rule that still needs conversion has none). */
type RuleSteps = { steps?: readonly workflowV2.Step[] };

/** The lookup for a project and a person, from the rows of the two lists. */
export function namesFrom(
  projects: readonly ProjectRow[] | undefined,
  members: readonly MemberRow[] | undefined,
  sections?: readonly SectionRow[],
): RuleNames {
  // Only lists count: a list that has not loaded, or an answer of another shape, names nothing.
  const listOf = <T,>(rows: readonly T[] | undefined): readonly T[] => (Array.isArray(rows) ? rows : []);
  const sectionNames = new Map(listOf(sections).map((section) => [section.id, section.name] as const));
  const projectNames = new Map(listOf(projects).map((project) => [project.id, project.name] as const));
  const memberNames = new Map(
    listOf(members)
      // Only people who are in the workspace now, as the member picker offers them.
      .filter((member) => member.status === "active")
      .map((member) => [member.user.id, personName(member.user)] as const),
  );
  return {
    project: (id) => projectNames.get(id),
    member: (id) => memberNames.get(id),
    section: (id) => sectionNames.get(id),
  };
}

/** The project of the first "move to section" step, in step order (branches included). */
export function moveSectionProjectOf(rules: readonly RuleSteps[]): string | undefined {
  const visit = (steps: readonly workflowV2.Step[]): string | undefined => {
    for (const step of steps) {
      if (step.kind === "action" && step.type === "task.move_section") {
        const projectId = step.config["projectId"];
        if (typeof projectId === "string" && projectId !== "") return projectId;
      }
      if (step.kind === "branch") {
        const found = visit(step.then) ?? visit(step.else);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  for (const rule of rules) {
    const found = rule.steps === undefined ? undefined : visit(rule.steps);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The names of a workspace's projects and members, for the summary's sentences. */
export function useRuleNames(workspaceId: string, rules: readonly RuleSteps[] = []): RuleNames {
  const projects = useProjects(workspaceId).data;
  const members = useWorkspaceMembers(workspaceId).data;
  const sections = useSections(moveSectionProjectOf(rules)).data;
  return useMemo(() => namesFrom(projects, members, sections), [projects, members, sections]);
}
