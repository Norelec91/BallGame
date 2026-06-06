"""Shared validation limits. These cap user-facing input and may be stricter than
the underlying database column sizes."""

USERNAME_MAX_LENGTH = 32
PASSWORD_MAX_LENGTH = 1024

PLANET_NAME_MAX_LENGTH = 32
SHIP_NAME_MAX_LENGTH = 32
ITEM_NAME_MAX_LENGTH = 32

SHORT_CODE_MAX_LENGTH = 32
EVENT_TYPE_MAX_LENGTH = 64
FCM_TOKEN_MAX_LENGTH = 512
CHAT_MESSAGE_MAX_LENGTH = 500
