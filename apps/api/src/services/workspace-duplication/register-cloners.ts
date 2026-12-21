/**
 * Single import to register all cloners with the orchestrator. Order is
 * meaningful: members depends on roles (for roleId remapping), teams
 * depends on members (for TeamMember user filtering), custom_fields and
 * tags depend on projects (for task-id remapping), cross_links is Stage 3
 * and must run last.
 *
 * Adding a new cloner: write the file, import it here.
 */
import "./cloners/roles.cloner.js";
import "./cloners/members.cloner.js";
import "./cloners/teams.cloner.js";
import "./cloners/projects.cloner.js";
import "./cloners/tables.cloner.js";
import "./cloners/pages.cloner.js";
// Workflows read the ids the cloners above register (projects, sections, tables, fields,
// records, pages), so they come after them and before cross-links.
import "./cloners/workflows.cloner.js";
import "./cloners/cross-links.cloner.js";
