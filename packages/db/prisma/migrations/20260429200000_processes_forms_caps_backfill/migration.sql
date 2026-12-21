-- Backfill new granular process + form capabilities on existing built-in roles.
-- New caps:
--   create_processes (bool), edit_processes (scope), delete_processes (scope),
--   manage_process_status (scope), trigger_processes (scope), act_on_process_stages (scope),
--   view_forms (scope), create_forms (bool), edit_forms (scope), delete_forms (scope),
--   submit_forms (scope), manage_form_submissions (scope).
--
-- Built-in roles get values matching their tier; custom roles (isBuiltIn=false)
-- get the same defaults as MEMBER so they don't accidentally grant elevated
-- privileges. Workspace admins can edit afterwards.

UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": true,
  "edit_processes": "workspace",
  "delete_processes": "workspace",
  "manage_process_status": "workspace",
  "trigger_processes": "workspace",
  "act_on_process_stages": "workspace",
  "view_forms": "workspace",
  "create_forms": true,
  "edit_forms": "workspace",
  "delete_forms": "workspace",
  "submit_forms": "workspace",
  "manage_form_submissions": "workspace"
}'::jsonb WHERE "isBuiltIn" = true AND name IN ('Owner', 'Admin');

UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": true,
  "edit_processes": "team",
  "delete_processes": "team",
  "manage_process_status": "team",
  "trigger_processes": "workspace",
  "act_on_process_stages": "workspace",
  "view_forms": "workspace",
  "create_forms": true,
  "edit_forms": "team",
  "delete_forms": "team",
  "submit_forms": "workspace",
  "manage_form_submissions": "workspace"
}'::jsonb WHERE "isBuiltIn" = true AND name = 'Supervisor';

UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": true,
  "edit_processes": "team",
  "delete_processes": "team",
  "manage_process_status": "team",
  "trigger_processes": "team",
  "act_on_process_stages": "team",
  "view_forms": "workspace",
  "create_forms": true,
  "edit_forms": "team",
  "delete_forms": "team",
  "submit_forms": "team",
  "manage_form_submissions": "team"
}'::jsonb WHERE "isBuiltIn" = true AND name = 'Team Leader';

UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": false,
  "edit_processes": "own",
  "delete_processes": "own",
  "manage_process_status": "none",
  "trigger_processes": "team",
  "act_on_process_stages": "own",
  "view_forms": "team",
  "create_forms": false,
  "edit_forms": "own",
  "delete_forms": "own",
  "submit_forms": "team",
  "manage_form_submissions": "own"
}'::jsonb WHERE "isBuiltIn" = true AND name = 'Member';

UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": false,
  "edit_processes": "none",
  "delete_processes": "none",
  "manage_process_status": "none",
  "trigger_processes": "none",
  "act_on_process_stages": "own",
  "view_forms": "own",
  "create_forms": false,
  "edit_forms": "none",
  "delete_forms": "none",
  "submit_forms": "own",
  "manage_form_submissions": "none"
}'::jsonb WHERE "isBuiltIn" = true AND name = 'Guest';

-- Custom roles: conservative defaults (Member-tier).
UPDATE "WorkspaceRole" SET capabilities = capabilities || '{
  "create_processes": false,
  "edit_processes": "own",
  "delete_processes": "own",
  "manage_process_status": "none",
  "trigger_processes": "team",
  "act_on_process_stages": "own",
  "view_forms": "team",
  "create_forms": false,
  "edit_forms": "own",
  "delete_forms": "own",
  "submit_forms": "team",
  "manage_form_submissions": "own"
}'::jsonb WHERE "isBuiltIn" = false;
