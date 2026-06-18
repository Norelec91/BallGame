"""Generate a migration that grants legacy NorelecBot titles to players' CURRENT accounts.

Reads the old MySQL `norelecbot` DB and, given an old->new username mapping, APPENDS a new forward
migration to migrations.py. The migration (applied automatically at deploy) looks up each new player by
username and each title by text and assigns it (idempotent: ON CONFLICT DO NOTHING; missing players/titles
skipped). This avoids touching the live DB directly — you just commit & push the generated migration.

The old DB's title texts use '?' where the original emoji were lost, so we bridge old title id -> new
catalog text (the emoji-restored seed from migration 0041).

Usage (run from the repo root):
  # preview the migration it would add (no file changes):
  MYSQL_PASSWORD=... python tools/import_legacy_titles.py --map OldUser=NewUser --map Other=Other2
  # actually append it to migrations.py + record in the report ledger:
  MYSQL_PASSWORD=... python tools/import_legacy_titles.py --map-file mapping.txt --write
  (mapping file: one "OldUser=NewUser" per line; '#' comments ok; empty/'-' new name = skip)

MySQL via env: MYSQL_HOST (localhost), MYSQL_USER (root), MYSQL_PASSWORD (required), MYSQL_DB (norelecbot).
"""
import argparse
import os
import re
import subprocess
import sys
from collections import OrderedDict

import pymysql

# Titles contain emoji; make printing them safe on a non-UTF-8 console (e.g. Windows cp1252).
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MIGRATIONS_PATH = os.path.join(_ROOT, "migrations.py")
REPORT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "norelecbot_titles_report.txt")
LEDGER_HEADER = "=== IMPORTED LEDGER (auto — old -> new accounts already carried over) ==="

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
    cur.execute(
        "SELECT pt.id_title FROM players p JOIN players_titles pt ON pt.id_player = p.id "
        "WHERE p.username = %s OR p.current_username = %s",
        (old_username, old_username),
    )
    return [r[0] for r in cur.fetchall()]


def build_grants(cur, pairs):
    """new_username -> [new title texts]; plus a list of (old, reason) that were skipped."""
    grants: "OrderedDict[str, list[str]]" = OrderedDict()
    done: list[tuple[str, str]] = []
    skipped: list[tuple[str, str]] = []
    for old, new in pairs:
        if not new or new == "-":
            skipped.append((old, "no current account"))
            continue
        texts = [OLD_TITLE_TO_NEW_TEXT[t] for t in old_user_title_ids(cur, old) if t in OLD_TITLE_TO_NEW_TEXT]
        if not texts:
            skipped.append((old, "not found / no mapped titles"))
            continue
        bucket = grants.setdefault(new, [])
        for t in texts:
            if t not in bucket:
                bucket.append(t)
        done.append((old, new))
    return grants, done, skipped


def next_migration_id() -> int:
    with open(MIGRATIONS_PATH, "r", encoding="utf-8") as fh:
        src = fh.read()
    nums = [int(m) for m in re.findall(r'"(\d{4})_', src)]
    return (max(nums) + 1) if nums else 1


def render_migration(mid: str, fname: str, grants) -> str:
    lines = [
        f"def {fname}(db) -> None:",
        '    """Assign legacy NorelecBot titles to current accounts (generated by',
        "    tools/import_legacy_titles.py). Matches the player by username and the title by text;",
        '    idempotent (ON CONFLICT DO NOTHING); missing players/titles are skipped."""',
        "    grants = {",
    ]
    for new, texts in grants.items():
        lines.append(f"        {new!r}: [")
        for t in texts:
            lines.append(f"            {t!r},")
        lines.append("        ],")
    lines += [
        "    }",
        "    for username, texts in grants.items():",
        '        pid = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": username}).scalar()',
        "        if pid is None:",
        "            continue",
        "        for ttext in texts:",
        '            row = db.execute(text("SELECT id, created_at FROM titles WHERE text = :t"), {"t": ttext}).first()',
        "            if row is None:",
        "                continue",
        "            db.execute(",
        '                text("INSERT INTO player_titles (player_id, title_id, obtained_at) VALUES (:p, :ti, :o) "',
        '                     "ON CONFLICT (player_id, title_id) DO NOTHING"),',
        '                {"p": pid, "ti": row[0], "o": row[1]},',
        "            )",
    ]
    return "\n".join(lines)


