# TellZM

**The open-source workspace where your team and its AI agents run projects, docs, data and workflows together.**

[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/TellZM-org/tellzm)](https://github.com/TellZM-org/tellzm/releases) [![GitHub stars](https://img.shields.io/github/stars/TellZM-org/tellzm?style=social)](https://github.com/TellZM-org/tellzm)

[**Install**](#install) · [**Documentation**](https://tellzm.com/docs) · [**Use it without installing: tellzm.com**](https://tellzm.com/?utm_source=github&utm_medium=readme)

![A project board in TellZM](.github/assets/board.png)

You run TellZM on a server of your own, for one company, with as many people as you like. No account anywhere else, no limits on use, no prices inside.

## Why TellZM

Most teams keep their tasks in one tool, their documents in a second, their tables in a third and their automations in a fourth, and the AI assistant they use can reach none of them. TellZM puts projects, pages, tables, forms, processes, workflows and diagrams in one installation, with one set of people and rights, and lets Claude, ChatGPT and other assistants work in it as the person who connected them.

- **One place:** a task can link to the page that explains it, the table row it came from and the process step it belongs to.
- **Yours:** your server, your database, your backups. Apart from fetching a certificate, the installation contacts nobody unless you connect it.
- **Agents as colleagues:** an assistant reads and writes through the same rights as its person, and every call it makes is listed.

## What is in it

| | Free, in this repository | Not in it |
|---|---|---|
| **Projects and tasks** | Board, list, table, timeline and calendar; subtasks, checklists, custom fields, comments, files | |
| **Pages and wikis** | Several people write in one page at the same time; versions, comments, templates, export | |
| **Data** | Tables with many kinds of fields and views, CSV in and out, forms with a public link, reports, data APIs with keys | |
| **Processes** | Forms that go from person to person, checklists, routines, calendars | |
| **Workflows** | "When this happens, do that", with conditions, approval, a test run and a history; webhooks | |
| **Drawing** | Whiteboards and diagrams, drawn together | |
| **Spaces and apps** | Shared collections with comments and votes; three ready-made apps to start from | |
| **AI agents** | Claude, ChatGPT and other assistants connect over MCP and can read and change what their person can | |
| **People** | Invitations, roles of your own, two-step sign-in that you can require, activity log | Sign-in through your company's identity provider (SSO) |
| **Companies** | One per installation, with any number of workspaces | More than one company |

What stands in the right column will be sold as separate add-ons. A feature that was free in a release stays free.

Not ready yet, and hidden until they work: recurring tasks, project templates, page automations, publishing a page to the web, your own domain for a page, and guest portals. They will be free too.

The program speaks English. Pages and public forms can be written in Arabic, from right to left.

## AI agents

Connect an assistant over MCP with one address, `https://<your server>/mcp`. It signs in as you, in the workspaces you pick, and can then do in TellZM what you can do. For example:

> Turn the notes of Thursday's onboarding review into tasks in the onboarding project, with priorities and due dates.

The assistant reads the project, makes the tasks and leaves a comment on each one saying where it came from. Every call it makes is listed under **Settings → AI Assistants**, and you can cut the connection there at any time.

![The AI Assistants settings: one connection, its rights, and the list of calls it made, such as create_task and create_task_comment](.github/assets/ai-agent.png)

More: [assistants on your own server](https://tellzm.com/docs/self-hosting/ai-assistants) · [connecting an assistant](https://tellzm.com/docs/help/connecting-an-assistant)

## A look inside

The pictures show an invented company, Harbor & Pine.

**Projects.** Each project is a board, a list, a table, a timeline and a calendar of the same tasks. Drag a card to another column, or a bar to other dates.

![The tasks of a launch on a timeline, grouped by their column on the board](.github/assets/timeline.png)

**Pages.** A page is a document the whole team writes in at the same time, with headings, lists, tables, tasks, diagrams and versions to go back to. Each person sees the others' cursors and changes as they type.

![Two people editing the same page at once: each adds a line to a checklist and sees the other's cursor and text appear](.github/assets/coedit.gif)

**Tables.** Tables of your own, with typed fields, views, filters, CSV in and out, forms that fill them and keys for other programs.

![A table of contacts with names, companies, stages and monthly revenue](.github/assets/table.png)

**Reports.** Numbers and charts from your tasks, routines and tables, kept up to date.

![A report with task counts, a completion rate and charts by priority and status](.github/assets/report.png)

**Processes.** A form goes from person to person, step by step: a request, an approval, the work. Each run shows which step is done, which is waiting and how long it may take.

![One run of an onboarding process: the request is done, the approval is waiting, the set-up comes next](.github/assets/process.png)

**Workflows.** "When this happens, do that": a trigger, conditions and steps, with a test run before you switch it on and a history of every run.

![A workflow that makes a task on the onboarding board for each new customer request](.github/assets/workflow.png)

**Diagrams and whiteboards.** Diagrams in a full diagram editor, and whiteboards for sketching, both drawn by several people at once.

![A diagram of how a new customer is onboarded, in swim lanes](.github/assets/diagram.png)

![A whiteboard with notes for a launch, grouped by team](.github/assets/whiteboard.png)

**Routines.** Work that comes back every day, week or month, with a weekly view of what was done and what is due.

![A weekly view of daily, weekly and monthly routines and the tasks due this week](.github/assets/routines.png)

## Install

You need a Linux server with Docker (and its Compose plugin), 2 processor cores, 4 GB of memory and 20 GB of disk. Two names must lead to the server: one for TellZM, and `draw.` plus the same name for the diagram editor. Ports 80 and 443 must be open.

```sh
git clone --depth 1 https://github.com/TellZM-org/tellzm.git
cd tellzm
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

## Releases

Releases have no fixed dates: one comes when it is ready and has run on tellzm.com first. To hear of them, choose **Watch → Custom → Releases** above. Only the newest release gets corrections, security corrections too.

## Help

- **Questions:** [Discussions](https://github.com/TellZM-org/tellzm/discussions). People help each other there; we read along, without a promised time.
- **Bugs and ideas:** [Issues](https://github.com/TellZM-org/tellzm/issues/new/choose).
- **Security problems:** privately, as [SECURITY.md](SECURITY.md) says. We answer within 3 working days.
- **Pull requests:** welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: the code is written in a private repository together with the cloud service, so your work arrives here with the next release.

## Built with

TypeScript throughout: Next.js and React for the web, Fastify for the API, PostgreSQL and Redis for data, Yjs for writing together, and Docker Compose with Caddy to run it.

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell TellZM. If you offer a changed version to others over a network, give them its source. The name and the logo have [their own rules](TRADEMARK.md). Components of others and their licences are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
