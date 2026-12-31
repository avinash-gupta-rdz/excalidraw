# Self-hosted Excalidraw with saved designs

Excalidraw with accounts, and any number of designs in folders, stored on your own machine.

## Put it online

You need a machine with Docker, and a domain (or subdomain) whose DNS record points to it. Ports 80 and 443 have to reach the machine; at home, forward them in your router.

```bash
cd self-hosted
cp .env.example .env        # then set DOMAIN in it
docker compose up -d --build
docker compose logs app     # shows the link to create your account
```

The link in the log creates the administrator, and works once. There is no public sign-up: invite others under your name → _Account and people_.

With Cloudflare's proxy in front, set its SSL/TLS mode to _Full (strict)_. _Flexible_ redirects forever.

## Designs

- Saved within about a second of a change. The status is at the top right of the editor.
- Each account sees only its own designs. _Share_ makes a link that lets anyone view one design; it can be turned off.
- Deleted designs stay in the trash until deleted there. Deleting a folder moves what's in it up a level.
- If a design was changed in another tab or on another device, nothing is overwritten: you're asked whether to keep yours as a copy.
- Changes made offline are kept in the browser, and saved once the server is back.
- The shape library stays in each browser. Live collaboration, AI and excalidraw.com's share links are left out, as they use Excalidraw's servers.

## Backups

Everything is in one SQLite database. The server copies it once a day into `backups` in its volume, and keeps 7 copies. They're on the same disk, so **copy them to another machine regularly**:

```bash
docker compose cp app:/data/backups ./data/
```

To restore one:

```bash
docker compose stop app
docker compose run --rm --no-deps app sh -c \
  'rm -f /data/designs.db-wal /data/designs.db-shm && cp /data/backups/designs-2026-01-31.db /data/designs.db'
docker compose start app
```

`docker compose down -v` deletes the designs with their volume. Without `-v` they stay.

## Update, or get back in

```bash
docker compose up -d --build                                  # after pulling changes
docker compose exec app node /srv/server/main.mjs reset-link NAME   # forgotten password
```

## Run it without Docker

```bash
pnpm install
VITE_APP_SELF_HOSTED=true pnpm build:app:docker
node self-hosted/server/main.mjs    # http://localhost:3010
```

The variables it reads are at the top of `server/main.mjs`. `PUBLIC_URL` has to be the exact address people use. Set `TRUST_PROXY=true` only behind a reverse proxy that sets `X-Forwarded-For` itself.

To develop the app, run `API_ONLY=true PUBLIC_URL=http://localhost:3001 node self-hosted/server/main.mjs` next to `VITE_APP_SELF_HOSTED=true pnpm start`.

## Code

- `server/`: the server. It uses nothing but Node.js.
- `../excalidraw-app/self-hosted/`: the app, in place of `../excalidraw-app/App.tsx`.
- `../scripts/selfHostedPlugin.ts`: makes Vite build that one.

Checks:

```bash
node --test self-hosted/server/check.mjs    # the server
node self-hosted/check-app.mjs              # the built app, in a browser
```
