# Workflows: authority, approvals and plan allowances (spec 080)

This folder holds the workflow services. Three things here decide whether a rule may act, and a later change
must keep them in step: who the action runs as (authority), which saved definition the runner may execute
(approvals), and how many rules and runs a plan allows (usage). The rules below describe the code as it is.

## 1. Authority: whose rights an action uses

Every action step runs with the rights of a person, and there are two of them:

- **Owner authority.** A workflow's `ownerId` is the person whose rights its actions use. `analyseDefinition`
  (`authority.service.ts`) checks each action step against the owner at save time, and `checkStep` checks it
  again before every step at run time and in a dry run.
- **Borrowed authority (the saver).** When someone other than the owner saves a definition, each action step is
  checked against the saver as well as the owner. The saver's refusals count in the same way: a boundary refusal
  from either person refuses the save, and a capability refusal from either makes the step elevated. A rule that
  the saver left as it was is asked for the owner only (`keptRules`): somebody who cannot open a project that one
  rule names can still change the other rules.

  A saver who sees fewer projects than the owner needs an approval for every step of a workflow that is not tied to a
  project they can open: its values could come from a project closed to them.

A refusal is one of two kinds, and only the first can be lifted:

- **Capability refusal** (`kind: "capability"`): the person lacks a right an admin could grant (for example
  `manage_workflows`, or a project they may not create tasks in). The step becomes **elevated**: the save is
  accepted, the step is listed for approval, and the definition does not run until an admin approves it.
- **Boundary refusal** (`kind: "boundary"`): no approval can cover it. The target is outside the workspace, the
  step's settings do not parse, or the owner cannot see the project. The save is refused with a problem that
  names the rule and step. A boundary problem is never stored as an approval.

**Closed projects (spec 086).** A definition may name only what the owner and the saver can open, and the reader sees
a closed project in it as an id without a name. At run time only the owner counts:

- A run whose item the owner cannot open ends as `SKIPPED` with a reason. It uses no plan allowance, does not count
  as a failure and asks for no approval.
- A step that names or finds a closed project at run time (a template value, a changed role) fails with a boundary
  refusal.
- An app wire does the same with the access of the app's creator.

Actions reach the database only through services that apply this authority. A new action module must declare its
`authority` check in its catalogue entry (`lib/workflow/actions/`), and the registry must have it loaded (see §4).

## 2. The runnable definition: what may run

A definition is identified by its **content hash** (`contentHashOf`): the rules in order, the project and the owner.
Names, layout and rule ids do not count. An approval is always for one hash.

`runnableDefinition` (`approval.service.ts`) answers which definition a run uses, in this order:

1. The current definition, when an APPROVED approval covers its hash.
2. The current definition, when **no approval row has its hash at all**: it needed no decision at save, so it runs
   and is recorded as approved. This is the "no approval was needed" snapshot.
3. Otherwise, when the hash has been seen before but is not approved (a change is waiting): the latest APPROVED
   approval of the workflow.
4. Otherwise `null`: the definition does not run.

**First sight of an unseen version.** A definition no approval row has yet is analysed when a run first reads it
(`firstSight`), with the owner's rights and the last editor's (`lastEditedById`, falling back to the owner). If it
has elevated steps, one PENDING request is raised, admins are told, and nothing runs. Otherwise the version is
recorded as APPROVED with no elevated steps. A version analysed this way that has an "admin pair" step is recorded
with **no** elevated steps, so that step stays refused until a real approval lists it.

**The run-time check.** `checkStep` lifts a capability refusal only for a step that the approval in force lists
(`approvedStepFor`). It never lifts a boundary refusal. Every other step is checked against the owner, and a refused step stops its path with the
owner's reason. Nothing is run from a stored copy that the approval does not cover.

**Owner change.** Changing a workflow's owner (`updateWorkflow` with `ownerId`) changes the hash, because the hash
covers the owner. The review is therefore made again, in the same transaction as the owner change, with the
person who made the change as the saver. No earlier version is kept for the new owner: an approval made for the
previous owner does not run under the new one.

**Who may decide.** Only an active OWNER or ADMIN (`isAdminOf`) may approve or reject. Routes:

