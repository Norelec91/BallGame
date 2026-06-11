# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with this repository.

## Working Style

Before making any code change, explain what you are going to do and why. Do not act first and explain later.

## What This Is

Ball Game is a FastAPI microservice for a multiplayer space-strategy game: planets, ships, mining, terraforming, inventory, modules, economy, and combat.

Keep new endpoint names, response text, comments, docs, log messages, and migration strings consistent with the existing codebase style and terminology.

## Running

Install dependencies into the existing virtualenv when it is healthy:

```powershell
.\.venv\Scripts\pip install -r requirements.txt
```

Run the API microservice:

```powershell
python main.py
```

`main.py` starts `api.main:app` with Uvicorn as a single process.

Required environment:

- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_CHARSET` for MySQL/MariaDB, or a full `DATABASE_URL`.
- `API_HOST`, `API_PORT` for the microservice.
- `JWT_SECRET_KEY`, `JWT_ALGORITHM`, `JWT_EXPIRE_HOURS` for API auth.

See `.env.example` for the expected variables.

## Verification

There is no full test suite or linter yet. Verify changes with focused compile and import checks:

```powershell
python -m py_compile main.py
python -m py_compile api\main.py api\database.py api\scheduler.py
python -m py_compile api\endpoints\players.py api\endpoints\planets.py api\endpoints\ships.py api\endpoints\items.py
python -c "from api.main import app; print(len(app.routes))"
```

For database or migration changes, also run:

```powershell
python -c "from database import create_tables; create_tables(); print('create_tables OK')"
```

Use one-off `python -c "import ..."` smoke checks for modules touched by a change. If the local `.venv` is broken, use the available `python` executable and mention it in the final summary.

## Architecture

The project is a FastAPI microservice over shared game logic.

- `game/`: pure game logic and rules. Avoid opening or holding DB sessions here. Functions should take model objects or primitives and compute game state.
- `repositories/`: database access helpers. Functions take a SQLAlchemy `db` session and read/write ORM models.
- `api/`: FastAPI microservice layer. Routers live in `api/endpoints/`, Pydantic DTOs in `api/schemas/`, service functions in `api/services/`. The background tick lives in `api/services/tick_service.py` and is scheduled by `api/scheduler.py`.
- Top-level `models.py` and `database.py`: SQLAlchemy ORM, engine/session setup, and startup migrations.

Put new game-facing behavior in API endpoints and service functions, reusing `game/` rules and `repositories/` primitives.

## API Microservice

`api/main.py` defines the FastAPI app and includes routers for players, planets, ships, items, auth, notifications, and the ship/planet/module action routers.

Important API conventions:

- Put fixed routes such as `/by-name/{name}`, `/by-telegram/{telegram_id}`, and `/at-position/{x}/{y}/{z}` before dynamic `/{id}` routes.
- Use `api.database.get_db` as a FastAPI dependency. It yields one session per request and commits or rolls back around the request.
- Keep route handlers thin. Put query/update behavior in `api/services/`, and database primitives in `repositories/` when they are shared.
- Keep response/request models in `api/schemas/` and enable `from_attributes` for ORM-backed responses.
- Action services raise `HTTPException` for game-rule violations; endpoints stay thin and serialize the returned dataclass.

## Background Tick

`api/scheduler.py` runs `run_tick()` from `api/services/tick_service.py` every 30 seconds as an asyncio task started in the `api/main.py` lifespan. The DB-bound tick runs via `asyncio.to_thread` so it does not block the event loop.

The tick applies mining output, planet decay, robot factory production, ship movement/regeneration, and energy updates. Game progression is time-based: most resources accrue from `last_*_check` timestamps compared against `time.time()`, not from fixed per-tick increments.

Player-facing feedback is delivered by writing rows to the `notifications` table via `repositories/notifications.py`; clients read them through the notification endpoints. `reset_timestamps()` runs once at startup to avoid a large accrual backlog after a restart.

## Database And Migrations

`models.py` is the single source of truth for the schema. `create_tables()` in `database.py` calls `Base.metadata.create_all()`, which creates any missing tables and their indexes from the ORM models but **does not alter existing tables**. New tables therefore appear automatically; changes to a table that already exists (most commonly a new column) do not.

Those additive changes are handled by a tiny, forward-only migration runner in `migrations.py` (no Alembic): an ordered, idempotent `MIGRATIONS` list applied on top of `create_all()`, with a `schema_migrations` table tracking which ids have run so each applies at most once. `run_migrations()` runs automatically at startup right after `create_tables()` (`api/main.py`), and can be applied to an existing database without a restart via `python tools/migrate.py` (dry run by default; `--apply` to run pending ones).

Schema changes are still made by editing `models.py` first (the source of truth for a fresh database). When the change is an `ALTER` on an existing table, also append an idempotent migration — guard each step with `... IF NOT EXISTS` so it is a safe no-op on a freshly created database. PostgreSQL-only and forward-only; there are no downgrades. Keep constraints and indexes (partial unique indexes, check constraints, etc.) in each model's `__table_args__` so `create_all()` reproduces them on a fresh database.

The colored singleton ball items in `item_catalog` are pinned to fixed names by the `chk_items_singleton_names` check constraint in `models.py`; keep seeded/created item rows consistent with it.

Destructive one-off data repairs live in standalone scripts under `tools/` (e.g. `tools/rewire_galaxy.py`) and are gated behind `ALLOW_DESTRUCTIVE_SCHEMA_REPAIR`, which must be set to `1` before they write any changes.

Before applying any pending migration, `run_migrations()` writes a `pg_dump` snapshot to `backups/` (gitignored, the 10 most recent kept) so every schema change has a restore point. This runs once, only when migrations are actually pending, for both startup and `tools/migrate.py`. It **requires `pg_dump` on the host's PATH** (the PostgreSQL client tools): if the backup cannot be written it raises and **no migration runs**, so the deploy/startup fails until it is fixed. Set `SKIP_MIGRATION_BACKUP=1` to bypass the backup — needed for local dev without `pg_dump`, where startup would otherwise abort whenever a migration is pending.

## Push Notifications (Web FCM)

The webapp is a browser/PWA client; push is delivered via Firebase Cloud Messaging.

- `webapp/sw.js` is the PWA service worker: it caches static assets and handles
  background FCM messages.
- `webapp/firebase-sw-config.js` holds the public Firebase web-app config.
- The browser requests an FCM token and registers it via `POST /players/{id}/fcm-token`
  (`api/endpoints/notifications.py`); tokens are stored in `fcm_tokens`.
- The backend sends pushes with the Firebase Admin SDK in
  `api/services/push_service.py`, configured by the `FIREBASE_SERVICE_ACCOUNT_JSON`
  env var (or Application Default Credentials).

**API server URL** — `BALL_SERVER_URL` in `webapp/server-config.js` is empty for
same-origin hosting (URL derived from `window.location`); set it only when the API
is served from a different origin than the webapp.

## Webapp Space Map (Leaflet)

The in-game galaxy map (`webapp/app-map.js`) renders on **Leaflet**
(`webapp/vendor/leaflet/`, vendored 1.9.4, loaded as a classic script in
`index.html` so the `L` global is ready before the deferred modules). The galaxy is a
pure graph with no coordinates, so the map uses `L.CRS.Simple` and maps a layout point
`(x, y)` to `L.latLng(-y, x)`; `computeGraphLayout` mirrors `game/galaxy_layout.py`
exactly so drawn distances match the wired travel edges.

- **Three stacked layers** inside `#map-screen`: a screen-space starfield canvas
  (behind), the Leaflet map (`#map-leaflet`, transparent so the starfield shows), and a
  ship overlay canvas (`#map-ships`, on top, pointer-transparent).
