# Outgoing links each new node makes to peers in its cluster. Higher = more redundant
# (more alternate paths within a cluster). Inter-cluster bridges stay single regardless.
GRAPH_CONNECTIONS_PER_NODE = 2

# --- Galaxy graph (no geometry) ---
# The galaxy is a pure graph of nodes + weighted edges; there are no coordinates.
# Nodes carry a `cluster` group id used only to wire edges: links inside a cluster are
# cheap (fast travel), bridges between clusters are expensive (slow travel). The visual
# map layout is computed from the edges on the client.
# Neutral clusters are unbounded: the galaxy grows new clusters on demand. Each cluster
# has a deterministic soft capacity averaging ~32 planets, with a wide spread so cluster
# sizes vary a lot; a cluster is filled before a new one opens. Cluster ids are a single
# growing space (the lowest ids are the fixed Doronzo Empire block).
CLUSTER_CAPACITY_RANGE = (8, 56)
# At TRAVEL_SECS_PER_UNIT=30 and engine speed 1:
# intra-cluster hops take 10m, nearby neutral-cluster bridges take 30m.
INTRA_CLUSTER_WEIGHT_RANGE = (20, 20)
INTER_CLUSTER_WEIGHT_RANGE = (60, 60)

# The Doronzo Empire is a fixed contiguous block of clusters at the heart of the galaxy,
# all seeded at startup (the neutral galaxy grows around it). Each holds DORONZO_CLUSTER_SIZE
# maxed planets, wired like any other cluster.
DORONZO_CLUSTER_IDS = (0, 1, 2, 3, 4)
DORONZO_CLUSTER_SIZE = 32

MAX_PLANET_LEVEL = 5
MAX_SHIP_LEVEL = 6
MAX_MODULE_BONUS = 6

BIO_ENERGY_COST = 100
TERRAFORM_ENERGY_COST = 10   # energy deducted from battery per terraform step
CRAFT_COST_PER_BONUS   = 4_000
CRAFT_RED_PER_BONUS    = 3_600   # red balls for a level-1 module; geometric ×CRAFT_RED_FACTOR per level
CRAFT_RED_FACTOR       = 1.5     # forge costs grow ×1.5 per module/colored-bonus level
CRAFT_YELLOW_PER_BONUS = 5_400   # yellow balls for +1 energy bonus; geometric ×CRAFT_RED_FACTOR per level
CRAFT_ORANGE_PER_BONUS = 8_100   # orange balls for +1 combat bonus; geometric ×CRAFT_RED_FACTOR per level
CRAFT_BLUE_PER_BONUS   = 12_150  # blue balls for +1 speed bonus; geometric ×CRAFT_RED_FACTOR per level
CRAFT_GREEN_PER_BONUS  = 18_225  # green balls for +1 HP-regen bonus; geometric ×CRAFT_RED_FACTOR per level
MAX_MODULE_TOTAL_BALLS       = 60_000  # max total balls for a normal craft
EXCEPTIONAL_CHANCE           = 0.20    # probability of exceptional when attempting high-ball craft
MAX_MODULE_EXCEPTIONAL_BALLS = 90_000  # absolute cap when attempting exceptional
SHIP_UPGRADE_BASE_COST = 3_600   # red balls for the first ship upgrade (1 -> 2); ×1.5 per level after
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
