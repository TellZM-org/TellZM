# n8n nodes

The `n8n-nodes-tellzm` community package lets you build n8n workflows that read, create, update, and react to events in your TellZM workspaces. Tasks, projects, forms, processes, pages, data tables, calendars, and routines are all first-class.

## Install

In your n8n instance:

1. **Settings → Community Nodes → Install**
2. Enter `n8n-nodes-tellzm`
3. Accept the warning about community packages
4. Restart n8n if your install requires it

You'll see two new nodes in the palette: **TellZM** (actions) and **TellZM Trigger** (event-driven).

If install fails with `EACCES: permission denied`, see [Troubleshooting](/docs/n8n/troubleshooting).

## What's included

### Actions (TellZM node)

| Resource | Operations |
|---|---|
| **Task** | get / list / search / create / update / delete / complete |
| **Project** | get / list / create / update / delete |
| **Form** | get / list / listSubmissions / submit / deleteSubmission |
| **Form-Process** | listTemplates / getTemplate / listInstances / getInstance / trigger / fireAction / transition / cloneTemplate / archiveTemplate |
| **Page** | get / list / search / create / update / delete / appendBlocks |
| **Data Table** | listTables / getTable / listRecords / getRecord / createRecord / updateRecord / upsertRecord / deleteRecord / bulkRecords |
| **Calendar** | listSubCalendars / getEvent / listEvents / queryRange / createEvent / updateEvent / deleteEvent |
| **Routine** | get / list / listRuns / submitTaskValue / updateRoutineTask |
| **Raw API** | escape hatch for any endpoint the wrapper doesn't surface |

### Triggers (TellZM Trigger node)

- `task.created` / `.updated` / `.completed` / `.deleted`
- `project.created`
- `form.submitted`
- `page.published`
- `record.upserted`
- `calendar.event.created`
- `comment.added`

Each trigger accepts an optional [filter tree](/docs/n8n/filters) so you can subscribe narrowly.

## Connect

The credential uses OAuth 2.0 with PKCE — **there is no client secret**. See [Credentials](/docs/n8n/credentials) for the full setup walkthrough.

## Multi-workspace

A single credential can target several workspaces. During the consent flow you pick which workspaces this connection can act on, and optionally allow auto-inclusion of workspaces you create later. Then, on each TellZM action node, the **Workspace** dropdown lets you pick the target for that specific call.

## Source + bug reports

- npm: <https://www.npmjs.com/package/n8n-nodes-tellzm>
- License: MIT
