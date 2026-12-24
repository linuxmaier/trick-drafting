# Gleaners

A trick-drafting card game for 3–4 players, playable in any browser. Phones work best. One person starts a room, everyone else joins with a 4-letter code or by scanning a QR code. No accounts, no installs, no app store.

<p>
  <img src="docs/screenshots/home.png" width="190" alt="Home screen">
  <img src="docs/screenshots/lobby.png" width="190" alt="Lobby with room code and QR code">
  <img src="docs/screenshots/pick.png" width="190" alt="Picking a card from the trick">
  <img src="docs/screenshots/hand-end.png" width="190" alt="End-of-hand scores">
</p>

**The game in one line:** every trick is a tiny draft. The winner picks first, but the *lowest* card picks second, and you score sets of matching ranks. Full rules are in [RULES.md](RULES.md) and in the app's **?** button.

**Live at <https://trick-drafting.barmai.us>.** Every push to `main` is tested, published to `ghcr.io/linuxmaier/trick-drafting`, and deployed through [linuxmaier/home-server](https://github.com/linuxmaier/home-server) by the Release workflow (`.github/workflows/release.yml`). See *Releases* below.

## Run it on a home server

### Docker (recommended)

```bash
git clone https://github.com/linuxmaier/trick-drafting.git
cd trick-drafting
docker compose up -d --build
```

Open `http://<server-ip>:3000` on any device on your network. That's it.

### Plain Node.js (20 or newer)

```bash
npm ci --omit=dev
PORT=3000 npm start
```

To keep it running without Docker, use a systemd unit or `pm2 start server/index.js --name gleaners`.

### Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to bind |
| `PUBLIC_URL` | *(from the request)* | The address the lobby QR code points to. Set it when players reach the server by a different name than the host's browser uses, e.g. behind a reverse proxy: `https://cards.example.com` |
| `ROOM_CREATE_LIMIT` | `10` | New rooms one address may start per `ROOM_CREATE_WINDOW_MS` (default 10 minutes) |
| `EVENTS_PER_SECOND` | `20` | Messages one browser may send per second before it's told to slow down |
| `CONNECTIONS_PER_ADDRESS` | `40` | Open connections allowed from one address |
| `MAX_ROOMS` | `300` | Rooms the server holds at once |

The limits matter when the game is on the open internet. Behind Cloudflare the player's address comes from `CF-Connecting-IP`, otherwise from `X-Forwarded-For` or the connection itself. A household behind one router shares an address, so the defaults are generous.

## Letting friends join from outside your network

On the same Wi-Fi, nothing extra is needed. For remote players, pick one:

- **Tailscale (easiest, private):** install it on the server and on each player's phone, then use the server's Tailscale address. Nothing is exposed to the internet.
- **Reverse proxy with HTTPS:** point a subdomain at your home server and proxy it to port 3000. The game uses WebSockets, so the proxy must pass the upgrade headers through.

**Caddy** (handles HTTPS and WebSockets automatically):

```
cards.example.com {
    reverse_proxy localhost:3000
}
```

**nginx:**

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1h;
}
```

Then set `PUBLIC_URL=https://cards.example.com` so the QR code uses the public address.

## How playing works

- **Starting:** whoever taps *Start a new room* becomes the host. They see the room code and a QR code, can add **Easy** or **Hard** bots to fill seats, choose a **Full** game (everyone deals once) or a **Short** one (2 hands), and turn on the **Hidden Harvest** variant.
- **Joining:** type the code, open the shared link, or scan the QR code. Duplicate names get a number added.
- **Your turn:** tap a card to select it, then tap it again or press *Play*. When picking from the trick, each card shows what it would do to your score (+2, −1…).
- **Phones sleeping / reloads:** each browser remembers its seat, so reopening the page puts you straight back in your seat, with your hand intact.
- **Someone walks away:** if a player is disconnected for 30 seconds on their turn, a bot plays for them until they come back. Leaving the room mid-game hands their seat to a bot for good.
- **Joining late:** a newcomer can take over a bot's seat in a game that has already started.
- **Between hands:** everyone taps *Ready*. The host can skip waiting. After the game, the host can start a rematch with the same table.

The host role moves to another player automatically if the host disconnects.

## How it's built

- **Server:** Node.js, Express and Socket.IO. The server holds the whole game and sends each player only what they're allowed to see (their own hand, everyone's face-up hauls, the trick). Clients can't cheat by inspecting traffic.
- **Client:** one page of plain HTML, CSS and JavaScript in `public/`, with no build step.
- **Storage:** none. Rooms live in memory and are cleaned up 20 minutes after the last person leaves, or after 12 hours idle. Restarting the server ends any games in progress.
- **Bots:** `server/bots.js`. *Hard* bots use the lookahead strategy that won the balance simulations; *Easy* bots win cheaply when they can and otherwise duck.

```
server/
  game.js     rules engine (pure, no I/O)
  bots.js     bot strategies
  rooms.js    room codes, seats, hosts, reconnects, per-player views
  index.js    HTTP + WebSocket server, QR codes, health check
public/       browser client
test/         engine tests and a full socket playthrough
tools/simulator/   Python balance simulator used to tune the rules
```

## Releases

`.github/workflows/release.yml` runs the tests on every pull request and push. On `main` it then:

1. builds the image and pushes it to GHCR, tagged `main` and with the commit SHA (the run summary shows the digest);
2. opens a PR in home-server pinning that digest in `apps/trick-drafting/compose.yml`, merges it once home-server's CI passes, and waits for home-server's Deploy to finish.

Step 2 acts as the `home-server-release` GitHub App and needs, once:

- a `home-server-release` environment in this repo, limited to the `main` branch, holding the secret `HOME_SERVER_APP_PRIVATE_KEY`;
- the repository variable `HOME_SERVER_APP_CLIENT_ID`.

Until the variable is set, the workflow still publishes the image but skips the deploy. Anyone who can push to `main` here can reach that key, which can push to home-server, so read home-server's ADR 0013 before adding collaborators.

## Development

```bash
npm install
npm run dev     # restarts on file changes, http://localhost:3000
npm test        # rules, bots, and full multiplayer games over sockets
```

`GET /healthz` returns `{"ok":true,"rooms":N}` for uptime monitors.

## License

MIT
