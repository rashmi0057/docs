"""Writers for the supported output formats."""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path
from typing import IO, Iterable, Sequence

from .models import FIELD_NAMES, Place

FORMATS = ("csv", "json", "jsonl")


def write(places: Sequence[Place], destination: str | None, fmt: str) -> None:
    """Write ``places`` to ``destination`` (or stdout when it is ``None``)."""
    if fmt not in FORMATS:
        raise ValueError(f"Unknown format {fmt!r}; expected one of {', '.join(FORMATS)}")

    if destination is None:
        _dump(places, sys.stdout, fmt)
        return

    path = Path(destination)
    if path.parent != Path(""):
        path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        _dump(places, handle, fmt)


def _dump(places: Iterable[Place], handle: IO[str], fmt: str) -> None:
    if fmt == "csv":
        writer = csv.DictWriter(handle, fieldnames=FIELD_NAMES, extrasaction="ignore")
        writer.writeheader()
        for place in places:
            writer.writerow(place.to_flat_dict())
    elif fmt == "jsonl":
        for place in places:
            handle.write(json.dumps(place.to_dict(), ensure_ascii=False) + "\n")
    else:
        json.dump(
            [place.to_dict() for place in places],
            handle,
            ensure_ascii=False,
            indent=2,
        )
        handle.write("\n")
