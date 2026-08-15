"""Backend that drives a real Chromium instance over the Maps web UI.

Use this when you have no Places API key. It is slower, best-effort, and it
depends on Google's markup, which changes without notice — every selector it
relies on is collected in this module so breakage is cheap to repair.
"""

from __future__ import annotations

import random
import time
from contextlib import AbstractContextManager
from types import TracebackType
from urllib.parse import quote_plus

from .models import Place
from .parsing import clean_text, dedupe, parse_maps_url, place_from_card, strip_label_prefix

SEARCH_URL = "https://www.google.com/maps/search/{query}?hl={lang}"
FEED_SELECTOR = 'div[role="feed"]'
RESULT_LINK_SELECTOR = 'a[href*="/maps/place/"]'
CONSENT_PATTERN = (
    r"^(accept all|reject all|i agree|agree|alle akzeptieren|tout accepter|"
    r"aceptar todo|accetta tutto)$"
)

# Scrapes every card currently rendered in the results feed. Returning one blob
# of text per card (rather than per-field selectors) keeps this resilient: the
# Python side parses it with heuristics that survive class-name churn.
_COLLECT_CARDS_JS = """
() => {
  const feed = document.querySelector('div[role="feed"]');
  const scope = feed || document.body;
  const anchors = Array.from(scope.querySelectorAll('a[href*="/maps/place/"]'));
  const seen = new Set();
  const cards = [];
  for (const anchor of anchors) {
    if (seen.has(anchor.href)) continue;
    seen.add(anchor.href);
    const card = anchor.closest('div[jsaction]') || anchor.parentElement;
    if (!card) continue;
    const ratingEl = card.querySelector('span[role="img"][aria-label]');
    const siteEl = card.querySelector('a[data-value="Website"], a[data-value="Site Web"]');
    cards.push({
      url: anchor.href,
      name: anchor.getAttribute('aria-label') || '',
      rating_label: ratingEl ? ratingEl.getAttribute('aria-label') : '',
      text: card.innerText || '',
      website: siteEl ? siteEl.href : null,
    });
  }
  return cards;
}
"""

# Pulls the fields that only exist on a place's own panel.
_COLLECT_DETAILS_JS = """
() => {
  const text = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.innerText || '').trim() : null;
  };
  const label = (sel) => {
    const el = document.querySelector(sel);
    return el ? el.getAttribute('aria-label') : null;
  };
  const main = document.querySelector('div[role="main"][aria-label]');

  let hours = [];
  const hoursTable = document.querySelector('table[aria-label], div[aria-label*="Hours"] table');
  if (hoursTable) {
    hours = Array.from(hoursTable.querySelectorAll('tr'))
      .map((row) => Array.from(row.querySelectorAll('td, th'))
        .map((cell) => (cell.innerText || '').trim())
        .filter(Boolean)
        .join(': '))
      .filter(Boolean);
  }
  if (!hours.length) {
    const summary = label('div[aria-label*="Hours"]') || label('[aria-label*="Open"]');
    if (summary && summary.includes(';')) {
      hours = summary.split(';').map((part) => part.trim()).filter(Boolean);
    }
  }

  const websiteEl = document.querySelector('a[data-item-id="authority"]');
  return {
    name: main ? main.getAttribute('aria-label') : null,
    address: label('button[data-item-id="address"]'),
    phone: label('button[data-item-id^="phone:tel:"]'),
    plus_code: label('button[data-item-id="oloc"]'),
    website: websiteEl ? websiteEl.href : null,
    category: text('button[jsaction*="category"]'),
    rating_block: text('div[role="main"] div[role="img"][aria-label*="star"]')
      || label('div[role="main"] div[role="img"][aria-label*="star"]'),
    hours: hours,
  };
}
"""


