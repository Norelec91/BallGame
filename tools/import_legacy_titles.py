"""Import legacy NorelecBot titles onto players' CURRENT game accounts.

Reads the old MySQL `norelecbot` DB (titles / players_titles / players) and, given an old->new username
mapping, grants each current account the catalog titles its old account held. Idempotent and DRY-RUN by
default (prints what it would do); pass --apply to write.

The old DB's title texts use '?' where the original emoji were lost, so we bridge old title id -> new
catalog text (the emoji-restored seed from migration 0041) instead of matching by text.

Usage:
  # dry run (prints the plan), pairs inline:
  MYSQL_PASSWORD=... python tools/import_legacy_titles.py --map OldUser=NewUser --map Other=Other2
  # from a file (one "OldUser=NewUser" per line; '#' comments ok; empty/'-' new name = skip):
  MYSQL_PASSWORD=... python tools/import_legacy_titles.py --map-file mapping.txt --apply

The GAME DB is whatever your .env / DATABASE_URL points to (point it at prod to migrate prod).
MySQL connection via env: MYSQL_HOST (localhost), MYSQL_USER (root), MYSQL_PASSWORD (required), MYSQL_DB (norelecbot).
"""
import argparse
import os
import sys

import pymysql
from dotenv import load_dotenv

# Make the app importable when run as `python tools/import_legacy_titles.py` from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Titles contain emoji; make printing them safe on a non-UTF-8 console (e.g. Windows cp1252).
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# Old catalog title id -> new game catalog text (emoji-restored; identical to migration 0041's seed). The
# old NorelecBot catalog is fixed (12 titles), so this covers any future user too.
OLD_TITLE_TO_NEW_TEXT = {
    27: 'Per poco classificato al contest "Palle di Norelec"',
    28: 'Ha partecipato al contest "Palle di Norelec"!',
    29: '1° classificato al contest "Palle di Norelec" 🥇',
    31: '3° classificato al contest "Palle di Norelec" 🥉',
    33: 'Ha giocato alla prima versione preliminare di NorelecBot!',
    42: 'Il costume da giullare di Balocco saltimbanco, al terzo che i frammenti riordinò su foglio bianco 🤹',
    43: 'Il pregiato mandolino di Balocco menestrello, al secondo che tra tutti ha risolto lo stornello 🪕',
    44: "La ghirlanda d'alloro di Balocco gran poeta, al primo che novella inviò tutta completa 🏆",
    45: '2° classificato al contest "Palle di Norelec" 🥈',
    46: '1° classificato alla versione hardcore di NorelecBot 🥇',
    47: '2° classificata alla versione hardcore di NorelecBot 🥈',
    49: '3° classificata alla versione hardcore di NorelecBot 🥉',
}


def parse_mapping(args) -> list[tuple[str, str]]:
    """Collect (old_username, new_username) pairs from --map and --map-file. A blank/'-' new name = skip."""
    pairs: list[tuple[str, str]] = []
    for item in args.map or []:
        if "=" not in item:
            sys.exit(f"bad --map {item!r}; expected OldUser=NewUser")
        old, new = item.split("=", 1)
        pairs.append((old.strip(), new.strip()))
    if args.map_file:
        with open(args.map_file, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.split("#", 1)[0].strip()
                if not line:
                    continue
                if "=" not in line:
                    sys.exit(f"bad mapping line {line!r}; expected OldUser=NewUser")
                old, new = line.split("=", 1)
                pairs.append((old.strip(), new.strip()))
    return pairs


REPORT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "norelecbot_titles_report.txt")
LEDGER_HEADER = "=== IMPORTED LEDGER (auto — old -> new accounts already carried over) ==="


def already_in_ledger() -> set[str]:
    """The 'old -> new' pairs already recorded in the report's ledger (so we don't double-record)."""
    if not os.path.exists(REPORT_PATH):
        return set()
    with open(REPORT_PATH, "r", encoding="utf-8") as fh:
        text = fh.read()
    if LEDGER_HEADER not in text:
        return set()
    pairs = set()
    for line in text.split(LEDGER_HEADER, 1)[1].splitlines():
        line = line.strip()
        if "->" in line:
            pairs.add(line.split("  ", 1)[-1].strip())   # drop the leading date, keep "old -> new"
    return pairs


