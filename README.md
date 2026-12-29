# Appyard

**Tell Claude what you want, and get a small app that runs safely on your own computer.**

For example a shopping list, a habit tracker or a page for your club. You describe it in a normal chat in Claude Desktop. Claude
writes the app, Appyard starts it in its own closed box, and you get a link that opens it in your browser. You don't need to know
anything about programming.

"Appyard" is a working name. **Want to change the code or run Appyard on a server?** See [DEVELOPERS.md](DEVELOPERS.md).

## Why not just let Claude make the app?

Claude can also make apps without Appyard, in two ways: as a page inside Claude (an "artifact"), or as a program that it runs
directly on your computer. Appyard is for apps that you want to keep using, without giving them the run of your computer.

- **An app can't get at your things.** Each app runs in its own closed box, called a container. It can't open your documents or
  see your other apps, and it can use only the internet services that you allowed. If there is a mistake in an app, the trouble stays in its own box.
- **Your data stays with you.** What you enter is saved on your own computer, not on a website.
- **Your apps don't depend on the chat.** They keep working when you close Claude, and using them doesn't count towards your Claude
  limits.
- **A bad change doesn't break your app.** If a new version doesn't start, the old one keeps running.
- **You can go back.** Appyard saves your apps and what you entered in them by itself. You can return to an earlier moment,
  or bring back an app that you deleted.

| | Page inside Claude (artifact) | Program that Claude runs on your computer | App in Appyard |
|---|---|---|---|
| Where the app and its data are | On Anthropic's servers | On your computer | On your computer |
| What the app can reach | Not your files. It can use services you connected to Claude, if you allow it | Usually everything you can: your files and the internet | Only its own data, and the internet services you allow for that app |
| What it can save | Text, [up to 20 MB, with a paid plan](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) | Anything | Anything, such as text, pictures and files |
| Share it with a link | Yes | No | Not yet |
| What you need to install | Nothing | Depends on the app | Docker Desktop and Appyard |

**When is an artifact the better choice?** For something quick, something you want to send to others, or something you want to open on
your phone. Also for an app that needs your calendar or another service that you sign in to.

**Good to know about safety:** Claude writes the app, so what you type in the chat goes to Claude as usual. Claude also sees what an
app shows when it checks whether the app works. The box around each app is strong but not perfect, so use Appyard for your own apps, not to
run software from strangers.

# Get started

You do steps 1 to 4 only once. You need a Claude account, an internet connection, and one of these:

- a **Windows 11** computer with at least 8 GB of memory (an up-to-date Windows 10 may work, but Microsoft no longer supports it)
- a **Mac** with one of the three newest macOS versions

## Step 1: Install Docker Desktop

Docker Desktop is the program that keeps every app in its own closed box. You install it, open it, and then leave it alone.

### On Windows

