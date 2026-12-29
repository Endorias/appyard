# Appyard for developers

How to run, change and move Appyard. If you only want to use it, follow the [README](README.md).

Appyard needs only Docker, and works the same on a laptop and on a rented server. The finished app runs in a container of its
own, apart from the AI that wrote it.

## Get the code

```bash
git clone https://github.com/Endorias/appyard
cd appyard
```

The repository is private, so sign in to GitHub first, for example with [GitHub Desktop](https://desktop.github.com/) or
`gh auth login`.

## The Claude Desktop extension

The extension sets up Appyard on the computer by itself, in `~/.appyard`. Removing the extension does not remove the apps.

### Backups

The extension also saves the apps to `~/Appyard backups/APP-ID/`, before and after every change, before deleting or restoring an app,
and once a day while it runs, or every hour or week if that was chosen for the app. Each backup is one `.tar.gz` with `app.json`, `code/`, `data/` and `history.bundle` (the app's Git
history). Unpacking one by hand works without Appyard.

- Copying happens in a short-lived container without a network, which reaches only that one app's folder (`server/backup.mjs`).
  This needs Docker 26 or newer.
- SQLite databases are copied so that the copy is consistent, also while the app writes to them.
- This is only for an Appyard on the same computer. On a server, use `move.sh pack` for now.
- Deleting an app on Appyard's own page does not make a last backup.

### Settings of an app

`setup_questions` gives Claude the questions to ask before it calls `create_app`, and `change_app_settings` changes the answers later.
The questions are in `desktop/src/questions.mjs`, and `server/settings.mjs` checks the answers.

- **Why Claude asks, and not the extension:** MCP has forms for this (elicitation), but in December 2026 Claude Desktop does not show
  them [for extensions](https://github.com/anthropics/claude-code/issues/114333). Claude uses clickable answers if it has a tool for
  that, and a numbered list otherwise.
- **Internet:** the app's pod gets a network rule to the way out (`server/egress.mjs`, port 3129) and `HTTPS_PROXY`. For every
  connection, the way out asks the studio whether this app may reach that address, so taking an address away works at once. It allows
  only HTTPS on port 443, over IPv4, and refuses names that point to a private address. `fetch` and `node:https` use the proxy by
  themselves.
- **Size:** `APP_MEMORY`, `APP_MEMORY_MEDIUM` and `APP_MEMORY_LARGE` in `.env`.
- **Password:** the gateway asks the studio before it lets a visitor through. The person chooses the password at the link that Claude
  gives. Appyard keeps only a hash. Backups contain the settings but not the password, so a deleted app that comes back asks for a new one.
- Apps made on Appyard's own page get the defaults.

### Changing the extension

After changing the code, rebuild it with `cd desktop && npm install && npm run build`, and commit the new `appyard.mcpb`.
Raise the version in `server/package.json` as well: the extension updates an installed Appyard only when the version is newer.

`desktop/test/smoke.mjs` tests the packed extension from an empty computer to a working app. To run it on a real Windows
machine, start the **Windows** workflow under **Actions** on GitHub, or push to the branch `windows-test`.

## Start with Appyard's own page

This way, an agent inside Appyard does the work, and you type requests on a web page. You need
[Docker](https://docs.docker.com/get-docker/) and a [Claude API key](https://platform.claude.com/), which is billed separately.
In a terminal, in this folder:

```bash
./setup.sh
```

It prints the address, http://localhost:8080, and a password. On Windows, run it inside WSL.

- Pause everything: `docker compose stop`. Continue: `docker compose start`.
- Change a setting: edit `.env`, then run `./setup.sh` again.
- Remove everything, **including all apps and their data**: `docker compose down -v`.

If the extension set up Appyard, run these commands in `~/.appyard`.

## How it works

```
Claude Desktop ------> git commit -> pipeline pod -> image -> app pod
prompt -> agent pod ->  (history)     (packages)              (your app)
```

With Claude Desktop, Claude writes the files in the chat and the extension hands them to Appyard, which commits them. The code
never runs on your computer outside its own container. With Appyard's page, the agent does the writing:

1. **Agent.** Each request starts a new pod with Claude Code in it. It clones the app's Git repository, makes the change,
   and pushes. Then the pod is deleted.
2. **Pipeline.** The push starts a second pod. It installs the npm packages and adds the code to a fixed base image. The app
   cannot change how it is packaged.
3. **App.** Kubernetes runs the image as its own pod. The old version keeps running until the new one answers. If the new one
   does not start, the agent gets the error and tries again, and the old version stays.

All of this runs in one small Kubernetes ([k3s](https://k3s.io)), which itself runs in one Docker container.

## What is kept apart

| | Agent's pod | Finished app |
|---|---|---|
| Your API key | No. A proxy outside the pod adds it | No |
| Internet | Only the npm registry and the model | None, or only the addresses its owner allowed |
| Other apps, your computer, Kubernetes | Blocked | Blocked |
| Files | Its own Git repository | Its own `/data` folder |
| Rights | Normal user, no special rights | Normal user, no special rights, read-only files |

Each app may use up to 256 MB of memory (512 MB or 1 GB if chosen) and each build up to 2 GB. Change this in `.env`.

Know these limits:

- The Claude Desktop extension itself runs on your computer with your rights, because it has to start Docker. It only passes
  files along and never runs app code. Claude does read what an app answers when it checks the app.
- Containers share one Linux kernel. That is a weaker wall than a virtual machine. Use this with people you trust, not for
  anonymous users.
- The `appyard-k3s` container is privileged, because it runs Kubernetes. On a server, use a machine that does nothing else.
- Everyone who has the password can see, change and delete every app. There are no separate accounts yet.
- Anyone who can reach an app's address can open it, unless it has a password. All visitors of an app share one password.
- An app's page cannot load from or send to other sites, not even the allowed ones: the gateway adds a Content-Security-Policy that the
  app cannot loosen. It does not stop a link or redirect to another site.
- Apps run in the time zone of the computer that ran the setup, or `TIME_ZONE` in `.env`. After moving to another time zone, run the
  setup again.
- There is no separate safe place yet for the keys of outside services. An app keeps them with its other data, so they are also in its backups.
- Apps are Node.js or plain web pages.
- Images of old versions are not cleaned up yet.

## Move to a server

Rent a Linux server with at least 2 cores and 4 GB of memory (8 GB is more comfortable) and install Docker on it.

```bash
./move.sh pack appyard.tgz                 # on the laptop
scp -r . appyard.tgz you@server:appyard    # copy this folder and the file
# on the server, in the copied folder:
rm .env && ./move.sh unpack appyard.tgz && ./setup.sh
```

Your apps, their data and their history come along. The images are rebuilt, so moving from a Mac to an Intel server works.
Delete `appyard.tgz` afterwards: it contains your API key.

To open it from your laptop, use an SSH tunnel. Nothing is exposed to the internet this way:

```bash
ssh -L 8080:localhost:8080 -L 8081:localhost:8081 you@server
```

To give other people a public address you need a domain and an HTTPS reverse proxy. That is not included yet. Do not open
ports 8080 and 8081 to the internet without it.

## Share it

Give people `appyard.mcpb`, or this folder without your `.env`. Each person runs their own copy with their own Claude account
or API key. Anthropic's
[terms](https://code.claude.com/docs/en/legal-and-compliance) do not allow paying for or reselling Claude use to others.

## Other models

Set `MODEL_BASE_URL` in `.env` to any service that speaks the Anthropic Messages API, for example a LiteLLM gateway in front
of another model. To use a different coding agent, replace the `claude` command in `agent/build.sh`.

## Parts

| Path | What it is |
|---|---|
| `server/studio.mjs`, `studio.html` | The page, and the steps from prompt to app |
| `server/deploy.mjs`, `kube.mjs` | The pods for the agent, the pipeline and the apps |
| `server/git.mjs`, `hooks/` | Git, and the hook that starts the pipeline |
| `server/pipeline/` | Install, package, publish |
| `server/modelproxy.mjs`, `egress.mjs`, `gateway.mjs` | Key proxy, way out to allowed addresses, front door for apps |
| `server/settings.mjs` | What can be chosen for each app, and its password |
| `server/files.mjs` | Commits the files that come from Claude Desktop |
| `install/` | The setup that `setup.sh` and the extension share |
| `desktop/` | The Claude Desktop extension |
| `agent/`, `app/` | The agent's image and the base image for apps |
| `k8s/appyard.yaml` | Everything in Kubernetes, including the network rules |
