# Getting started

This page is about the first setup of TellZM, the ways to move around in it, and your account.

## The first setup

There is no public sign-up. The first person sets TellZM up:

1. Open `{{docs.appUrl}}/setup`.
2. Enter the **Setup code**. It is in the log of the API. This command on the server makes a new one: `docker compose exec api tellzm setup-code`.
3. Enter your name, your email address and a password of at least 12 characters.
4. Enter the name of your company and of its first workspace. One installation has one company, and a company can have many workspaces.
5. Click **Finish the setup**. You are signed in, and your workspace opens.

Everybody else joins with an invitation. See [Inviting people](/docs/help/seats-and-invites).

## Move around the app

- **A guide through TellZM**: click the highlighted **Help** button (at the bottom of the left sidebar, or at the top of the screen on a phone) and choose **Show me around**. Short chapters open the real screens and explain them. The guide also opens by itself the first time you are in a workspace. A tick marks the chapters you have finished.
- **Workspaces**: change the workspace at the top of the left sidebar.
- **Modules**: the sidebar shows **Your work**, **Get Things Done**, **Projects**, **Routines**, **Calendar**, **Apps**, **Forms**, **Whiteboards**, **Diagrams**, **Data**, **Formulas**, **Reports**, **Processes**, **Workflows**, **Spaces** and **Pages**. Your role in the workspace decides which of them you see.
- **Search**: press `Cmd+K` (Mac) or `Ctrl+K` (Windows and Linux) to find tasks, projects, actions and help pages.
- **Account menu**: click your picture at the top right for your profile, your data, your security settings, the settings of the company, and the theme.

## Your password and two-step sign-in

Open the account menu and choose **Account security**. There you can:

- change your password. This ends your other sessions;
- turn on **two-step sign-in** with an authenticator app. Keep the recovery codes in a safe place: each of them works once if you lose your phone;
- see where you are signed in, and end a session.

**You forgot your password?** Use the link on the sign-in page if your installation sends email. If it does not, ask an owner or admin of the company for a link. An owner who cannot sign in any more needs somebody with access to the server.

## Export your data or close your account

Open the account menu and choose **Account data**:

- **Export my data** makes a file with your profile, your memberships and your settings. Click **Download archive** when it is ready. The file is kept for seven days.
- **Export this workspace** does the same for a workspace. Only its owners and admins can do it.
- **Close my account** deletes your profile and ends your memberships.

## Next steps

- [Inviting people](/docs/help/seats-and-invites)
- [Connecting an assistant](/docs/help/connecting-an-assistant)