1. Open the [Docker Desktop page](https://www.docker.com/products/docker-desktop/) and download the Windows version. Most
   computers need **AMD64** (also called x86_64).
2. Open the downloaded file and follow the steps. Keep the choices that are already filled in. If you can choose, **WSL 2** must
   be on.
3. If Windows asks to restart, do that.
4. Open **Docker Desktop** from the Start menu and accept the agreement. If it asks you to sign in, you can skip that.
5. If Docker Desktop says that **WSL** is missing or too old, let it install or update WSL, and restart the computer.

Wait until Docker Desktop says that the engine is **running**. If it says that **virtualization** is switched off, ask someone who
knows computers for help: that is a setting that you change while the computer starts up.

### On a Mac

1. Find out which chip your Mac has: click the **Apple logo** at the top left of the screen, then **About This Mac**. It says either
   **Apple** (such as M1 or M3) or **Intel**.
2. Open the [Docker Desktop page](https://www.docker.com/products/docker-desktop/) and download the version for that chip:
   "Apple silicon" or "Intel".
3. Open the downloaded file and drag **Docker** onto the **Applications** folder.
4. Open **Docker** from Applications and accept the agreement. If it asks about settings, keep the recommended ones. If it asks
   you to sign in, you can skip that.

### Good to know

Docker Desktop is free for personal use and small companies. Large companies need a paid plan.

## Step 2: Install Claude Desktop

Download it from [claude.com/download](https://claude.com/download), install it and sign in. Skip this if you already have it.
The Claude website in your browser is not enough: it has to be the app.

## Step 3: Get the Appyard file

You need one file, called `appyard.mcpb`. You don't have to download anything else from this page.

- **Did someone send you the file?** Save it, for example in Downloads, and go to step 4.
- **Were you invited on GitHub?** Open the invitation email, sign in to GitHub (or make a free account) and accept. Then
  **[download appyard.mcpb](https://github.com/Endorias/appyard/raw/main/appyard.mcpb)**. If you see "404", you are not signed
  in or have not accepted the invitation yet.

## Step 4: Add Appyard to Claude

1. Double-click `appyard.mcpb`. Claude Desktop opens and shows Appyard.
2. Click **Install**.
3. If it asks for an address and a password, leave both empty.

If double-clicking does nothing, or Windows asks which program to use, open **Settings** in Claude Desktop, go to
**Extensions**, then **Advanced settings**, click **Install Extension…** and choose the file.

## Step 5: Make your first app

1. Check that Docker Desktop is open.
2. Start a new chat in Claude Desktop and write, for example:

   > Use Appyard to make me a shopping list where I can tick things off.

3. Claude asks whether it may use Appyard. Allow it.
4. **The first time takes a few minutes**, because Appyard sets itself up. Claude may say that it is still busy. Just write
   "continue".
5. Claude asks a few short questions about the app. Not sure? Answer "defaults". See [The questions](#the-questions).
6. Claude gives you a link. Click it, and your app opens in your browser.

## The questions

Claude asks these before it makes a new app. The first answer is the default, and it is fine for most apps.

| Question | Answers |
|---|---|
| Does the app need something from the internet? | **No** · Yes, only from the services it needs. Claude names them first, for example a weather service |
| How big will the app be? | **Small** · Medium, for many pictures or files · Large, for heavy work |
| How often should Appyard back it up? | **Every day** · Every hour · Every week |
| Should the app ask for a password? | **No** · Yes |

You can change your mind later. Just tell Claude, for example "back up my shopping list every hour".

**If you choose a password:** the first time you open the app, a page asks you to think of one. Don't type it in the chat with Claude.
Write it down somewhere safe. If you forget it, ask Claude to let you choose a new one.

# Using your apps

Ask Claude in normal words, in the same chat or a new one:

| You want to | Write something like |
|---|---|
| Change an app | "Make the buttons in my shopping list bigger" |
| Find an app again | "Show me my Appyard apps" |
| Fix a problem | "My shopping list shows an error, please look at it" |
| Pause an app | "Stop my shopping list" |
| Change what you answered to the questions | "Put a password on my shopping list", or "Let my garden app use the weather service" |
| Remove an app | "Delete my shopping list" |
| Bring back a deleted app | "Bring back the shopping list I deleted" |
| Go back to an earlier moment | "Show me the backups of my shopping list", and then say which one you want |

Good to know:

- Your apps work while your computer is on and Docker Desktop is open.
- The links work only on your own computer. Sending one to a friend does not work.
- An app can use the internet only if you allowed it, and only the services you agreed to. Pictures, videos and maps from other websites
  don't show inside an app. Links to other websites work.
- Without a password, everyone who uses your computer can open your apps. The password keeps people out of the app. It does not
  lock the files on your computer, and Claude can still look at the app when you ask it for help.

## Backups

Appyard saves your apps by itself, with everything you entered in them: before and after every change, before deleting an app, and
once a day (or as often as you chose) while Claude Desktop and Docker Desktop are open. The backups are normal files in the folder **Appyard backups**, in
your home folder.

- When you go back to a backup, everything you entered after that moment is gone from the app. Appyard makes a backup first, so
  you can change your mind.
- The folder is on the same computer. Copy it to a USB stick or another computer now and then, in case yours breaks. On a new
  computer, put the folder in your home folder, set up Appyard, and ask Claude to bring back your apps.
- Older backups are cleaned up by themselves. Appyard keeps the newest 20 of each app and one a day for a month, but at most
  about 2 GB for each app. With hourly backups it keeps the newest 48, and with weekly ones it keeps them for three months.
- Backups are not encrypted, and a deleted app stays in the folder. To remove an app for good, delete its folder there too.

# If something goes wrong

| What you see | What to do |
|---|---|
| Claude says Docker is not installed or not running | Open Docker Desktop, wait a minute, and write "try again" |
| Claude says Appyard is being set up or is starting | Wait a minute and write "continue" |
| Claude writes code but does not make an app | Write "Use Appyard to create it". If Claude doesn't know Appyard, quit Claude Desktop completely, open it again and start a new chat |
| The link does not open in Safari on a Mac | Use Chrome or Firefox. Safari needs macOS 26 or newer for these links |
| Claude says that Docker is set to Windows containers | Right-click the Docker icon next to the clock, choose "Switch to Linux containers", and write "try again" |
| Claude says that another program uses a port | Close other programs you started, or restart the computer. Open Docker Desktop and write "try again" |
| The app asks for a password that you forgot | Ask Claude: "Let me choose a new password for my shopping list" |
| The link worked before but not now | Open Docker Desktop, wait a minute, and ask Claude to "check my app" |
| The setup did not work | Write "try again" once. If it fails again, copy what Claude says and send it to the person who gave you Appyard |

**Removing Appyard:** remove the extension in Claude Desktop's settings. Then open Docker Desktop, delete **appyard** under
**Containers**, and delete the two entries that start with **appyard** under **Volumes**. This also deletes all your apps.
Your backups stay in the folder **Appyard backups** until you delete it.
