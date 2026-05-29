"""FCM push notification delivery via Firebase Admin SDK."""
import json
import logging
import os
import threading

logger = logging.getLogger(__name__)

FIREBASE_SERVICE_ACCOUNT_JSON = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON", "")

_firebase_app = None
_firebase_lock = threading.Lock()


def _init_firebase():
    try:
        import firebase_admin
        from firebase_admin import credentials
        if firebase_admin._apps:
            return firebase_admin.get_app()
        if FIREBASE_SERVICE_ACCOUNT_JSON:
            cred = credentials.Certificate(json.loads(FIREBASE_SERVICE_ACCOUNT_JSON))
            return firebase_admin.initialize_app(cred)
        # Fall back to Application Default Credentials (works on GCP / when
        # GOOGLE_APPLICATION_CREDENTIALS env var is set)
        return firebase_admin.initialize_app()
    except Exception as exc:
        logger.warning("Firebase init failed: %s", exc)
        return None


def _get_firebase():
    global _firebase_app
    if _firebase_app is None:
        with _firebase_lock:
            if _firebase_app is None:
                _firebase_app = _init_firebase()
    return _firebase_app


def _do_send(player_id: int, text: str) -> None:
    if not _get_firebase():
        return
    try:
        from firebase_admin import messaging
    except ImportError:
        logger.warning("firebase-admin not installed; skipping push for player %s", player_id)
        return

    from database import get_db
    from repositories.fcm_tokens import delete_token, get_tokens

    try:
        with get_db() as db:
            tokens = get_tokens(db, player_id)
            expired = []
            for t in tokens:
                try:
                    messaging.send(messaging.Message(
                        notification=messaging.Notification(title="Ball Game", body=text),
                        token=t.token,
                    ))
                    logger.info("FCM sent to player %s", player_id)
                except messaging.UnregisteredError:
                    expired.append(t.token)
                except Exception as exc:
                    logger.warning("FCM push failed for player %s token %s: %s", player_id, t.token[:20], exc)
            for tok in expired:
                delete_token(db, tok)
    except Exception as exc:
        logger.warning("FCM _do_send error for player %s: %s", player_id, exc)


def dispatch_push(player_id: int, text: str) -> None:
    """Fire-and-forget: sends FCM push notifications to all tokens of a player."""
    t = threading.Thread(target=_do_send, args=(player_id, text), daemon=True)
    t.start()
