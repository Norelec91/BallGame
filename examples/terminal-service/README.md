# Example terminal service (external)

A minimal, dependency-free Python service that connects to a **terminal item** in
Ball Game. It implements a "guess the number" minigame to show the full contract.

Players reach your service by **Using** the terminal item from their ship hold,
which opens a chat view. The game never calls you — your service **polls** the
game's external API, authenticated by the per-terminal token.

## How it works

```
Player ──Use item──▶ Terminal chat view
   │ types a guess
   ▼
 Game DB (messages: in / out)
   ▲
   │ this service polls with X-Terminal-Token
guess_game.py  (GET inbound 'in'  →  POST reply 'out')
```

## Get a token

1. In the game, open the **Forge** (craft view).
2. **CREATE USABLE ITEM**: give it a name (costs purple balls) — or open
   **MY TERMINALS** for an item you already own.
3. Copy the connection token (`trm_…`). Keep it **server-side** — anyone with it
   can read/write every conversation on that terminal.

## Run

```bash
BALL_BASE_URL=https://your-game-host \
TERMINAL_TOKEN=trm_xxxxxxxx \
python guess_game.py
```

`BALL_BASE_URL` defaults to `http://localhost:8000`.

Then, in the game, **Use** the terminal item and start typing.

## The contract (two endpoints, base path `/api`)

Both require the header `X-Terminal-Token: trm_…`.

- **Read player input** — `GET /api/terminal/external/messages?after=<id>`
  → `{ "messages": [ { "id", "session_token", "text", "created_at" } ], "count" }`
  - `after` is your **cursor**: start at `0`, then pass the highest `id` seen.
  - `session_token` identifies which player's conversation to answer.
- **Send a reply** — `POST /api/terminal/external/messages`
  body `{ "session_token": "ses_…", "text": "…" }` (text max 500 chars).

## Notes

- **Per-player state**: key your game state on `session_token` (one conversation
  per player). `guess_game.py` keeps one running game per session.
- **Persist the cursor** in a real service so a restart doesn't reprocess old
  messages (this example keeps it in memory).
- **Token rotation**: if you rotate the token in the Forge, the old one returns
  `401` — update `TERMINAL_TOKEN`.
- **Be gentle**: poll around once per second; the in-game chat polls ~every 1.5s.
