"""Text templates for public Telegram announcements.

Third-person, world-facing wording for the public announcer feed
(api/services/telegram_announce_service.py). Kept separate from the per-player
strings in api/notification_messages.py, which are written in the second person.
"""


def commander_joined(username: str) -> str:
    return f"🚀 A new commander has entered the galaxy: {username}!"


def planet_conquered(attacker: str, planet_name: str, defender: str) -> str:
    return f'⚔️ {attacker} conquered "{planet_name}" from {defender}!'


def doronzo_planet_conquered(attacker: str, planet_name: str) -> str:
    return f'🌑 {attacker} tore "{planet_name}" from the Doronzo Empire!'


def planet_conquest_repelled(defender: str, planet_name: str, attacker: str) -> str:
    return f'🛡️ {defender}\'s garrison on "{planet_name}" repelled an assault by {attacker}.'


def planet_claimed(username: str, planet_name: str) -> str:
    return f'🪐 {username} colonized a new world: "{planet_name}".'


def ship_defeated(winner: str, winner_ship: str, loser: str, loser_ship: str) -> str:
    return f'💥 {winner}\'s "{winner_ship}" defeated {loser}\'s "{loser_ship}" in combat!'


def ship_boarded(attacker: str, target_owner: str, target_ship: str) -> str:
    return f'🏴‍☠️ {attacker} boarded {target_owner}\'s "{target_ship}"!'


def novice_protection_ended(username: str) -> str:
    return f"⚠️ {username} has shed their novice protection and entered open war."
