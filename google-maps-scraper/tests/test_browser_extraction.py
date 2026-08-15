"""Runs the in-page extraction JS against fixture markup in real Chromium.

The unit tests cover the Python parsers; these cover the other fragile half —
the selectors and ``page.evaluate`` payloads in :mod:`gmaps_scraper.browser`.
No network access is involved: the fixtures are set directly on the page.

Skipped automatically when Playwright or a Chromium build is unavailable.
"""

from __future__ import annotations

import glob
import os

import pytest

from gmaps_scraper.browser import _COLLECT_CARDS_JS, _COLLECT_DETAILS_JS, BrowserScraper
from gmaps_scraper.models import Place
from gmaps_scraper.parsing import place_from_card

sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright


def _chromium_path() -> str | None:
    """Find a Chromium binary, preferring one this environment preinstalled."""
    explicit = os.environ.get("GMAPS_TEST_CHROMIUM")
    if explicit and os.path.exists(explicit):
        return explicit
    matches = sorted(glob.glob("/opt/pw-browsers/chromium-*/chrome-linux/chrome"))
    return matches[-1] if matches else None


@pytest.fixture(scope="module")
def page():
    with sync_playwright() as playwright:
        launch_kwargs = {"headless": True}
        path = _chromium_path()
        if path:
            launch_kwargs["executable_path"] = path
        try:
            browser = playwright.chromium.launch(**launch_kwargs)
        except Exception as exc:  # no usable browser build here
            pytest.skip(f"Chromium unavailable: {exc}")
        try:
            yield browser.new_page()
        finally:
            browser.close()


FEED_HTML = """
<div role="feed">
  <div><div jsaction="mouseover:pane.card">
    <a class="hfpxzc" aria-label="Blue Bottle Coffee"
       href="https://www.google.com/maps/place/Blue+Bottle+Coffee/data=!4m2!3m1!1s0xab:0xcd!8m2!3d30.2672!4d-97.7431"></a>
    <div class="qBF1Pd">Blue Bottle Coffee</div>
    <div class="W4Efsd">
      <span class="MW4etd">4.5</span><span class="UY7F9">(1,234)</span>
      <span role="img" aria-label="4.5 stars 1,234 Reviews"></span>
    </div>
    <div class="W4Efsd"><span>$$</span><span> &middot; </span><span>Coffee shop</span></div>
    <div class="W4Efsd"><span>123 Main St</span></div>
    <div class="W4Efsd"><span>Open</span> &sdot; <span>Closes 6 PM</span></div>
    <div><a data-value="Website" href="https://bluebottlecoffee.com/">Website</a></div>
  </div></div>
  <div><div jsaction="mouseover:pane.card">
    <a class="hfpxzc" aria-label="Radio Coffee &amp; Beer"
       href="https://www.google.com/maps/place/Radio+Coffee/data=!4m2!3m1!1s0x12:0x34!8m2!3d30.24!4d-97.77"></a>
    <div class="qBF1Pd">Radio Coffee &amp; Beer</div>
    <div class="W4Efsd">
      <span role="img" aria-label="4.7 stars 3,891 Reviews"></span>
    </div>
    <div class="W4Efsd"><span>Coffee shop</span><span> &middot; </span><span>4204 Menchaca Rd</span></div>
  </div></div>
</div>
"""

DETAIL_HTML = """
<div role="main" aria-label="Blue Bottle Coffee">
  <div class="F7nice"><div role="img" aria-label="4.5 stars 1,234 Reviews"></div></div>
  <button data-item-id="address" aria-label="Address: 123 Main St, Austin, TX 78701"></button>
  <a data-item-id="authority" href="https://bluebottlecoffee.com/"
     aria-label="Website: bluebottlecoffee.com"></a>
  <button data-item-id="phone:tel:+15125551234" aria-label="Phone: +1 512-555-1234"></button>
  <button data-item-id="oloc" aria-label="Plus code: 862496P3+M2"></button>
  <button jsaction="pane.rating.category">Coffee shop</button>
  <table aria-label="Week hours">
    <tr><td>Monday</td><td>7 AM&ndash;6 PM</td></tr>
    <tr><td>Tuesday</td><td>7 AM&ndash;6 PM</td></tr>
  </table>
</div>
"""


@pytest.fixture(scope="module")
def cards(page):
    page.set_content(FEED_HTML)
    return page.evaluate(_COLLECT_CARDS_JS)


@pytest.fixture(scope="module")
def details(page):
    page.set_content(DETAIL_HTML)
    return page.evaluate(_COLLECT_DETAILS_JS)


class TestCollectCards:
    def test_finds_every_result_card(self, cards):
        assert len(cards) == 2

    def test_captures_the_place_url_and_name(self, cards):
        assert cards[0]["name"] == "Blue Bottle Coffee"
        assert "/maps/place/Blue+Bottle+Coffee/" in cards[0]["url"]

    def test_captures_the_rating_aria_label(self, cards):
        assert cards[0]["rating_label"] == "4.5 stars 1,234 Reviews"

    def test_captures_the_website_link(self, cards):
        assert cards[0]["website"] == "https://bluebottlecoffee.com/"
        assert cards[1]["website"] is None

    def test_parses_into_a_complete_place(self, cards):
        place = place_from_card(cards[0], query="coffee")
        assert place.name == "Blue Bottle Coffee"
        assert place.rating == 4.5
        assert place.reviews_count == 1234
        assert place.category == "Coffee shop"
        assert place.address == "123 Main St"
        assert place.price_level == "$$"
        assert (place.latitude, place.longitude) == (30.2672, -97.7431)
        assert place.feature_id == "0xab:0xcd"

    def test_parses_a_card_without_a_website(self, cards):
        place = place_from_card(cards[1])
        assert place.name == "Radio Coffee & Beer"
        assert place.rating == 4.7
        assert place.address == "4204 Menchaca Rd"
        assert place.website is None

    def test_returns_nothing_for_an_empty_feed(self, page):
        page.set_content('<div role="feed"></div>')
        assert page.evaluate(_COLLECT_CARDS_JS) == []


class TestCollectDetails:
    def test_reads_the_labelled_fields(self, details):
        assert details["address"] == "Address: 123 Main St, Austin, TX 78701"
        assert details["phone"] == "Phone: +1 512-555-1234"
        assert details["plus_code"] == "Plus code: 862496P3+M2"
        assert details["website"] == "https://bluebottlecoffee.com/"
        assert details["category"] == "Coffee shop"

    def test_reads_the_hours_table(self, details):
        assert details["hours"] == ["Monday: 7 AM–6 PM", "Tuesday: 7 AM–6 PM"]

    def test_merges_into_a_card_scraped_place(self, details):
        base = Place(name="Blue Bottle Coffee", rating=4.5, source="browser")
        base.merge(BrowserScraper._place_from_details(details, base))

        assert base.address == "123 Main St, Austin, TX 78701"
        assert base.phone == "+1 512-555-1234"
        assert base.plus_code == "862496P3+M2"
        assert base.website == "https://bluebottlecoffee.com/"
        assert base.hours == ["Monday: 7 AM–6 PM", "Tuesday: 7 AM–6 PM"]
        assert base.rating == 4.5

    def test_survives_a_panel_with_nothing_in_it(self, page):
        page.set_content('<div role="main" aria-label="Somewhere"></div>')
        details = page.evaluate(_COLLECT_DETAILS_JS)
        assert details["name"] == "Somewhere"
        assert details["address"] is None
        assert details["hours"] == []
