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

The tick applies mining output, robot factory production, ship movement/regeneration, and energy updates. Game progression is time-based: most resources accrue from `last_*_check` timestamps compared against `time.time()`, not from fixed per-tick increments.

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

## Webapp Space Map (three.js)

The in-game galaxy map renders on **three.js** (vendored r166, import-mapped as `three`);
Leaflet has been fully removed. The loose three.js/WebGL files (the GPU layer, served unbundled —
see "Svelte islands") live in **`webapp/stage/`**. The galaxy is a pure graph with no coordinates:
`webapp/lib/galaxy-layout.js` mirrors `game/galaxy_layout.node_positions` exactly (a pure leaf, now
bundled) so drawn distances match the wired travel edges.

- `webapp/stage/galaxy-scene.js` is the **imperative rendering island** — `createGalaxyScene(canvas,
  deps)` returning `redraw/frame/fit/setView/setInteractive/destroy`. An orthographic scene draws
  planets + nodes (one soft-dot `Points` cloud, owner colours), edges (a faint base + owner-coloured
  "territory" `LineSegments`), the shortest-path line, ships (one `InstancedMesh` of arrowheads + a
  dashed `LineDashedMaterial` route + selection rings), the player's waypoints (pulsing white rings,
  from `S.waypoints`; the selection ring replaces one on the selected node), and an **HTML-overlay
  label layer**.
  `getScale()` reproduces the old `S.mapScale` so the zoom-gating thresholds carry over.
- `webapp/stage/galaxy-controls.js` is a small custom 2D pan/zoom/inertia controller (no rotation).
- `webapp/lib/game-engine.js` is the **persistent engine** that owns the scene + render loop + camera:
  it feeds the scene from `S`/`_map` via a `getState` adapter and keeps camera save/restore
  (`S.mapCamera3`). `Map.svelte` is the thin HUD on top (selection panel, sensors), reading the live
  selection from `S.worldSelection` and plugging per-frame overlay updates into the engine via
  `onFrame`. The scene is deps-injected (no app imports), so the engine mounts it.
- **Dive:** zooming into a selected planet cross-fades to the 3D planet (`webapp/stage/planet-viewer.js`).
- `webapp/sw.js` fetches all app assets from the network with `cache: 'no-store'`, so changes are live on
  the next reload — **no `CACHE` version bump is needed** (the cache is an offline fallback only).

## Webapp Svelte islands (Vite build)

The frontend has been ported to **Svelte**, organised into three sibling layers under `webapp/`, in
dependency order (each imports *down*, never up):

1. **`webapp/svelte/`** — the UI: `.svelte` components, `main.js`, the `store.js` adapter, `actions/`,
   `stores/`. *(bundled)*
