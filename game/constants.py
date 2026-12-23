# --- Galaxy graph (no geometry) ---
# The galaxy is a pure graph of nodes + weighted edges; there are no coordinates and no clusters.
# Each node links to its nearest neighbors in space on the spiral-arm layout, so the graph grows
# outward from the lowest ids. It is unbounded: new neutral planets are minted on demand.

# NPC planets (game/npc_players.py) are identified by their owner (the NPC), not by any grouping.
# They are not seeded or replenished: a planet lost to a player is never replaced, so an NPC grows
# only by its own raids and claims.
#
# Keep at least PLANETS_PER_PLAYER unclaimed neutral planets available to colonize per registered
# human player (with a floor of PLANETS_PER_PLAYER for an empty galaxy); see free_planet_target().
PLANETS_PER_PLAYER = 1
# An NPC runs a single ship that hunts like an aggressive player (api/services/npc_offensive_service.py),
# by the players' rules: beaten, it is left a 1-HP wreck and pays for its repair like anyone else.
# The game's local time zone, for clock-based rules such as an NPC's working hours.
GAME_TIMEZONE = "Europe/Rome"
# Below this fraction of its hull the NPC ship breaks off and heads home, where it repairs for free.
NPC_RETREAT_HP_FRACTION = 0.5
# An NPC claims unclaimed neutral worlds only while it owns fewer than this (worlds taken from players
# are not capped), so its hunt does not drain the pool of free planets.
DEFAULT_NPC_MAX_CLAIMED_PLANETS = 20

# --- Player <-> NPC relationships ---
# Each player holds a per-NPC standing in [RELATIONSHIP_MIN, RELATIONSHIP_MAX]. An NPC raids a
# player only while their standing is <= 0 (a positive standing is safe). The effective standing is
# the player's stored base for that NPC plus the NPC's ascension factor times the player's ascension
# (see game/relationships.py); every hostile act the player commits against an NPC (a ship attack or
# a conquest attempt) lowers the stored base by RELATIONSHIP_ATTACK_PENALTY, floored at RELATIONSHIP_MIN.
RELATIONSHIP_MIN = -100
RELATIONSHIP_MAX = 100
RELATIONSHIP_ATTACK_PENALTY = 10
# The player's ascension is divided by this before the NPC's factor scales it into the standing, so a
# high ascension doesn't instantly saturate the relationship to the clamp. Higher = gentler. Tunable.
ASCENSION_RELATIONSHIP_DIVISOR = 10

# --- Player colors ---
# The fixed player color palette, in player order (1 Blue, 2 Red, 3 Green, 4 Yellow, 5 Cyan,
# 6 Purple, 7 Gray, 8 Orange, 9 Brown, 10 Pink, 11 Violet, 12 Lime). A player with no chosen color
# (players.color_index NULL) renders in the palette entry for ((id - 1) mod len) — a deterministic
# rotation; a player who picks one in their profile stores a 1-based index into this list instead.
# MIRRORED in webapp/app-core.js (PLAYER_COLORS) and MUST stay in sync.
PLAYER_COLORS = [
    "#2f5fe0", "#e23a3a", "#2eb344", "#e8d22e", "#2bc2c2", "#c43cd6",
    "#9b9b9b", "#e88a2a", "#8b4513", "#ff6ea9", "#7d4fff", "#9acd32",
]

# --- Galaxy map geometry (the layout IS the gameplay) ---
# A node's position is a pure, deterministic function of its id: a LOGARITHMIC spiral disk. Each id
# is assigned to one of GALAXY_ARMS arms; its radius grows as SPACING*sqrt(id) (uniform disk fill)
# and its angle is the arm's base angle plus GALAXY_SWIRL*ln(id), a log spiral with a constant pitch
# — long, sweeping arms that look the same at ANY galaxy size (turns grow only as ln N, so it never
# degenerates into concentric rings the way the old angle∝sqrt(id) Archimedean spiral did at scale).
# The lowest ids land in the center, so the oldest worlds form the galactic core. A constant cartesian
# jitter gives the arms thickness. Edges connect each node to its nearest neighbors IN SPACE (not by
# id) and weigh by the drawn distance, so the map a player sees matches the travel graph. These values
# (and the ln-spiral formula) are MIRRORED in webapp/lib/galaxy-layout.js (computeGraphLayout) and
# MUST stay in sync, or drawn distances stop matching wired edges.
GALAXY_ARMS = 4              # number of spiral arms
GALAXY_SWIRL = 1.7           # log-spiral coefficient: angle gains SWIRL*ln(id) (higher = more wound)
GALAXY_DISK_SPACING = 60.0   # radius coefficient: r = SPACING * sqrt(id)
GALAXY_JITTER = 5.0          # arm thickness ≈ this × disk spacing (CONSTANT, not radius-scaled): keeps the
                             # spiral's shape at any node count. Tune for thicker/thinner arms. Now only the
                             # SEED for stored positions (space_nodes.x/y); the final layout is relaxed.
