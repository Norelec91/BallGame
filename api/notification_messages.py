"""Text templates for player-facing notifications.

The bot used to deliver these messages directly over Telegram; the API persists
them to the notifications table instead. Strings are kept identical to the
former bot wording.
"""


# --- Background tick ---

def deposit_full_notice(planet_name: str) -> str:
    return (
        f'The deposit of "{planet_name}" is full. '
        "Load balls or upgrade the deposit to avoid wasting production."
    )


def ship_arrived_at_planet(ship_name: str, planet_name: str) -> str:
    return f'Your ship "{ship_name}" has arrived at "{planet_name}"!'


# --- Random in-travel events ---

def travel_asteroids(ship_name: str, damage: int) -> str:
    return f'Your ship "{ship_name}" crossed an asteroid field and took {damage} hull damage.'


def travel_ion_storm(ship_name: str, drained: int) -> str:
    return f'An ion storm drained {drained} energy from your ship "{ship_name}".'


def travel_engine_fault(ship_name: str, minutes: int) -> str:
    return f'Your ship "{ship_name}" suffered an engine fault — arrival delayed by ~{minutes} min.'


def travel_salvage(ship_name: str, balls: int) -> str:
    return f'Your ship "{ship_name}" salvaged a derelict and recovered {balls} red balls.'


def travel_salvage_hold_full(ship_name: str) -> str:
    return f'Your ship "{ship_name}" found a derelict, but its hold was too full to salvage anything.'


def travel_hazard_avoided(ship_name: str, hazard: str) -> str:
    return f'The sensors of "{ship_name}" detected {hazard} in time and steered clear.'


# --- Waypoint jumps ---

def jump_charging(ship_name: str, destination: str, seconds: int) -> str:
    return f'Your ship "{ship_name}" is charging a jump to "{destination}" (~{seconds}s).'


def jump_complete(ship_name: str, destination: str) -> str:
    return f'Your ship "{ship_name}" jumped to "{destination}".'


def jump_interrupted(ship_name: str) -> str:
    return f'The jump of "{ship_name}" was interrupted.'


def ship_entered_orbit(ship_name: str) -> str:
    return f'A ship entered orbit: "{ship_name}"!'


def ship_stranded(ship_name: str) -> str:
    return f'Your ship "{ship_name}" lost power and is stranded mid-route!'


# --- Ship movement ---


# --- Combat (defender-facing) ---

def ship_attacked_notice(your_ship: str, enemy_ship: str, you_lost: bool, looted: bool = False) -> str:
    if you_lost:
        if looted:
            return f'Your ship "{your_ship}" was defeated and boarded by "{enemy_ship}" — you lost some cargo.'
        return f'Your ship "{your_ship}" was defeated by "{enemy_ship}".'
    return f'Your ship "{your_ship}" won against "{enemy_ship}"!'


# --- Combat (attacker archive) ---

def ship_attack_report(
    target_ship: str,
    attacker_won: bool,
    rounds: int,
    damage_dealt: int,
    damage_taken: int,
    attacker_hp: int,
    attacker_hull: int,
    target_hp: int,
    target_hull: int,
    stance: str,
    ambush: bool = False,
    opening_side: str = "attacker",
    opening_damage: int = 0,
    crits: int = 0,
) -> str:
    outcome = "Victory" if attacker_won else "Defeat"
    if ambush:
        opening = f"Ambush! You decloaked and struck first for {opening_damage}. "
    elif opening_side == "attacker":
        opening = f"You won initiative and opened fire for {opening_damage}. "
    else:
        opening = f"Their faster ship opened fire first for {opening_damage}. "
    crit_text = f" Critical hits: {crits}." if crits else ""
    return (
        f'Battle report: {outcome} vs "{target_ship}". '
        f"{opening}"
        f"Rounds: {rounds}. Damage dealt: {damage_dealt}. Damage taken: {damage_taken}. "
        f"Final HP: {attacker_hp}/{attacker_hull}. Target HP: {target_hp}/{target_hull}. "
        f"Stance: {stance}.{crit_text}"
    )


def planet_conquered_notice(planet_name: str, attacker: str) -> str:
    return f'Your planet "{planet_name}" was conquered by {attacker}.'


def planet_conquest_report(
    planet_name: str, success: bool, rounds: int, ship_damage_taken: int, ambush: bool = False
) -> str:
    outcome = "Captured" if success else "Repelled"
    ambush_text = "Ambush! You slipped past the garrison's watch and struck first. " if ambush else ""
    return (
        f'Conquest report: {outcome} "{planet_name}". '
        f"{ambush_text}"
        f"Rounds: {rounds}. Ship damage taken: {ship_damage_taken}."
    )


def planet_conquest_repelled_notice(planet_name: str, attacker: str) -> str:
    return f'Your planet "{planet_name}" held against a conquest attempt by {attacker}.'


def novice_protection_ended_notice() -> str:
    return (
        "You attacked another player, so your novice protection has ended. "
        "Your ships and planets can now be targeted by other players."
    )


def npc_relationship_changed_notice(npc_name: str, new_value: int, became_hostile: bool) -> str:
    base = f"Your standing with {npc_name} fell to {new_value}."
    if became_hostile:
        return base + f" {npc_name} is now hostile and may raid your worlds."
    return base


def ascension_changed_notice(delta: int) -> str:
    direction = "increased" if delta > 0 else "decreased"
    return f"Your ascension has {direction} by {abs(delta)}."


def terraform_attacked_notice(
    planet_name: str, old_level: int, new_level: int, species_lost: int
) -> str:
    lines = [f'Your planet "{planet_name}" is under terraforming attack!\n']
    if new_level != old_level:
        lines.append(f"Level: L{old_level} -> L{new_level}\n")
    if species_lost > 0:
        lines.append(f"{species_lost} species destroyed.\n")
    return "".join(lines)


# --- TheConquister37 throne ---

def conquister_entered(place: str, color: str) -> str:
    return (f"You took {place} and your ship is there now: you earn 1 {color} ball per second, paid into "
            "its hold when someone drives you out.")


def conquister_kicked(place: str, by: str, credited: int, earned: int, color: str,
                      sent_to: str | None = None) -> str:
    lost = f" ({earned - credited:,} lost: no room in the hold)" if credited < earned else ""
    back = f' Your ship is back at "{sent_to}".' if sent_to else ""
    return f"{by} drove you out of {place}. You earned {credited:,} {color} balls{lost}.{back}"


def conquister_novice_released(place: str, credited: int, earned: int, color: str,
                               sent_to: str | None = None) -> str:
    lost = f" ({earned - credited:,} lost: no room in the hold)" if credited < earned else ""
    back = f' Your ship is back at "{sent_to}".' if sent_to else ""
    return (f"Players under novice protection cannot be in {place}, so you left it. "
            f"You earned {credited:,} {color} balls{lost}.{back}")


def faction_deputy_notice(leader: str, faction: str) -> str:
    return (f"{leader} now leads {faction}, and you are its deputy: you can still invite and kick "
            "members in its place.")
