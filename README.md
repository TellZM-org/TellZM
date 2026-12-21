# TellZM

**The open-source workspace where your team and its AI agents run projects, docs, data and workflows together.**

[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/TellZM-org/TellZM)](https://github.com/TellZM-org/TellZM/releases) [![GitHub stars](https://img.shields.io/github/stars/TellZM-org/TellZM?style=social)](https://github.com/TellZM-org/TellZM)

[**Install**](#install) · [**Documentation**](https://tellzm.com/docs) · [**Roadmap**](#roadmap) · [**Use it without installing: tellzm.com**](https://tellzm.com/?utm_source=github&utm_medium=readme)

![A project board in TellZM](.github/assets/board.png)

You run TellZM on a server of your own, for one company, with as many people as you like. No account anywhere else, no limits on use, no prices inside.

## Why TellZM

Most teams keep their tasks in one tool, their documents in a second, their tables in a third and their automations in a fourth, and the AI assistant they use can reach none of them. TellZM puts projects, pages, tables, forms, processes, workflows and diagrams in one installation, with one set of people and rights, and lets Claude, ChatGPT and other assistants work in it as the person who connected them.

- **One place:** a task can link to the page that explains it, the table row it came from and the process step it belongs to.
- **Yours:** your server, your database, your backups. Apart from fetching a certificate, the installation contacts nobody unless you connect it.
- **Agents as colleagues:** an assistant reads and writes through the same rights as its person, and every call it makes is listed.

## Install

You need a Linux server with Docker (and its Compose plugin), 2 processor cores, 4 GB of memory and 20 GB of disk. Two names must lead to the server: one for TellZM, and `draw.` plus the same name for the diagram editor. Ports 80 and 443 must be open.

```sh
git clone --depth 1 https://github.com/TellZM-org/TellZM.git
cd TellZM
./setup.sh
docker compose up -d
docker compose logs api | grep 'Setup code'
```

`setup.sh` asks for the name of the server and writes the passwords and keys into `.env`: keep a copy of that file. Then open `https://<your name>/setup`, type the setup code, and make the first account.

**Only a try, on your own computer:** run `./setup.sh localhost 8080` instead, then open `http://localhost:8080/setup` in Chrome, Edge or Firefox.

More: [servers without internet, private names, problems](https://tellzm.com/docs/self-hosting/install) · [all settings](https://tellzm.com/docs/self-hosting/settings) · [email](https://tellzm.com/docs/self-hosting/email) · [backup](https://tellzm.com/docs/self-hosting/backup) · [new versions](https://tellzm.com/docs/self-hosting/upgrade) · [build from source](https://tellzm.com/docs/self-hosting/build-from-source)

Your installation contacts nobody on its own account. The exceptions are yours: the certificate for a public name (Let's Encrypt), and what you connect yourself, such as a mail server or a webhook.

## Or let us run it

[tellzm.com](https://tellzm.com/?utm_source=github&utm_medium=readme) is the same program, run by the people who make it, with several companies per account. It pays for the work on this repository.

## Modules and features

[Projects and tasks](#projects-and-tasks) · [Pages and wikis](#pages-and-wikis) · [Tables](#tables) · [Forms](#forms) · [Processes](#processes) · [Workflows](#workflows) · [Reports and formulas](#reports-and-formulas) · [Diagrams and whiteboards](#diagrams-and-whiteboards) · [Routines and calendars](#routines-and-calendars) · [Spaces and apps](#spaces-and-apps) · [Your own work](#your-own-work) · [AI agents](#ai-agents) · [People and security](#people-and-security)

The pictures show an invented company, Harbor & Pine.

### Projects and tasks

| Feature | What it does |
|---|---|
| **Five views** | Shows the same tasks as a board, a list, a table, a timeline or a calendar. Drag a card to another column, or a bar to other dates |
| **Tasks** | Hold a person, dates, a priority, tags and files, and can be split into subtasks |
| **Checklists** | List the small steps inside a task and tick them off |
| **Custom fields** | Add what your team needs to know about a task, such as a budget or a customer |
| **Comments and mentions** | Keep the discussion on the task. Whoever you mention is told at once |

![The tasks of a launch on a timeline, grouped by their column on the board](.github/assets/timeline.png)

### Pages and wikis

| Feature | What it does |
|---|---|
| **Writing together** | Several people write in one page at the same time and see each other's cursors and changes as they type |
| **Blocks** | Build a page from text, headings, lists, tables, checklists, pictures, diagrams, forms and reports |
| **Versions** | Keep the earlier states of a page, to look at or go back to |
| **Page templates** | Start from a ready-made page, such as meeting notes, a plan or a runbook |
| **Wikis** | Gather pages into one place to look things up |
| **Export** | Saves a page as Markdown or HTML, or prints it as a PDF |

![Two people editing the same page at once: each adds a line to a checklist and sees the other's cursor and text appear](.github/assets/coedit.gif)

### Tables

| Feature | What it does |
|---|---|
| **Typed fields** | Give each column a kind: text, number, date, choice, person, file, link to another table, formula and more |
| **Views** | Show the same rows as a table, board, list, calendar, timeline or pivot table |
| **Filters and sorting** | Show only the rows you need, in the order you need |
| **CSV in and out** | Brings rows in from a spreadsheet and takes them out again |
| **Shared views** | Give somebody a link to one view |
| **Data APIs** | Let another program use a table through an address and a key, limited to the fields you choose |

![A table of contacts with names, companies, stages and monthly revenue](.github/assets/table.png)

### Forms

| Feature | What it does |
|---|---|
| **Form builder** | Puts questions together: text, choices, dates, files, checklists, approvals and calculated fields |
| **Public link** | Lets people without an account fill in a form |
| **Entries** | Collects every answer in a table of its own |

### Processes

| Feature | What it does |
|---|---|
| **Steps from person to person** | Passes a form on, step by step: a request, an approval, the work |
| **Runs** | Show which step is done, which is waiting and how long it may take |
| **Process checklists** | Go through the same list of checks each time, and keep a record of every run |

![One run of an onboarding process: the request is done, the approval is waiting, the set-up comes next](.github/assets/process.png)

### Workflows

| Feature | What it does |
|---|---|
| **Triggers** | Start a workflow when something happens: a new task, a form sent in, a changed row, a time of day or a message from another program (webhook) |
| **Conditions** | Let it go on only when they are true, for example "priority is urgent" |
| **Steps** | Do the work: make or change a task, a row, a page or a calendar event, start a process, or tell somebody |
| **Approval** | Holds a workflow that goes beyond the rights of its owner until an admin allows it |
| **Test run** | Shows what would happen, without doing it |
| **History** | Lists every run with the result of each step |

![A workflow that makes a task on the onboarding board for each new customer request](.github/assets/workflow.png)

### Reports and formulas

| Feature | What it does |
|---|---|
| **Reports** | Put numbers and charts from your tasks, routines and tables on one screen, kept up to date |
| **14 kinds of widget** | Among them tiles, bar, line and pie charts, pivot tables, burndown, goals and heat maps |
| **Reports in a page** | Show a report inside a document |
| **Formulas** | Calculate or put text together from values you give, written as Jinja templates, and can be used in pages |

![A report with task counts, a completion rate and charts by priority and status](.github/assets/report.png)

### Diagrams and whiteboards

| Feature | What it does |
|---|---|
| **Diagrams** | Draw flow charts, swim lanes and network plans in a full diagram editor |
| **Whiteboards** | Sketch freely, with shapes, notes and arrows |
| **Drawing together** | Several people draw in one diagram or whiteboard at the same time |
| **Earlier versions** | Bring back a drawing as it was |

![A diagram of how a new customer is onboarded, in swim lanes](.github/assets/diagram.png)

![A whiteboard with notes for a launch, grouped by team](.github/assets/whiteboard.png)

### Routines and calendars

| Feature | What it does |
|---|---|
| **Routines** | Bring back work that is due every day, week or month |
| **Weekly view** | Shows what was done, what was missed and what is due this week |
| **Calendars** | Show the events and dates of the workspace by month or week |

![A weekly view of daily, weekly and monthly routines and the tasks due this week](.github/assets/routines.png)

### Spaces and apps

| Feature | What it does |
|---|---|
| **Spaces** | Collect entries of one subject, such as ideas, requests or decisions |
| **Comments, votes and reactions** | Let the team say what matters most |
| **Roles in a space** | Decide who only reads, who adds entries and who runs the space |
| **Apps** | Bundle forms, projects, processes, workflows and pages for one purpose. Three ready-made ones to start from |

### Your own work

| Feature | What it does |
|---|---|
| **Your work** | Shows everything assigned to you, from all projects |
| **Buckets** | Sort that work your own way, without changing it for the others |
| **Get Things Done** | Keeps your personal to-do list next to the work of the team |

### AI agents

| Feature | What it does |
|---|---|
| **Connection over MCP** | Lets Claude, ChatGPT and other assistants work in TellZM through one address, `https://<your server>/mcp` |
| **Rights of the person** | Limits an assistant to what the person who connected it can do, in the workspaces they picked |
| **Reading and writing** | Lets it use projects, pages, tables, forms, processes, workflows and diagrams, not only read them |
| **List of calls** | Shows every call it made, under **Settings → AI Assistants**. You can cut the connection there at any time |

For example, tell your assistant:

> Turn the notes of Thursday's onboarding review into tasks in the onboarding project, with priorities and due dates.

It reads the project, makes the tasks and leaves a comment on each one saying where it came from.

![The AI Assistants settings: one connection, its rights, and the list of calls it made, such as create_task and create_task_comment](.github/assets/ai-agent.png)

More: [assistants on your own server](https://tellzm.com/docs/self-hosting/ai-assistants) · [connecting an assistant](https://tellzm.com/docs/help/connecting-an-assistant)

### People and security

| Feature | What it does |
|---|---|
| **Invitations** | Bring people in with a link, also without a mail server |
| **Roles of your own** | Decide who may see, make, change and delete what |
| **Two-step sign-in** | Asks for a code from the phone as well. You can require it for everybody |
| **Sessions** | Show where you are signed in, and end the ones you do not know |
| **Trash** | Brings back a project or a page that was deleted by mistake |
| **Export** | Gives you your own data, or a whole workspace, as files |
| **Company and workspaces** | One company per installation, with any number of workspaces |

### Good to know

A feature that was free in a release stays free.

The program speaks English. Pages and public forms can be written in Arabic, from right to left.

## Roadmap

These come next, in no fixed order and without promised dates. Each one stays out of sight in the program until it works from start to finish, and each will be free.

| Feature | What it will do |
|---|---|
| **Recurring tasks** | Make a task again by itself, for example every Monday |
| **Project templates** | Start a new project from a ready-made one, with its columns, tasks and dates |
| **Page automations** | Do something by itself when a page changes or at a set time |
| **Pages on the web** | Publish a page for everybody to read, without an account |
| **Your own domain** | Show published pages under your own web address |
| **Guest portals** | Give customers or partners a place with only the pages meant for them |

An idea of your own? [Tell us](https://github.com/TellZM-org/TellZM/issues/new/choose).

## Releases

Releases have no fixed dates: one comes when it is ready and has run on tellzm.com first. To hear of them, choose **Watch → Custom → Releases** above. Only the newest release gets corrections, security corrections too.

## Help

- **Questions:** [Discussions](https://github.com/TellZM-org/TellZM/discussions). People help each other there; we read along, without a promised time.
- **Bugs and ideas:** [Issues](https://github.com/TellZM-org/TellZM/issues/new/choose).
- **Security problems:** privately, as [SECURITY.md](SECURITY.md) says. We answer within 3 working days.
- **Pull requests:** welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: the code is written in a private repository together with the cloud service, so your work arrives here with the next release.

## Built with

TypeScript throughout: Next.js and React for the web, Fastify for the API, PostgreSQL and Redis for data, Yjs for writing together, and Docker Compose with Caddy to run it.

Whiteboards are drawn with Excalidraw. Diagrams are edited with draw.io, which the installation downloads from its makers. TellZM is not made or endorsed by either of them. draw.io is a registered trademark of draw.io Ltd.

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell TellZM. If you offer a changed version to others over a network, give them its source. The name and the logo have [their own rules](TRADEMARK.md). Components of others and their licences are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
