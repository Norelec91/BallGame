"""Text templates for public Telegram announcements.

Third-person, world-facing wording for the public announcer feed
(api/services/telegram_announce_service.py). Kept separate from the per-player
strings in api/notification_messages.py, which are written in the second person.

These announcement strings are intentionally written in Italian — the project's
only non-English user-facing text (see CLAUDE.md). Keep code, comments, and every
other string in English.
"""


def player_joined(username: str) -> str:
    return f"🚀 Un nuovo giocatore è entrato nella galassia: {username}!"


def planet_conquered(attacker: str, planet_name: str, defender: str) -> str:
    return f'⚔️ {attacker} ha conquistato "{planet_name}" a {defender}!'


def planet_conquest_repelled(defender: str, planet_name: str, attacker: str) -> str:
    return f'🛡️ La guarnigione di {defender} su "{planet_name}" ha respinto un assalto di {attacker}.'


def planet_claimed(username: str, planet_name: str) -> str:
    return f'🪐 {username} ha colonizzato un nuovo mondo: "{planet_name}".'


def ship_defeated(winner: str, winner_ship: str, loser: str, loser_ship: str) -> str:
    return f'💥 La "{winner_ship}" di {winner} ha sconfitto la "{loser_ship}" di {loser} in combattimento!'


def novice_protection_ended(username: str) -> str:
    return f"⚠️ {username} ha rinunciato alla protezione novizio ed è entrato in guerra aperta."


# Telegram caps a message at 4096 characters; keep the change list well under it (the quote is
# appended after).
_DEPLOY_MAX_CHANGES = 25


def deploy_changelog(rev: str, changes: list[str]) -> str:
    """A new version went live: its commit subjects, newest first (deploy/announce_deploy.py)."""
    shown = changes[:_DEPLOY_MAX_CHANGES]
    lines = [f"🛠️ Ball Game è stato aggiornato (versione {rev}). Novità:", ""]
    lines += [f"• {c[:200]}" for c in shown]
    if len(changes) > len(shown):
        lines.append(f"…e altre {len(changes) - len(shown)} modifiche.")
    return "\n".join(lines)
