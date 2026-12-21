// Barrel for all per-module description files. The main Axon.node.ts
// imports this single file and uses both `axonNodeProperties` (the
// concatenated INodeProperties for the n8n UI) and the per-module handler
// dispatch tables (imported directly from each module file).
//
// v1 launch modules: Task, Project, Form, Form-Process, Page, Data Table,
// Calendar, Routine. Patch release: Space, Whiteboard, Diagram, App.

import type { INodeProperties } from "n8n-workflow";
import { RESOURCE_OPTIONS, WORKSPACE_SLUG_OPTION } from "./_shared.js";

import { properties as taskProps } from "./tasks.js";
import { properties as projectProps } from "./projects.js";
import { properties as formProps } from "./forms.js";
import { properties as formProcessProps } from "./form-process.js";
import { properties as pageProps } from "./pages.js";
import { properties as dataTableProps } from "./data-tables.js";
import { properties as calendarProps } from "./calendar.js";
import { properties as routineProps } from "./routines.js";
import { properties as rawProps } from "./raw.js";

export const axonNodeProperties: INodeProperties[] = [
  WORKSPACE_SLUG_OPTION,
  RESOURCE_OPTIONS,
  ...taskProps,
  ...projectProps,
  ...formProps,
  ...formProcessProps,
  ...pageProps,
  ...dataTableProps,
  ...calendarProps,
  ...routineProps,
  ...rawProps,
];
