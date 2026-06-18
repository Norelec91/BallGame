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
            print(f"{old} -> {new} (player #{player.id}):")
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
                    continue
                if args.apply:
                    db.add(PlayerTitle(player_id=player.id, title_id=title.id, obtained_at=title.created_at))
                print(f"    {'+' if args.apply else '~'}  {'granted' if args.apply else 'would grant'}: {ttext}")
                granted += 1
        if args.apply:
            db.commit()

    my.close()
    verb = "granted" if args.apply else "would grant"
    print(f"\n{verb}: {granted} | already had: {already} | skipped users: {skipped}"
          + ("" if args.apply else "   (dry run — re-run with --apply to write)"))


if __name__ == "__main__":
    main()
