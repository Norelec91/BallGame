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
PLANETS_PER_PLAYER = 10
# A destroyed NPC defender is re-seeded by the background tick this long after it dies. The
# planet remembers the death time (planets.npc_defender_died_at), so the cooldown survives
# restarts instead of the defender popping back on startup.
DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS = 10 * 60
# Default NPC offensive cadence: every interval the NPC sends up to one idle defender per real player
# toward the nearest eligible world — a player world to conquer or (when it may claim) an unclaimed
# neutral one (capitals, tutorial colonies, and novice-protected players are off limits; two attackers
# never hit the same planet). Driven by the background tick via npc_player_state.last_offensive_at, so
# the schedule survives restarts. An NPC may override offensive_interval_seconds for a faster/slower
# cadence.
DEFAULT_NPC_OFFENSIVE_INTERVAL_SECONDS = 60 * 60  # 3600s = 1 offensive/hour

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
# NPC defender combat modules are forged one notch above the player-craftable ceiling
# (MAX_MODULE_BONUS), so a defender out-guns any player loadout. Sensors/cloaking are kept weak
# (configured in game/galaxy_generation.py).
DEFAULT_NPC_DEFENDER_COMBAT_BONUS = MAX_MODULE_BONUS + 1
# NPC defenders are built one ship level above the player ceiling (MAX_SHIP_LEVEL), so their
# hull/HP also out-scale any player ship; players cannot reach this level (upgrade_ship caps at MAX).
DEFAULT_NPC_DEFENDER_LEVEL = MAX_SHIP_LEVEL + 1

BIO_ENERGY_COST = 100
TERRAFORM_ENERGY_COST = 10   # energy deducted from battery per terraform step
# Module crafting in the Forge (POST /ships/{id}/upgrade-module). Off: the endpoint refuses every
# craft (debug mode included) and the webapp hides the module section of the Forge. Terminal items
# (CREATE_USABLE_ITEM_*) are unaffected. Served to the client; flip to True to re-enable.
MODULE_CRAFTING_ENABLED = False
CRAFT_COST_PER_BONUS   = 4_000
CRAFT_RED_PER_BONUS    = 3_600   # red balls for a level-1 module; geometric ×CRAFT_RED_FACTOR per level
CRAFT_RED_FACTOR       = 1.5     # forge costs grow ×1.5 per module/colored-bonus level
CRAFT_YELLOW_PER_BONUS = 5_400   # yellow balls for -1 base module energy cost; geometric xCRAFT_RED_FACTOR per level
CRAFT_ORANGE_PER_BONUS = 8_100   # orange balls for +1 movement speed; geometric xCRAFT_RED_FACTOR per level
CRAFT_BLUE_PER_BONUS   = 12_150  # blue balls for overclock output/strain; geometric xCRAFT_RED_FACTOR per level
CRAFT_GREEN_PER_BONUS  = 18_225  # green balls for module output amplification; geometric xCRAFT_RED_FACTOR per level
# Crafting a usable "terminal" item (an external-service connection) in the Forge: paid in purple balls.
CREATE_USABLE_ITEM_COST       = 1_000   # purple balls to create one usable terminal item
CREATE_USABLE_ITEM_BALL_COLOR = "purple"
MAX_MODULE_TOTAL_BALLS       = 80_000  # max total balls for a normal craft
EXCEPTIONAL_CHANCE           = 0.20    # probability of exceptional when attempting high-ball craft
MAX_MODULE_EXCEPTIONAL_BALLS = 140_000  # absolute cap when attempting exceptional
MODULE_GREEN_MULTIPLIER_PER_BONUS = 0.15
MODULE_BLUE_OVERCLOCK_PER_BONUS = 0.20
# Bonus (level) of the shared "Basic Engine" base module: the engine speed every starter ship begins
# at — a plain base module at bonus 1 like the others. Shared row — migration 0009 sets an existing row
# to this value (already applied on live DBs; a fresh galaxy creates the row at 1).
BASIC_ENGINE_BONUS = 1
SHIP_UPGRADE_BASE_COST = 3_600   # red balls for the first ship upgrade (1 -> 2); ×1.5 per level after
SHIP_UPGRADE_FACTOR = 1.5
SHIP_REPAIR_COST_PER_HP = 1
SHIP_REPAIR_AWAY_MULTIPLIER = 2   # repairs away from one of your own colonies cost double
CLAIM_RED_BALL_COST = 3_600   # red balls to claim a planet = one hour of base production (1/s)
# --- Ball production/storage (base rate + planet stability) ---
BALL_PRODUCTION_PER_STABILITY = 1    # balls/second for each base/stability step
BALL_CAPACITY_PER_STABILITY = 100_000