- The **static graph** (edges, planets, nodes, shortest path) is a custom `L.Layer`
  whose canvas lives in Leaflet's overlay pane: Leaflet CSS-translates it during a pan
  (no redraw), and it reprojects/repaints — viewport-culled — only on zoom/move-end and
  on explicit `redraw()` (selection, path, owner/SSE, reload). This is the performance
  reason the map was moved off the old full-redraw canvas.
- The **ship layer** (own ship orbit/travel + dashed route, foreign ships, `🚀×N`
  clusters, selection ring) is redrawn every frame by the existing `requestAnimationFrame`
  loop via `drawShipsFrame`, projecting through the live Leaflet transform so markers
  track pan/zoom.
- `S.mapScale` is kept as a **derived mirror** of the Leaflet zoom (`2^zoom / u`, where
  `u` is px-per-game-unit at the whole-galaxy fit), so the existing zoom-gating
  thresholds (label/dot sizes, edge batching) are unchanged. `projectCanvas` is a thin
  wrapper over `map.latLngToContainerPoint`. Gestures (drag/pinch/wheel) are Leaflet's;
  taps go through `map.on('click')` → `handleMapPick`. Camera framing/save-restore use
  `setView` (`S.mapCamera` stores `{center, zoom}`); the onboarding camera lock disables
  Leaflet's handlers.
