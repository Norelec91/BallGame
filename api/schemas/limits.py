"""Shared validation limits. These cap user-facing input and may be stricter than
the underlying database column sizes."""

USERNAME_MAX_LENGTH = 32
# Characters a new username may not contain (checked at registration). "@" keeps email
# addresses out of the public player names.
USERNAME_FORBIDDEN_CHARS = "@"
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
