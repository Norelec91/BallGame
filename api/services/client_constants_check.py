"""Startup consistency check for client cost labels vs. backend rules.

The webapp keeps fallback defaults for the served balance constants in a single
`GAME = { ... }` object in `webapp/lib/app-core.js` (it normally fetches the live
values from GET /config/game-constants at boot). If those fallback defaults ever
drift from `game/constants.py`, a player running before the fetch resolves — or
offline — could see a cost the server does not charge.

This module parses that GAME object and compares it to the backend constants,
returning a list of human-readable mismatch messages. It never raises; the caller
logs a warning so the divergence is visible without taking the service down.
"""
import os
import re

from game import constants
from api.endpoints.config import SERVED_CONSTANTS

# Matches `KEY: 3_600,` / `KEY: 0.20,` / `KEY: 1.5` inside the GAME object,
# tolerating underscore digit separators and decimals.
_PAIR_RE = re.compile(r"""(?P<key>[A-Z][A-Z0-9_]*)\s*:\s*(?P<val>\d[\d_]*(?:\.\d+)?)""")
# Captures the body of `const GAME = { ... };` (non-greedy up to the closing brace).
_GAME_RE = re.compile(r"\bGAME\s*=\s*\{(?P<body>.*?)\}", re.DOTALL)


def _parse_number(text: str):
    cleaned = text.replace("_", "")
    return float(cleaned) if "." in cleaned else int(cleaned)


def parse_game_defaults(app_core_js: str) -> dict:
    """Extract the client's GAME fallback defaults from app-core.js source."""
    match = _GAME_RE.search(app_core_js)
    if not match:
        return {}
    body = match.group("body")
    return {m.group("key"): _parse_number(m.group("val")) for m in _PAIR_RE.finditer(body)}


def check_client_constants(webapp_dir: str) -> list[str]:
    """Compare the client's GAME defaults to backend constants.

    Returns a list of mismatch messages (empty when consistent).
    """
    app_core_path = os.path.join(webapp_dir, "lib", "app-core.js")
    try:
        with open(app_core_path, "r", encoding="utf-8") as fh:
            source = fh.read()
    except OSError as exc:
        return [f"could not read {app_core_path}: {exc}"]

    client = parse_game_defaults(source)
    if not client:
        return ["could not locate a GAME constants object in app-core.js"]

    issues: list[str] = []
    for name in SERVED_CONSTANTS:
        backend = getattr(constants, name)
        if name not in client:
            issues.append(f"{name}: backend={backend} client=<missing>")
        elif client[name] != backend:
            issues.append(f"{name}: backend={backend} client={client[name]}")
    return issues
