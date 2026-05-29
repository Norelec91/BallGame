import time

from models import Notification


def add_notification(db, player_id: int, text: str, push: bool = True, toast: bool = True) -> Notification:
    now = int(time.time())
    notification = Notification(
        player_id=player_id,
        text=text,
        read=False,
        created_at=now,
    )
    db.add(notification)
    try:
        from api.sse_bus import publish
        payload = {"text": text, "read": False, "created_at": now}
        if not toast:
            payload["silent"] = True
        publish(player_id, "notification", [payload])
    except Exception:
        pass
    if push:
        try:
            from api.services.push_service import dispatch_push
            dispatch_push(player_id, text)
        except Exception:
            pass
    return notification
