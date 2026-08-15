"""Pure text/URL parsing helpers.

Kept free of Playwright and network imports so the fiddly bits — the parts
most likely to break when Google reshuffles its markup — stay unit testable.
"""

from __future__ import annotations

import re
from urllib.parse import unquote

from .models import Place

# "4.5 stars", "4,5 étoiles", "4.5(1,234)"
_RATING_RE = re.compile(r"(\d[.,]\d|\b[1-5]\b)(?=\s*(?:star|étoile|estrella|Sterne|\()|\s*$)")
# "(1,234)", "1.234 reviews", "1 234 avis"
_REVIEWS_PAREN_RE = re.compile(r"\(([\d.,  \s]+)\)")
_REVIEWS_WORD_RE = re.compile(
    r"([\d.,  \s]+)\s*(?:reviews?|avis|reseñas|Rezensionen|recensioni)",
    re.IGNORECASE,
)
_COORDS_RE = re.compile(r"!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)")
_AT_COORDS_RE = re.compile(r"@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)")
_FTID_RE = re.compile(r"(?:!1s|[?&]ftid=)(0x[0-9a-f]+:0x[0-9a-f]+)", re.IGNORECASE)
_PLACE_NAME_RE = re.compile(r"/maps/place/([^/@?]+)")
_PLACE_ID_RE = re.compile(r"[?&]place_id=([^&]+)")

# Separators Google uses between the category and address on a result card.
_DOT_SEPARATORS = ("·", "‧", "•", "・", "⋅")


def clean_text(value: str | None) -> str | None:
    """Collapse whitespace and drop Google's decorative characters."""
    if value is None:
        return None
    text = value.replace(" ", " ").replace(" ", " ")
    for sep in _DOT_SEPARATORS:
        text = text.replace(sep, " ")
    text = re.sub(r"\s+", " ", text).strip(" -–—")
    return text or None


def _to_int(digits: str) -> int | None:
    """Turn a localized thousands-grouped number into an int."""
    stripped = re.sub(r"[^\d]", "", digits)
    return int(stripped) if stripped else None


def parse_rating(text: str | None) -> float | None:
    """Pull a 1-5 star rating out of a label such as ``"4.5 stars"``."""
    if not text:
        return None
    match = _RATING_RE.search(text)
    if not match:
        return None
    try:
        value = float(match.group(1).replace(",", "."))
    except ValueError:
        return None
    return value if 0 < value <= 5 else None


def parse_reviews_count(text: str | None) -> int | None:
    """Pull a review count out of ``"(1,234)"`` or ``"1,234 reviews"``."""
    if not text:
        return None
    for pattern in (_REVIEWS_WORD_RE, _REVIEWS_PAREN_RE):
        match = pattern.search(text)
        if match:
            count = _to_int(match.group(1))
            if count is not None:
                return count
    return None


def split_category_address(line: str | None) -> tuple[str | None, str | None]:
    """Split a card's ``"Coffee shop · 123 Main St"`` line into its two parts."""
    if not line:
        return None, None
    for sep in _DOT_SEPARATORS:
        if sep in line:
            category, _, address = line.partition(sep)
            return clean_text(category), clean_text(address)
    return None, clean_text(line)


def parse_maps_url(url: str | None) -> dict[str, object]:
    """Extract whatever identifiers a ``/maps/place/`` URL carries.

    Returns any of ``name``, ``latitude``, ``longitude``, ``feature_id`` and
    ``place_id`` that could be recovered; missing keys are simply absent.
    """
    out: dict[str, object] = {}
    if not url:
        return out

    name_match = _PLACE_NAME_RE.search(url)
    if name_match:
        name = clean_text(unquote(name_match.group(1)).replace("+", " "))
        if name:
            out["name"] = name

    # "!3d<lat>!4d<lng>" is the place itself; "@lat,lng" is only the viewport
    # centre, so it is a fallback rather than a first choice.
    coords = _COORDS_RE.search(url) or _AT_COORDS_RE.search(url)
    if coords:
        out["latitude"] = float(coords.group(1))
        out["longitude"] = float(coords.group(2))

    ftid = _FTID_RE.search(url)
    if ftid:
        out["feature_id"] = ftid.group(1).lower()

    place_id = _PLACE_ID_RE.search(url)
    if place_id:
        out["place_id"] = unquote(place_id.group(1))

    return out


def strip_label_prefix(value: str | None) -> str | None:
    """Drop the ``"Address: "`` / ``"Phone: "`` prefix from an aria-label."""
    if not value:
        return None
    return clean_text(value.split(":", 1)[1] if ":" in value else value)


