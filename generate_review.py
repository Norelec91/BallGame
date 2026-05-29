"""Game design review generator -- outputs Ball_Game_Design_Review.pdf."""

from fpdf import FPDF
from fpdf.enums import XPos, YPos

OUTPUT = "Ball_Game_Design_Review.pdf"

SECTIONS = [
    {
        "title": "1. Executive Summary",
        "body": (
            "Ball Game is a real-time, asynchronous multiplayer space-strategy game in the 4X tradition "
            "(eXplore, eXpand, eXploit, eXterminate). Players colonise procedurally generated planets spread "
            "across a barred-spiral galaxy, terraform their surfaces, cultivate self-sustaining biospheres, and "
            "compete for galactic dominance via a leaderboard metric called Ascension.\n\n"
            "The game's strongest design choice is its time-based economy: all resource accrual happens in real "
            "time using elapsed-time timestamps rather than discrete server ticks. This lets players log out, "
            "return hours later, and collect offline production -- a mobile-first pattern that respects player "
            "time and encourages light daily engagement sessions rather than session-length grinding.\n\n"
            "The current build delivers a complete core loop with terraforming, biosphere chaining, ship combat, "
            "module customisation, and a functioning Android client. Several systems (guilds, trading, robot "
            "factories) are implied by the architecture but not yet implemented. The game is ready for early "
            "multiplayer testing with a focused set of balance adjustments and a few UX refinements."
        ),
    },
    {
        "title": "2. Core Game Loop",
        "body": (
            "The primary loop proceeds as follows:\n\n"
            "  Colonise a planet  ->  Terraform atmosphere & temperature toward ideal bands  ->  "
            "Unlock and populate biosphere species  ->  Collect ball production from planet  ->  "
            "Spend balls to upgrade ships and modules  ->  Use upgraded ships to expand to new planets "
            "or attack rivals  ->  Repeat.\n\n"
            "This loop is clean and self-reinforcing. Each step funds the next. Terraforming raises a "
            "planet level, which unlocks more biosphere slots, which raises Stability, which both "
            "increases ball production rate and grants Ascension points.\n\n"
            "The background tick fires every 30 seconds but is not the source of truth -- it is only a "
            "clean-up pass that drains the timestamp-based accrual into database rows. This is an elegant "
            "architectural choice: the game can scale tick frequency independently of the economy pace.\n\n"
            "Decay (atmosphere and temperature drifting back toward starting values every 15 minutes) "
            "provides a meaningful maintenance obligation. However, decay only fires when level > stability, "
            "so perfectly maintained planets are immune -- a good safety valve that prevents losses while "
            "asleep, but means decay is most punishing at mid-progression."
        ),
    },
    {
        "title": "3. Progression Systems",
        "subsections": [
            {
                "subtitle": "3.1 Planet Progression",
                "body": (
                    "Planet level (0-5) is determined by concentric bands around the ideal target of 50/50:\n\n"
                    "  Level 5: atmosphere 49-51, temperature 49-51\n"
                    "  Level 4: 39-59 / 39-59\n"
                    "  Level 3: 29-69 / 29-69\n"
                    "  Level 2: 19-79 / 19-79\n"
                    "  Level 1:  9-89 /  9-89\n"
                    "  Level 0: outside all bands\n\n"
                    "Each terraform step costs 10 energy and shifts one dimension by 1 point. Starting "
                    "values can be anywhere from 0 to 100, so a new player could face up to 100 steps "
                    "(1,000 energy) just to reach Level 1 -- a heavy initial investment. Consider adding a "
                    "'planetary survey' mechanic that lets players choose starting planets closer to the "
                    "ideal bands, or reducing the cost for the first 10 steps.\n\n"
                    "The Level 5 band (49-51 in both dimensions) is a 3x3 square in a 100x100 grid. "
                    "Reaching and maintaining it against 15-minute decay is a satisfying endgame challenge, "
                    "but the jump from Level 4 to Level 5 may feel disproportionately difficult."
                ),
            },
            {
                "subtitle": "3.2 Biosphere Progression",
                "body": (
                    "The biosphere prerequisite chain (grass -> plants -> trees -> herbivores -> carnivores) "
                    "is elegant and thematic. Stability = min(grass, plants, trees, herbivores, carnivores) "
                    "creates a balanced-diet constraint that forces investment in every species.\n\n"
                    "Each species costs 100 energy. Biosphere expansion is the primary ongoing energy sink "
                    "for established players -- energy spent on biosphere is energy not spent on terraforming "
                    "or combat, creating genuine trade-offs.\n\n"
                    "Giving each organism a unique name (defaulting to 'Type #N', overridable by the player) "
                    "is a delightful personalisation hook. The galaxy-wide uniqueness constraint adds a "
                    "competitive social layer.\n\n"
                    "One design gap: there is no biosphere indicator on the map screen. Players must navigate "
                    "to the individual planet screen to see their ecosystems. A small stability badge on the "
                    "map node would reduce friction significantly."
                ),
            },
            {
                "subtitle": "3.3 Ship & Module Progression",
                "body": (
                    "Ships scale from Level 1 to Level 6, with hull, hold, and HP scaling linearly "
                    "(1,000 / 10,000 / 1,000 HP per level). Upgrade costs follow an exponential curve "
                    "(10,000 x 1.5^level) -- a standard and well-understood progression gate.\n\n"
                    "The eight module slots (generator, battery, engine, terraform, weapon, shields, sensors, "
                    "cloaking) each accept a bonus of 0-6, creating over 5.7 million theoretical loadout "
                    "combinations. In practice roles will converge; exotic module types with non-linear effects "
                    "could preserve diversity in late game.\n\n"
                    "Ball colour requirements per slot (yellow = power, orange = combat, blue = engine, "
                    "green = terraform) act as a natural resource-routing puzzle that prevents collapsing "
                    "onto a single currency."
                ),
            },
            {
                "subtitle": "3.4 Ascension",
                "body": (
                    "Ascension is the primary competitive metric, earned by terraforming (per level and "
                    "stability gain) and biosphere expansion (per species added). It is never spent -- "
                    "a pure prestige score.\n\n"
                    "It currently lacks breadth: a player with one perfectly cultivated Level-5 planet "
                    "could outrank a player with many moderately developed planets. Consider adding breadth "
                    "bonuses (e.g., Ascension per distinct planet owned above a threshold level) to reward "
                    "empire expansion alongside single-planet perfection."
                ),
            },
        ],
    },
    {
        "title": "4. Economy & Resource Design",
        "body": (
            "Ball Game runs a multi-currency economy across six ball colours, all mined at the same "
            "aggregate rate (stability + 1 balls/second), with weighted spawn distribution:\n\n"
            "  Red 35% | Yellow 25% | Orange 18% | Blue 12% | Green 7% | Purple 3%\n\n"
            "This mirrors a 'common to rare' rarity gradient. Red balls are everyday currency; purple balls "
            "are prestige resources. The current game does not yet distinguish purple ball sinks from other "
            "colours -- their rarity implies they should gate the most powerful upgrades.\n\n"
            "Storage capacity of (stability + 1) x 100,000 balls per planet is generous but caps production "
            "when full. Notifications alert the owner to full storage -- a solid UX touch that prevents silent "
            "waste.\n\n"
            "The economy lacks player-to-player trading. Ships can be boarded and looted, but there is no "
            "voluntary exchange mechanism. Adding a trade-post mechanic at neutral nodes would enable "
            "specialisation and enrich the social economy."
        ),
    },
    {
        "title": "5. Combat System",
        "body": (
            "Ship-to-ship combat resolves in up to 500 rounds using:\n\n"
            "  mitigation = attack / (attack + 2 x defense)\n"
            "  raw_damage  = attack x 100 x mitigation x random(0.8, 1.2)\n\n"
            "The COMBAT_DEFENSE_WEIGHT of 2 means equal attack and defense results in 33% damage per "
            "round -- defense is structurally stronger, which is appropriate: aggressors should not "
            "trivially dismantle defenders.\n\n"
            "The four stances (Neutral, Aggressive, Defensive, Evasive) add meaningful pre-combat "
            "decision-making. Evasive's 25% per-round dodge is powerful and may make it dominant in "
            "most defensive scenarios -- worth monitoring in playtesting.\n\n"
            "Boarding on winning (loot items from the defeated hold) is a strong incentive for offensive "
            "play. Capital planet protection provides a guaranteed safe harbour critical for new player "
            "retention. Planet invasion resets the mining timestamp -- a clean, punishing penalty."
        ),
    },
    {
        "title": "6. Energy System",
        "body": (
            "Energy is a continuous real-time resource bridging ship capability and planet interaction:\n\n"
            "  Generator: 10 energy/bonus/second (production)\n"
            "  Battery:   200 energy/bonus (storage capacity)\n"
            "  Consumers: sensors, cloaking, terraform, engine -- 1 energy/bonus/second each\n\n"
            "A ship without a generator is immediately helpless: no combat, no terraforming, no sensors. "
            "Consider allowing minimal baseline generation (5 energy/second from the hull) so that no "
            "generator means weak, not completely helpless.\n\n"
            "The energy budget puzzle is one of the best design elements: balancing generator slots, "
            "battery slots, and consumption from every other module creates genuine strategic trade-offs. "
            "A terraform-specialised ship (terraform + battery, minimal weapons) is a distinct role from "
            "a combat ship -- reinforcing the value of fleet composition."
        ),
    },
    {
        "title": "7. Galaxy & Movement Design",
        "body": (
            "The procedurally generated galaxy (1,000 x 1,000 x 1,000 unit cube) uses a density function "
            "tuned to produce a barred-spiral shape. Each new node connects to its 3 nearest neighbours, "
            "creating a sparse graph where frontier planets require multi-hop journeys.\n\n"
            "Travel time per hop: max(1, distance x 30 seconds / engine_bonus). Crossing the galaxy could "
            "take many hours -- clearly a background process. Engine upgrades scale inversely with travel "
            "time, making the engine one of the highest-value modules for an expansionist player.\n\n"
            "Mid-journey reversal or destination change adds tactical nuance without complexity. Dijkstra "
            "pathfinding is entirely hidden -- a good abstraction for mobile.\n\n"
            "Space Depots (neutral node item storage) are defined in the data model but not prominently "
            "featured. These could become trading posts or resupply stations, adding strategic waypoints "
            "to long inter-system journeys."
        ),
    },
    {
        "title": "8. Multiplayer & Social Design",
        "body": (
            "Ball Game's multiplayer model is competitive-individualist: players compete for Ascension "
            "rank, invade planets, and board ships. There is no cooperative infrastructure (no guilds, "
            "no alliances, no shared ownership).\n\n"
            "The real-time notification system (SSE bus + FCM push on Android) is a strong foundation. "
            "Players receive alerts for combat results, planet conquest, decay events, and full storage -- "
            "the right urgency signals for a mostly background game.\n\n"
            "The leaderboard with search and public profiles is minimal but functional. Adding a recent "
            "activity feed (last 5 Ascension changes, recent invasions) would surface interesting drama "
            "and encourage players to check back.\n\n"
            "Direct Messages are modelled in the database but not yet in the UI -- finishing this feature "
            "would allow diplomacy and alliance coordination to emerge organically.\n\n"
            "Detection and cloaking introduce a fog-of-war layer that rewards sensor investment. The "
            "three-tier model (intel / contact / hidden) is elegant and creates scout-vs-ambusher dynamics."
        ),
    },
    {
        "title": "9. UI & UX Assessment",
        "body": (
            "The 3D map is the centrepiece of the experience. WebGL planet rendering and a 3D galaxy "
            "view on mobile are ambitious; the Capacitor wrapper means the client is a WebView running "
            "WebGL -- performance will vary significantly across Android devices.\n\n"
            "Navigation is screen-based (map -> planet, map -> ship, map -> leaderboard) with a SPA-style "
            "history stack. Main friction points:\n\n"
            "  Planet details require leaving the map screen entirely -- a slide-in panel or bottom sheet "
            "could show key stats without a full navigation transition.\n\n"
            "  Module management on the ship screen is likely dense on small screens; a guided "
            "'recommended loadout' mode could help new players.\n\n"
            "  No tutorial or onboarding flow was observed. The first session will be confusing for "
            "players unfamiliar with 4X conventions.\n\n"
            "The 90s RTS aesthetic (dark blue, retro controls) is a distinctive identity. Consistent "
            "iconography (ship silhouettes, planet type icons) would reinforce the theme without "
            "requiring full art production."
        ),
    },
    {
        "title": "10. Balance Analysis",
        "subsections": [
            {
                "subtitle": "10.1 New Player Experience",
                "body": (
                    "A new player starts with one Level-1 ship and no planets. Once colonised, ball "
                    "production begins at Stability 0 (1 ball/second), but with no biosphere there is no "
                    "Ascension gain until terraforming raises the level.\n\n"
                    "The new-player ramp is steep. The first 500+ energy must be spent on terraform steps "
                    "before any biosphere species can be purchased, and energy recharges at 10 energy/second "
                    "with a base generator -- so the first Level-1 milestone could take 50+ idle seconds. "
                    "The feedback loop before the first Ascension point could be tightened.\n\n"
                    "Recommendation: Grant 1-2 Ascension points for the first colonisation and first "
                    "terraform step to give new players immediate forward momentum."
                ),
            },
            {
                "subtitle": "10.2 Mid-Game Power Curves",
                "body": (
                    "A player with three Level-3 planets (stability 2 each) produces roughly 9 balls/second. "
                    "Ship upgrade from Level 3 to Level 4 costs roughly 33,750 balls -- about 62 minutes of "
                    "uninterrupted production. This sits within a reasonable daily engagement window.\n\n"
                    "Module upgrade at 4,000 balls per bonus point means a full Level-6 module (bonus 0 to "
                    "bonus 6) costs 24,000 balls -- less than a single ship-level upgrade. Module investment "
                    "may be undervalued relative to ship levels; players who rush modules on a low-level ship "
                    "may outperform those who prioritise ship upgrades. Monitor this ratio in playtesting."
                ),
            },
            {
                "subtitle": "10.3 Late-Game & Endgame",
                "body": (
                    "The current Ascension formula has a hard ceiling: once all planets are Level 5 / "
                    "Stability 5 with full biospheres, Ascension gain stops. The endgame becomes purely "
                    "competitive with no further progression hooks.\n\n"
                    "Introducing prestige mechanics, galaxy-wide events, or repeatable sinks (rare species "
                    "costing purple balls to maintain) would extend meaningful play past the ceiling. "
                    "Alternatively, a prestige-reset path (sacrifice Ascension for a permanent empire buff) "
                    "could add a long-term layer without new content production."
                ),
            },
        ],
    },
    {
        "title": "11. Strengths",
        "body": (
            "Clean offline-first economy via timestamp-based accrual -- a best practice for mobile 4X.\n\n"
            "Multi-dimensional module loadout with genuine energy trade-offs creates meaningful strategic "
            "depth without overwhelming complexity.\n\n"
            "Biosphere chain (grass -> herbivore -> carnivore) is thematic, intuitive, and emotionally "
            "engaging thanks to custom naming of every organism.\n\n"
            "Ball colour routing (each colour required for a specific module type) creates a natural "
            "resource-diversity incentive without requiring explicit tutorial.\n\n"
            "Detection / cloaking three-tier system (intel / contact / hidden) is elegant and creates "
            "scout-vs-ambusher gameplay from simple arithmetic.\n\n"
            "Combat stance system adds a pre-fight decision layer that rewards scouting your opponent.\n\n"
            "Real-time notification delivery (SSE + FCM) is robust and correctly prioritised for a "
            "background mobile game.\n\n"
            "Capital planet protection provides a guaranteed foothold critical for new player retention "
            "in an adversarial multiplayer environment."
        ),
    },
    {
        "title": "12. Recommendations",
        "body": (
            "Priority 1 -- Retention & Onboarding:\n"
            "  Add a 3-5 step interactive tutorial for first colonisation and terraform.\n"
            "  Grant small Ascension bonuses for first colonisation and first terraform step.\n"
            "  Add a 'recommended loadout' hint before the player opens the module screen.\n\n"
            "Priority 2 -- Balance Refinements:\n"
            "  Audit Evasive stance: 25% dodge may be dominant in too many scenarios. Consider capping "
            "to 20% or adding a Sensors counter (Sensors bonus reduces dodge chance).\n"
            "  Add a minimum baseline ship energy so no generator means weak, not helpless.\n"
            "  Add an Ascension breadth bonus (e.g., +5 per planet above Level 3) to reward expansion.\n\n"
            "Priority 3 -- Social & Economy:\n"
            "  Finish the Direct Messages UI -- diplomacy will emerge once players can communicate.\n"
            "  Add a voluntary trade mechanic at Space Depot nodes.\n"
            "  Show a small Stability indicator on map nodes to reduce per-planet navigation.\n\n"
            "Priority 4 -- Endgame:\n"
            "  Introduce repeatable Ascension sinks (rare species requiring purple balls).\n"
            "  Consider a soft prestige / ascension-reset path with permanent empire bonuses."
        ),
    },
    {
        "title": "13. Conclusion",
        "body": (
            "Ball Game is a well-architected mobile 4X with a coherent core loop, a clean economic "
            "model, and several standout mechanics (biosphere naming, energy trade-offs, detection tiers). "
            "Its biggest risks are the steep new-player ramp and the eventual Ascension ceiling -- both "
            "tractable with targeted design work.\n\n"
            "The codebase architecture (separation of game logic, repositories, and API layer; timestamp-"
            "based accrual; SSE + FCM notification pipeline) is solid and will support feature expansion "
            "without major refactoring. The game is ready for a closed multiplayer test with 10-20 players "
            "to validate core loop timing, identify balance outliers, and surface UX friction before a "
            "wider launch.\n\n"
            "Overall rating: 7.5 / 10 -- a promising and mechanically interesting game that needs "
            "onboarding polish and endgame depth to reach its full potential."
        ),
    },
]