GALAXY_MIN_NODE_DIST = 30.0  # guaranteed minimum separation between stored node positions. The arm formula
                             # + random jitter occasionally drops two nodes (near-)coincident, so positions
                             # are relaxed to at least this distance (tools/relax_positions.py) and new
                             # nodes are nudged to respect it (game/galaxy_generation._place_new_node).

# Bridge wiring. Each node links to a random 1..MAX of its nearest neighbors in space (total
# degree is unbounded: incoming links add up). The one-time tools/rewire_galaxy.py rebuilds all
# edges the same way, plus a minimum spanning tree over the positions for guaranteed connectivity.
BRIDGE_NEIGHBORS_MIN = 1     # min links a node makes to its spatial neighbors
BRIDGE_NEIGHBORS_MAX = 4     # max links a node makes to its spatial neighbors
# Edge ETA is a pure per-edge function of the drawn distance (see HOP_* and DISTANCE_CDF_KNOTS
# below, and edge_weight in game/galaxy_layout.py). WEIGHT_PER_UNIT / BRIDGE_MIN_WEIGHT are kept
# only for the legacy distance_to_weight helper.
WEIGHT_PER_UNIT = 0.28       # legacy: plain distance weight per unit of layout distance
BRIDGE_MIN_WEIGHT = 4        # legacy: floor for degenerate near-zero distances

MAX_PLANET_LEVEL = 5
MAX_SHIP_LEVEL = 6
MAX_MODULE_BONUS = 6
# An NPC ship's modules are built at the player module ceiling (MAX_MODULE_BONUS), so a maxed
# player loadout matches it.
DEFAULT_NPC_DEFENDER_COMBAT_BONUS = MAX_MODULE_BONUS
# An NPC ship is built at the player ship-level ceiling (MAX_SHIP_LEVEL), so its hull/HP and hold
# match a maxed player ship.
DEFAULT_NPC_DEFENDER_LEVEL = MAX_SHIP_LEVEL

