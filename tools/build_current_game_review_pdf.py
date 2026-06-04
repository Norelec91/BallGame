r"""Build the current Ball Game design review PDF.

Run from the repository root:

    .\.venv\Scripts\python.exe tools\build_current_game_review_pdf.py

Output:
    Ball_Game_Design_Review_2026-06-03.pdf
"""
from __future__ import annotations

from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    Image,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "Ball_Game_Design_Review_2026-06-03.pdf"

SHOTS = {
    "onboard_planet": ROOT / "review_onboarding_planet.png",
    "onboard_ship": ROOT / "review_onboarding_ship.png",
    "onboard_map": ROOT / "review_onboarding_map.png",
    "planet": ROOT / "review_game_map.png",
    "ship": ROOT / "review_game_ship.png",
    "forge": ROOT / "review_game_forge.png",
    "space": ROOT / "review_game_space_map.png",
}

PAGE_W, PAGE_H = letter
CONTENT_W = PAGE_W - (2 * inch)

INK = colors.HexColor("#101828")
MUTED = colors.HexColor("#667085")
BLUE = colors.HexColor("#1F4E8C")
TEAL = colors.HexColor("#0F7B8A")
GREEN = colors.HexColor("#067647")
LIGHT_TEAL = colors.HexColor("#E8F6F7")
LIGHT_BLUE = colors.HexColor("#EEF4FF")
LIGHT_GRAY = colors.HexColor("#F2F4F7")
LIGHT_WARN = colors.HexColor("#FFF7ED")
LIGHT_GOOD = colors.HexColor("#ECFDF3")
BORDER = colors.HexColor("#D0D5DD")


def make_styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()
    return {
        "title": ParagraphStyle(
            "Title",
            parent=base["Title"],
            fontName="Helvetica-Bold",
            fontSize=27,
            leading=32,
            textColor=INK,
            alignment=TA_CENTER,
            spaceAfter=10,
        ),
        "subtitle": ParagraphStyle(
            "Subtitle",
            parent=base["BodyText"],
            fontName="Helvetica",
            fontSize=11,
            leading=15,
            textColor=MUTED,
            alignment=TA_CENTER,
            spaceAfter=16,
        ),
        "h1": ParagraphStyle(
            "H1",
            parent=base["Heading1"],
            fontName="Helvetica-Bold",
            fontSize=16,
            leading=20,
            textColor=BLUE,
            spaceBefore=14,
            spaceAfter=7,
        ),
        "h2": ParagraphStyle(
            "H2",
            parent=base["Heading2"],
            fontName="Helvetica-Bold",
            fontSize=12.5,
            leading=16,
            textColor=TEAL,
            spaceBefore=10,
            spaceAfter=5,
        ),
        "body": ParagraphStyle(
            "Body",
            parent=base["BodyText"],
            fontName="Helvetica",
            fontSize=10,
            leading=14.5,
            textColor=INK,
            spaceAfter=6,
        ),
        "callout": ParagraphStyle(
            "Callout",
            parent=base["BodyText"],
            fontName="Helvetica",
            fontSize=10.5,
            leading=14.5,
            textColor=INK,
            borderColor=TEAL,
            borderWidth=0.8,
            borderPadding=9,
            backColor=LIGHT_TEAL,
            spaceBefore=4,
            spaceAfter=12,
        ),
        "caption": ParagraphStyle(
            "Caption",
            parent=base["BodyText"],
            fontName="Helvetica-Oblique",
            fontSize=8,
            leading=10.5,
            textColor=MUTED,
            alignment=TA_CENTER,
            spaceBefore=3,
            spaceAfter=12,
        ),
        "cell": ParagraphStyle(
            "Cell",
            parent=base["BodyText"],
            fontName="Helvetica",
            fontSize=8.5,
            leading=11.3,
            textColor=INK,
        ),
        "cellb": ParagraphStyle(
            "CellBold",
            parent=base["BodyText"],
            fontName="Helvetica-Bold",
            fontSize=8.5,
            leading=11.3,
            textColor=INK,
        ),
    }


S = make_styles()


def p(text: str, style: str = "body") -> Paragraph:
    return Paragraph(text, S[style])


def bullets(items: list[str]) -> list[Paragraph]:
    return [p(f"&bull;&nbsp; {item}", "body") for item in items]