- `GET /workspaces/:workspaceId/workflow-approvals?status=` — admins only (others get 403); `PENDING` by default.
- `POST /workflows/:workflowId/approvals/:approvalId/approve` — admins only; a decided approval answers 409
  `APPROVAL_NOT_PENDING`.
- `POST /workflows/:workflowId/approvals/:approvalId/reject` — admins only, with a reason of 1 to 500 characters.

A decision commits in one conditional update, so two admins deciding at once leave one decision. Every write
that changes the hash publishes `workflow:updated` after it commits (T125).

## 3. Plan allowances

Both allowances come from the company's plan limits and are read through `billing/entitlements.service.ts`. In
report mode (`BILLING_ENFORCEMENT` unset or `report`) neither refuses nor pauses anything: an audit entry
`limit.would_block` is written instead.

**Turned-on rules** (`maxActiveWorkflowRules`). A rule counts when it is on, not paused, and its workflow is on.

- Turning on a rule, or a whole workflow with its rules, is refused with `PLAN_LIMIT_EXCEEDED` when it would
  exceed the allowance (`assertCanTurnOnRules`, `definitionTurnOnRefusal`).
- A save of an active workflow that turns on more rules than the allowance is refused, and nothing is saved. A rule
  that a plan pause or a failure has already paused is not newly turned on (`turnedOnAdding`).
- `turnedOnAt` is set on every path that turns a rule on (switch, workflow switch, save, copy, restore). A rule
  turned on before the column existed falls back to `createdAt`.
- **Downgrade.** When the plan lowers the allowance, `applyTurnedOnRulesAllowance` keeps the oldest rules by
  `turnedOnAt` and pauses the rest with `pausedReason = "plan"`. The most recently turned-on rules are the ones
  paused. The owners are told once each.

**Runs a month** (`maxWorkflowRunsPerMonth`). Counted in `WorkflowUsage`, one row per company and UTC month.

- A run is counted **once**, the first time it starts acting (`recordRunStart`). A marker row (`WorkflowStepEffect`
  with the step id `__usage`, unique per run) is written in the same transaction as the increment, so a retry or a
  resume of the same run never counts again.
- Not-matched evaluations, dry runs and cancelled waits are not counted.
- In enforce mode a run that would go past the allowance is refused.

## 4. Owner leaves, and the events they publish

When a person leaves, is deactivated, closes an account or is archived, `handleOwnerLeft` runs in the caller's
transaction. Each workflow they own gets its running rules paused with `pausedReason = "owner_left"` (a rule
paused for another reason keeps that reason), and is handed to the workspace OWNER, or the oldest ADMIN. With
no one to hand to, the owner is kept and the case is logged. `notifyOwnerLeft` runs after the commit: it asks
for the review of the new owner, sends the notices, and publishes `workflow:updated` for each workflow.

Every workflow mutation publishes `workflow:updated { workflowId }` once, after its commit, through
`publishWorkflowUpdated` (`socket-emit.ts`). The sender's socket is passed down from the route and left out.

## 5. Where the rules are checked (for the next change)

- The action modules load through `lib/workflow/actions/index.js`. Every process that uses the registry imports it
  (the API for saves and dry runs, the worker for runs). `registry-loaded.guard.test.ts` fails if one does not.
- An app wire is denied by default: an action with no row in the wire authority table is refused, at save and at
  run (`wire-authority.default-deny.test.ts`).
- Task writes outside `services/task.service.ts` are on an allow-list; `services/__tests__/task-writers.guard.test.ts`
  fails on a new write site or a changed count.

## Tests that hold these rules

- `__tests__/approval.service.test.ts`, `authority.service.test.ts`, `save-authority.test.ts`: the approval states,
  first sight, the owner's and the saver's refusals.
- `__tests__/definition.closed-projects.test.ts`, `run.closed-projects.test.ts`,
  `lib/workflow/__tests__/runner.closed-projects.test.ts`: closed projects in a definition, a run and the history.
- `__tests__/usage.service.test.ts`: the allowances, the downgrade pause, the run count.
- `__tests__/owner-left.service.test.ts`: the hand-over and the pauses.
- `__tests__/workflow-updated.event.test.ts`: each mutation publishes `workflow:updated` once, sender excluded.
