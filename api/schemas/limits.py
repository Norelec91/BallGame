"""Shared validation limits. These cap user-facing input and may be stricter than
the underlying database column sizes."""

USERNAME_MAX_LENGTH = 32
# Usernames use a plain ASCII alphabet: letters, digits, "_", "-" and ".". This keeps email
# addresses ("@"), spaces, emoji, invisible/control characters and look-alike letters from other
# scripts out of the public player names. Uniqueness is case-insensitive (uq_players_username_lower).
USERNAME_ALLOWED_PATTERN = r"[A-Za-z0-9_.-]+"
PASSWORD_MAX_LENGTH = 1024

PLANET_NAME_MAX_LENGTH = 32
SHIP_NAME_MAX_LENGTH = 32
ITEM_NAME_MAX_LENGTH = 32
FACTION_NAME_MAX_LENGTH = 32
FACTION_TAG_MAX_LENGTH = 5

SHORT_CODE_MAX_LENGTH = 32
EVENT_TYPE_MAX_LENGTH = 64
FCM_TOKEN_MAX_LENGTH = 512
CHAT_MESSAGE_MAX_LENGTH = 500
