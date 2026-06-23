#!/usr/bin/env python3
"""Example external service for a Ball Game terminal item.

A tiny "guess the number" text minigame that connects to a terminal you created in
the Forge. It shows the whole contract: poll for player input, keep per-session
state (one game per player), and post replies.

The game NEVER calls your service; your service polls the game's external API,
authenticated by the per-terminal token shown in the Forge ("MY TERMINALS").

Run:
    BALL_BASE_URL=https://your-game-host \
    TERMINAL_TOKEN=trm_xxxxxxxx \
    python guess_game.py

Stdlib only — no pip install needed.
"""
import json
import os
import random
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_URL = os.environ.get("BALL_BASE_URL", "http://localhost:8000").rstrip("/")
TOKEN = os.environ.get("TERMINAL_TOKEN", "")
POLL_SECONDS = 1.5
INBOX_URL = f"{BASE_URL}/api/terminal/external/messages"

# Per-session game state, keyed by session_token (one running game per player).
# In a real service you'd persist this (and the poll cursor) so a restart resumes.
games: dict[str, dict] = {}


def _request(method: str, url: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"X-Terminal-Token": TOKEN}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode())


def fetch_inbound(after_id: int) -> list[dict]:
    """Player ('in') messages newer than after_id, across all sessions of this terminal."""
    qs = urllib.parse.urlencode({"after": after_id})
    return _request("GET", f"{INBOX_URL}?{qs}").get("messages", [])


def send_reply(session_token: str, text: str) -> None:
    """Post a service ('out') reply into a specific player's conversation."""
    _request("POST", INBOX_URL, {"session_token": session_token, "text": text[:500]})


def handle(session_token: str, text: str) -> str:
    """The minigame logic. Returns the reply text for one player message."""
    text = text.strip().lower()
    game = games.get(session_token)

    if game is None or text in ("/start", "start", "new"):
        games[session_token] = {"target": random.randint(1, 100), "tries": 0}
        return "I'm thinking of a number between 1 and 100. Type a guess!"

    if not text.isdigit():
        return "Send a number between 1 and 100 (or 'new' to restart)."

    guess = int(text)
    game["tries"] += 1
    if guess < game["target"]:
        return "Higher ⬆️"
    if guess > game["target"]:
        return "Lower ⬇️"

    tries = game["tries"]
    del games[session_token]
    return f"Correct! 🎉 You got it in {tries} tries. Type 'new' to play again."


def main() -> None:
    if not TOKEN:
        raise SystemExit("Set TERMINAL_TOKEN to the token from the Forge (MY TERMINALS).")
    print(f"Listening on {BASE_URL} … (Ctrl-C to stop)")
    cursor = 0  # last processed message id; persist this in a real service
    while True:
        try:
            for msg in fetch_inbound(cursor):
                reply = handle(msg["session_token"], msg["text"])
                send_reply(msg["session_token"], reply)
                cursor = max(cursor, msg["id"])
        except urllib.error.HTTPError as exc:
            # 401 = bad/rotated token; anything else is likely transient.
            print(f"HTTP {exc.code}: {exc.reason}")
            if exc.code == 401:
                raise SystemExit("Token rejected — rotate it in the Forge and update TERMINAL_TOKEN.")
        except urllib.error.URLError as exc:
            print(f"Network error: {exc.reason}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
