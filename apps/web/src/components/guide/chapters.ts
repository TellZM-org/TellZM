import {
  Bot, CalendarDays, Compass, Folder, PenLine, Sparkles, Table2, Users, type LucideIcon,
} from "lucide-react";
import { isShownTo, type ShownTo } from "../../lib/nav-items";

/** Who a step is for; `teamOnly` leaves it out in a personal workspace. */
type Audience = ShownTo & { teamOnly?: true };

export type GuideStep = Audience & {
  title: string;
  text: string;
  /** The screen the step opens, below the workspace. `:project` stands for a project the person can open. */
  path?: string;
  /** The element it points at: the value of its `data-guide`. Without one, the card stands in the middle. */
  target?: string;
};

export type GuideChapter = {
  id: string;
  icon: LucideIcon;
  title: string;
  summary: string;
  steps: GuideStep[];
  /** A help page of both editions. */
  more?: { title: string; href: string };
};

/** The guide. The ids are stored with each person's progress, so they stay when a title changes. */
export const GUIDE_CHAPTERS: GuideChapter[] = [
  {
    id: "start",
    icon: Compass,
    title: "Find your way around",
    summary: "The menu, the search, your notifications and your account.",
    more: { title: "Getting started", href: "/docs/help/getting-started" },
    steps: [
      {
        target: "workspace",
        title: "This is your workspace",
        text: "A workspace holds the projects, pages and people that belong together, such as one team or one customer. Open the list next to the name to go to another workspace.",
      },
      {
        target: "menu",
        title: "Everything is in this menu",
        text: "Each line opens one part of TellZM. Your role decides which lines you see, so the menu of a colleague can look different.",
      },
      {
        target: "nav-work",
        path: "work",
        title: "Start your day here",
        text: "Your work brings together what waits for you in this workspace. Look at Items for your tasks, and at Activities for the processes you take part in.",
      },
      {
        title: "Find anything with the keyboard",
        text: "Press Ctrl+K, or Cmd+K on a Mac. Type a few letters to find a task, a project, a page or a help article, and press Enter to open it.",
      },
      {
        target: "notifications",
        title: "What is new for you",
        text: "The bell tells you when somebody gives you a task or mentions you, and when a task of yours is due soon.",
      },
      {
        target: "account",
        title: "Your account",
        text: "Behind your initial are your profile, the security of your account, your data, and the light or dark theme.",
      },
      {
        target: "help",
        title: "This guide stays here",
        text: "Open Help and choose \"Show me around\" whenever you want to see a chapter again. The help articles are in the same menu.",
      },
    ],
  },
  {
    id: "projects",
    icon: Folder,
    title: "Projects and tasks",
    summary: "Plan work together, and see who does what until when.",
    more: { title: "Who can see a project", href: "/docs/help/who-can-see-a-project" },
    steps: [
      {
        target: "nav-projects",
        path: "projects",
        capability: "view_projects",
        title: "Projects hold your tasks",
        text: "Make one project for each goal, customer or topic. The list shows the projects that are open to you.",
      },
      {
        target: "new-project",
        path: "projects",
        capability: "create_projects",
        title: "Make a project",
        text: "Click here and give it a name. You can add people and change everything else later.",
      },
      {
        target: "board-section",
        path: "projects/:project/board",
        capability: "view_projects",
        title: "The board shows how far you are",
        text: "Each column is a section, for example To Do or Done. Each card is a task: click it to see who does it, when it is due, its subtasks, files and comments.",
      },
      {
        target: "add-task",
        path: "projects/:project/board",
        capability: "create_tasks",
        title: "Add a task",
        text: "Click the plus of a column, type a title and press Enter. Drag the card to another column when the work moves on.",
      },
      {
        target: "project-views",
        path: "projects/:project/board",
        capability: "view_projects",
        title: "The same tasks, seen another way",
        text: "Use the list or the table to change many tasks quickly, and the timeline or the calendar to see the dates.",
      },
    ],
  },
  {
    id: "plan",
    icon: CalendarDays,
    title: "Plan your days",
    summary: "Your private list, the calendar, and work that comes back every week.",
    steps: [
      {
        target: "nav-gtd",
        path: "gtd",
        title: "A list only for you",
        text: "Get Things Done is your private list. Write down what is on your mind, and give each line a status and a priority.",
      },
      {
        target: "quick-gtd",
        title: "Note something quickly",
        text: "This button adds a line to your private list from any screen, so you do not lose your place.",
      },
      {
        target: "nav-calendar",
        path: "calendar",
        title: "Every date in one calendar",
        text: "Tasks, projects, routines and events stand side by side. Use the filter at the top to choose what you see.",
      },
      {
        target: "nav-routines",
        path: "routines",
        capability: "view_routines",
        title: "Work that comes back",
        text: "A routine is a group of tasks that returns every day, week or month, such as a weekly report. Each time, the people in it get their part.",
      },
    ],
  },
  {
    id: "write",
    icon: PenLine,
    title: "Write and draw together",
    summary: "Pages, spaces, whiteboards and diagrams.",
    steps: [
      {
        // Not the menu: it folds up on this screen, which has a menu of its own.
        target: "new-page",
        path: "pages",
        title: "Pages for everything written",
        text: "Write notes, plans and instructions, and put pages below other pages. Several people can write on a page at the same time. A wiki collects pages into a handbook.",
      },
      {
        target: "nav-spaces",
        path: "spaces",
        title: "Spaces for a team's knowledge",
        text: "In a space, people post entries of the same kind, such as ideas, questions or requests. Others can comment on them.",
      },
      {
        target: "nav-whiteboards",
        path: "whiteboards",
        title: "Whiteboards for loose ideas",
        text: "Draw freely, alone or together, for example in a meeting.",
      },
      {
        target: "nav-diagrams",
        path: "diagrams",
        title: "Diagrams for exact drawings",
        text: "Use a diagram for a flow chart, an organisation or a technical plan, with ready-made shapes and connectors.",
      },
    ],
  },
  {
    id: "data",
    icon: Table2,
    title: "Collect and count",
    summary: "Forms, data tables, formulas and reports.",
    more: { title: "The history of a report", href: "/docs/help/report-history" },
    steps: [
      {
        target: "nav-forms",
        path: "forms",
        capability: "view_forms",
        title: "Ask with a form",
        text: "Build a form with your questions. The answers are kept in a table, where you can sort and use them.",
      },
      {
        target: "nav-data",
        path: "data",
        notForGuests: true,
        title: "Your own tables",
        text: "Make a table for whatever you keep track of, such as customers, stock or events. You choose the columns.",
      },
      {
        target: "nav-formulas",
        path: "formulas",
        capability: "view_formulas",
        title: "Formulas for people who like to calculate",
        text: "A formula turns data into a text or a figure that you can show on a page. You do not need it to begin with.",
      },
      {
        target: "nav-reports",
        path: "reports",
        capability: "view_reports",
        title: "See the figures",
        text: "A report shows figures and charts about projects, routines and processes, for example how many tasks are overdue.",
      },
    ],
  },
  {
    id: "automate",
    icon: Sparkles,
    title: "Let work run by itself",
    summary: "Processes, workflows and apps.",
    steps: [
      {
        target: "nav-processes/library",
        path: "processes/library",
        capability: "view_processes",
        title: "Processes with fixed steps",
        text: "Use a process for work that always runs the same way, such as a holiday request. Each step has somebody who is responsible, and the next one starts when it is done.",
      },
      {
        target: "nav-workflows",
        path: "workflows",
        capability: "manage_workflows",
        title: "Workflows do the routine clicks",
        text: "You say what should happen when: for example, when a task is done, tell somebody or make the next task.",
      },
      {
        target: "nav-apps",
        path: "apps",
        title: "Apps put the parts together",
        text: "An app joins forms, projects, processes and calendars for one purpose, such as planning campaigns.",
      },
    ],
  },
  {
    id: "people",
    icon: Users,
    title: "Work with others",
    summary: "Invite people and decide what they may see.",
    more: { title: "Inviting people", href: "/docs/help/seats-and-invites" },
    steps: [
      {
        target: "invite",
        path: "settings/members",
        capability: "invite_members",
        teamOnly: true,
        title: "Invite somebody",
        text: "Enter an e-mail address and choose a role. Choose Guest for somebody from outside: guests see only the projects they were added to, and change nothing.",
      },
      {
        target: "settings-roles",
        path: "settings/roles",
        capability: "manage_roles",
        teamOnly: true,
        title: "Roles decide what people may do",
        text: "Open a role to change it. The setting View Projects decides whether people see all projects or only their own.",
      },
      {
        target: "settings-teams",
        path: "settings/teams",
        capability: "manage_teams",
        teamOnly: true,
        title: "Teams for people who work together",
        text: "Put people into a team, so that you can share work with all of them at once.",
      },
    ],
  },
  {
    id: "assistant",
    icon: Bot,
    title: "Connect your AI assistant",
    summary: "Let Claude or ChatGPT work with your tasks and pages.",
    more: { title: "Connecting an assistant", href: "/docs/help/connecting-an-assistant" },
    steps: [
      {
        target: "assistant-address",
        path: "settings/assistants",
        capability: "use_mcp_tools",
        title: "One address connects it",
        text: "Copy this address into the settings of your assistant and allow the access. The steps for Claude and ChatGPT stand below it.",
      },
      {
        target: "assistant-connections",
        path: "settings/assistants",
        capability: "use_mcp_tools",
        title: "It acts as you",
        text: "Your assistant reaches only what is open to you. You can see here what it did, and end the connection at any time.",
      },
    ],
  },
];

export type GuideReader = { capabilities: Record<string, unknown>; isGuest: boolean; isPersonal: boolean };

/** The guide for one person: without the steps about parts that are closed to them, and without empty chapters. */
export function chaptersFor(reader: GuideReader): GuideChapter[] {
  return GUIDE_CHAPTERS.map((chapter) => ({
    ...chapter,
    steps: chapter.steps.filter((step) => isShownTo(step, reader) && !(step.teamOnly && reader.isPersonal)),
  })).filter((chapter) => chapter.steps.length > 0);
}
