"""Backend built on the official Google Places API (New).

This is the supported, terms-of-service-friendly way to pull business data out
of Google. It needs an API key with the *Places API (New)* enabled, billed per
request. Prefer it over the browser backend whenever you have a key.
"""

from __future__ import annotations

import time
from typing import Any, Iterator

import requests

from .models import Place

TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
NEARBY_SEARCH_URL = "https://places.googleapis.com/v1/places:searchNearby"

#: Maximum results the API returns per page, and in total, for a text search.
PAGE_SIZE = 20
MAX_TEXT_SEARCH_RESULTS = 60

_FIELDS = (
    "id",
    "displayName",
    "formattedAddress",
    "location",
    "rating",
    "userRatingCount",
    "primaryTypeDisplayName",
    "types",
    "nationalPhoneNumber",
    "internationalPhoneNumber",
    "websiteUri",
    "priceLevel",
    "businessStatus",
    "plusCode",
    "regularOpeningHours.weekdayDescriptions",
    "googleMapsUri",
)
FIELD_MASK = ",".join(f"places.{name}" for name in _FIELDS) + ",nextPageToken"


class PlacesApiError(RuntimeError):
    """Raised when the Places API rejects a request."""


class PlacesApiClient:
    """Thin client over the two Places API search endpoints."""

    def __init__(
        self,
        api_key: str,
        *,
        language: str = "en",
        region: str | None = None,
        timeout: float = 30.0,
        max_retries: int = 3,
        session: requests.Session | None = None,
    ) -> None:
        if not api_key:
            raise PlacesApiError(
                "No API key. Pass --api-key or set GOOGLE_MAPS_API_KEY."
            )
        self.api_key = api_key
        self.language = language
        self.region = region
        self.timeout = timeout
        self.max_retries = max_retries
        self.session = session or requests.Session()

    # -- HTTP -----------------------------------------------------------------

    def _post(self, url: str, payload: dict[str, Any]) -> dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": self.api_key,
            "X-Goog-FieldMask": FIELD_MASK,
        }
        last_error: Exception | None = None
        for attempt in range(self.max_retries):
            try:
                response = self.session.post(
                    url, json=payload, headers=headers, timeout=self.timeout
                )
            except requests.RequestException as exc:  # network blip
                last_error = exc
            else:
                if response.status_code == 200:
                    return response.json()
                # 429/5xx are worth retrying; 4xx client errors are not.
                if response.status_code != 429 and response.status_code < 500:
                    raise PlacesApiError(
                        f"Places API returned {response.status_code}: {response.text[:500]}"
                    )
                last_error = PlacesApiError(
                    f"Places API returned {response.status_code}"
                )
            if attempt < self.max_retries - 1:
                time.sleep(2**attempt)
        raise PlacesApiError(f"Places API request failed: {last_error}")

    # -- Searches -------------------------------------------------------------

    def search_text(
        self,
        query: str,
        *,
        limit: int = PAGE_SIZE,
        center: tuple[float, float] | None = None,
        radius_m: float | None = None,
        open_now: bool = False,
        min_rating: float | None = None,
    ) -> Iterator[Place]:
        """Run a text search, following ``nextPageToken`` up to ``limit``.

        Google caps a text search at 60 results total, so a wide query is best
        split into several narrower ones (by neighbourhood, say) if you need
        more.
        """
        payload: dict[str, Any] = {
            "textQuery": query,
            "pageSize": min(PAGE_SIZE, max(1, limit)),
            "languageCode": self.language,
        }
        if self.region:
            payload["regionCode"] = self.region
        if open_now:
            payload["openNow"] = True
        if min_rating:
            payload["minRating"] = min_rating
        if center and radius_m:
            payload["locationBias"] = _circle(center, radius_m)

        yielded = 0
        page_token: str | None = None
        while yielded < limit:
            if page_token:
                payload["pageToken"] = page_token
            data = self._post(TEXT_SEARCH_URL, payload)
            for raw in data.get("places", []):
                yield place_from_api(raw, query=query)
                yielded += 1
                if yielded >= limit:
                    return
            page_token = data.get("nextPageToken")
            if not page_token:
                return
            # The token needs a moment before it becomes valid.
            time.sleep(2)

    def search_nearby(
        self,
        center: tuple[float, float],
        radius_m: float,
        *,
        included_types: list[str] | None = None,
        limit: int = PAGE_SIZE,
    ) -> Iterator[Place]:
        """Search a circle. Capped at 20 results by the API — no pagination."""
        payload: dict[str, Any] = {
            "locationRestriction": _circle(center, radius_m),
            "maxResultCount": min(PAGE_SIZE, max(1, limit)),
            "languageCode": self.language,
        }
        if included_types:
            payload["includedTypes"] = included_types
        if self.region:
            payload["regionCode"] = self.region

        data = self._post(NEARBY_SEARCH_URL, payload)
        for index, raw in enumerate(data.get("places", [])):
            if index >= limit:
                return
            yield place_from_api(raw, query=f"nearby:{center[0]},{center[1]}")


def _circle(center: tuple[float, float], radius_m: float) -> dict[str, Any]:
    return {
        "circle": {
            "center": {"latitude": center[0], "longitude": center[1]},
            "radius": float(radius_m),
        }
    }


def place_from_api(raw: dict[str, Any], *, query: str | None = None) -> Place:
    """Convert one Places API resource into a :class:`Place`."""
    location = raw.get("location") or {}
    hours = (raw.get("regularOpeningHours") or {}).get("weekdayDescriptions") or []
    plus_code = (raw.get("plusCode") or {}).get("globalCode")
    return Place(
        name=(raw.get("displayName") or {}).get("text") or "",
        place_id=raw.get("id"),
        address=raw.get("formattedAddress"),
        latitude=location.get("latitude"),
        longitude=location.get("longitude"),
        rating=raw.get("rating"),
        reviews_count=raw.get("userRatingCount"),
        category=(raw.get("primaryTypeDisplayName") or {}).get("text"),
        phone=raw.get("nationalPhoneNumber") or raw.get("internationalPhoneNumber"),
        website=raw.get("websiteUri"),
        price_level=raw.get("priceLevel"),
        business_status=raw.get("businessStatus"),
        plus_code=plus_code,
        hours=list(hours),
        types=list(raw.get("types") or []),
        maps_url=raw.get("googleMapsUri"),
        source="places_api",
        query=query,
    )