def update_ledger(done: list[tuple[str, str]]) -> None:
    """Append newly-imported 'old -> new' pairs (with today's date) to the report's ledger, idempotently."""
    import datetime
    listed = already_in_ledger()
    today = datetime.date.today().isoformat()
    fresh = [f"{today}  {old} -> {new}" for (old, new) in done if f"{old} -> {new}" not in listed]
    if not fresh:
        print("report ledger: already up to date (nothing new to record)")
        return
    existing = ""
    if os.path.exists(REPORT_PATH):
        with open(REPORT_PATH, "r", encoding="utf-8") as fh:
            existing = fh.read().rstrip("\n")
    if LEDGER_HEADER not in existing:
        existing = (existing + "\n\n" if existing else "") + LEDGER_HEADER
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        fh.write(existing + "\n" + "\n".join(fresh) + "\n")
    print(f"report ledger: recorded {len(fresh)} entr{'y' if len(fresh) == 1 else 'ies'} in {REPORT_PATH}")


def old_user_title_ids(cur, old_username: str) -> list[int]:
    """Title ids held by the old player matching `old_username` on either username or current_username."""
    cur.execute(
        "SELECT pt.id_title FROM players p JOIN players_titles pt ON pt.id_player = p.id "
        "WHERE p.username = %s OR p.current_username = %s",
        (old_username, old_username),
    )
    return [r[0] for r in cur.fetchall()]


def main() -> None:
    ap = argparse.ArgumentParser(description="Import legacy NorelecBot titles onto current accounts.")
    ap.add_argument("--map", action="append", help="OldUser=NewUser (repeatable)")
    ap.add_argument("--map-file", help="file with one OldUser=NewUser per line")
    ap.add_argument("--apply", action="store_true", help="write changes (default: dry run)")
    args = ap.parse_args()

    pairs = parse_mapping(args)
    if not pairs:
        sys.exit("no mappings given (use --map or --map-file)")

    load_dotenv()
    my = pymysql.connect(
        host=os.getenv("MYSQL_HOST", "localhost"),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", ""),
        database=os.getenv("MYSQL_DB", "norelecbot"),
        charset="utf8mb4",
    )
    mcur = my.cursor()

    from sqlalchemy import func
    from database import get_db
    from models import Player, Title, PlayerTitle

    granted = skipped = already = 0
    done: list[tuple[str, str]] = []   # (old, new) pairs whose titles are now present (for the report ledger)
    ledger = already_in_ledger()
    with get_db() as db:
        for old, new in pairs:
            if not new or new == "-":
                print(f"SKIP  {old} -> (no current account)")
                continue
            old_ids = old_user_title_ids(mcur, old)
            if not old_ids:
                print(f"WARN  {old}: not found in old DB or holds no titles")
                skipped += 1
                continue
            player = db.query(Player).filter(func.lower(Player.username) == new.lower()).first()
            if player is None:
                print(f"WARN  {old} -> {new}: current player not found in game DB — skipped")
                skipped += 1
                continue
            seen = "   (already in report ledger)" if f"{old} -> {new}" in ledger else ""
            print(f"{old} -> {new} (player #{player.id}):{seen}")
            user_touched = 0
            for tid in old_ids:
                ttext = OLD_TITLE_TO_NEW_TEXT.get(tid)
                if ttext is None:
                    print(f"    ?  old title id {tid}: no mapping — skipped")
                    continue
                title = db.query(Title).filter(Title.text == ttext).first()
                if title is None:
                    print(f"    !  '{ttext[:40]}…' not in game catalog (run migration 0041) — skipped")
                    continue
                exists = db.query(PlayerTitle).filter_by(player_id=player.id, title_id=title.id).first()
                if exists:
                    print(f"    =  already has: {ttext}")
                    already += 1
                    user_touched += 1
                    continue
                if args.apply:
                    db.add(PlayerTitle(player_id=player.id, title_id=title.id, obtained_at=title.created_at))
                print(f"    {'+' if args.apply else '~'}  {'granted' if args.apply else 'would grant'}: {ttext}")
                granted += 1
                user_touched += 1
            if user_touched:
                done.append((old, new))
        if args.apply:
            db.commit()

    my.close()
    if args.apply:
        update_ledger(done)   # record carried-over accounts in the report txt
    verb = "granted" if args.apply else "would grant"
    print(f"\n{verb}: {granted} | already had: {already} | skipped users: {skipped}"
          + ("" if args.apply else "   (dry run — re-run with --apply to write; the report ledger is updated only on --apply)"))


if __name__ == "__main__":
    main()
