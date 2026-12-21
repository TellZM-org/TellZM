// Workflow type definitions from CLAUDE.md section 4

export type TriggerType =
  | "task.created"
  | "task.status_changed"
  | "task.assigned"
  | "task.due_date_approaching"
  | "task.overdue"
  | "task.completed"
  | "task.priority_changed"
  | "section.task_entered"
  | "checklist.all_completed"
  | "schedule.cron"
  | "integration.event_received"
  | "webhook.received"
  // Cross-feature triggers (added by feature 056-app-builder; consumed by AppWires).
  // The fan-out instrumentation that fires these from the form/process/calendar
  // services is wired up in a follow-up — the trigger types are reserved here
  // so AppWires can be authored against them ahead of time.
  | "form.submitted"
  | "form_process.instance_completed"
  | "form_process.node_entered"
  | "form_process.node_completed"
  // Space entries. Emitted from base-record.service for records whose table
  // belongs to a Space; generic data tables emit nothing.
  | "space_entry.created"
  | "space_entry.updated"
  | "space_entry.status_changed"
  | "calendar.event_created"
  | "page.published";

export type ActionType =
  | "task.set_status"
  | "task.set_assignee"
  | "task.set_priority"
  | "task.set_due_date"
  | "task.move_section"
  | "task.move_project"
  | "task.create"
  | "task.create_subtask"
  | "notification.send"
  | "email.send"
  | "webhook.deliver"
  | "integration.push"
  | "workflow.run"
  | "conditional_branch"
  // Cross-feature actions (added by feature 056-app-builder; runners
  // implemented in a follow-up). Reserved here so AppWires can be authored
  // against them ahead of time.
  | "project.create_from_template"
  | "form_process.start"
  | "calendar.create_event"
  | "page.create"
  // Write back to the space entry that fired the rule. Space triggers existed
  // with no way to act on the entry itself, so "when status becomes X, set Y"
  // was expressible as a trigger and not as an effect.
  | "space_entry.set_field";

export type ConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "is_empty"
  | "is_not_empty"
  | "greater_than"
  | "less_than"
  | "is_in"
  | "not_in"
  | "matches_regex";

export type Condition = {
  field: string;
  operator: ConditionOperator;
  value: unknown;
};

export type StandardAction = {
  type: Exclude<ActionType, "conditional_branch">;
  config: Record<string, unknown>;
};

export type BranchAction = {
  type: "conditional_branch";
  condition: Condition[];
  ifTrue: WorkflowAction[];
  ifFalse: WorkflowAction[];
};

export type WorkflowAction = StandardAction | BranchAction;

export type WorkflowRuleConfig = {
  trigger: { type: TriggerType; config: Record<string, unknown> };
  conditions: Condition[];
  conditionLogic: string;
  actions: WorkflowAction[];
};

export type WorkflowContext = {
  task: Record<string, unknown>;
  workspace: { id: string; name: string };
  trigger: { type: string; payload: Record<string, unknown> };
  actor: { id: string; name: string | null; email: string };
  depth: number;
  /**
   * Ids of the workflows already in the running chain, INCLUDING the workflow
   * whose rule is executing now. `workflow.run` refuses any target already in
   * this list — the first repeat refuses the chain that would loop (the depth
   * limit stays as the second guard). Absent when no chain context exists.
   */
  workflowChain?: string[];
};

export type ConditionResult = {
  field: string;
  operator: string;
  value: unknown;
  actualValue: unknown;
  result: boolean;
};

export type ActionResult = {
  type: string;
  status: "executed" | "skipped" | "dry_run" | "error";
  details: Record<string, unknown>;
};
