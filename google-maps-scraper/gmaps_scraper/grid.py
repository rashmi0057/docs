"""Tile an area into overlapping search circles.

A single Google search — API or UI — returns at most a few dozen results, so
covering a whole town means asking many times over small circles. This module
does the geometry.
"""

from __future__ import annotations

import math

METRES_PER_DEGREE_LAT = 111_320.0


def metres_per_degree_lng(latitude: float) -> float:
    """Longitude degrees shrink towards the poles."""
    return METRES_PER_DEGREE_LAT * max(math.cos(math.radians(latitude)), 1e-6)


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance in metres between two ``(lat, lng)`` points."""
    lat1, lng1 = math.radians(a[0]), math.radians(a[1])
    lat2, lng2 = math.radians(b[0]), math.radians(b[1])
    dlat, dlng = lat2 - lat1, lng2 - lng1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 2 * 6_371_000.0 * math.asin(math.sqrt(h))


def circle_grid(
    center: tuple[float, float],
    radius_m: float,
    cell_radius_m: float,
) -> list[tuple[float, float]]:
    """Cover a circular area with a square lattice of smaller circles.

    Returns the centres of cells whose own centre falls inside the area. Cells
    are spaced ``cell_radius * √2`` apart, which is the widest spacing at which
    the circles still cover the squares between them — so the area is fully
    covered, with some deliberate overlap at the corners.
    """
    if radius_m <= 0 or cell_radius_m <= 0:
        raise ValueError("radius_m and cell_radius_m must be positive")
    if cell_radius_m >= radius_m:
        return [center]

    spacing_m = cell_radius_m * math.sqrt(2)
    lat_step = spacing_m / METRES_PER_DEGREE_LAT
    lng_step = spacing_m / metres_per_degree_lng(center[0])
    steps = int(math.ceil(radius_m / spacing_m))

    cells: list[tuple[float, float]] = []
    for row in range(-steps, steps + 1):
        for col in range(-steps, steps + 1):
            point = (center[0] + row * lat_step, center[1] + col * lng_step)
            if haversine_m(center, point) <= radius_m:
                cells.append((round(point[0], 6), round(point[1], 6)))
    return cells


def bounding_box(center: tuple[float, float], radius_m: float) -> tuple[float, float, float, float]:
    """Return ``(south, west, north, east)`` for a circle. Handy for sanity checks."""
    dlat = radius_m / METRES_PER_DEGREE_LAT
    dlng = radius_m / metres_per_degree_lng(center[0])
    return (center[0] - dlat, center[1] - dlng, center[0] + dlat, center[1] + dlng)