- Vendored Leaflet files are precached in `webapp/sw.js`; bump its `CACHE` version when
  the bundle changes so clients pick up the new assets.

## Telegram Announcer (Public Feed)

A one-way public feed that posts notable game events (new commanders, conquests,
combat outcomes) to a single Telegram channel/group. It runs inside the API
process and is modeled on the FCM push path: fire-and-forget in a daemon thread,
a no-op when unconfigured, and it never raises into the caller.

- `api/services/telegram_announce_service.py` sends the messages. `announce(db, text)`
  queues a post via `enqueue_after_commit`, so it only fires when the game action
  commits (and is dropped on rollback); delivery POSTs to the Telegram Bot API with
  the stdlib `urllib` (no extra dependency).
- Every announcement has a random flavor quote appended (message, blank line, quote),
  loaded once from `api/services/announcer_quotes.json` (ported from the former bot, so
  intentionally Italian); a missing or empty file is a silent no-op.
- `api/announcement_messages.py` holds the public, third-person message templates —
  the world-facing counterpart to the per-player strings in
  `api/notification_messages.py`.
- Event hooks live at the game-action sites in `api/services/` (registration in
  `auth_service.py`, conquests/claims in `planet_action_service.py`, ship combat in
  `ship_action_service.py`, novice-protection end in `combat_helpers.py`). Messages are
  sent as plain text so player-chosen planet/ship names cannot break formatting.
- Configured by `TELEGRAM_BOT_TOKEN` (from @BotFather) and `TELEGRAM_ANNOUNCE_CHAT_ID`
  (the target channel/group, e.g. `@myballgame` or a numeric `-100…` id). Both empty
  in `.env.example`; the feed stays off until both are set. High-frequency tick events
  (ship arrivals, deposit-full, planet decay) are intentionally not announced.
- **Language exception:** the announcement strings in `api/announcement_messages.py`
  are written in **Italian** — the project's only intentionally non-English
  user-facing text. Everything else (code, comments, docs, and the per-player
  notifications in `api/notification_messages.py`) stays in English.

## Telegram Conquister Minigame

`api/services/telegram_conquister_service.py` is a self-contained, Telegram-only
"king of the hill" minigame, fully **decoupled** from the game: no DB, no `Player`,
no economy. Players seize the throne by writing the trigger phrase (default
`We @TheConquister37`) in the group; whoever is dethroned banks one "palla" (point)
per second they reigned. Throne state and the leaderboard live in a small JSON text
file (`TELEGRAM_CONQUISTER_FILE`, default `conquister.json`, gitignored).

- Inbound messages are read by a long-polling `getUpdates` loop in a background
  daemon thread, started from the `api/main.py` lifespan. It runs only when
  `TELEGRAM_CONQUISTER_ENABLED` is truthy and `TELEGRAM_BOT_TOKEN` is set, and skips
  any backlog on startup so a stale claim is not replayed with the wrong timing.
- Commands: the trigger phrase claims the throne; `/classifica` prints the top scores
  (with a per-user counter of added quotes); `/addquote <text>` spends 1000 palle to
  add a flavor quote to the announcer pool (`announcer_quotes.json`, shared with the
  announcer); `/quotes [page]` lists the pool numbered; `/delquote <n|exact text>`
  removes one — owner only (`TELEGRAM_CONQUISTER_OWNER_ID`, default `0`);
  `/mappa` posts a PNG snapshot of the galaxy (60s per-chat cooldown).
- `/mappa` is rendered by `api/services/telegram_map_service.py`: galaxy state from
  a short-lived DB session (public visibility rules — hidden tutorial colonies and
  onboarding capitals excluded), geometry from `game/galaxy_layout.node_positions`,
  drawn with Pillow in the webapp map's overview style (same palette as
  `webapp/app-core.js`/`style.css`) plus a legend, and posted via `sendPhoto`. The
  poller itself stays DB-free; the map service owns the DB access.
- Requires the bot's **privacy mode OFF** (via @BotFather) so it can read normal
  group messages (the trigger is not a command or a mention). Reuses `TELEGRAM_BOT_TOKEN`.
- Like the announcer, the player-facing replies are intentionally in **Italian**.
  `PLACE`/`TRIGGER` are overridable via `TELEGRAM_CONQUISTER_PLACE` /
  `TELEGRAM_CONQUISTER_TRIGGER` if the group handle changes.