def table(data, widths, fills=None) -> Table:
    rows = []
    for r, row in enumerate(data):
        rows.append([
            cell if isinstance(cell, Paragraph) else p(str(cell), "cellb" if r == 0 else "cell")
            for cell in row
        ])
    t = Table(rows, colWidths=widths, hAlign="LEFT", repeatRows=1)
    style = [
        ("GRID", (0, 0), (-1, -1), 0.35, BORDER),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("BACKGROUND", (0, 0), (-1, 0), LIGHT_GRAY),
    ]
    for row_idx, fill in (fills or {}).items():
        style.append(("BACKGROUND", (0, row_idx), (-1, row_idx), fill))
    t.setStyle(TableStyle(style))
    return t


def image(path: Path, max_w: float, max_h: float) -> Image:
    im = Image(str(path))
    scale = min(max_w / im.imageWidth, max_h / im.imageHeight)
    im.drawWidth = im.imageWidth * scale
    im.drawHeight = im.imageHeight * scale
    return im


def shot(key: str, caption: str, max_h: float = 3.2 * inch) -> list:
    path = SHOTS[key]
    if not path.exists():
        return []
    return [image(path, CONTENT_W, max_h), p(caption, "caption")]


def image_pair(left: tuple[str, str], right: tuple[str, str]) -> Table:
    cells = []
    for key, caption in (left, right):
        path = SHOTS[key]
        if path.exists():
            cells.append([image(path, 2.75 * inch, 3.95 * inch), p(caption, "caption")])
        else:
            cells.append([p("Screenshot missing", "cell")])
    t = Table([cells], colWidths=[3.18 * inch, 3.18 * inch], hAlign="CENTER")
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP")]))
    return t


def chrome(canvas, doc) -> None:
    canvas.saveState()
    canvas.setStrokeColor(BORDER)
    canvas.setLineWidth(0.5)
    canvas.line(inch, PAGE_H - 0.55 * inch, PAGE_W - inch, PAGE_H - 0.55 * inch)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(inch, PAGE_H - 0.42 * inch, "Ball Game - Game Design Review")
    canvas.drawRightString(PAGE_W - inch, 0.5 * inch, f"Page {doc.page}")
    canvas.restoreState()


