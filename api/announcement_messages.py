"""Text templates for public Telegram announcements.

Third-person, world-facing wording for the public announcer feed
(api/services/telegram_announce_service.py). Kept separate from the per-player
strings in api/notification_messages.py, which are written in the second person.

These announcement strings are intentionally written in Italian — the project's
only non-English user-facing text (see CLAUDE.md). Keep code, comments, and every
other string in English.
"""
from game.constants import NOVICE_ASCENSION_THRESHOLD


def player_joined(username: str) -> str:
    return f"🚀 Un nuovo giocatore è entrato nella galassia: {username}!"


def planet_conquered(attacker: str, ship_name: str, planet_name: str, defender: str) -> str:
    return f'⚔️ La "{ship_name}" di {attacker} ha conquistato "{planet_name}" a {defender}!'


def planet_conquest_repelled(defender: str, planet_name: str, attacker: str, ship_name: str) -> str:
    return f'🛡️ La guarnigione di {defender} su "{planet_name}" ha respinto un assalto della "{ship_name}" di {attacker}.'


def planet_claimed(username: str, planet_name: str) -> str:
    return f'🪐 {username} ha colonizzato un nuovo mondo: "{planet_name}".'


def ship_defeated(winner: str, winner_ship: str, loser: str, loser_ship: str) -> str:
    return f'💥 La "{winner_ship}" di {winner} ha sconfitto la "{loser_ship}" di {loser} in combattimento!'


def novice_protection_ended(username: str) -> str:
    return f"⚠️ {username} ha rinunciato alla protezione novizio ed è entrato in guerra aperta."


# An NPC's working hours (game/npc_players.py work_hours): it stops hunting while at work.
def npc_off_to_work(name: str, back_hour: int) -> str:
    return f"💼 {name} va a lavoro: fino alle {back_hour} non attacca nessuno."


def npc_back_from_work(name: str) -> str:
    return f"⚔️ {name} è tornato da lavoro e ricomincia la caccia!"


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


# TheConquister37 throne (api/services/conquister_planet_service.py), taken by writing
# "We @TheConquister37" in the chats — the former Telegram game's wording:
# "X hai cacciato Y da @TheConquister37. / Y hai guadagnato N palle! / X sei in @TheConquister37!"
def conquister_entered(username: str, place: str) -> str:
    return f"{username} sei in @{place}!"


def conquister_already_in(username: str, place: str) -> str:
    return f"{username} sei già in @{place}!"


def conquister_novice_refused(username: str, place: str) -> str:
    return (f"{username} sei sotto protezione novizi: non puoi entrare in @{place} "
            f"finché non arrivi ad ascensione {NOVICE_ASCENSION_THRESHOLD} o attacchi qualcuno.")


def conquister_kicked(username: str, kicked: str, place: str, earned: int, ball: str) -> str:
    earned_it = f"{earned:,}".replace(",", ".")   # Italian thousands separator
    return (
        f"{username} hai cacciato {kicked} da @{place}.\n"
        f"{kicked} hai guadagnato {earned_it} palle {ball}!\n"
        f"{username} sei in @{place}!"
    )
