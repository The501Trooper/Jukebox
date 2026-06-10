"""Maps raw genre tag strings to broad categories defined in
app/data/genre_map.yaml, for Library genre filtering.
"""
from pathlib import Path

import yaml

_MAP_PATH = Path(__file__).resolve().parent.parent / "data" / "genre_map.yaml"

OTHER = "Other"


def _load_categories() -> list[tuple[str, list[str]]]:
    with open(_MAP_PATH, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    return [
        (entry["name"], [kw.lower() for kw in entry.get("keywords", [])])
        for entry in data.get("categories", [])
    ]


_CATEGORIES = _load_categories()

# Category names in YAML order, plus "Other" last — used to order filter dropdowns.
CATEGORY_ORDER: list[str] = [name for name, _ in _CATEGORIES] + [OTHER]


def categorize(genre: str | None) -> str | None:
    """Return the broad category for a raw genre tag.

    Returns None if `genre` is empty/missing, the matched category name if a
    keyword matches, or "Other" if `genre` is non-empty but unmatched.
    """
    if not genre or not genre.strip():
        return None

    lowered = genre.lower()
    for name, keywords in _CATEGORIES:
        if any(kw in lowered for kw in keywords):
            return name
    return OTHER
