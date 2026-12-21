import { z } from "zod";
import type { ZodType, ZodTypeDef } from "zod";
import { ConditionGroupSchema, groupProblems, type ConditionGroup } from "./conditions.js";
import { ConfigRecordSchema } from "./config-depth.js";

// Steps (spec 080, R2 and data-model.md "WorkflowRule").
//
// A rule's steps are a tree: action steps, branch steps (a condition group with
// `then` and `else` lists of steps), and wait steps. Step ids are stable and
// unique within a rule, so run results and approvals can refer to a step.
//
// The schema checks each step's shape. The limits that need the whole tree
// (50 steps in all, branches at most 5 levels deep, unique ids, waits of at most
// 30 days, the reserved id) are checked by `stepProblems`, which the save check
// calls. Every walk over a tree is iterative (an explicit stack), so a tree nested
// thousands of levels deep yields a problem, never a RangeError. `StepListSchema`
// runs the depth and count check on the raw input before Zod recurses into it.

export const MAX_STEPS_PER_RULE = 50;
export const MAX_BRANCH_DEPTH = 5;
export const MAX_WAIT_MINUTES = 30 * 24 * 60;
/**
 * The layout key of the trigger node on the canvas. Step positions and the trigger
 * position share one layout object, so no step may take this id.
 */
export const RESERVED_STEP_ID = "trigger";

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 24 * 60 } as const;

const DEPTH_PROBLEM = `branches nest at most ${MAX_BRANCH_DEPTH} levels deep`;

export const StepIdSchema = z.string().min(1).max(64);

export const WaitDurationSchema = z.object({
  amount: z.number().int().min(1).max(MAX_WAIT_MINUTES),
  unit: z.enum(["minutes", "hours", "days"]),
});

export type WaitDuration = z.infer<typeof WaitDurationSchema>;

/** The length of a wait in minutes. */
export function waitMinutes(duration: WaitDuration): number {
  return duration.amount * UNIT_MINUTES[duration.unit];
}

export type ActionStep = {
  id: string;
  kind: "action";
  /** Checked against the action catalogue later, not here. */
  type: string;
  config: Record<string, unknown>;
  stopOnError: boolean;
};

export type BranchStep = {
  id: string;
  kind: "branch";
  conditions: ConditionGroup;
  then: Step[];
  else: Step[];
};

export type WaitStep = {
  id: string;
  kind: "wait";
  duration: WaitDuration;
};

export type Step = ActionStep | BranchStep | WaitStep;

const ActionStepSchema = z.object({
  id: StepIdSchema,
  kind: z.literal("action"),
  type: z.string().min(1).max(64),
  config: ConfigRecordSchema,
  stopOnError: z.boolean(),
});

const WaitStepSchema = z.object({
  id: StepIdSchema,
  kind: z.literal("wait"),
  duration: WaitDurationSchema,
});

// `StepSchema` refers to itself through the branch lists, so both sides are lazy.
const BranchStepSchema = z.object({
  id: StepIdSchema,
  kind: z.literal("branch"),
  conditions: ConditionGroupSchema,
  then: z.array(z.lazy(() => StepSchema)),
  else: z.array(z.lazy(() => StepSchema)),
});

const StepUnionSchema = z.discriminatedUnion("kind", [ActionStepSchema, BranchStepSchema, WaitStepSchema]);

/**
 * One step, recursive and unguarded: a branch's `then` and `else` lists refer back to
 * this schema, and nothing here limits the depth or the size before Zod recurses.
 * Callers that parse untrusted input must use `StepListSchema` (depth and count are
 * checked first) or `RuleInputSchema`, never `StepSchema` directly.
 */
export const StepSchema: ZodType<Step, ZodTypeDef, unknown> = z.lazy(() => StepUnionSchema);

// Drift guard: `Step` must stay mutually assignable with the schema's inferred type.
// If either side changes alone, this line fails to compile.
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const stepTypeMatchesSchema: MutuallyAssignable<z.infer<typeof StepUnionSchema>, Step> = true;
void stepTypeMatchesSchema;

// ─── Walks ───────────────────────────────────────────────────────

/**
 * Visits every step of a tree, depth-first, without recursion. The stack holds the
 * step lists still to walk, so the call stack stays flat however deep the tree is.
 * `listsOf` gives the child lists of a step; `visit` gets the step and its depth
 * (root steps are at depth 1) and returns false to stop the walk.
 */
