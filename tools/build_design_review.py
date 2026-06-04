r"""Render the Ball Game design review to a PDF.

Self-contained: all review copy lives in this module. Run with the project venv:

    .\.venv\Scripts\python tools\build_design_review.py

Output: Ball_Game_Design_Review_2026-06-03.pdf at the repository root.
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
    "login": ROOT / "review_login_register.png",
    "planet": ROOT / "review_game_map.png",      # planet detail + mission log
    "ship": ROOT / "review_game_ship.png",
    "forge": ROOT / "review_game_forge.png",
    "space": ROOT / "review_game_space_map.png",
    "onboard_planet": ROOT / "review_onboarding_planet.png",
}

PAGE_W, PAGE_H = letter
CONTENT_W = PAGE_W - (1.0 * inch * 2)

INK = colors.HexColor("#101828")
MUTED = colors.HexColor("#667085")
BLUE = colors.HexColor("#1F4E8C")
TEAL = colors.HexColor("#0F7B8A")
LIGHT_TEAL = colors.HexColor("#E8F6F7")
LIGHT_GRAY = colors.HexColor("#F2F4F7")
LIGHT_WARN = colors.HexColor("#FFF7ED")
LIGHT_GOOD = colors.HexColor("#ECFDF3")
BORDER = colors.HexColor("#D0D5DD")


def styles():
    base = getSampleStyleSheet()
    return {
        "title": ParagraphStyle("T", parent=base["Title"], fontName="Helvetica-Bold",
                                 fontSize=27, leading=32, textColor=INK, alignment=TA_CENTER, spaceAfter=10),
        "subtitle": ParagraphStyle("ST", parent=base["BodyText"], fontName="Helvetica",
                                   fontSize=11, leading=15, textColor=MUTED, alignment=TA_CENTER, spaceAfter=16),
        "h1": ParagraphStyle("H1", parent=base["Heading1"], fontName="Helvetica-Bold",
                             fontSize=16, leading=20, textColor=BLUE, spaceBefore=15, spaceAfter=7),
        "h2": ParagraphStyle("H2", parent=base["Heading2"], fontName="Helvetica-Bold",
                             fontSize=12.5, leading=16, textColor=TEAL, spaceBefore=11, spaceAfter=5),
        "body": ParagraphStyle("B", parent=base["BodyText"], fontName="Helvetica",
                               fontSize=10, leading=14.5, textColor=INK, spaceAfter=6),
        "callout": ParagraphStyle("C", parent=base["BodyText"], fontName="Helvetica",
                                  fontSize=10.5, leading=14.5, textColor=INK, borderColor=TEAL,
                                  borderWidth=0.8, borderPadding=9, backColor=LIGHT_TEAL,
                                  spaceBefore=4, spaceAfter=12),
        "caption": ParagraphStyle("CAP", parent=base["BodyText"], fontName="Helvetica-Oblique",
                                  fontSize=8, leading=10.5, textColor=MUTED, alignment=TA_CENTER,
                                  spaceBefore=3, spaceAfter=12),
        "cell": ParagraphStyle("CELL", parent=base["BodyText"], fontName="Helvetica",
                               fontSize=8.7, leading=11.6, textColor=INK),
        "cellb": ParagraphStyle("CELLB", parent=base["BodyText"], fontName="Helvetica-Bold",
                                fontSize=8.7, leading=11.6, textColor=INK),
    }


S = styles()


def p(text, style="body"):
    return Paragraph(text, S[style])


def bullets(items):
    return [p(f"&bull;&nbsp; {it}", "body") for it in items]


def table(data, widths, fills=None):
    rows = []
    for r, row in enumerate(data):
        rows.append([c if isinstance(c, Paragraph) else p(str(c), "cellb" if r == 0 else "cell") for c in row])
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
    for idx, fill in (fills or {}).items():
        style.append(("BACKGROUND", (0, idx), (-1, idx), fill))
    t.setStyle(TableStyle(style))
    return t


def img(path, max_w, max_h):
    im = Image(str(path))
    scale = min(max_w / im.imageWidth, max_h / im.imageHeight)
    im.drawWidth = im.imageWidth * scale
    im.drawHeight = im.imageHeight * scale
    return im


def shot(key, caption, max_h=3.2 * inch):
    path = SHOTS[key]
    if not path.exists():
        return []
    return [img(path, CONTENT_W, max_h), p(caption, "caption")]


def chrome(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(BORDER)
    canvas.setLineWidth(0.5)
    canvas.line(inch, PAGE_H - 0.55 * inch, PAGE_W - inch, PAGE_H - 0.55 * inch)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(inch, PAGE_H - 0.42 * inch, "Ball Game — Game Design Review")
    canvas.drawRightString(PAGE_W - inch, 0.5 * inch, f"Page {doc.page}")
    canvas.restoreState()


def build():
    doc = SimpleDocTemplate(
        str(OUT), pagesize=letter,
        leftMargin=inch, rightMargin=inch, topMargin=0.78 * inch, bottomMargin=0.78 * inch,
        title="Ball Game — Game Design Review", author="Game Design Review",
    )
    story = []

    # --- Cover / verdict -------------------------------------------------
    story += [
        Spacer(1, 0.3 * inch),
        p("Ball Game", "title"),
        p("Game Design Review &mdash; asynchronous mobile space-strategy<br/>Prepared 3 June 2026", "subtitle"),
        p(
            "<b>Verdict.</b> Ball Game is a genuinely well-architected asynchronous 4X. Its standout strength is "
            "how tightly its systems interlock: ecology feeds stability, stability feeds production, terraforming "
            "fights decay, and a colour-coded economy ties every resource to a clear use. The fiction and the "
            "command-console UI have a real identity. The work that remains is not systems &mdash; it is "
            "<b>pacing and legibility</b>: making waiting feel intentional, making the planet feel alive between "
            "check-ins, and softening two punishing edges (the Exceptional-craft gamble and end-game stability upkeep).",
            "callout",
        ),
        p("Scope &amp; method", "h1"),
        p(
            "This is a designer's read of the live game and its rules, not a code audit. I inspected the FastAPI "
            "game logic (<i>game/economy.py, biology.py, ticks.py, combat.py, constants.py</i>, the planet / ship / "
            "module action services, and procedural galaxy generation) and the web client, and reviewed captured "
            "screens from registration, the planet view, the ship, the forge, and the space map. All numbers cited "
            "below are read directly from the current rules constants.",
        ),
        table(
            [
                ["Dimension", "Read"],
                ["Genre", "Asynchronous, check-in 4X / space-strategy for mobile web. Not a real-time RTS, and should not become one."],
                ["Core fantasy", "Cultivate a living homeworld, outfit a ship, read a galaxy map, and commit to long-duration moves with consequences."],
                ["Greatest strength", "Systemic interlock. Few indie strategy games have an economy this coherent: ecology → stability → production → modules → reach."],
                ["Greatest risk", "Dead air. Long travel + accrual-based production can make the game feel static between sessions if waiting is not framed and the world is not shown moving."],
                ["Next milestone", "A first-day that reads as a plan: what produces, what to carry, where to go, and what to do while the clock runs."],
            ],
            [1.35 * inch, 5.15 * inch],
        ),
        PageBreak(),
    ]

    # --- Scorecard -------------------------------------------------------
    story += [
        p("Scorecard", "h1"),
        table(
            [
                ["Dimension", "Score", "Rationale"],
                ["Concept &amp; fantasy", "8.5 / 10", "A durable premise that fits async mobile play and differentiates from real-time strategy."],
                ["Systems design", "8.7 / 10", "The interlock of ecology, stability, terraform/decay, energy, and the colour economy is excellent and rare at this scale."],
                ["Core-loop clarity", "7.0 / 10", "The improve → load → travel arc reads well; the loop after the first voyage still needs an explicit goal."],
                ["Onboarding", "7.2 / 10", "Gated tabs and an objective chain work. A few states (deposit accrual, map tap targets) still rely on inference."],
                ["Pacing / time design", "6.3 / 10", "The biggest gap. Multi-hour travel and accrual income need time-to-goal language and something to do while waiting."],
                ["Economy &amp; balance", "6.8 / 10", "Internally consistent and legible, but the top of several curves is steep; needs live cohort data and two specific softening passes."],
                ["Multiplayer design", "7.6 / 10", "Novice protection, sensor/cloak tiers, stance, and disable-not-destroy combat are a thoughtful async-PvP foundation."],
                ["UI identity / readability", "7.4 / 10", "The terminal aesthetic is cohesive and attractive; dense forms (Forge) and canvas affordances (Map) need attention."],
            ],
            [1.5 * inch, 0.75 * inch, 4.25 * inch],
        ),
        p("One-line read", "h2"),
        p(
            "<i>The systems are ready; the time-design is not.</i> Every screen should answer two questions at a "
            "glance: <b>what can I do right now</b>, and <b>what am I waiting for</b>.",
        ),
    ]

    # --- The game on screen ---------------------------------------------
    story += [
        PageBreak(),
        p("The game, on screen", "h1"),
        *shot("planet", "Planet view with the onboarding Mission Log. The biosphere, stability, production, and deposit are the heart of the game — but the deposit reads as a static number, which undersells the live production underneath it.", 3.4 * inch),
    ]
    story += shot("ship", "Ship view: vitals, cargo, and eight module slots (generator, battery, engine, terraform, weapon, shields, sensors, cloaking). Powered/unpowered state gates combat and travel, which makes loadout a genuine puzzle.", 3.0 * inch)

    # --- Core loops ------------------------------------------------------
    story += [
        PageBreak(),
        p("Core loops", "h1"),
        p(
            "The design nests three loops at different time scales. Their cadence is what makes this an async game "
            "rather than a session game, and getting each one to feel intentional is the central design task.",
        ),
        table(
            [
                ["Loop", "Cadence", "What the player does", "Health"],
                ["Cultivate", "Minutes–hours", "Terraform toward 50/50 to raise planet level, then buy the five bio tracks in order to raise stability and production.", "Strong &mdash; the standout loop."],
                ["Logistics", "Hours", "Harvest balls into the ship hold, choose what colour to carry, travel the graph, colonise or conquer.", "Good, but gated by travel time."],
                ["Power projection", "Days", "Forge better modules from coloured balls, upgrade the ship, contest rivals, expand the empire.", "Promising; pacing-dependent."],
            ],
            [1.05 * inch, 1.05 * inch, 3.0 * inch, 1.4 * inch],
        ),
        p("Why the cultivate loop is the gem", "h2"),
        p(
            "Stability is <b>min(grass, plants, trees, herbivores, carnivores)</b>, capped at 5. That single "
            "<i>min()</i> is doing a lot of quiet design work: it forces broad, balanced investment instead of "
            "tall single-stat optimisation, and the prerequisite ordering (herbivores need grass+plants+trees; "
            "carnivores need herbivores) builds a natural ecological tech-tree that doubles as a tutorial gradient. "
            "Each stability point raises both production rate and storage. It is elegant, teachable, and thematically true.",
        ),
        p("Terraform vs. decay: the upkeep tension", "h2"),
        p(
            "Terraforming nudges atmosphere/temperature toward 50/50 to raise level (and therefore the bio cap). "
            "But planets <b>decay back toward their starting values every 15 minutes whenever level &gt; stability</b>. "
            "Stability literally locks terraforming in. This is a smart idea &mdash; it gives planets ongoing meaning "
            "rather than fire-and-forget &mdash; but it is also where the design is most likely to feel like a "
            "maintenance tax (see Risks).",
        ),
    ]

    # --- Economy numbers -------------------------------------------------
    story += [
        PageBreak(),
        p("Economy, by the numbers", "h1"),
        p(
            "All values below are the current rules constants. They are internally consistent; the concern is the "
            "<i>shape</i> of the curves in the first day of play.",
        ),
        p("Production &amp; storage", "h2"),
        table(
            [
                ["Stability", "Production", "Per hour", "Storage cap", "Bio required (each track)"],
                ["0 (fresh)", "1 / sec", "3,600", "100,000", "0"],
                ["1", "2 / sec", "7,200", "200,000", "1 of all five"],
                ["3", "4 / sec", "14,400", "400,000", "3 of all five"],
                ["5 (max)", "6 / sec", "21,600", "600,000", "5 of all five (needs a level-5 planet)"],
            ],
            [0.85 * inch, 0.85 * inch, 0.75 * inch, 1.0 * inch, 2.55 * inch],
        ),
        p("Cost gates", "h2"),
        table(
            [
                ["Action", "Cost", "Time to afford at base 3,600/hr"],
                ["Buy one bio species", "100 energy (ship battery)", "Energy-gated, not ball-gated"],
                ["Forge a +1 module", "3,600 red balls (min)", "~1 hour"],
                ["Forge a +6 module", "21,600 red balls", "~6 hours"],
                ["Ship upgrade L1 → L2", "10,000 balls", "~2.8 hours"],
                ["Ship upgrade L5 → L6", "~50,600 balls (10k × 1.5^level)", "~14 hours"],
                ["Exceptional craft", "&gt;60,000 balls, 20% success", "Balls are consumed on failure"],
            ],
            [1.7 * inch, 2.2 * inch, 2.6 * inch],
            fills={6: LIGHT_WARN},
        ),
        p(
            "The capital always produces red balls, and red is the base-power material for forging and the currency "
            "for upgrades &mdash; so the early curve is coherent: your homeworld feeds your first module and your "
            "first ship upgrade. The friction is that first-session yields are in the hundreds while the first "
            "meaningful goals are in the thousands, with hours of travel in between. That gap is fine for an async "
            "game <i>only if the wait is framed as a plan</i>.",
        ),
    ]

    # --- Combat & PvP ----------------------------------------------------
    story += [
        PageBreak(),
        p("Combat &amp; asynchronous PvP", "h1"),
        p(
            "Combat is a simultaneous damage exchange with diminishing-returns mitigation "
            "(<i>attack / (attack + 2&middot;defense)</i>), a &plusmn;20% variance band, and four stances "
            "(aggressive, defensive, evasive with a 25% dodge, neutral). Two structural choices stand out from a "
            "design point of view:",
        ),
        *bullets([
            "<b>Ships are disabled, not destroyed.</b> The loser drops to 1 HP and is boarded for loot; nobody loses a ship outright. This is the right call for async PvP &mdash; it keeps stakes real (you lose cargo and tempo) without the rage-quit risk of permadeath while you were offline.",
            "<b>Conquest scales with development.</b> Garrison HP = 100 + 150&middot;level + 3&middot;stability, so a maxed level-5 / stability-5 world fields an ~865 HP garrison. Investing in a planet makes it meaningfully harder to take &mdash; defense is earned, not bought.",
            "<b>Unpowered means defenceless.</b> Attack, defense, sensors, and terraform all read 0 without power. Over-equipping your ship can brown it out, which turns loadout into a real decision rather than a checklist.",
        ]),
        p("Stealth &amp; protection", "h2"),
        p(
            "Sensor-vs-cloak produces three detection tiers (intel / contact / hidden), and players below ascension "
            "25 are shielded from PvP until they either cross the threshold or commit an act of aggression "
            "(which permanently waives protection). Together with stance and combat previews, this is a mature "
            "foundation: new players get a safe runway, and the first punch you throw is a deliberate, irreversible "
            "choice. Keep the protection state loud in the UI &mdash; trust before threat is exactly right for async.",
        ),
    ]

    # --- Strengths -------------------------------------------------------
    story += [
        PageBreak(),
        p("What works", "h1"),
        *bullets([
            "<b>Systemic interlock.</b> Ecology, stability, terraform/decay, the colour economy, and energy are not separate features bolted together &mdash; each feeds the next. This is the hardest thing to get right and it is already right.",
            "<b>The min() stability rule.</b> One formula enforces balanced investment and creates a teachable ecological ladder. Excellent, economical design.",
            "<b>Planets stay relevant.</b> Decay-vs-stability upkeep means a developed world is an ongoing asset to defend, not a checkbox you tick once.",
            "<b>Colour-coded materials.</b> Red base, yellow energy, orange combat, blue speed, green regen &mdash; resource type maps directly to module identity, and planets specialise by their ball colour. Legible and strategic.",
            "<b>Honest async PvP.</b> Disable-not-destroy combat, novice protection, and stealth tiers respect that players are offline most of the time.",
            "<b>A cohesive identity.</b> The command-console aesthetic &mdash; scanlines, tinted icons, beveled panels, monospace type &mdash; consistently sells the fiction.",
        ]),
        p("Primary risks", "h1"),
        table(
            [
                ["Risk", "Why it matters", "Recommendation"],
                ["Dead air between check-ins", "Multi-hour travel plus accrual-based income can make a session feel like 'nothing is happening,' which is fatal for retention in an async game.", "Frame every wait: show ETA, next harvest, and the single best action to take now. Give a short post-voyage objective chain so there is always a next plan."],
                ["The planet looks static", "Production accrues from timestamps, so the deposit number can sit unchanged until an action refreshes it &mdash; the live economy is invisible.", "Animate or tick the deposit on the planet screen; show 'producing X / sec' and 'storage in N hrs.' Make the heartbeat visible."],
                ["Exceptional-craft gamble", "A &gt;60k-ball craft has only a 20% success rate and consumes the balls on failure. That is harsh loss-aversion; most players will never attempt it.", "Telegraph the odds unmissably, and soften the downside: partial material refund on failure, or a pity/streak system. Risk should be exciting, not punishing."],
                ["End-game stability upkeep", "Stability 5 needs 25 bios AND a level-5 planet held inside a tight 49–51 band, with decay punishing any slip. The top of the curve can read as a maintenance tax.", "Consider a 'locked' state once stability catches level, or slower decay near the cap, so mastery feels like stewardship, not chores."],
                ["Map tap affordance", "The space map is an atmospheric canvas; new players are not told where to tap to set a course until they discover it.", "During the travel objective, pulse a reachable node, draw a destination ring, and label the gesture explicitly."],
                ["Single feedback channel", "Most consequence arrives as notification rows. The world is felt through a log rather than seen.", "Add lightweight world-state feedback (arrival events, conquest ripples on the map, return-from-voyage summaries) beyond the notifications table."],
            ],
            [1.3 * inch, 2.6 * inch, 2.6 * inch],
            fills={1: LIGHT_WARN, 3: LIGHT_WARN},
        ),
    ]

    # --- Roadmap ---------------------------------------------------------
    story += [
        PageBreak(),
        p("Forge: the right system, the wrong first impression", "h1"),
        *shot("forge", "The Forge: colour-coded materials map cleanly to module roles, but the form is long and is mostly unactionable with first-session resources. The Exceptional gamble lives at the bottom of this screen.", 2.9 * inch),
        p(
            "The Forge is one of the best systems in the game and one of the weakest first experiences. Unlocked early, "
            "it asks for thousands of balls a new player does not have, and its most dramatic mechanic (Exceptional) "
            "is its most punishing. Keep it unlocked, but lead with recipe presets and a pinned result preview, and "
            "show 'available in ~X' rather than a wall of minimums.",
        ),
        p("Priority roadmap", "h1"),
        table(
            [
                ["Priority", "Change", "Why now"],
                ["P0", "Make the planet's live production visible (ticking deposit, 'producing now', storage ETA).", "Trust that the economy is running is the foundation of an idle/async game."],
                ["P0", "Add time-to-goal copy everywhere a wait or a large cost appears (travel ETA, upgrade/forge 'available in ~X').", "Long waits are acceptable only when they read as planned."],
                ["P0", "Add an explicit map tap cue during the travel objective.", "The canvas map is the highest-risk first-session interaction."],
                ["P1", "Author a short post-first-voyage objective chain.", "After the payoff modal, players need a next plan, not a dense sandbox."],
                ["P1", "Soften the Exceptional craft (telegraph odds + partial refund or pity).", "Turns the marquee gamble from a trap into a thrill."],
                ["P1", "Ease end-game stability upkeep (lock-in or slower near-cap decay).", "Keeps mastery aspirational rather than chore-like."],
                ["P2", "Instrument the funnel: register, first bio, first load, first map tap, first move, first return, first forge, first PvP.", "Event infrastructure already exists; use it to tune from real drop-off."],
                ["P2", "Mobile QA for dense controls (Forge length, tap-target sizes, label legibility).", "The UI is strong but dense enough to regress quietly."],
            ],
            [0.7 * inch, 3.1 * inch, 2.7 * inch],
            fills={1: LIGHT_GOOD, 2: LIGHT_GOOD, 3: LIGHT_GOOD},
        ),
        p("North star", "h2"),
        p(
            "Ball Game should feel like opening a compact fleet terminal, reading the state of your worlds, making "
            "one or two smart commands, and returning later to consequences that mattered. The systems already "
            "support that fantasy. The remaining work is to make the player's <b>next plan unmistakable</b> after "
            "every action, and to make the galaxy feel like it keeps turning while they are away.",
        ),
    ]

    doc.build(story, onFirstPage=chrome, onLaterPages=chrome)
    print(OUT)


if __name__ == "__main__":
    build()