MARGIN = 18
LINE_HEIGHT = 6
SECTION_SPACING = 8
BODY_FONT_SIZE = 10
HEADING1_SIZE = 14
HEADING2_SIZE = 11

DARK_BG = (12, 20, 48)
ACCENT = (70, 160, 255)
WHITE = (255, 255, 255)
LIGHT_GREY = (220, 225, 240)
DARK_TEXT = (30, 35, 60)

TITLE = "Ball Game -- Game Design Review"


class ReviewPDF(FPDF):

    def header(self):
        if self.page_no() == 1:
            return
        self.set_fill_color(*DARK_BG)
        self.rect(0, 0, self.w, 12, "F")
        self.set_font("Helvetica", "B", 8)
        self.set_text_color(*ACCENT)
        self.set_xy(MARGIN, 3)
        self.cell(0, 6, TITLE, align="L")
        self.set_text_color(*LIGHT_GREY)
        self.cell(0, 6, f"Page {self.page_no()}", align="R", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.ln(2)

    def footer(self):
        self.set_y(-12)
        self.set_fill_color(*DARK_BG)
        self.rect(0, self.h - 12, self.w, 12, "F")
        self.set_font("Helvetica", "", 7)
        self.set_text_color(*ACCENT)
        self.set_x(MARGIN)
        self.cell(0, 8, "Ball Game -- Game Design Review | Confidential", align="C")

    def cover_page(self):
        self.set_fill_color(*DARK_BG)
        self.rect(0, 0, self.w, self.h, "F")
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN, 55, self.w - 2 * MARGIN, 1.5, "F")
        self.rect(MARGIN, 58, self.w - 2 * MARGIN, 0.4, "F")
        self.set_font("Helvetica", "B", 26)
        self.set_text_color(*ACCENT)
        self.set_xy(0, 65)
        self.cell(self.w, 14, "BALL GAME", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.set_font("Helvetica", "", 14)
        self.set_text_color(*LIGHT_GREY)
        self.cell(self.w, 8, "Game Design Review", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.ln(6)
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN, self.get_y(), self.w - 2 * MARGIN, 0.4, "F")
        self.ln(10)
        self.set_font("Helvetica", "I", 11)
        self.set_text_color(180, 200, 255)
        self.set_x(MARGIN)
        self.multi_cell(
            self.w - 2 * MARGIN, 7,
            "A real-time multiplayer space-strategy game -- colonise planets, master biospheres, and ascend.",
            align="C",
        )
        self.ln(16)
        info_lines = [
            ("Genre", "4X Space Strategy -- Mobile-First"),
            ("Platform", "Android (Capacitor / WebGL) + Web"),
            ("Review Date", "May 2026"),
            ("Build", "FastAPI microservice + WebGL client"),
            ("Rating", "7.5 / 10"),
        ]
        col_w = (self.w - 2 * MARGIN) / 2
        for label, value in info_lines:
            self.set_x(MARGIN + col_w * 0.15)
            self.set_font("Helvetica", "B", 9)
            self.set_text_color(*ACCENT)
            self.cell(col_w * 0.4, 7, label.upper() + ":", new_x=XPos.RIGHT)
            self.set_font("Helvetica", "", 9)
            self.set_text_color(*WHITE)
            self.cell(col_w * 1.2, 7, value, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN, self.h - 30, self.w - 2 * MARGIN, 0.4, "F")
        self.set_xy(MARGIN, self.h - 26)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(140, 160, 200)
        self.cell(0, 6, "Confidential -- Game Design Document", align="C")

    def table_of_contents(self, sections):
        self.set_fill_color(*DARK_BG)
        self.rect(0, 0, self.w, self.h, "F")
        self.set_font("Helvetica", "B", 16)
        self.set_text_color(*ACCENT)
        self.set_xy(MARGIN, 20)
        self.cell(0, 10, "Table of Contents", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN, self.get_y() + 1, self.w - 2 * MARGIN, 0.5, "F")
        self.ln(8)
        for s in sections:
            self.set_font("Helvetica", "B", 10)
            self.set_text_color(*LIGHT_GREY)
            self.set_x(MARGIN)
            self.cell(0, 7, s["title"], new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            for sub in s.get("subsections", []):
                self.set_font("Helvetica", "", 9)
                self.set_text_color(160, 180, 220)
                self.set_x(MARGIN + 8)
                self.cell(0, 6, sub["subtitle"], new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    def section_heading(self, text):
        self.ln(SECTION_SPACING)
        bar_y = self.get_y()
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN - 4, bar_y, 3, HEADING1_SIZE * 0.6, "F")
        self.set_font("Helvetica", "B", HEADING1_SIZE)
        self.set_text_color(*DARK_BG)
        self.set_x(MARGIN)
        self.cell(0, HEADING1_SIZE * 0.7, text, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.set_fill_color(*ACCENT)
        self.rect(MARGIN, self.get_y() + 1, self.w - 2 * MARGIN, 0.5, "F")
        self.ln(4)

    def subsection_heading(self, text):
        self.ln(4)
        self.set_font("Helvetica", "B", HEADING2_SIZE)
        self.set_text_color(*DARK_BG)
        self.set_x(MARGIN)
        self.cell(0, HEADING2_SIZE * 0.75, text, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        self.ln(1)

    def body_text(self, text):
        self.set_font("Helvetica", "", BODY_FONT_SIZE)
        self.set_text_color(*DARK_TEXT)
        self.set_x(MARGIN)
        self.multi_cell(self.w - 2 * MARGIN, LINE_HEIGHT, text)


def build_pdf():
    pdf = ReviewPDF(orientation="P", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=True, margin=16)
    pdf.set_margins(MARGIN, 14, MARGIN)
    pdf.add_page()
    pdf.cover_page()
    pdf.add_page()
    pdf.table_of_contents(SECTIONS)
    for section in SECTIONS:
        pdf.add_page()
        pdf.section_heading(section["title"])
        if "body" in section:
            pdf.body_text(section["body"])
        for sub in section.get("subsections", []):
            pdf.subsection_heading(sub["subtitle"])
            pdf.body_text(sub["body"])
    pdf.output(OUTPUT)
    print(f"PDF written to: {OUTPUT}")


if __name__ == "__main__":
    build_pdf()
