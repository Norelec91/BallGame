"""In-process scheduler for the background tick.

Runs run_tick() every TICK_INTERVAL_SECONDS as an asyncio task started by the
api/main.py lifespan. The tick does synchronous DB work, so it runs in a worker
thread to avoid blocking the event loop.
"""
import asyncio
import logging

from api.services.tick_service import run_tick

logger = logging.getLogger(__name__)

TICK_INTERVAL_SECONDS = 30


async def _tick_loop():
    while True:
        try:
            await asyncio.sleep(TICK_INTERVAL_SECONDS)
            await asyncio.to_thread(run_tick)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Background tick failed")


def start_scheduler() -> asyncio.Task:
    """Start the background tick loop and return its task."""
    return asyncio.create_task(_tick_loop())
