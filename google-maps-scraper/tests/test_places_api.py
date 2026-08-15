import json

import pytest

from gmaps_scraper.places_api import PlacesApiClient, PlacesApiError, place_from_api

SAMPLE = {
    "id": "ChIJN1t_tDeuEmsRUsoyG83frY4",
    "displayName": {"text": "Blue Bottle Coffee", "languageCode": "en"},
    "formattedAddress": "123 Main St, Austin, TX 78701, USA",
    "location": {"latitude": 30.2672, "longitude": -97.7431},
    "rating": 4.5,
    "userRatingCount": 1234,
    "primaryTypeDisplayName": {"text": "Coffee shop"},
    "types": ["cafe", "food"],
    "nationalPhoneNumber": "(512) 555-1234",
    "websiteUri": "https://bluebottlecoffee.com/",
    "priceLevel": "PRICE_LEVEL_MODERATE",
    "businessStatus": "OPERATIONAL",
    "plusCode": {"globalCode": "862496P3+M2"},
    "regularOpeningHours": {"weekdayDescriptions": ["Monday: 7 AM–6 PM", "Tuesday: 7 AM–6 PM"]},
    "googleMapsUri": "https://maps.google.com/?cid=123",
}


class FakeResponse:
    def __init__(self, status_code=200, payload=None, text=""):
        self.status_code = status_code
        self._payload = payload or {}
        self.text = text or json.dumps(self._payload)

    def json(self):
        return self._payload


class FakeSession:
    """Replays a queued list of responses and records the requests made."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.requests = []

    def post(self, url, json=None, headers=None, timeout=None):
        self.requests.append({"url": url, "payload": json, "headers": headers})
        return self.responses.pop(0)


def test_place_from_api_maps_all_fields():
    place = place_from_api(SAMPLE, query="coffee")
    assert place.name == "Blue Bottle Coffee"
    assert place.place_id == "ChIJN1t_tDeuEmsRUsoyG83frY4"
    assert place.address.startswith("123 Main St")
    assert (place.latitude, place.longitude) == (30.2672, -97.7431)
    assert place.rating == 4.5
    assert place.reviews_count == 1234
    assert place.category == "Coffee shop"
    assert place.phone == "(512) 555-1234"
    assert place.website == "https://bluebottlecoffee.com/"
    assert place.price_level == "PRICE_LEVEL_MODERATE"
    assert place.plus_code == "862496P3+M2"
    assert place.hours == ["Monday: 7 AM–6 PM", "Tuesday: 7 AM–6 PM"]
    assert place.types == ["cafe", "food"]
    assert place.source == "places_api"
    assert place.query == "coffee"


def test_place_from_api_tolerates_a_minimal_payload():
    place = place_from_api({"displayName": {"text": "Kiosk"}})
    assert place.name == "Kiosk"
    assert place.address is None
    assert place.hours == []


def test_requires_an_api_key():
    with pytest.raises(PlacesApiError, match="No API key"):
        PlacesApiClient("")


def test_search_text_sends_key_and_field_mask():
    session = FakeSession([FakeResponse(payload={"places": [SAMPLE]})])
    client = PlacesApiClient("secret", session=session)

    list(client.search_text("coffee", limit=5))

    headers = session.requests[0]["headers"]
    assert headers["X-Goog-Api-Key"] == "secret"
    assert "places.displayName" in headers["X-Goog-FieldMask"]
    assert session.requests[0]["payload"]["textQuery"] == "coffee"


def test_search_text_follows_pagination(monkeypatch):
    monkeypatch.setattr("gmaps_scraper.places_api.time.sleep", lambda _: None)
    session = FakeSession(
        [
            FakeResponse(payload={"places": [SAMPLE], "nextPageToken": "tok"}),
            FakeResponse(payload={"places": [dict(SAMPLE, id="second")]}),
        ]
    )
    client = PlacesApiClient("secret", session=session)

    places = list(client.search_text("coffee", limit=40))

    assert [p.place_id for p in places] == [SAMPLE["id"], "second"]
    assert session.requests[1]["payload"]["pageToken"] == "tok"


def test_search_text_stops_at_the_limit():
    session = FakeSession([FakeResponse(payload={"places": [SAMPLE] * 20, "nextPageToken": "t"})])
    client = PlacesApiClient("secret", session=session)

    assert len(list(client.search_text("coffee", limit=3))) == 3
    assert len(session.requests) == 1


def test_location_bias_is_sent_as_a_circle():
    session = FakeSession([FakeResponse(payload={"places": []})])
    client = PlacesApiClient("secret", session=session)

    list(client.search_text("coffee", center=(30.0, -97.0), radius_m=1500))

    circle = session.requests[0]["payload"]["locationBias"]["circle"]
    assert circle["center"] == {"latitude": 30.0, "longitude": -97.0}
    assert circle["radius"] == 1500.0


def test_client_errors_are_not_retried():
    session = FakeSession([FakeResponse(status_code=400, text="bad request")])
    client = PlacesApiClient("secret", session=session)

    with pytest.raises(PlacesApiError, match="400"):
        list(client.search_text("coffee"))
    assert len(session.requests) == 1


def test_rate_limits_are_retried(monkeypatch):
    monkeypatch.setattr("gmaps_scraper.places_api.time.sleep", lambda _: None)
    session = FakeSession(
        [FakeResponse(status_code=429), FakeResponse(payload={"places": [SAMPLE]})]
    )
    client = PlacesApiClient("secret", session=session)

    assert len(list(client.search_text("coffee"))) == 1
    assert len(session.requests) == 2


def test_search_nearby_restricts_to_a_circle():
    session = FakeSession([FakeResponse(payload={"places": [SAMPLE]})])
    client = PlacesApiClient("secret", session=session)

    places = list(client.search_nearby((30.0, -97.0), 800, included_types=["cafe"], limit=10))

    payload = session.requests[0]["payload"]
    assert payload["locationRestriction"]["circle"]["radius"] == 800.0
    assert payload["includedTypes"] == ["cafe"]
    assert payload["maxResultCount"] == 10
    assert len(places) == 1
