import re


def upgraded_item_name(name: str, bonus: int) -> str:
    base = re.sub(r"\s+\d+$", "", name).strip()
    return f"{base} {bonus}" if base else str(bonus)