BIO_ENERGY_COST = 100
TERRAFORM_ENERGY_COST = 10   # energy deducted from battery per terraform step with a level-1 terraformer
# Each terraformer level above 1 makes a step cheaper (Mk1 10, Mk2 8, Mk3 6, Mk4 4, Mk5 2, Mk6 1),
# never below TERRAFORM_ENERGY_MIN: see game/economy.terraform_step_energy.
TERRAFORM_ENERGY_DISCOUNT_PER_LEVEL = 2
TERRAFORM_ENERGY_MIN = 1
# Upgrading a mounted module in place from the Ship tab (POST /ships/{id}/upgrade-mounted-module):
# one level at a time up to MAX_MODULE_BONUS, paid in the slot's own ball colour (MODULE_UPGRADE_BALL).
# Reaching level L costs MODULE_UPGRADE_BASE_COST x MODULE_UPGRADE_FACTOR^(L-1) balls
# (3,600 / 5,400 / 8,100 / ...). Gray (metal) pays for the ship itself (SHIP_BALL_COLOR) and purple
# for terminal items, so neither is a module ball.
MODULE_UPGRADE_BASE_COST = 3_600
MODULE_UPGRADE_FACTOR    = 1.5
MODULE_UPGRADE_BALL = {
    "weapon":    "red",
    "shields":   "blue",
    "engine":    "orange",
    "generator": "yellow",
    "terraform": "green",
    "battery":   "brown",
    "sensors":   "white",
    "cloaking":  "black",
}
# The Forge screen (terminal items). Off: POST /ships/{id}/create-item refuses every request and the
# webapp hides the Forge tab; terminals already created keep working. Served to the client; flip to
# True (and the client fallback in webapp/lib/app-core.js to 1) to re-enable.
FORGE_ENABLED = False
# Crafting a usable "terminal" item (an external-service connection) in the Forge: paid in purple balls.
CREATE_USABLE_ITEM_COST       = 1_000   # purple balls to create one usable terminal item
CREATE_USABLE_ITEM_BALL_COLOR = "purple"
# Bonus (level) of the shared "Basic Engine" base module: the engine speed every starter ship begins
# at — a plain base module at bonus 1 like the others. Shared row — migration 0009 sets an existing row
# to this value (already applied on live DBs; a fresh galaxy creates the row at 1).
BASIC_ENGINE_BONUS = 1
# Ball colour paying for the ship itself — level upgrades and hull repairs: gray, the common "metal" ball.
SHIP_BALL_COLOR = "gray"
SHIP_UPGRADE_BASE_COST = 3_600   # gray balls for the first ship upgrade (1 -> 2); ×1.5 per level after
SHIP_UPGRADE_FACTOR = 1.5
SHIP_REPAIR_COST_PER_HP = 1
SHIP_REPAIR_AWAY_MULTIPLIER = 2   # repairs away from one of your own colonies cost double
# Claiming a planet: CLAIM_BALL_COST balls of CLAIM_BALL_COLOR (gray, the common ball that also pays for
# the ship) = one hour of base production (1/s).
CLAIM_BALL_COLOR = "gray"
CLAIM_BALL_COST = 3_600
# Each planet already owned makes the next claim dearer: CLAIM_BALL_COST x CLAIM_COST_GROWTH^(owned-1)
# (game/economy.claim_cost), so a big empire cannot snowball the free pool.
CLAIM_COST_GROWTH = 1.1
# Diminishing returns: while a player owns at most PRODUCTION_FULL_PLANETS planets each produces at its
# full rate; past that every planet of theirs produces sqrt(PRODUCTION_FULL_PLANETS / owned) of it
# (game/economy.production_efficiency), so total income keeps growing, but ever slower.
PRODUCTION_FULL_PLANETS = 20

# TheConquister37: a special sanctuary planet, the "throne" of the former Telegram game. One ship at a
# time sits on it; whoever stops there drives the previous holder out (pushed to a neighbouring node)
# and starts earning CONQUISTER_BALLS_PER_SECOND balls of a random colour (drawn with BALL_COLOR_WEIGHTS
# on entry), credited to the ship hold only when it leaves (hold-capped, the rest is lost). Owned by a
# system player (CONQUISTER_PLAYER_ID, the id the retired TheConquister NPC once used) so it can never
# be claimed, conquered or handed out at registration. See api/services/conquister_planet_service.py.
CONQUISTER_NAME = "TheConquister37"
CONQUISTER_PLAYER_ID = -2
CONQUISTER_BALLS_PER_SECOND = 1
# Players the rankings never show. Every other negative-id player is listed there as an NPC; the throne's
# system owner is not a player at all.
LEADERBOARD_HIDDEN_PLAYER_IDS = frozenset({CONQUISTER_PLAYER_ID})
# --- Ball production/storage (base rate + planet level) ---
BALL_PRODUCTION_PER_LEVEL = 1    # balls/second for the base step and each planet level
BALL_CAPACITY_PER_LEVEL = 100_000

# New players' capital starts with a head start of its own (gray) balls equal to a full 60 minutes of
# base production (1/s), so they already hold CLAIM_BALL_COST and can make their first claim
# without waiting.
STARTER_BALL_BONUS = 60 * 60 * BALL_PRODUCTION_PER_LEVEL  # = 3_600 (= CLAIM_BALL_COST)

# --- Ship energy ---
SHIP_GENERATOR_ENERGY_PER_BONUS = 10  # energy/second per generator module bonus
SHIP_BATTERY_CAPACITY_PER_BONUS = 200 # energy stored per battery module bonus
MODULE_ENERGY_PER_BONUS = 1           # passive module draw (weapon/shields/sensors/cloaking/terraform), per bonus, per second
ENGINE_ENERGY_PER_BONUS = 1           # engine, per bonus, per second, only while moving

COMBAT_SCALE = 100
COMBAT_DEFENSE_WEIGHT = 2

