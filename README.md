# Chai & Chips — Teen Patti and Texas Hold'em

A real-time multiplayer card game with two games (Teen Patti and No-Limit Texas Hold'em), saved accounts,
chip wallets, hand history, stats, bots, private tables with invite codes, table chat, and voice/video at the table.

**Play chips only.** There is no real money: chips can't be bought, sold, won as prizes or cashed out.

## Layout

```
packages/
  engine/   Pure TypeScript rules: deck, shuffle (Web Crypto), hand rankings, Teen Patti and Hold'em hand state machines.
  server/   NestJS + Socket.IO game server, Postgres storage, bots. Also serves the built web app.
  web/      React + Vite client. Practice mode runs the server's own table code in the browser against bots.
```

## How it works

- **Authoritative server.** Every hand runs on the server (`packages/server/src/game/table.ts` on top of the engine).
  Clients send intents (`holdem:act`, `tp:act`, …) and get a personal snapshot back. A client only ever receives
  its own cards; other hands are sent only when shown at a showdown (or to both players after an accepted side show).
- **Chips.** Sitting down moves the buy-in from `users.chips` to a `seats` row in one transaction. Every finished hand
  saves all human stacks plus `hands` / `hand_players` rows in one transaction, and every movement is in `ledger`.
  If the server dies mid-hand, the next start returns each seat's last saved stack to the wallet (the hand is void).
- **Seamless play.** 20 s turn clock (check/fold or pack on timeout), two missed turns sit you out, seats survive
  disconnects (90 s grace between hands), reconnect resends the full state, auto top-up after a loss, bots fill
  empty seats on public tables, between-hand housekeeping is serialised per table so database writes never interleave.
- **Voice and video.** WebRTC mesh (each person connects to each other person, fine for a 5–9 seat table). The server
  only relays offers/answers/ICE candidates (`rtc:*` events). STUN is free; a TURN relay is optional (see below).
  The video each person sends drops in bitrate, frame rate and size as the call grows (350 kbps at up to 3 people,
  down to 110 kbps at 9) and drops further on a link short of bandwidth. Data saver stops incoming video
  (the others stop sending it); it starts on by itself when the browser reports Save-Data or a 2G/3G link.
  A failed connection retries with an ICE restart twice before the seat shows a warning.
- **Restarts:** every table (hand in progress and deck included) is saved to `table_state` after each change and
  with each finished hand. A new server answers health checks, then waits on a Postgres advisory lock until the
  old one has saved and let go, restores the tables, matches seats to the `seats` rows and refunds any seat no
  table holds.

### Teen Patti rules used

Boot from everyone, 3 cards face down, everyone starts blind. Blind bets 1× or 2× the stake; seen (chaal) bets 2× or 4×.
Stake follows the last bet and is capped at the chaal limit (32× boot). Show only with two players left (tie splits).
Side show with the previous seen player (lower hand packs, tie: asker packs). Pot limit 512× boot forces a show of
everyone left. Ranking: Trail › Pure sequence › Sequence › Color › Pair › High card; A‑K‑Q top sequence, A‑2‑3 second.
Minimum stack = pot limit + 2 × chaal limit + boot, so nobody can run out of chips inside a hand.

### Hold'em rules used

Button, SB/BB (heads-up: button is SB and acts first preflop), no-limit, full-raise rule (a short all-in does not
reopen betting for players who already acted), side pots by contribution level, odd chips to the first seat left of
the button, board runs out when betting is over.

## Run it locally

Needs Node 20+ and Postgres.

```bash
npm install
npm run build                      # engine, web, server
createdb cardgame                  # or point DATABASE_URL anywhere
JWT_SECRET=change-me npm start     # http://localhost:3000
```

Development with hot reload for the client: `npm run dev:server` in one terminal, `npm run dev:web` in another
(Vite on :5173 proxies `/api` and `/socket.io` to :3000).

## Tests

```bash
npm test
```

- Engine (44 tests): every category and tie-break for both games, exhaustive checks over all 2,598,960 five-card
  hands and all 22,100 three-card hands against the known counts, positions/blinds, min-raise and short all-in rules,
  side pots, split pots and odd chips, side show/show/pot limit, and 5,000 random hands per game checking that no
  chip is ever created or lost and no card is dealt twice.
- Server end to end (6 tests, needs Postgres; `TEST_DATABASE_URL`, default `postgres://postgres@localhost:5432/cardgame_test`):
  starts the real server, connects socket.io clients and plays dozens of 4-player Hold'em and 3-player Teen Patti hands,
  checks card privacy in every state and in history, chip conservation in the database, reconnect mid-hand, auto
  sit-out, bots, voice/video signalling, and a hard kill mid-hand followed by a restart.

## Settings (all optional; each has a fallback)

| Variable | Default | |
|---|---|---|
| `PORT` | 3000 | |
| `DATABASE_URL` | `postgres://postgres@localhost:5432/cardgame` | |
| `DATABASE_SSL` | false | set `true` if your Postgres needs TLS |
| `JWT_SECRET` | random per start (logins reset on restart) | **set this in production** |
| `STARTING_CHIPS` / `DAILY_BONUS` / `BROKE_THRESHOLD` | 50000 / 10000 / 2000 | |
| `TURN_SECONDS` / `SIDESHOW_SECONDS` / `BETWEEN_HANDS_MS` | 20 / 12 / 4000 | |
| `DISCONNECT_GRACE_MS` | 90000 | |
| `BOTS_ENABLED` | true | |
| `STUN_URLS` | Google public STUN | comma separated |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | none | any static TURN server |
| `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` | none | Cloudflare TURN (short-lived credentials fetched by the server) |
| `METERED_DOMAIN`, `METERED_API_KEY` | none | Metered.ca TURN (credentials fetched by the server) |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | 20 on Railway | time the old server gets to save its tables during a deploy |

## Deploy (Railway)

`railway.json` + `Dockerfile` build one service that serves the API, the websocket and the web app on one URL.
Add a Postgres database to the project and set `DATABASE_URL` (Railway's reference variable) and `JWT_SECRET`.
Keep one replica: table state lives in the server process (scaling out would need a Redis socket adapter and
sticky tables).

## Known limits

- One server process holds the live tables; a restart voids hands in progress (chips are refunded) and closes private tables.
- WebRTC mesh suits up to about 6 people on video; beyond that an SFU would be the next step.
- Camera and microphone need HTTPS (Railway gives that) or localhost.
