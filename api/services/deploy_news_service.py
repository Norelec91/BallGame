"""Announce a deploy's change log once, when the new version starts.

The deploy workflow (.github/workflows/deploy.yml) writes `.deploy_news` in the app directory just
before the restart: the short revision on the first line, then one commit subject per line (the
commits since the previously live version). At startup the API posts it through the public
announcer, so it reaches both Telegram and IRC, then deletes the file so a later restart does not
repeat it. Missing file = nothing to say.
"""
import logging
import os
import threading

from api.announcement_messages import deploy_changelog
from api.services import irc_announce_service
from api.services.telegram_announce_service import dispatch_announcement

logger = logging.getLogger(__name__)

NEWS_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".deploy_news")
# How long to wait for the IRC announcer to join its channel, so the news reaches IRC too.
_IRC_WAIT_SECONDS = 30


def _announce() -> None:
    try:
        with open(NEWS_FILE, encoding="utf-8") as fh:
            lines = [line.strip() for line in fh.read().splitlines()]
        os.remove(NEWS_FILE)   # first, so a failure below can never make it repeat
    except FileNotFoundError:
        return
    except Exception as exc:
        logger.warning("Deploy news unreadable: %s", exc)
        return
    rev = lines[0] if lines else "?"
    changes = [line for line in lines[1:] if line]
    if not changes:
        return
    if irc_announce_service.is_configured() and not irc_announce_service.wait_joined(_IRC_WAIT_SECONDS):
        logger.warning("Deploy news: IRC not joined after %ss, announcing on Telegram only", _IRC_WAIT_SECONDS)
    dispatch_announcement(deploy_changelog(rev, changes))
    logger.info("Deploy news announced (%s, %d change(s))", rev, len(changes))


def announce_pending() -> None:
    """Lifespan startup: post the staged change log in the background (it may wait for IRC)."""
    if os.path.exists(NEWS_FILE):
        threading.Thread(target=_announce, name="deploy-news", daemon=True).start()