_PHONE_CHARS = set("+0123456789()-. ")
_PRICE_RE = re.compile(r"^[$€£¥₹₩]{1,4}(?:\s*[–—-]\s*[\d,.]+)?$")
_RATING_TOKEN_RE = re.compile(r"^\d[.,]\d\s*(\([\d.,  \s]+\))?$")

# Opening-status and service tokens sit alongside the category on a card but
# are never the category themselves.
_STATUS_WORDS = (
    "open", "close", "closes", "closed", "opens", "reopens", "temporarily",
    "permanently", "hours", "24 hours",
)
_SERVICE_WORDS = (
    "dine-in", "takeout", "take-out", "delivery", "curbside", "drive-through",
    "drive-thru", "in-store", "no-contact", "pickup", "kerbside",
)


def looks_like_phone(line: str) -> bool:
    """True for a line that is nothing but a plausible phone number."""
    if not line or not set(line) <= _PHONE_CHARS:
        return False
    return 7 <= sum(char.isdigit() for char in line) <= 15


def _split_tokens(lines: list[str]) -> list[str]:
    """Flatten card lines into the individual dot-separated fields."""
    tokens: list[str] = []
    for line in lines:
        for token in re.split(r"[·‧•・⋅]", line):
            cleaned = clean_text(token)
            if cleaned:
                tokens.append(cleaned)
    return tokens


def _is_status(token: str) -> bool:
    lowered = token.casefold()
    return any(word in lowered for word in _STATUS_WORDS)


def _is_service(token: str) -> bool:
    lowered = token.casefold()
    return any(word in lowered for word in _SERVICE_WORDS)


def _looks_like_address(token: str) -> bool:
    """Street lines carry a number or a comma; category names rarely do."""
    return any(char.isdigit() for char in token) or "," in token


def _find_price_level(lines: list[str]) -> str | None:
    for token in _split_tokens(lines):
        if _PRICE_RE.match(token):
            return token
    return None


def place_from_card(raw: dict[str, object], *, query: str | None = None) -> Place:
    """Build a :class:`Place` from one scraped result card.

    ``raw`` is the dict the browser backend collects per card: ``url``,
    ``name``, ``rating_label``, ``text`` (the card's rendered text) and
    ``website``. Everything here is heuristic — the card layout varies by
    business type, locale and which fields the owner filled in.
    """
    url = str(raw.get("url") or "") or None
    from_url = parse_maps_url(url)

    # Dot separators still matter for splitting, so keep a lightly-normalized
    # copy of the lines alongside the fully cleaned one.
    raw_lines = [line.strip() for line in str(raw.get("text") or "").splitlines() if line.strip()]
    lines = [cleaned for cleaned in (clean_text(line) for line in raw_lines) if cleaned]

    name = clean_text(str(raw.get("name") or "")) or from_url.get("name")
    if not name and lines:
        name = lines[0]

    rating_label = str(raw.get("rating_label") or "")
    text_blob = "\n".join(lines)
    rating = parse_rating(rating_label) or parse_rating(text_blob)
    reviews = parse_reviews_count(rating_label) or parse_reviews_count(text_blob)

    # Cards arrange these fields differently per business type and locale
    # ("$$ · Coffee shop" on one line, the street on the next; or the whole lot
    # on one line), so classify the dot-separated tokens rather than relying on
    # any single layout.
    category = address = phone = None
    for token in _split_tokens(raw_lines[1:] if len(raw_lines) > 1 else []):
        if phone is None and looks_like_phone(token):
            phone = token
        elif _PRICE_RE.match(token) or _RATING_TOKEN_RE.match(token):
            continue
        elif _is_status(token) or _is_service(token):
            continue
        elif address is None and _looks_like_address(token):
            address = token
        elif category is None:
            category = token

    return Place(
        name=name or "",
        place_id=from_url.get("place_id"),  # type: ignore[arg-type]
        feature_id=from_url.get("feature_id"),  # type: ignore[arg-type]
        address=address,
        latitude=from_url.get("latitude"),  # type: ignore[arg-type]
        longitude=from_url.get("longitude"),  # type: ignore[arg-type]
        rating=rating,
        reviews_count=reviews,
        category=category,
        phone=phone,
        website=str(raw["website"]) if raw.get("website") else None,
        price_level=_find_price_level(raw_lines),
        maps_url=url,
        source="browser",
        query=query,
    )


def dedupe(places: list[Place]) -> list[Place]:
    """Collapse duplicate listings, merging fields and keeping input order."""
    merged: dict[str, Place] = {}
    for place in places:
        key = place.dedupe_key
        if key in merged:
            merged[key].merge(place)
        else:
            merged[key] = place
    return list(merged.values())