2. **`webapp/lib/`** — the framework-agnostic engine, shared state and leaf modules: `app-core` (the
   engine), `app-state`, `game-engine`, `map-logic`, `galaxy-layout`, and the leaves (see "module
   decomposition" below). *(bundled)*
3. **`webapp/stage/`** — the loose three.js/WebGL "stage" cluster: `webgl-stage`, `galaxy-scene`,
   `galaxy-controls`, `planet-viewer`. *(NOT bundled — served loose; see below)*

Layers 1–2 are built by **Vite** (toolchain + `vite.config.js` at the repo root) into a single
committed bundle `webapp/svelte-dist/ballgame-svelte.js`, loaded by `index.html` and served statically
by FastAPI — **there is no build step at deploy**.

**Reactivity conventions (avoid stale-view bugs).** Shared state lives behind `S` (the imperative facade
in `app-state.js`) AND a Svelte writable per key. In components, read live state from the **store**
(`const ship = sStore('ship')` → `$ship`), not `S.ship`: a bare `S.x` read in a `$:`/template is NOT a
reactive dependency, so the view goes stale. Derive view state with `$:` from `$stores`; never hand-set a
`let` from `S` in `load()` + handlers. Reading `S.x` at imperative call time (inside an event handler) is
fine. When you mutate state *through* `S`: a top-level assign (`S.ship = obj`) notifies; a **nested**
write (`S.ship.x = v`) only notifies for the deep-reactive object keys (`ship`/`player`/`currentPlanet`)
— for arrays (`planets`, …) call `touch('planets')` after, or use `mutateSilently` to
update silently on purpose. Server-side, change a planet's owner only via `publish_planet_ownership`
(`api/services/planet_events.py`) so the owner-change deltas are never forgotten.

- **After editing anything under `webapp/svelte/` or `webapp/lib/`, run `npm run build` and commit the
  regenerated `webapp/svelte-dist/ballgame-svelte.js`** — the bundle is the served artifact, so a change
  isn't live until it's rebuilt. `npm install` once; `node_modules/` is gitignored; `npm run dev`
  rebuilds on watch. Files under `webapp/stage/` are loose (not in the bundle): they take effect
  directly, no rebuild and no `sw.js` bump (the service worker serves everything network-first with
  `cache: 'no-store'`, so a reload always picks up the latest).
- `vite.config.js` keeps the **`webapp/stage/` cluster external** (`MAP_CLUSTER`, matched by basename)
  plus **`three`** (resolved by the index.html import map). The stage stays loose because
  `webgl-stage.js` is a singleton WebGL context shared between the bundle (which dynamic-imports
  `galaxy-scene` via the engine) and `planet-viewer.js` (loaded directly by `index.html`); bundling it
  would duplicate that context. Everything else — including `app-state` — is bundled.
- `webapp/svelte/store.js` wraps top-level `S` keys as Svelte readables over the `subscribe` shim
  (`sStore('ship')` → `$ship`). `Topbar.svelte` (the ship hull/energy in `#topbar-ship-status`) is
  the first island.

## Webapp module decomposition (Vue/Svelte-port prep)

These modules live in **`webapp/lib/`** — the non-UI layer, kept separate from the Svelte components in
`webapp/svelte/`. Only `webapp/lib/app-state.js` imports Svelte (`svelte/store`); everything else in
`lib/` is framework-agnostic and depends only on the `S` facade. The Svelte side imports *down* into
`lib/` (never the reverse), so the layering stays one-directional: `webapp/svelte/` (UI) →
`webapp/lib/` (engine + state) → `svelte/store` (npm).

Much of the former `app-core.js` god module has been split into **DOM-free leaf modules** (no app
imports): `app-state` (the reactive `S`/`RT` + `subscribe` shim — the single state swap point),
`projection`, `format`, `game-time`, `api`, `sse`, `palette`, `audio`, `game-enums`, `ball-utils`,
`inventory-format`, `stance`. `app-core.js` **imports and re-exports** them
so existing consumers import the same names unchanged, and the modules import straight into Svelte.
Where a leaf needs app/DOM glue (logout, token persistence, SSE reactions, GAME config) it's
**injected via a hooks setter** (`setApiHooks`/`setSseHooks`/`setAudioHooks`)
wired by `app-core.js` at init — keeping the module a leaf and the import graph acyclic.

## Telegram Announcer (Public Feed)

A one-way public feed that posts notable game events (new players, conquests,
combat outcomes) to a single Telegram channel/group. It runs inside the API
process and is modeled on the FCM push path: fire-and-forget in a daemon thread,
a no-op when unconfigured, and it never raises into the caller.

- `api/services/telegram_announce_service.py` sends the messages. `announce(db, text)`
  queues a post via `enqueue_after_commit`, so it only fires when the game action
  commits (and is dropped on rollback); delivery POSTs to the Telegram Bot API with
  the stdlib `urllib` (no extra dependency).
- Every announcement has a random flavor quote appended (message, blank line, quote),
  loaded once from `api/services/announcer_quotes.json` (ported from the former bot, so
  intentionally Italian); a missing or empty file is a silent no-op. The same pool is served
  publicly by `GET /api/quote` (`api/endpoints/quotes.py`; also `GET /quote` at the root, the former
  bot's path on this domain): `{"quote": "..."}`, or 404 when empty.
- `api/announcement_messages.py` holds the public, third-person message templates —
  the world-facing counterpart to the per-player strings in
  `api/notification_messages.py`.
- Event hooks live at the game-action sites in `api/services/` (registration in
  `auth_service.py`, conquests/claims in `planet_action_service.py`, ship combat in
  `ship_action_service.py`, novice-protection end in `combat_helpers.py`). Messages are
  sent as plain text so player-chosen planet/ship names cannot break formatting.
- **Quotes from the chats** (`api/services/quote_service.py`, the former bot's commands): the pool lives in the
  `quotes` table (seeded once from `announcer_quotes.json`). `/addquote <testo>` (IRC `!addquote`) adds one for a
  linked account, paying `QUOTE_COST` gray balls from a ship hold; `/quotes [pagina]` and `/delquote <numero|testo>`
  are for admins only (`QUOTE_ADMIN_TELEGRAM_IDS`, `QUOTE_ADMIN_IRC_NICKS`; IRC nicks must be NickServ-identified).
- Configured by `TELEGRAM_BOT_TOKEN` (from @BotFather) and `TELEGRAM_ANNOUNCE_CHAT_ID`
  (the target channel/group, e.g. `@myballgame` or a numeric `-100…` id). Both empty
  in `.env.example`; the feed stays off until both are set. High-frequency tick events
  (ship arrivals, deposit-full) are intentionally not announced.
- **Deploy change log:** every deploy stages the commit subjects since the previously live version
  (`/opt/ballgame/.deployed_rev`, written by `deploy/deploy.sh` on success) into `/opt/ballgame/.deploy_news`
  before the restart; at startup `api/services/deploy_news_service.py` posts it once through the
  announcer (template `deploy_changelog`, so Telegram and IRC) and deletes the file. Both files are
  kept out of rsync `--delete`. No Telegram secret lives on GitHub; staging never fails the deploy.
- **IRC mirror:** `dispatch_announcement` also says every announcement in an IRC channel via
  `api/services/irc_announce_service.py` (ported from the former bot, announce-only): one daemon
  thread, TLS, NickServ identify, auto-rejoin and reconnect with back-off, flood-limited, lines split
  at 400 bytes. Configured by `IRC_ANNOUNCE_ENABLED`, `IRC_SERVER`, `IRC_PORT`, `IRC_NICK`,
  `IRC_NICKSERV_PASSWORD`, `IRC_CHANNEL`; off unless enabled. The channel is bridged to the Telegram
  group by TeleIRC, so every IRC line starts with `IRC_NO_FORWARD_PREFIX` (default U+200B, which must
  equal TeleIRC's own) — otherwise the bridge would echo each announcement back to Telegram.
- **Language exception:** the announcement strings in `api/announcement_messages.py`
  are written in **Italian** — the project's only intentionally non-English
  user-facing text. Everything else (code, comments, docs, and the per-player
  notifications in `api/notification_messages.py`) stays in English.

## TheConquister37 (throne planet)

`api/services/conquister_planet_service.py` ports the former Telegram "king of the hill" into the galaxy as a
special planet named `TheConquister37` (constants `CONQUISTER_*` in `game/constants.py`).

- Created once at startup (`ensure_conquister_planet`, idempotent; its identity is re-pinned on every start):
  a normal generated node renamed `TheConquister37`, a level-5 **sanctuary** (no combat at the node) owned
  by the system player `CONQUISTER_PLAYER_ID` (-2, username `TheConquister37`), so it is never claimable,
  conquerable or handed out at registration. Terraform, species and the sanctuary toggle refuse it
  (`require_not_conquister`). The single-row `conquister_throne` table holds its node and current holder.
- **The throne is taken from the chats**, as in the old game: writing the trigger phrase (`We @TheConquister37`)
  in the Telegram group or the IRC channel calls `claim_from_chat` for the game account linked to the sender.
  It draws a random ball colour (`BALL_COLOR_WEIGHTS`) and brings the new holder's ship onto the planet at once
  (a voyage or charging jump is cancelled; where it was is kept in `conquister_throne.return_node_id`). The
  previous holder is paid what it earned (`CONQUISTER_BALLS_PER_SECOND` per second, into its ship's hold,
  capped by free space: the rest is lost), sent back to its `return_node_id` if its ship is still on the planet
  (a neighbour node if that is gone), and notified; it is announced publicly with the old bot's wording
  (`conquister_entered` / `conquister_kicked` in `api/announcement_messages.py`). Ships do not take the throne
  by stopping on the planet, and it is no longer a default waypoint (`ships.voyage_origin_node_id` is unused).
  A player under novice protection cannot take it (the chat gets a refusal); a protected holder is
  released at startup (`release_protected_holder`: paid, sent back, notified).
- **Chat accounts** (`api/services/chat_link_service.py`): the request starts in the chat, `/link <game username>`
  to the Telegram bot or `!link <game username>` on IRC. It stores a `chat_link_requests` row (15-minute TTL) and
  pushes a `chat_link_request` SSE event: the game shows a confirm/decline pop-up (`ChatLinkModal.svelte`, also
  listed in Profile), and only a confirmed request sets `players.telegram_user_id` / `players.irc_nick`. Profile
  can unlink either (`/auth/chat-links` endpoints). The IRC side (`irc_announce_service`) acts on a trigger or a
  link only after a WHOIS shows the nick identified with NickServ (numeric 307). The Telegram poller ignores
  messages from bots (the TeleIRC bridge), so a line relayed between the chats never counts twice.

## Telegram bot (TheConquister37 trigger)

`api/services/telegram_conquister_service.py` is the Telegram side of TheConquister37: the trigger phrase
(default `We @TheConquister37`) written in the group takes the game's throne for the sender's linked account,
and `/link <game username>` asks to link the sender to an account (see the TheConquister37 section above);
`/start` explains how. It answers nothing else.

- Inbound messages are read by a long-polling `getUpdates` loop in a background daemon thread, started from
  the `api/main.py` lifespan. It runs only when `TELEGRAM_CONQUISTER_ENABLED` is truthy and `TELEGRAM_BOT_TOKEN`
  is set (or the planet-chat bridge is configured: both share this single consumer), and it drains the whole
  backlog on startup so a stale trigger is not replayed.
- Requires the bot's **privacy mode OFF** (via @BotFather) so it can read normal group messages (the trigger
  is not a command or a mention). Reuses `TELEGRAM_BOT_TOKEN`. Messages from bots (TeleIRC) are ignored.
- Like the announcer, the player-facing replies are intentionally in **Italian**. `PLACE`/`TRIGGER` are
  overridable via `TELEGRAM_CONQUISTER_PLACE` / `TELEGRAM_CONQUISTER_TRIGGER` if the group handle changes; the
  IRC side uses the same `TRIGGER`.
