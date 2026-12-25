# Who can see a project

The role of a person decides which projects they see. A project that is closed to somebody does not show up for them: not in lists, the search, calendars, reports or notifications, and not through an AI assistant. Its address answers as if the project did not exist.

## What the role setting means

Admins find **View Projects** under **Settings → Roles**, in each role:

| Setting | The person sees |
|---|---|
| **None** | No projects, also not those they were added to |
| **Own only** | The projects they were added to, and those they created |
| **Team** | The same, and the projects to which somebody from one of their teams was added |
| **Workspace** | Every project |

- The owner of the workspace always sees every project.
- Somebody with several roles, such as their own and the role of a team, has the widest setting.
- In a new workspace, the role **Guest** has **Own only**. The other built-in roles have **Workspace**.

## Open one project to one person

1. Open the project, then **Settings**.
2. Under the members of the project, add the person.

The project appears for them at once. Remove them from the list, and it closes at once, unless their role or their team opens it too.

This does not work for a person whose role says **None**. Give them another role first.

## A task in a closed project

Somebody can have a task in a project that is closed to them. Then they see this task with its subtasks, comments and files, and the name of the project, and nothing else of it. They can work on the task, but not move or duplicate it. When the task is given to somebody else, it closes.

A person whose role says **None** cannot be given a task.

## Guests

A guest sees the projects they were added to and can change nothing in them. When you invite a guest, you can choose the projects at once. Somebody to whom you give the role **Guest** becomes a guest.

Guests see no data tables, also not on a page, in a report or through an AI assistant. To let a guest work with a list, use a space: there the role in the space counts. To only show a table, share one of its views with a link.

## Limit a role

Before you change a role, give a person or a team another role, or take somebody out of a team or a project, TellZM shows who would lose which projects. Nothing changes until you confirm.

If you delete a role, its people and teams get the role **Member**, and guests the role **Guest**. That role can also show more projects than the deleted one.

TellZM does not ask when somebody leaves the workspace. With the setting **Team**, their teammates can then lose the projects that they saw only through this person.

## What else follows the setting

- **Reports** count only the projects you can open. A saved figure that includes a closed project is hidden.
- **Pages** of a closed project are closed too, unless the page itself was shared with you or published.
- **Workflows** work with the access of their owner. If the owner cannot open a project, the workflow skips it and says so in its history.
- **AI assistants and connected apps** reach only what the person who connected them can open.

## Pages of a project or a space

A page can belong to one project and one space. You see its places under the title of the page, and you change them there if you may edit the page. The pages of a project are under **Pages** beside its other views; the pages of a space are under **Pages** in its menu. There you can also make a new page or link an existing one.

- **A project** decides who sees the page: only people who can open the project, and those the page itself was shared with. If you take the page out again, everybody in the workspace can see it, guests too. Sub-pages go along.
- **A space** does not change who sees the page. To add a page you need the role contributor or manager in the space.

## What the setting does not do

- It does not hide single tasks or fields inside an open project.
- It does not limit what somebody may do in an open project. **Edit Projects**, **Delete Projects**, **Delete Tasks** and **Manage Sections** are in the role editor, but do not limit anybody yet.
- **Settings → Permissions** cannot give a team access to all projects yet: the screen does not save that choice. Use the role of the team.
- It does not open or close forms, reports, processes, routines and formulas themselves. Each has its own setting in the role, such as **View Forms**, and the role **Guest** sees none of them. Only the project content inside them follows **View Projects**.
- Somebody who has copied the direct address of an uploaded file can still open the file.
- The export of a whole workspace contains every project. Only owners and admins can start it.