# New players start with a red-ball head start equal to a full 60 minutes of base
# production (1/s), so they already hold CLAIM_RED_BALL_COST and can make their first
# claim without waiting.
STARTER_RED_BALL_BONUS = 60 * 60 * BALL_PRODUCTION_PER_STABILITY  # = 3_600 (= CLAIM_RED_BALL_COST)

# --- Ship energy ---
SHIP_GENERATOR_ENERGY_PER_BONUS = 10  # energy/second per generator module bonus
SHIP_BATTERY_CAPACITY_PER_BONUS = 200 # energy stored per battery module bonus
MODULE_ENERGY_PER_BONUS = 1           # passive module draw (weapon/shields/sensors/cloaking/terraform), per bonus, per second
ENGINE_ENERGY_PER_BONUS = 1           # engine, per bonus, per second, only while moving
# --- Live (runtime) overvolt: a per-module toggle that boosts output for extra energy drain ---
# Unlike the crafted blue overclock (frozen at forge time), this is flipped on/off live and paid
# for per second. Strain scales with the module's base bonus so overvolting a strong module costs
# proportionally more; OUTPUT is the flat effectiveness boost while the toggle is on. STRAIN is
# tuned so a generator at the ship's module tier sustains ~2 combat overvolts at once, the rest
# being a battery-limited burst (engine strain, like its base draw, applies only while moving).
OVERVOLT_STRAIN_PER_BONUS = 2        # extra energy/second per module bonus while overvolted
OVERVOLT_OUTPUT_BONUS = 0.50         # +50% effective module output while overvolted

COMBAT_SCALE = 100
COMBAT_DEFENSE_WEIGHT = 2

# --- Combat initiative, accuracy, and ambush (ship duels and planet assaults) ---
# Before the simultaneous exchange, one side fires an unanswered "opening salvo". In a ship
# duel the higher (engine_speed + effective_sensors) opens fire, ties going to the attacker;
# in a planet assault the garrison opens fire on its home turf. An attacker the defender
# cannot resolve to "intel" (cloaking >= the defender's sensors / a planet's watch) instead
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
GARRISON_HP_PER_STABILITY = 0
GARRISON_ATK_DEF_BONUS    = 1
# A planet has no sensors of its own; its home "watch" rating -- what a cloaked ship must
# match or beat to ambush the garrison -- scales with planet level.
GARRISON_WATCH_PER_LEVEL  = 1

# --- Novice protection ---
# Players below this ascension are shielded from PvP (attack, boarding, conquest,
# enemy terraforming) until they either cross the threshold or commit an act of
# aggression (which permanently waives protection). Balance knob: tune against the
# real early-game ascension distribution.
NOVICE_ASCENSION_THRESHOLD = 25

TRAVEL_SECS_PER_UNIT = 30
# Global scale on real-time travel ETA, applied at hop-time only (not at weight
# generation), so graph weights and Dijkstra paths stay unchanged while every trip
# is sped up uniformly. 0.5 = all travel takes half as long.
TRAVEL_TIME_MULTIPLIER = 0.5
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
TG_TEXT_LIMIT = 4_096

BALL_COLORS = ["red", "yellow", "orange", "blue", "green", "purple"]
BALL_COLOR_WEIGHTS = [0.35, 0.25, 0.18, 0.12, 0.07, 0.03]
CAPITAL_BALL_COLOR = "red"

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
JUMP_CHARGE_SECS = 60            # charge-up time before a jump completes (ship is vulnerable meanwhile)
JUMP_COOLDOWN_SECS = 300         # per-ship cooldown after a completed jump
JUMP_ENERGY_COST = SHIP_BATTERY_CAPACITY_PER_BONUS   # flat cost = a level-1 battery's full charge (bonus 1 × 200)
WAYPOINTS_CAPACITY = 16          # max saved waypoints per player (the virtual defaults don't count)
