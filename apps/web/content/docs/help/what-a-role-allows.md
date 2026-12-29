# What a role allows

Everybody in a workspace has a role. It decides what they may see and what they may change. Admins find the roles under **Settings → Roles**. Every way to do something follows the role: the screens, AI assistants, apps, templates and automations.

Which projects a role opens is explained in [Who can see a project](/docs/help/who-can-see-a-project).

## Own, team, workspace

Many rights have a reach:

| Setting | It covers |
|---|---|
| **None** | Nothing |
| **Own only** | The things of this person |
| **Team** | The same, and the things of people in one of their teams |
| **Workspace** | Everything they can see |

What is somebody's own:

- **A task**: they created it, or it is assigned to them. To delete it, they must have created it.
- **A project**: they are its owner.
- **A section**: it is in a project of theirs.
- **Everything else**, such as a form, a report or a routine: they created it.

Somebody with several roles, such as their own and the role of a team, has the widest setting. The owner of the workspace may always do everything.

## Tasks, projects and sections

| Right | What it allows |
|---|---|
| **Create Tasks** | Add, copy and import tasks |
| **Edit Tasks** | Change a task and everything in it: dates, people, checklist, files, tags, links |
| **Delete Tasks** | Delete a task and restore it |
| **Create Projects** | Make a project, also from a template, by copying one, or by a process that makes one |
| **Edit Projects** | Change a project, its settings, fields, views and members |
| **Delete Projects** | Delete, archive or restore a project |
| **Manage Sections** | Add, rename, move and delete sections |

Whoever can open a task can comment on it, without **Edit Tasks**. A right never opens a project that is closed to somebody.

When you change many tasks at once, the ones you may change are changed, and TellZM tells you how many were left out.

## Limit a role

1. Open **Settings → Roles** and choose the role, or make a new one.
2. Choose a setting for each right. For example, **Edit Tasks: Own only** lets people work on their own tasks and only read the others.
3. Save. The change counts at once.

Controls that somebody may not use are not shown to them, or shown as off with the reason.

You can give only rights that you have yourself. Only an owner changes the role **Admin**.

## Things that work in somebody's name

Some things go on working when nobody is at the screen. They act with the rights of a person, and these rights are asked every time:

- **Workflows**: the rights of their owner.
- **Apps**: the rights of the person who made the app, and of the person who last changed the connection.
- **Public forms, form actions and data APIs that write into a space**: the role in the space of the person who made or published them.
- **Page schedules**: the rights of the person who made the schedule. When this person leaves, it stops, and an owner or admin can take it over.
- **Webhooks and subscriptions**: only what the person who made them can see.

If one of them stops working, look at the role of this person first.

If somebody else than the owner of a workflow or an admin changes an address to which the workflow sends data, it sends nothing there until the owner or an admin confirms the new address. They get a message, and confirm it on the page of the workflow.

## Page templates and wikis

A page template or a wiki is changed or deleted only by the person who made it, an owner or an admin. Only owners and admins make a template public. Each step of a template needs the right of the person who uses it; TellZM names the steps it left out.