def append_migration(mid: str, fname: str, func_src: str) -> None:
    with open(MIGRATIONS_PATH, "r", encoding="utf-8") as fh:
        src = fh.read()
    marker = "# Ordered list of (id, description, apply_fn)."
    if marker not in src or "MIGRATIONS:" not in src:
        sys.exit("could not locate the MIGRATIONS section in migrations.py")
    i = src.index(marker)
    src = src[:i].rstrip() + "\n\n\n" + func_src.rstrip() + "\n\n\n" + src[i:]
    tuple_src = (
        "    (\n"
        f'        "{mid}",\n'
        '        "Assign legacy NorelecBot titles to current accounts (generated)",\n'
        f"        {fname},\n"
        "    ),\n"
    )
    src, n = re.subn(
        r"(MIGRATIONS:.*?=\s*\[)(.*?)(\n\])",
        lambda m: m.group(1) + m.group(2) + "\n" + tuple_src.rstrip("\n") + m.group(3),
        src, count=1, flags=re.S,
    )
    if n != 1:
        sys.exit("could not insert into the MIGRATIONS list")
    with open(MIGRATIONS_PATH, "w", encoding="utf-8") as fh:
        fh.write(src)


def update_ledger(done: list[tuple[str, str]], mid: str) -> None:
    import datetime
    listed = set()
    existing = ""
    if os.path.exists(REPORT_PATH):
        with open(REPORT_PATH, "r", encoding="utf-8") as fh:
            existing = fh.read()
        if LEDGER_HEADER in existing:
            for line in existing.split(LEDGER_HEADER, 1)[1].splitlines():
                if "->" in line:
                    listed.add(line.split("  ", 1)[-1].strip())
    today = datetime.date.today().isoformat()
    fresh = [f"{today}  {old} -> {new}  ({mid})" for (old, new) in done if f"{old} -> {new}" not in {p.rsplit('  (', 1)[0] for p in listed}]
    if not fresh:
        return
    existing = existing.rstrip("\n")
    if LEDGER_HEADER not in existing:
        existing = (existing + "\n\n" if existing else "") + LEDGER_HEADER
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        fh.write(existing + "\n" + "\n".join(fresh) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate a migration that grants legacy titles to current accounts.")
    ap.add_argument("--map", action="append", help="OldUser=NewUser (repeatable)")
    ap.add_argument("--map-file", help="file with one OldUser=NewUser per line")
    ap.add_argument("--write", action="store_true", help="append the migration to migrations.py (default: preview only)")
    args = ap.parse_args()

    pairs = parse_mapping(args)
    if not pairs:
        sys.exit("no mappings given (use --map or --map-file)")

    my = pymysql.connect(
        host=os.getenv("MYSQL_HOST", "localhost"),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", ""),
        database=os.getenv("MYSQL_DB", "norelecbot"),
        charset="utf8mb4",
    )
    grants, done, skipped = build_grants(my.cursor(), pairs)
    my.close()

    for old, reason in skipped:
        print(f"SKIP  {old}: {reason}")
    if not grants:
        sys.exit("nothing to grant — no migration generated.")

    num = next_migration_id()
    mid = f"{num:04d}_assign_legacy_titles"
    fname = f"_m_{num:04d}_assign_legacy_titles"
    func_src = render_migration(mid, fname, grants)

    print(f"\n--- migration {mid} ---")
    for new, texts in grants.items():
        print(f"  {new}: {len(texts)} title(s)")
        for t in texts:
            print(f"      - {t}")

    if not args.write:
        print("\n(preview only — re-run with --write to append it to migrations.py)")
        return

    append_migration(mid, fname, func_src)
    update_ledger(done, mid)
    # Validate the edited file compiles.
    r = subprocess.run([sys.executable, "-m", "py_compile", MIGRATIONS_PATH], capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"WARNING: migrations.py failed to compile after the edit:\n{r.stderr}")
    print(f"\nAppended {mid} to migrations.py and recorded it in the report ledger.")
    print("Review it, then commit & push — it applies automatically at deploy.")


if __name__ == "__main__":
    main()
