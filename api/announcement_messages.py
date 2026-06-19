"""Text templates for public Telegram announcements.

Third-person, world-facing wording for the public announcer feed
(api/services/telegram_announce_service.py). Kept separate from the per-player
strings in api/notification_messages.py, which are written in the second person.

These announcement strings are intentionally written in Italian — the project's
only non-English user-facing text (see CLAUDE.md). Keep code, comments, and every
other string in English.
"""
from game.npc_players import THECONQUISTER


def player_joined(username: str) -> str:
    return f"🚀 Un nuovo giocatore è entrato nella galassia: {username}!"


def planet_conquered(attacker: str, planet_name: str, defender: str) -> str:
    # Pun on the NPC's name: IL CONQUISTATORE *conquistera*, everyone else *conquista*.
    verb = "conquisterato" if attacker == THECONQUISTER.announce_name else "conquistato"
    return f'⚔️ {attacker} ha {verb} "{planet_name}" a {defender}!'


def doronzo_planet_conquered(attacker: str, planet_name: str) -> str:
    return f'🌑 {attacker} ha strappato "{planet_name}" all\'Impero Doronzo!'


def planet_conquest_repelled(defender: str, planet_name: str, attacker: str) -> str:
    return f'🛡️ La guarnigione di {defender} su "{planet_name}" ha respinto un assalto di {attacker}.'


def planet_claimed(username: str, planet_name: str) -> str:
    return f'🪐 {username} ha colonizzato un nuovo mondo: "{planet_name}".'


def ship_defeated(winner: str, winner_ship: str, loser: str, loser_ship: str) -> str:
    return f'💥 La "{winner_ship}" di {winner} ha sconfitto la "{loser_ship}" di {loser} in combattimento!'


def ship_boarded(attacker: str, target_owner: str, target_ship: str) -> str:
    return f'🏴‍☠️ {attacker} ha abbordato la "{target_ship}" di {target_owner}!'


def novice_protection_ended(username: str) -> str:
    return f"⚠️ {username} ha rinunciato alla protezione novizio ed è entrato in guerra aperta."
