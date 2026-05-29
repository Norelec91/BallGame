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

There is no migration framework such as Alembic. `create_tables()` in `database.py` is the schema-management path run on startup:

1. `Base.metadata.create_all()` creates missing tables.
2. Hand-written repair/migration helpers rename legacy tables, dedupe items, backfill data, and repair old rows.
3. `LEGACY_MIGRATIONS` applies ordered raw `ALTER`/`UPDATE` statements with ignorable MySQL error codes for already-applied migrations.

When changing `models.py`, also add the corresponding migration to `LEGACY_MIGRATIONS`. `create_all()` does not alter existing tables.

The canonical singleton resource item for `type="balls"` is named `Ball`. When changing item constraints or startup migrations, normalize old item rows before adding `chk_items_singleton_names`, because existing databases can contain legacy names or duplicate singleton items.

Destructive data repairs are gated behind `ALLOW_DESTRUCTIVE_SCHEMA_REPAIR`. Without it, conflicting data should raise at startup instead of mutating rows.

## Capacitor (Android)

The webapp is wrapped as a native Android app via Capacitor. The Android project lives in `android/`.

After any change to `webapp/` or `capacitor.config.json`, run:

```powershell
npx cap sync android
```

Then rebuild from Android Studio.

**API server URL** — set `BALL_SERVER_URL` in `webapp/server-config.js` before syncing:
- Local dev: `"http://alessandro-pc:8000"`
- Production: `"https://yourdomain.com"`

**HTTP vs HTTPS:**
- Local dev (HTTP): `android/app/src/main/AndroidManifest.xml` has `android:usesCleartextTraffic="true"` and `capacitor.config.json` has `"allowMixedContent": true`. Both must be reverted for production.
- Production (HTTPS): remove `usesCleartextTraffic` from the manifest and set `"allowMixedContent": false` in `capacitor.config.json`.

**Push notifications** — `@capacitor/push-notifications` handles FCM on Android natively. The `google-services.json` (from Firebase Console) must be present in `android/app/`. The app package name is `com.norelec.norelecbot` — this must match the Android app registered in Firebase.