def build() -> None:
    doc = SimpleDocTemplate(
        str(OUT),
        pagesize=letter,
        leftMargin=inch,
        rightMargin=inch,
        topMargin=0.78 * inch,
        bottomMargin=0.78 * inch,
        title="Ball Game - Game Design Review",
        author="Game Design Review",
    )

    story = []

    story += [
        Spacer(1, 0.3 * inch),
        p("Ball Game", "title"),
        p("Current-Build Game Design Review<br/>Prepared 3 June 2026", "subtitle"),
        p(
            "<b>Verdict.</b> Ball Game has a strong identity as an asynchronous mobile space-strategy game: "
            "a compact fleet terminal where players cultivate a homeworld, load a ship, read a galaxy map, "
            "and return later to consequences. The current build has solved several early friction points "
            "(starter red balls, a private first colony, live planet production display, server-backed costs, "
            "and a clearer Forge). The main remaining design job is <b>time framing</b>: after each command, "
            "the player should know what is happening, when it finishes, and what their next plan is.",
            "callout",
        ),
        p("Scope &amp; Method", "h1"),
        p(
            "This is a game-design review of the current repository, not a code-security audit. I inspected the "
            "FastAPI rules and services, the mobile web client, the onboarding flow, economy constants, combat "
            "rules, movement logic, Forge UX, and available captured screens. The local DB-backed game loop was "
            "not replayed from scratch in this pass, so live-retention claims below should be validated with "
            "funnel data once real players are active.",
        ),
        table(
            [
                ["Dimension", "Current read"],
                ["Genre", "Asynchronous 4X / mobile space-strategy. It should lean into planning, not real-time RTS pressure."],
                ["Core fantasy", "Open a ship console, improve a living homeworld, load cargo, set course, and come back to meaningful results."],
                ["Best asset", "Systemic interlock: ecology, stability, production, terraforming, power, cargo, and map movement all feed each other."],
                ["Biggest risk", "Post-onboarding drift. The first three beats are now clearer; the next 24-hour plan still needs sharper framing."],
                ["Next milestone", "A polished first-day loop: raise production, load red balls, reach the tutorial colony, colonize it, then choose a clear next goal."],
            ],
            [1.4 * inch, 5.1 * inch],
        ),
        PageBreak(),
    ]

    story += [
        p("Scorecard", "h1"),
        table(
            [
                ["Dimension", "Score", "Rationale"],
                ["Concept &amp; fantasy", "8.5 / 10", "The fleet-terminal fantasy is specific, durable, and well matched to async mobile sessions."],
                ["Systems design", "8.7 / 10", "The min-stability ecology, climate levels, decay, colored resources, power bus, and module economy interlock well."],
                ["Onboarding", "7.8 / 10", "The three-beat first voyage is much improved: final species, load cargo, reach a private colony target."],
                ["Core-loop clarity", "7.5 / 10", "Improve planet -> load ship -> travel is readable. The loop after first arrival needs stronger guidance."],
                ["Time &amp; pacing", "6.9 / 10", "Starter resources fix the dead first hour, but travel, Forge, and upgrades still need better time-to-goal language."],
                ["Economy &amp; balance", "7.3 / 10", "Coherent constants and server-backed UI costs; needs cohort data for early waits and high-end upkeep."],
                ["UI identity", "7.8 / 10", "Distinct command-console styling with good mobile density. Dense Forge and map affordance remain the watch points."],
                ["Async PvP foundation", "7.6 / 10", "Novice protection, detection tiers, stance, previews, and disable-not-destroy combat are thoughtful for offline play."],
            ],
            [1.45 * inch, 0.75 * inch, 4.3 * inch],
        ),
        p("One-line design read", "h2"),
        p(
            "<i>The systems are ready; the day-one plan is the missing glue.</i> Every major screen should answer: "
            "<b>what can I do now?</b>, <b>what am I waiting for?</b>, and <b>what should I prepare next?</b>",
        ),
        p("Current Build Improvements", "h1"),
        table(
            [
                ["Change", "Design value", "Remaining note"],
                ["Starter red-ball seed: 3,480 red balls against a 3,600 red colonize cost.", "Removes the old one-hour colonization wall; first colony is now roughly two minutes of base production away if the player understands loading.", "Make that short wait explicit in UI copy: 'colonize-ready in about 2 min' or 'load when red balls reach 3,600.'"],
                ["Private tutorial colony target ten minutes away by rule.", "Gives new players a safe, authored first destination without competing with the public galaxy.", "Name and frame it as the first expedition, not just another node."],
                ["Three-beat onboarding: improve production, load 20 balls, reach colony.", "Strong teaching chain: planet system -> logistics -> map commitment.", "After completion, immediately offer a next objective: colonize, return, upgrade, or prepare defense."],
                ["Planet screen live production timer updates native ball counts every 2 seconds.", "Fixes a trust problem common in idle/async games: players can see the economy breathing.", "Add storage-full ETA and next affordability ETA to deepen the effect."],
                ["Forge now explains material roles and shows the 20% Exceptional / 80% loss risk.", "The system is more honest and readable than a hidden gamble.", "The gamble is still harsh; add refund, pity, or progress banking before making it a marquee feature."],
                ["Server-backed constants and quote fields for visible costs.", "Reduces balance drift between backend and UI, which is essential in economy games.", "Continue this pattern for every cost, ETA, and combat preview value."],
            ],
            [1.6 * inch, 2.45 * inch, 2.45 * inch],
            fills={1: LIGHT_GOOD, 2: LIGHT_GOOD, 4: LIGHT_GOOD},
        ),
    ]

    story += [
        PageBreak(),
        p("Onboarding Review", "h1"),
        *shot(
            "onboard_planet",
            "Onboarding planet screen. The current rules seed the homeworld one species away from Stability 1, making the first Carnivore action a clean production lesson.",
            3.15 * inch,
        ),
        p(
            "The first action is well chosen. A new player completes the biosphere, sees stability rise, and doubles "
            "homeworld production from 1 ball/sec to 2 balls/sec. That is a compact example of good onboarding: "
            "one concrete action teaches a rule, improves an output, and reinforces the planet fantasy.",
        ),
        p("What the first session teaches", "h2"),
        table(
            [
                ["Beat", "What player does", "Design read"],
                ["1/3", "Adds the missing biosphere layer to raise stability.", "Excellent. It demonstrates that ecology is not flavor; it changes production."],
                ["2/3", "Loads 20 homeworld balls into the ship hold.", "Good logistics teaching. The inline transfer control is more tactile than a modal-only flow."],
                ["3/3", "Opens map, selects the colony target, taps Move Here, then waits for arrival.", "Good goal, but the map needs to loudly signal the target and the expected wait before commitment."],
                ["Payoff", "First-voyage completion modal celebrates the setup.", "A strong emotional punctuation mark. The next objective should appear immediately after it closes."],
            ],
            [0.75 * inch, 2.5 * inch, 3.25 * inch],
        ),
        p("Onboarding risk", "h2"),
        p(
            "The flow is now effective enough that the main risk moves later: once the private colony is reached, "
            "the game can drop the player into a broad sandbox without a clear first-day plan. Do not let the "
            "payoff modal be the end of teaching. It should hand off to a small strategic agenda: colonize the "
            "tutorial world, decide what resource it produces, load enough red balls for the next upgrade, and "
            "understand novice protection before attacking anyone.",
        ),
    ]

    story += [
        PageBreak(),
        p("Core Systems", "h1"),
        table(
            [
                ["System", "Current design", "Designer verdict"],
                ["Biosphere &amp; stability", "Stability is the minimum of grass, plants, trees, herbivores, and carnivores, capped at 5.", "Excellent. One formula enforces balanced investment and creates a natural ecology ladder."],
                ["Climate &amp; level", "Atmosphere/temperature bands define planet level; Level 5 requires a tight 49-51 band on both values.", "Strong long-term mastery target, but the top band can feel brittle without late-game relief."],
                ["Decay", "If planet level exceeds stability, climate decays every 15 minutes toward starting values.", "Smart upkeep tension. Watch for maintenance-tax fatigue at high level."],
                ["Production &amp; storage", "Production and capacity scale with stability: (stability + 1) balls/sec and 100k capacity per step.", "Readable and generous enough for async play, especially now that live counts update on-screen."],
                ["Colored materials", "Red base module power, yellow energy, orange combat, blue speed, green repair, purple rarity.", "Very legible. Resource color maps cleanly to player intent."],
                ["Ship power", "Generator output, battery capacity, module drain, and moving engine drain determine powered state.", "Good loadout puzzle. Make brownout consequences very visible."],
                ["Movement", "Server path and ETA drive graph travel; mid-flight redirection reverses the current hop.", "Mature for async strategy. Needs clear commitment copy and route preview."],
                ["Combat", "Stances, mitigation, dodge, novice protection, detection tiers, disable-not-destroy outcomes.", "Thoughtful foundation. It respects offline risk while preserving stakes through loot and tempo loss."],
            ],
            [1.25 * inch, 3.0 * inch, 2.25 * inch],
        ),
        p("Systems note", "h2"),
        p(
            "The game should keep resisting the temptation to flatten these systems into generic upgrades. The best "
            "part of Ball Game is that planet ecology, ship power, module crafting, and map movement are different "
            "problems that touch each other. That gives players reasons to make plans instead of simply grinding a stat.",
        ),
    ]

    story += [
        PageBreak(),
        p("Screen Review", "h1"),
        image_pair(
            (
                "onboard_ship",
                "Ship: strong mobile scan. Vitals, power, cargo, module slots, and upgrade/repair costs fit the command-console fantasy.",
            ),
            (
                "onboard_map",
                "Map: the onboarding target helper is the right direction. Add route ETA and commitment clarity before the player confirms travel.",
            ),
        ),
        image_pair(
            (
                "planet",
                "Planet: the living-world fantasy is strongest here. The next layer is explicit storage-full and next-affordability timing.",
            ),
            (
                "forge",
                "Forge: improved clarity around material roles and Exceptional risk, but still long and mostly aspirational in the first session.",
            ),
        ),
        p("UI design read", "h2"),
        p(
            "The visual identity is unusually cohesive for a small strategy game: monospace type, tinted iconography, "
            "dark instrumentation panels, and compact rows all reinforce the idea of operating a ship terminal. "
            "The main UX challenge is density management. The UI can stay dense, but it needs more ranked emphasis: "
            "primary command, next timer, secondary stats, then deeper system detail.",
        ),
    ]

    story += [
        PageBreak(),
        p("Main Risks", "h1"),
        table(
            [
                ["Risk", "Why it matters", "Recommendation"],
                ["Post-onboarding drift", "After the first voyage, the player can unlock multiple systems at once without knowing what matters next.", "Add a first-day objective chain: colonize tutorial world, inspect its color, load for first upgrade, then choose forge or expansion."],
                ["Time is still under-framed", "Starter resources fix the old first-hour wall, but later travel, upgrade, and Forge waits are still large.", "Show next harvest, storage-full ETA, time-to-afford, travel ETA, and what to do while waiting."],
                ["Exceptional crafting remains punishing", "A &gt;60k-ball craft has 20% success and can consume all materials on failure.", "Use partial refund, pity counter, or progress banking. Risk should create drama, not make players avoid the feature."],
                ["High-end stability can become chores", "Level 5 requires a narrow 49-51 climate band plus 25 biosphere investments, with decay punishing gaps.", "Consider a lock-in state once stability catches level, or slow decay near mastered bands."],
                ["Map meaning needs stronger onboarding", "Players need to understand reachability, path length, ETA, node type, owner, and why a route matters.", "During first map use, pulse the target, preview route length, and name the consequence of moving."],
                ["PvP trust depends on preparation", "Async PvP can feel unfair if players do not understand protection, defenders, sensors, and cargo risk.", "Turn novice protection into a preparation arc: set stance, inspect sensors, learn defense, then choose when to waive protection."],
            ],
            [1.35 * inch, 2.45 * inch, 2.7 * inch],
            fills={1: LIGHT_WARN, 2: LIGHT_WARN, 3: LIGHT_WARN},
        ),
        p("Balance priorities", "h2"),
        *bullets(
            [
                "Track funnel events: register, first bio, first cargo load, first map target selected, first move confirmed, first arrival, first colonization, first forge, first combat preview.",
                "Tune from observed waiting behavior, not intuition. The current numbers are coherent, but async games live or die on real session-return data.",
                "Prefer adding time clarity before reducing costs. If players understand the plan and return, the costs may be fine.",
                "Give every high-cost feature a near-term preview. 'You cannot do this yet' should become 'you are 18 minutes from doing this.'",
            ]
        ),
    ]

    story += [
        PageBreak(),
        p("Priority Roadmap", "h1"),
        table(
            [
                ["Priority", "Change", "Why now"],
                ["P0", "Add a post-first-voyage objective chain through tutorial colonization.", "The first three beats now work; the next drop-off point is immediately after them."],
                ["P0", "Add time-to-goal language to planet storage, Forge, ship upgrade, and route confirmation.", "Async waiting feels good only when it reads as a plan."],
                ["P0", "Upgrade map first-use guidance: target pulse, route preview, ETA, and clear Move Here confirmation.", "The map is the signature screen and the highest-risk interaction."],
                ["P1", "Add Forge presets and pin the result preview on mobile.", "The crafting system is strong but too math-forward for first exposure."],
                ["P1", "Soften Exceptional failure or add progress banking.", "Makes the marquee gamble usable by risk-averse strategy players."],
                ["P1", "Create novice-protection preparation tasks.", "Teaches defense before PvP becomes emotionally expensive."],
                ["P2", "Add analytics dashboards for first-day retention and time-to-return.", "The design is now specific enough to tune with real data."],
                ["P2", "Run mobile text-fit and tap-target QA on Forge, map panel, and ship modules.", "Dense terminal UI is a strength only if it stays readable."],
            ],
            [0.7 * inch, 3.1 * inch, 2.7 * inch],
            fills={1: LIGHT_GOOD, 2: LIGHT_GOOD, 3: LIGHT_GOOD},
        ),
        p("North Star", "h2"),
        p(
            "Ball Game should feel like checking a compact fleet terminal: one glance tells you what your worlds "
            "produced, what your ship is doing, what risk is nearby, and which command matters next. The systems "
            "already support that fantasy. The next pass should make the player's plan unmistakable from the first "
            "session through the first day.",
        ),
        p("Reviewed Evidence", "h1"),
        table(
            [
                ["Area", "Representative files / assets"],
                ["Rules", "game/constants.py, game/economy.py, game/biology.py, game/planets.py, game/ticks.py, game/combat.py"],
                ["Services", "api/services/auth_service.py, tutorial_colony_service.py, planet_action_service.py, ship_action_service.py, module_action_service.py"],
                ["Client", "webapp/app-core.js, app-planet.js, app-map.js, app-ship.js, app-forge.js, style.css"],
                ["Screens", "review_onboarding_planet.png, review_onboarding_ship.png, review_onboarding_map.png, review_game_forge.png"],
            ],
            [1.25 * inch, 5.25 * inch],
        ),
    ]

    doc.build(story, onFirstPage=chrome, onLaterPages=chrome)
    print(OUT)


if __name__ == "__main__":
    build()
