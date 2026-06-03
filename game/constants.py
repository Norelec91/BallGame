GALAXY_SIZE = 1_000
GRAPH_CONNECTIONS_PER_NODE = 3

MAX_PLANET_LEVEL = 5
MAX_SHIP_LEVEL = 6
MAX_MODULE_BONUS = 6

BIO_ENERGY_COST = 100
TERRAFORM_ENERGY_COST = 10   # energy deducted from battery per terraform step
CRAFT_COST_PER_BONUS   = 4_000
CRAFT_RED_PER_BONUS    = 3_600   # red balls per +1 bonus level when crafting a new module
CRAFT_YELLOW_PER_BONUS = 5_000   # yellow balls per +1 energy bonus
CRAFT_ORANGE_PER_BONUS = 7_000   # orange balls per +1 combat bonus (attack and/or defense)
CRAFT_BLUE_PER_BONUS   = 10_000  # blue balls per +1 speed bonus
CRAFT_GREEN_PER_BONUS  = 18_000  # green balls per +1 HP-regen bonus
MAX_MODULE_TOTAL_BALLS       = 60_000  # max total balls for a normal craft
EXCEPTIONAL_CHANCE           = 0.20    # probability of exceptional when attempting high-ball craft
MAX_MODULE_EXCEPTIONAL_BALLS = 90_000  # absolute cap when attempting exceptional
SHIP_UPGRADE_BASE_COST = 10_000
SHIP_UPGRADE_FACTOR = 1.5
SHIP_REPAIR_COST_PER_HP = 1
COLONIZE_RED_BALL_COST = 3_600   # red balls to colonize a planet = one hour of base production (1/s)
# --- Ball production/storage (base rate + planet stability) ---
BALL_PRODUCTION_PER_STABILITY = 1    # balls/second for each base/stability step
BALL_CAPACITY_PER_STABILITY = 100_000

# New players start with a red-ball head start equal to 58 minutes of base production
# (1/s), so they wait only ~2 minutes to reach COLONIZE_RED_BALL_COST (60 minutes)
# for their first colonization.
STARTER_RED_BALL_BONUS = 58 * 60 * BALL_PRODUCTION_PER_STABILITY  # = 3_480

# --- Ship energy ---
SHIP_GENERATOR_ENERGY_PER_BONUS = 10  # energy/second per generator module bonus
SHIP_BATTERY_CAPACITY_PER_BONUS = 200 # energy stored per battery module bonus
MODULE_ENERGY_PER_BONUS = 1           # sensors/cloaking/terraform, per bonus, per second
ENGINE_ENERGY_PER_BONUS = 1           # engine, per bonus, per second, only while moving

COMBAT_SCALE = 100
COMBAT_DEFENSE_WEIGHT = 2

GARRISON_BASE_HP          = 100
GARRISON_HP_PER_LEVEL     = 150
GARRISON_HP_PER_STABILITY = 3

# --- Novice protection ---
# Players below this ascension are shielded from PvP (attack, boarding, conquest,
# enemy terraforming) until they either cross the threshold or commit an act of
# aggression (which permanently waives protection). Balance knob: tune against the
# real early-game ascension distribution.
NOVICE_ASCENSION_THRESHOLD = 25

TRAVEL_SECS_PER_UNIT = 30
DEBUG_TRAVEL_SECS_PER_HOP = 10
TG_TEXT_LIMIT = 4_096

BALL_COLORS = ["red", "yellow", "orange", "blue", "green", "purple"]
BALL_COLOR_WEIGHTS = [0.35, 0.25, 0.18, 0.12, 0.07, 0.03]
CAPITAL_BALL_COLOR = "red"

SLOT_BALL_COLOR = {
    "generator": "yellow",
    "battery":   "yellow",
    "weapon":    "orange",
    "shields":   "orange",
    "sensors":   "orange",
    "cloaking":  "orange",
    "engine":    "blue",
    "terraform": "green",
}
