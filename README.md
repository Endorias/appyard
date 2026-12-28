# Appyard

Type what you want, and an AI agent builds it. The finished app runs in a container of its own, apart from the agent.
It works the same on a laptop and on a rented server, and needs only Docker.

"Appyard" is a working name.

## Start

You need [Docker](https://docs.docker.com/get-docker/) (Docker Desktop on a Mac or Windows) and a
[Claude API key](https://platform.claude.com/). In a terminal, in this folder:

```bash
./setup.sh
```

The first run takes a few minutes. It then prints the address, http://localhost:8080, and a password. On Windows, run it
inside WSL. If an app's link does not open in Safari, use Chrome or Firefox: they accept addresses ending in `.localhost`.

- Pause everything: `docker compose stop`. Continue: `docker compose start`.
- Change a setting: edit `.env`, then run `./setup.sh` again.
- Remove everything, **including all apps and their data**: `docker compose down -v`.

## How it works

```
prompt -> agent pod -> git push -> pipeline pod -> image -> app pod
          (Claude)     (history)   (packages)              (your app)
```

1. **Agent.** Each request starts a new pod with Claude Code in it. It clones the app's Git repository, makes the change,
   and pushes. Then the pod is deleted.
2. **Pipeline.** The push starts a second pod. It installs the npm packages and adds the code to a fixed base image. The app
   cannot change how it is packaged.
3. **App.** Kubernetes runs the image as its own pod. The old version keeps running until the new one answers. If the new one
   does not start, the agent gets the error and tries again, and the old version stays.

All of this runs in one small Kubernetes ([k3s](https://k3s.io)), which itself runs in one Docker container.

## What is kept apart

| | Claude's pod | Finished app |
|---|---|---|
| Your API key | No. A proxy outside the pod adds it | No |
| Internet | Only the npm registry and the model | None |
| Other apps, your computer, Kubernetes | Blocked | Blocked |
| Files | Its own Git repository | Its own `/data` folder |
| Rights | Normal user, no special rights | Normal user, no special rights, read-only files |

Each app may use up to 256 MB of memory and each build up to 2 GB. Change this in `.env`.

Know these limits:

- Containers share one Linux kernel. That is a weaker wall than a virtual machine. Use this with people you trust, not for
  anonymous users.
- The `appyard-k3s` container is privileged, because it runs Kubernetes. On a server, use a machine that does nothing else.
- Everyone who has the password can see, change and delete every app. There are no separate accounts yet.
- Anyone who can reach an app's address can open it.
- Apps cannot call outside services, such as a weather API.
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

Give people this folder without your `.env`. Each person runs their own copy with their own API key. Anthropic's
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
| `server/modelproxy.mjs`, `egress.mjs`, `gateway.mjs` | Key proxy, npm-only way out, front door for apps |
| `agent/`, `app/` | The agent's image and the base image for apps |
| `k8s/appyard.yaml` | Everything in Kubernetes, including the network rules |
