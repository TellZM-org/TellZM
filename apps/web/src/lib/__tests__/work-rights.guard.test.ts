import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// A control that changes a task, project or section asks whether the person may (spec 088, FR-035): `useWorkRights`, or
// inside `<WorkAccess>` one of `useRights`, `useViewOnly`, `useViewOnlyReason`. This test finds the files that send such a
// change, or use a hook that does, and fails on one that asks nothing. A new line below needs its reason.

const ASKS = /\b(useWorkRights|useRights|useViewOnly|useViewOnlyReason|useMayOpenProjectSettings)\(/;
const WRITES =
  /\b(?:api|apiClient)\.(?:post|put|patch|delete)\s*(?:<[^()]*>)?\(\s*(?:withConfirmation\(\s*)?(?:apiPath)?[`"'](?:\/workspaces\/\$\{[^}]*\})?\/(?:tasks|sections|projects|custom-fields|checklist)\b/;
const FETCHES = /\/(?:tasks|sections|projects)\b[^;]*?method:\s*"(?:POST|PUT|PATCH|DELETE)"/;

const GIVEN = "it stands there only when the component around it has asked";
const OWN = "a comment or own time, no change of the task: everybody but guests, who are kept out by useGuest";
const UNUSED = "no screen shows it; whoever puts it on one has to ask";
const ASKS_NOTHING: Record<string, string> = {
  "app/(app)/tasks/page.tsx": "TaskRow of the dashboard asks, for the workspace of each task",
  "app/onboarding/page.tsx": "the first project of a new company, made by its owner",
  "src/components/access/PersonSees.tsx": "adds a member to a project: useMayManageProjectMembers",
  "src/components/custom-fields/CreateFieldDialog.tsx": GIVEN,
  "src/components/custom-fields/CustomFieldList.tsx": UNUSED,
  "src/components/dashboard/CreateProjectDialog.tsx": "a new project needs the right to create projects: mayCreateProjects",
  "src/components/dashboard/CreateTaskDialog.tsx": GIVEN,
  "src/components/kanban/AddTaskInline.tsx": GIVEN,
  "src/components/kanban/AddTaskInlineGrouped.tsx": GIVEN,
  "src/components/projects/ProjectDocumentEditor.tsx": GIVEN,
  "src/components/tasks/CommentThread.tsx": OWN,
  "src/components/tasks/MoveSubtaskMenu.tsx": UNUSED,
  "src/components/tasks/TaskHeader.tsx": GIVEN,
  "src/components/tasks/TaskWatchSection.tsx": "following for oneself is open to everybody who sees the task",
  "src/components/tasks/TimeTracker.tsx": OWN,
};

const root = path.resolve(__dirname, "../../..");
const files = ["app", "src"].flatMap((top) =>
  readdirSync(path.join(root, top), { recursive: true, encoding: "utf8" })
    .map((name) => path.posix.join(top, name.split(path.sep).join("/")))
    .filter((name) => /\.tsx?$/.test(name) && !name.includes("__tests__") && !name.startsWith("src/cloud/scripts/")),
);
const sources = new Map(files.map((name) => [name, readFileSync(path.join(root, name), "utf8")]));

/** The exported functions of a file, each with its text up to the next one. */
function exportsOf(source: string): { name: string; text: string }[] {
  const starts = [...source.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)];
  return starts.map((start, i) => ({ name: start[1]!, text: source.slice(start.index, starts[i + 1]?.index) }));
}

/** Hooks that send a change, also through another such hook. Whoever uses one has to ask. */
function writingHooks(): Set<string> {
  const hooks = [...sources].filter(([name]) => name.endsWith(".ts")).flatMap(([, source]) => exportsOf(source)).filter((one) => /^use[A-Z]/.test(one.name));
  const writing = new Set<string>();
  for (let size = -1; size !== writing.size; ) {
    size = writing.size;
    for (const { name, text } of hooks) {
      if (WRITES.test(text) || [...writing].some((other) => other !== name && text.includes(`${other}(`))) writing.add(name);
    }
  }
  return writing;
}

const hooks = writingHooks();
const senders = [...sources].filter(([name, source]) =>
  name.endsWith(".tsx") && (WRITES.test(source) || FETCHES.test(source) || [...hooks].some((hook) => source.includes(`${hook}(`))),
);

it("finds what it looks for", () => {
  expect([...hooks]).toEqual(expect.arrayContaining(["useUpdateTask", "useBulkTasks", "useCreateSpaceProject", "useTaskHierarchy"]));
  expect(senders.map(([name]) => name)).toEqual(
    expect.arrayContaining(["src/components/tasks/TaskHeader.tsx", "src/components/all-work/CombinedTableView.tsx", "app/(app)/tasks/page.tsx"]),
  );
});

it("whatever changes a task, project or section asks for the right", () => {
  const silent = senders.filter(([, source]) => !ASKS.test(source)).map(([name]) => name);
  expect(silent.sort(), "ask for the right, or give a reason in ASKS_NOTHING").toEqual(Object.keys(ASKS_NOTHING).sort());
});

// The same for apps, page templates, wikis and the copy of a process: who may change one is said by the server
// (`canEdit`, `mayChange`), and a copy makes a project.
const OTHER_WRITES =
  /\buse(?:UpdateApp|DeleteApp|DuplicateApp|DeleteInstance|AddComponent|UpdateComponent|DeleteComponent|ReorderComponents|CreateWire|UpdateWire|DeleteWire|InstallTemplate|UpdateTemplate|DeleteTemplate|PublishVersion|CreateTemplate|InstantiateTemplate|CreateWiki|UpdateWiki|DeleteWiki|AddWikiPage|RemoveWikiPage|VerifyWikiPage|CloneProcessTemplate)\(/;
const OTHER_ASKS = /\b(canEdit|mayChange|mayCreateProjects|useIsGuest)\b/;
const OTHER_ASKS_NOTHING: Record<string, string> = {
  "src/components/apps/AppBuilder/ComponentPicker.tsx": "ComponentPanel opens it only with canEdit",
  "src/components/apps/AppBuilder/WireDialog.tsx": "WireEditor opens it only with canEdit",
  "src/components/apps/AppTemplatesGallery.tsx": "the page of the apps opens it only for an owner or an admin",
  "src/components/pages/templates/UseTemplateDialog.tsx": "the page of the template and the gallery open it for everybody but guests",
};

it("whatever changes an app, template, wiki or copies a process asks for the right", () => {
  const writers = [...sources].filter(([name, source]) => name.endsWith(".tsx") && OTHER_WRITES.test(source));
  expect(writers.length).toBeGreaterThan(8);
  const silent = writers.filter(([, source]) => !OTHER_ASKS.test(source)).map(([name]) => name);
  expect(silent.sort(), "ask for the right, or give a reason in OTHER_ASKS_NOTHING").toEqual(Object.keys(OTHER_ASKS_NOTHING).sort());
});

// The same for routines, forms, checklists, formulas, integrations, data APIs, views and public forms. These are asked for
// by the reach of a right, by the role in a space, or by the server's word for an administrator.
const MORE_WRITES =
  /\buse(?:CreateRoutine|UpdateRoutine|DeleteRoutine|AddRoutineTask|UpdateRoutineTask|DeleteRoutineTask|ReorderRoutineTasks|InviteParticipant|RemoveParticipant|StartRun|CompleteRunTask|DeleteRoutineRun|DeleteRunStep|ToggleCompletion|CreateForm|UpdateForm|DeleteForm|SubmitForm|SubmitStandaloneForm|DeleteFormSubmission|DeleteSubmission|CreateChecklistTemplate|UpdateChecklistTemplate|DeleteChecklistTemplate|StartChecklistRun|SetChecklistItemStatus|CreateFormula|UpdateFormula|DeleteFormula|PublishFormula|IssueFormulaKey|RevokeFormulaKey|UpdateDataTableApi|DeleteDataTableApi|TakeOverDataTableApi|IssueApiKey|RevokeApiKey|PublishForm|UnpublishForm|FormPublishing|DeleteBaseView|CreateReport|UpdateReport|DeleteReport|AddWidget|UpdateWidget|DeleteWidget|BatchUpdateLayout|SetReportSchedule)\(|\b(?:api|apiClient)\.(?:post|put|patch|delete)\s*(?:<[^()]*>)?\(\s*[`"'](?:\/workspaces\/\$\{[^}]*\})?\/(?:integrations|webhook-endpoints|base-views)\b/;
const MORE_ASKS = /\b(useReach|useMayChange|useStepRefusal|useFillRefusal|useSpaceRights|useIsGuest|hasCapability|hasScope|administrator|refusal|publishRefusal|mayDelete|mayManage|canEdit|canDelete)\b/;
const MORE_ASKS_NOTHING: Record<string, string> = {
  "src/components/base/ShareViewDialog.tsx": "the page of the table opens it only for an administrator",
  "src/components/data-table-api/EditApiModal.tsx": "ApiManagePanel opens it only without a refusal",
  "src/components/formula/FormulaPlayground.tsx": "saves only where the page gives it saveContext, which asks create_formulas",
  "src/components/integrations/ConnectIntegrationModal.tsx": "IntegrationList opens it only without a refusal",
};

it("whatever changes a routine, form, checklist, formula, integration, data API or view asks for the right", () => {
  const writers = [...sources].filter(([name, source]) => name.endsWith(".tsx") && MORE_WRITES.test(source));
  expect(writers.length).toBeGreaterThan(12);
  const silent = writers.filter(([, source]) => !MORE_ASKS.test(source)).map(([name]) => name);
  expect(silent.sort(), "ask for the right, or give a reason in MORE_ASKS_NOTHING").toEqual(Object.keys(MORE_ASKS_NOTHING).sort());
});