# --- Combat initiative, accuracy, and ambush (ship duels and planet assaults) ---
# Before the simultaneous exchange, one side fires an unanswered "opening salvo". In a ship
# duel the higher (engine_speed + effective_sensors) opens fire, ties going to the attacker;
# in a planet assault the garrison opens fire on its home turf. An attacker the defender
# cannot resolve to "intel" (cloaking > the defender's sensors / a planet's watch) instead
# decloaks and fires an amplified, undodgeable ambush salvo, so cloaking + scouting earn
# first blood.
COMBAT_AMBUSH_MULTIPLIER = 1.5
# Sensors improve targeting against a fast (evasive) enemy: a positive sensors-minus-speed
# edge raises the lower bound of the damage roll (accuracy) and grants a crit chance, both
# saturating via cap * edge / (edge + half) -- the same shape as scaled_damage's mitigation,
# so they stay independent of the absolute module-bonus scale. The *_HALF knobs are the edge
# at which half the cap is reached; calibrated to the ~0..25 effective module-bonus range
# (MAX_MODULE_BONUS amplified by green/blue) and meant to be tuned against live loadouts.
COMBAT_ACCURACY_CAP = 0.4
COMBAT_ACCURACY_HALF = 15
COMBAT_CRIT_CHANCE_CAP = 0.25
COMBAT_CRIT_HALF = 15
COMBAT_CRIT_MULTIPLIER = 1.5

# Garrison HP scales with planet level, matching ship hull (1000 * level), plus a
# base home-turf bonus of one level's worth so it stays ahead by +1 level: a level L
# planet defends with HP 1000 * (L + 1) and attack/defense L + GARRISON_ATK_DEF_BONUS.
GARRISON_BASE_HP          = 1000
GARRISON_HP_PER_LEVEL     = 1000
GARRISON_ATK_DEF_BONUS    = 1
# A planet has no sensors of its own; its home "watch" rating -- what a cloaked ship must
# beat to ambush the garrison -- scales with planet level.
GARRISON_WATCH_PER_LEVEL  = 1

# --- Novice protection ---
# Players below this ascension are shielded from PvP (attack, boarding, conquest,
# enemy terraforming) until they either cross the threshold or commit an act of
# aggression (which permanently waives protection). Balance knob: tune against the
# real early-game ascension distribution.
NOVICE_ASCENSION_THRESHOLD = 25

# Adding a flavor quote from the chats (/addquote, api/services/quote_service.py) costs this many gray
# balls from a ship hold — the former bot's price, 1000 palle.
QUOTE_COST = 1000

# Attack stamina (game/stamina.py): every conquest attempt spends one charge, won or lost (attacks
# between ships are free); a ship holds at most ATTACK_CHARGES_MAX and gets one back every
# ATTACK_CHARGE_SECS, so conquests (NPCs included) are a short burst and then at most one per period.
ATTACK_CHARGES_MAX = 3
ATTACK_CHARGE_SECS = 20 * 60
# Each conquest attempt also drains this fraction of the ship's battery capacity (refused below it): a
# moment of low energy (no jump away, no terraforming) right after a fight.
ATTACK_ENERGY_BATTERY_FRACTION = 0.5

TRAVEL_SECS_PER_UNIT = 30
# Global scale on real-time travel ETA, applied at hop-time only (not at weight
# generation), so graph weights and Dijkstra paths stay unchanged while every trip
# is sped up uniformly. 0.25 = all travel takes a quarter as long.
TRAVEL_TIME_MULTIPLIER = 0.25
DEBUG_TRAVEL_SECS_PER_HOP = 10

# Per-edge hop ETA: eta_minutes = G(dist) = truncated_bell_inverse_cdf(distance_cdf(dist))
# (see game/galaxy_layout.py). distance_cdf is the baked empirical CDF of edge distances below,
# turning each edge's drawn length into a uniform percentile; the truncated-normal inverse CDF maps
# that percentile onto a bell over [HOP_MIN, HOP_MAX] minutes centered on HOP_CENTER. Both factors
# are monotonic, so G is monotonic in distance (a longer hop on the map is never faster), the
# marginal is bell-shaped, and it is a pure per-edge function (no global ranking) — so on-demand
# nodes get a stable ETA without re-touching existing edges. The stored weight is
# round(eta_minutes * 60 / TRAVEL_SECS_PER_UNIT).
HOP_MIN_MINUTES = 10.0
HOP_MAX_MINUTES = 60.0
HOP_CENTER_MINUTES = 35.0
HOP_SIGMA_MINUTES = 25.0 / 3.0   # [10, 60] sits at HOP_CENTER -/+ 3 sigma
# Empirical edge-distance CDF, calibrated on a ~2000-node galaxy as (distance, cumulative_prob)
# knots (linearly interpolated). The center can drift a few minutes for very different galaxy
# sizes; distances beyond the ends clamp the percentile to [0, 1] (so the ETA stays in [10, 60]).
DISTANCE_CDF_KNOTS = (
    (2.7, 0.00), (17.3, 0.05), (23.8, 0.10), (29.7, 0.15), (34.9, 0.20),
    (40.0, 0.25), (44.1, 0.30), (47.7, 0.35), (51.5, 0.40), (55.6, 0.45),
    (59.9, 0.50), (63.6, 0.55), (67.6, 0.60), (72.2, 0.65), (77.3, 0.70),
    (83.5, 0.75), (89.6, 0.80), (97.5, 0.85), (107.6, 0.90), (123.8, 0.95),
    (261.9, 1.00),
)

