def init_planet_timestamps(planet, now: int) -> None:
    planet.last_mine_check = now
    planet.last_decay_check = now


def initialize_colonized_planet(planet, player_id: int, name: str, now: int) -> None:
    """Set a freshly colonized planet to its standard starting state."""
    planet.owner_id = player_id
    planet.node.name = name
    init_planet_timestamps(planet, now)


def calculate_level(atmosphere: int, temperature: int) -> int:
    a, t = atmosphere, temperature
    if 49 <= a <= 51 and 49 <= t <= 51:
        return 5
    if 39 <= a <= 59 and 39 <= t <= 59:
        return 4
    if 29 <= a <= 69 and 29 <= t <= 69:
        return 3
    if 19 <= a <= 79 and 19 <= t <= 79:
        return 2
    if 9 <= a <= 89 and 9 <= t <= 89:
        return 1
    return 0