function walkSteps<S>(
  roots: readonly S[],
  listsOf: (step: S) => readonly (readonly S[])[],
  visit: (step: S, depth: number) => boolean,
): void {
  const stack: { list: readonly S[]; depth: number }[] = [{ list: roots, depth: 1 }];
  let frame = stack.pop();
  while (frame !== undefined) {
    for (const step of frame.list) {
      if (!visit(step, frame.depth)) return;
      for (const list of listsOf(step)) {
        if (list.length > 0) stack.push({ list, depth: frame.depth + 1 });
      }
    }
    frame = stack.pop();
  }
}

function typedLists(step: Step): readonly (readonly Step[])[] {
  return step.kind === "branch" ? [step.then, step.else] : [];
}

/** The `then` and `else` fields of a branch-shaped value, or null when it is not a branch. Reads raw input. */
function branchFields(step: unknown): { then: unknown; else: unknown } | null {
  if (typeof step !== "object" || step === null || !("kind" in step) || step.kind !== "branch") return null;
  return {
    then: "then" in step ? step.then : undefined,
    else: "else" in step ? step.else : undefined,
  };
}

function untypedLists(step: unknown): readonly (readonly unknown[])[] {
  const fields = branchFields(step);
  if (fields === null) return [];
  return [fields.then, fields.else].filter((list): list is unknown[] => Array.isArray(list));
}

// ─── Problems ────────────────────────────────────────────────────

export type StepProblem = {
  /** The step the problem is about; null when it is about the whole rule. */
  stepId: string | null;
  problem: string;
};

/**
 * The first limit the raw step list breaks, as a message, or null when the list is
 * within the limits: a branch nested deeper than 5 levels, or more than 50 steps in
 * all. It accepts any input and never throws, and it stops at the first breach, so
 * it is cheap to run on a hostile payload. `StepListSchema` calls it before Zod.
 */
export function stepDepthProblem(steps: unknown): string | null {
  if (!Array.isArray(steps)) return null;
  let problem: string | null = null;
  let count = 0;
  walkSteps<unknown>(steps, untypedLists, (step, depth) => {
    count++;
    if (count > MAX_STEPS_PER_RULE) {
      problem = `a rule holds at most ${MAX_STEPS_PER_RULE} steps`;
      return false;
    }
    if (depth > MAX_BRANCH_DEPTH && branchFields(step) !== null) {
      problem = DEPTH_PROBLEM;
      return false;
    }
    return true;
  });
  return problem;
}

/**
 * The structural problems of a rule's step tree: more than 50 steps in all
 * (through branches), a branch nested deeper than 5 levels, a step id used more
 * than once, the reserved id `trigger`, a wait longer than 30 days, and the
 * condition problems of each branch's group. An empty list means the tree is
 * within the limits.
 */
export function stepProblems(steps: readonly Step[]): StepProblem[] {
  const problems: StepProblem[] = [];
  const seen = new Set<string>();
  let count = 0;

  walkSteps<Step>(steps, typedLists, (step, depth) => {
    count++;
    if (step.id === RESERVED_STEP_ID) {
      problems.push({
        stepId: step.id,
        problem: `the step id '${RESERVED_STEP_ID}' is reserved for the trigger's position on the canvas`,
      });
    }
    if (seen.has(step.id)) {
      problems.push({ stepId: step.id, problem: `step id '${step.id}' is used more than once` });
    }
    seen.add(step.id);

    if (step.kind === "wait" && waitMinutes(step.duration) > MAX_WAIT_MINUTES) {
      problems.push({ stepId: step.id, problem: "a wait can be at most 30 days" });
    }
    if (step.kind === "branch") {
      // Root steps are at depth 1, so a branch at depth 5 may hold branches, and a branch at depth 6 may not.
      if (depth > MAX_BRANCH_DEPTH) {
        problems.push({ stepId: step.id, problem: DEPTH_PROBLEM });
      }
      for (const group of groupProblems(step.conditions)) {
        problems.push({ stepId: step.id, problem: group.problem });
      }
    }
    return true;
  });

  if (count > MAX_STEPS_PER_RULE) {
    problems.push({
      stepId: null,
      problem: `a rule holds at most ${MAX_STEPS_PER_RULE} steps, found ${count}`,
    });
  }
  return problems;
}

/**
 * A rule's step list, checked for depth and count on the raw input before Zod
 * parses the tree. The refinement is a pipe's first stage: when it reports, the
 * second stage (the recursive array schema) never runs, so a 3000-level tree gets
 * one clean issue instead of a stack overflow.
 */
export const StepListSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    const problem = stepDepthProblem(value);
    if (problem !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  })
  .pipe(z.array(StepSchema).max(MAX_STEPS_PER_RULE));
