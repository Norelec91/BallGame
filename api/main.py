"""FastAPI microservice entry point."""
import logging
import os
from contextlib import asynccontextmanager

from fastapi import APIRouter, Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from dotenv import load_dotenv
from starlette.types import Scope

load_dotenv()


class NoCacheStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
        return response

from api.endpoints import players, planets, ships, items, nodes, galaxy, titles, waypoints
from api.endpoints import auth, notifications, ship_actions, planet_actions, module_actions, events
from api.endpoints import chat as chat_ep
from api.endpoints import config as config_ep
from api.endpoints import quotes as quotes_ep
from api.endpoints import factions as factions_ep
from api.endpoints import terminal as terminal_ep
from api.services.rate_limit import action_rate_limit, auth_rate_limit

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)


def _cors_origins() -> list[str]:
    raw = os.getenv("CORS_ALLOW_ORIGINS", "").strip()
    if not raw:
        return []
    origins = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    if "*" in origins:
        raise RuntimeError("CORS_ALLOW_ORIGINS cannot include '*'")
    return origins


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: create tables if needed
    import asyncio
    from database import create_tables
    from migrations import run_migrations
    from api.scheduler import start_scheduler
    from api.services.tick_service import reset_timestamps
    from api.sse_bus import set_loop
    from api.services.telegram_conquister_service import start as start_conquister, stop as stop_conquister
    from api.services import deploy_news_service, irc_announce_service
    from game.galaxy_generation import ensure_npc_players, ensure_free_planet_buffer

    set_loop(asyncio.get_running_loop())
    create_tables()
    # create_all() only adds missing tables; apply forward-only migrations for changes to
    # existing tables (e.g. new columns) that it cannot make.
    run_migrations()
    logger.info("Database tables ready")
    reset_timestamps()
    # Ensure each NPC's Player row exists and its surviving planets have defenders, then top up the
    # unclaimed pool to PLANETS_PER_PLAYER colonizable planets per player. NPC planets are no
    # longer seeded, so neither call mints a galactic core; node ids just grow outward on demand.
    ensure_npc_players()
    ensure_free_planet_buffer()
    from api.services.conquister_planet_service import ensure_conquister_planet
    ensure_conquister_planet()   # TheConquister37: the throne planet (created once, identity pinned)
    from api.services.quote_service import ensure_seeded
    ensure_seeded()   # the quotes table starts from the former bot's collection
    logger.info("Galaxy ready")
    if os.path.isdir(_webapp_dir):
        from api.services.client_constants_check import check_client_constants
        mismatches = check_client_constants(_webapp_dir)
        if mismatches:
            logger.warning(
                "Client/backend cost mismatch — players may see costs the server does not charge:\n  %s",
                "\n  ".join(mismatches),
            )
    tick_task = start_scheduler()
    logger.info("Background tick scheduler started")
    start_conquister()
    irc_announce_service.start()
    deploy_news_service.announce_pending()   # the change log staged by the deploy, once
    yield
    # Shutdown
    tick_task.cancel()
    stop_conquister()
    irc_announce_service.stop()
    logger.info("Shutting down API")


app = FastAPI(
    title="Ball Game API",
    description="REST microservice for the Ball Game",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/api/docs",
    redoc_url="/api/redoc",
    openapi_url="/api/openapi.json",
)

cors_origins = _cors_origins()

# CORS middleware. Same-origin web/PWA mode needs no cross-origin access; deployments
# with a separate web origin must opt in via CORS_ALLOW_ORIGINS.
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=bool(cors_origins),
    allow_methods=["*"],
    allow_headers=["*"],
    # Expose the sliding-renewal token header (and Date, used for client clock sync) so the
    # webapp can read them when the API is served from a separate origin.
    expose_headers=["X-Auth-Token", "Date"],
)

# Gzip responses (the browser sends Accept-Encoding: gzip and decompresses transparently). The big win
# is the full-galaxy /galaxy/graph payload — JSON text compresses ~5-10x, so the one-time map download
# at scale drops from many MB to a fraction. minimum_size skips tiny responses where it isn't worth it.
app.add_middleware(GZipMiddleware, minimum_size=1024)

# All HTTP API lives under /api so the webapp can own the site root.
api_router = APIRouter(prefix="/api")
api_router.include_router(players.router)
api_router.include_router(planets.router)
api_router.include_router(ships.router)
api_router.include_router(items.router)
api_router.include_router(nodes.router)
api_router.include_router(galaxy.router)
api_router.include_router(titles.router)
api_router.include_router(waypoints.router)
api_router.include_router(auth.router, dependencies=[Depends(auth_rate_limit)])
api_router.include_router(notifications.router)
# Mutating game actions are rate-limited per player (reads in these routers pass free).
api_router.include_router(ship_actions.router, dependencies=[Depends(action_rate_limit)])
api_router.include_router(planet_actions.router, dependencies=[Depends(action_rate_limit)])
api_router.include_router(module_actions.router, dependencies=[Depends(action_rate_limit)])
api_router.include_router(events.router)
api_router.include_router(chat_ep.router, dependencies=[Depends(action_rate_limit)])
api_router.include_router(factions_ep.router, dependencies=[Depends(action_rate_limit)])
# Terminal API serves both the JWT chat-view poll and the token-authenticated external service;
# the external routes have no player context, so the per-player action rate limit can't apply here.
api_router.include_router(terminal_ep.router)
api_router.include_router(config_ep.router)
api_router.include_router(quotes_ep.router)
app.include_router(api_router)
# Also at the site root (GET /quote), the path the former norelecbot served on this same domain,
# so existing callers keep working. Kept out of the OpenAPI schema: /api/quote is the canonical one.
app.include_router(quotes_ep.router, include_in_schema=False)

_webapp_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "webapp")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    path = os.path.join(_webapp_dir, "icons", "icon-192.png")
    return FileResponse(path) if os.path.exists(path) else Response(status_code=204)


@app.get("/sw.js", include_in_schema=False)
def service_worker():
    return FileResponse(os.path.join(_webapp_dir, "sw.js"), media_type="application/javascript")


@app.get("/manifest.json", include_in_schema=False)
def manifest():
    return FileResponse(os.path.join(_webapp_dir, "manifest.json"), media_type="application/json")


@app.get("/health")
def health_check():
    """Health-check endpoint."""
    return {"status": "ok"}


# Serve the webapp at the site root. Mounted LAST so the explicit routes above and
# the /api router take precedence over this catch-all static mount.
if os.path.isdir(_webapp_dir):
    app.mount("/", NoCacheStaticFiles(directory=_webapp_dir, html=True), name="webapp")


if __name__ == "__main__":
    import uvicorn
    host = os.getenv("API_HOST", "0.0.0.0")
    port = int(os.getenv("API_PORT", 8000))
    uvicorn.run(app, host=host, port=port)
