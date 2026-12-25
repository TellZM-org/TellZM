/**
 * The address of a task in the web app, for everybody who can open it (spec 086): it leads to the board of the project,
 * or to the task alone for somebody who sees only that. Whoever makes the link need not know which. Without the company
 * the web app adds it.
 */
export function taskPath(workspaceSlug: string, taskId: string, companySlug?: string | null): string {
  return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/tasks/${encodeURIComponent(taskId)}`;
}