class BrowserScraper(AbstractContextManager):
    """Scrapes Google Maps search results with Playwright's Chromium."""

    def __init__(
        self,
        *,
        headless: bool = True,
        language: str = "en",
        timeout_ms: int = 30_000,
        scroll_pause: float = 1.2,
        max_scrolls: int = 80,
        detail_delay: float = 1.0,
        executable_path: str | None = None,
        proxy: str | None = None,
    ) -> None:
        self.headless = headless
        self.language = language
        self.timeout_ms = timeout_ms
        self.scroll_pause = scroll_pause
        self.max_scrolls = max_scrolls
        self.detail_delay = detail_delay
        self.executable_path = executable_path
        self.proxy = proxy
        self._playwright = None
        self._browser = None
        self._context = None

    # -- lifecycle ------------------------------------------------------------

    def __enter__(self) -> "BrowserScraper":
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:  # pragma: no cover - depends on install
            raise RuntimeError(
                "The browser backend needs Playwright: pip install playwright "
                "&& playwright install chromium"
            ) from exc

        self._playwright = sync_playwright().start()
        launch_kwargs: dict = {
            "headless": self.headless,
            "args": ["--disable-blink-features=AutomationControlled", "--lang=" + self.language],
        }
        if self.executable_path:
            launch_kwargs["executable_path"] = self.executable_path
        if self.proxy:
            launch_kwargs["proxy"] = {"server": self.proxy}
        self._browser = self._playwright.chromium.launch(**launch_kwargs)
        self._context = self._browser.new_context(
            locale=self.language,
            viewport={"width": 1440, "height": 900},
            user_agent=(
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
        )
        self._context.set_default_timeout(self.timeout_ms)
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        for closable in (self._context, self._browser):
            try:
                if closable is not None:
                    closable.close()
            except Exception:  # pragma: no cover - teardown is best effort
                pass
        if self._playwright is not None:
            self._playwright.stop()

    # -- public API -----------------------------------------------------------

    def search(self, query: str, *, limit: int = 50, details: bool = False) -> list[Place]:
        """Run one Maps search and return up to ``limit`` listings."""
        if self._context is None:
            raise RuntimeError("Use BrowserScraper as a context manager.")

        page = self._context.new_page()
        try:
            page.goto(
                SEARCH_URL.format(query=quote_plus(query), lang=self.language),
                wait_until="domcontentloaded",
            )
            self._dismiss_consent(page)

            try:
                page.wait_for_selector(FEED_SELECTOR, timeout=self.timeout_ms)
            except Exception:
                # A precise query can land straight on a single place panel.
                single = self._scrape_single_place(page, query)
                return [single] if single else []

            self._scroll_feed(page, limit)
            raw_cards = page.evaluate(_COLLECT_CARDS_JS)
            places = dedupe([place_from_card(card, query=query) for card in raw_cards])
            places = [place for place in places if place.name][:limit]

            if details:
                for place in places:
                    self._enrich(page, place)
            return places
        finally:
            page.close()

    # -- internals ------------------------------------------------------------

    def _dismiss_consent(self, page) -> None:
        """Click through the EU cookie-consent interstitial when it appears."""
        import re as _re

        for frame in [page, *page.frames]:
            try:
                button = frame.get_by_role(
                    "button", name=_re.compile(CONSENT_PATTERN, _re.IGNORECASE)
                ).first
                if button.count() > 0:
                    button.click(timeout=5_000)
                    page.wait_for_load_state("domcontentloaded")
                    return
            except Exception:
                continue

    def _scroll_feed(self, page, limit: int) -> None:
        """Scroll the results panel until it holds ``limit`` cards or runs dry."""
        previous = 0
        stalled = 0
        for _ in range(self.max_scrolls):
            count = page.locator(f"{FEED_SELECTOR} {RESULT_LINK_SELECTOR}").count()
            if count >= limit:
                return
            if page.get_by_text("You've reached the end of the list").count() > 0:
                return

            stalled = stalled + 1 if count == previous else 0
            if stalled >= 3:
                return
            previous = count

            page.evaluate(
                """() => {
                    const feed = document.querySelector('div[role="feed"]');
                    if (feed) feed.scrollTo(0, feed.scrollHeight);
                }"""
            )
            # Jitter the pause so the request pattern is not perfectly regular.
            time.sleep(self.scroll_pause + random.uniform(0, 0.4))

    def _enrich(self, page, place: Place) -> None:
        """Open a place's own panel and fill in the fields cards omit."""
        if not place.maps_url:
            return
        try:
            page.goto(place.maps_url, wait_until="domcontentloaded")
            page.wait_for_selector('div[role="main"]', timeout=self.timeout_ms)
            time.sleep(self.detail_delay)
            place.merge(self._place_from_details(page.evaluate(_COLLECT_DETAILS_JS), place))
        except Exception:
            # A single unreachable listing should not abort the whole run.
            return

    @staticmethod
    def _place_from_details(raw: dict, base: Place) -> Place:
        from .parsing import parse_rating, parse_reviews_count

        rating_block = raw.get("rating_block") or ""
        return Place(
            name=clean_text(raw.get("name")) or base.name,
            address=strip_label_prefix(raw.get("address")),
            phone=strip_label_prefix(raw.get("phone")),
            plus_code=strip_label_prefix(raw.get("plus_code")),
            website=raw.get("website"),
            category=clean_text(raw.get("category")),
            rating=parse_rating(rating_block),
            reviews_count=parse_reviews_count(rating_block),
            hours=[h for h in (clean_text(x) for x in raw.get("hours") or []) if h],
            source="browser",
        )

    def _scrape_single_place(self, page, query: str) -> Place | None:
        """Handle a search that redirects straight to one listing."""
        try:
            page.wait_for_selector('div[role="main"]', timeout=self.timeout_ms)
        except Exception:
            return None
        from_url = parse_maps_url(page.url)
        place = Place(
            name=str(from_url.get("name") or ""),
            feature_id=from_url.get("feature_id"),  # type: ignore[arg-type]
            latitude=from_url.get("latitude"),  # type: ignore[arg-type]
            longitude=from_url.get("longitude"),  # type: ignore[arg-type]
            maps_url=page.url,
            source="browser",
            query=query,
        )
        place.merge(self._place_from_details(page.evaluate(_COLLECT_DETAILS_JS), place))
        return place if place.name else None
