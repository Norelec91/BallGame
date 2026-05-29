from typing import Optional

from models import Planet

from .constants import MAX_PLANET_LEVEL
from .planets import calculate_level


BIO_ATTRS = {
    "grass": ("grass", "grass_names", "Grass"),
    "plant": ("plants", "plant_names", "Plant"),
    "tree": ("trees", "tree_names", "Tree"),
    "herbivore": ("herbivores", "herbivore_names", "Herbivore"),
    "carnivore": ("carnivores", "carnivore_names", "Carnivore"),
}


def sync_names(names: list, count: int, prefix: str):
    while len(names) < count:
        names.append(f"{prefix}#{len(names) + 1}")
    while len(names) > count:
        names.pop()


def find_bio_on_planet(planet, name: str):
    for bio_type, (_, names_attr, _) in BIO_ATTRS.items():
        if name in getattr(planet, names_attr):
            return bio_type
    return None


def recalculate_stability(planet: Planet):
    new_stab = min(MAX_PLANET_LEVEL, planet.grass, planet.plants, planet.trees, planet.herbivores, planet.carnivores)
    old_stab = planet.stability
    planet.stability = new_stab
    return old_stab, new_stab


def clamp_bio_to_level(planet: Planet, level: int):
    for attr, names_attr, prefix in BIO_ATTRS.values():
        setattr(planet, attr, min(getattr(planet, attr), level))
        names = list(getattr(planet, names_attr))
        sync_names(names, getattr(planet, attr), prefix)
        setattr(planet, names_attr, names)
    recalculate_stability(planet)


def apply_terraform_steps(planet: Planet, attr: str, increase: bool, steps: int, power: int = 1) -> dict:
    old_level = planet.level
    stability_dropped = False
    done = 0

    for _ in range(steps):
        value = getattr(planet, attr)
        if (increase and value >= 100) or (not increase and value <= 0):
            break
        new_value = value + power if increase else value - power
        setattr(planet, attr, max(0, min(100, new_value)))
        planet.level = calculate_level(planet.atmosphere, planet.temperature)
        old_stability = planet.stability
        clamp_bio_to_level(planet, planet.level)
        if planet.stability < old_stability:
            stability_dropped = True
        done += 1

    return {
        "old_level": old_level,
        "new_level": planet.level,
        "stability_dropped": stability_dropped,
        "new_stability": planet.stability,
        "steps_done": done,
    }



def bio_prerequisite_error(planet, bio_type: str) -> Optional[str]:
    if bio_type == "herbivore":
        next_count = planet.herbivores + 1
        if planet.grass < next_count or planet.plants < next_count or planet.trees < next_count:
            return "Herbivores need grass, plants, and trees at the same level"
    elif bio_type == "carnivore":
        if planet.carnivores + 1 > planet.herbivores:
            return "Carnivores need at least as many herbivore species to prey on"
    return None


def add_bio_to_planet(planet: Planet, bio_type: str, name: str):
    count_attr, names_attr, _ = BIO_ATTRS[bio_type]
    setattr(planet, count_attr, getattr(planet, count_attr) + 1)
    names = list(getattr(planet, names_attr))
    names.append(name)
    setattr(planet, names_attr, names)