# Ball colours, most to least common. Gray pays for the ship (SHIP_BALL_COLOR), red for claims, each
# ship module upgrades with its own colour (MODULE_UPGRADE_BALL; red for the weapon), purple pays for
# terminal items.
BALL_COLORS = ["gray", "red", "yellow", "orange", "blue", "green", "brown", "white", "black", "purple"]
BALL_COLOR_WEIGHTS = [0.24, 0.20, 0.11, 0.10, 0.09, 0.08, 0.06, 0.05, 0.05, 0.02]
# Leaderboard "balls" score: points per ball owned, by color — rarer colors are worth more, following
# BALL_COLORS order (gray 1 ... purple 10). Counts balls in the player's ship holds and on the planets
# they own.
BALL_LEADERBOARD_POINTS = {color: rank for rank, color in enumerate(BALL_COLORS, start=1)}
# Ball colour a new player's capital produces: gray, so the starter world pays for claims and the ship.
CAPITAL_BALL_COLOR = "gray"

# --- Random in-travel events (rolled at most once per ship per tick, on a completed hop) ---
# Player ships only; NPCs never roll. Hazards are skipped for novice-protected players (only the
# salvage boon can fire for them). Modules mitigate: sensors give a chance to avoid a hazard
# entirely, shields reduce hull damage / energy drain, the engine reduces a breakdown delay.
TRAVEL_EVENT_CHANCE = 0.08                 # chance of an event when a hop completes
TRAVEL_ASTEROID_HULL_FRAC = 0.12           # asteroid field: hull damage as a fraction of max hull
TRAVEL_IONSTORM_ENERGY_FRAC = 0.30         # ion storm: energy drain as a fraction of battery capacity
TRAVEL_BREAKDOWN_DELAY_SECS = 600          # engine fault: seconds added to the arrival time
TRAVEL_WRECK_BALLS = 1_800                 # derelict salvage: red balls recovered (capped by free hold)
TRAVEL_SENSORS_AVOID_PER_BONUS = 0.04      # per sensors effective-bonus: chance to detect & dodge a hazard
TRAVEL_SHIELDS_MITIGATE_PER_BONUS = 0.05   # per shields effective-bonus: damage/drain reduction
TRAVEL_ENGINE_MITIGATE_PER_BONUS = 0.05    # per engine effective-bonus: breakdown-delay reduction
TRAVEL_MITIGATE_CAP = 0.85                 # cap on any single mitigation factor

# ── Waypoint jumps (UO-style recall, sci-fi flavour) ───────────────────────────────────────────────
# A ship saves Waypoints and can Jump to one, skipping hop-by-hop travel. Balance: a jump costs a flat
# amount of energy — the full capacity of a level-1 (bonus-1) battery — has a per-ship cooldown, and is
# NOT instant: it charges while the ship sits docked and attackable, so an attack during the charge
# cancels it. All tunable.
JUMP_CHARGE_SECS = 0             # charge-up time before a jump completes (0 = instant; >0 leaves the ship vulnerable meanwhile)
JUMP_COOLDOWN_SECS = 300         # per-ship cooldown after a completed jump
JUMP_ENERGY_COST = SHIP_BATTERY_CAPACITY_PER_BONUS   # flat cost = a level-1 battery's full charge (bonus 1 × 200)
WAYPOINTS_CAPACITY = 16          # max saved waypoints per player (the virtual defaults don't count)
