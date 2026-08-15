"""Data model shared by every scraping backend."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields
from typing import Any


@dataclass
class Place:
    """A single Google Maps business listing.

    Every backend normalizes into this shape so the exporters and the
    de-duplication logic do not need to know where a record came from.
    """

    name: str
    place_id: str | None = None
    #: Google Maps "feature id" (``0x...:0x...``). The browser backend can
    #: recover this from result URLs even when no Places API id is available.
    feature_id: str | None = None
    address: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    rating: float | None = None
    reviews_count: int | None = None
    category: str | None = None
    phone: str | None = None
    website: str | None = None
    price_level: str | None = None
    business_status: str | None = None
    plus_code: str | None = None
    hours: list[str] = field(default_factory=list)
    types: list[str] = field(default_factory=list)
    maps_url: str | None = None
    source: str = "unknown"
    query: str | None = None

    @property
    def dedupe_key(self) -> str:
        """Stable identity for a listing.

        ``place_id`` is authoritative when present. The browser backend cannot
        always recover one, so fall back to name + coordinates, and finally to
        name + address.
        """
        if self.place_id:
            return f"id:{self.place_id}"
        if self.feature_id:
            return f"ftid:{self.feature_id}"
        if self.latitude is not None and self.longitude is not None:
            return f"geo:{self.name.casefold()}:{self.latitude:.6f},{self.longitude:.6f}"
        return f"addr:{self.name.casefold()}:{(self.address or '').casefold()}"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def to_flat_dict(self) -> dict[str, Any]:
        """Like :meth:`to_dict`, but list fields are collapsed for CSV output."""
        row = self.to_dict()
        row["hours"] = " | ".join(self.hours)
        row["types"] = ", ".join(self.types)
        return row

    def merge(self, other: "Place") -> "Place":
        """Fill this record's empty fields from ``other`` and return self."""
        for f in fields(self):
            current = getattr(self, f.name)
            incoming = getattr(other, f.name)
            if not current and incoming:
                setattr(self, f.name, incoming)
        return self


FIELD_NAMES: list[str] = [f.name for f in fields(Place)]
