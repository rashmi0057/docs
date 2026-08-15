# Google Maps scraper

Collects Google Maps business listings — name, address, coordinates, rating,
review count, category, phone, website, price level and opening hours — and
writes them to CSV, JSON or JSONL.

Two backends produce the same records:

| Backend | Flag | Needs | Notes |
| --- | --- | --- | --- |
| **Places API (New)** | `--engine api` | An API key, billed per request | Official, supported, fast. Capped at 60 results per text search. |
| **Headless browser** | `--engine browser` | Playwright + Chromium | No key. Slower, best-effort, and depends on Google's markup. |

`--engine auto` (the default) uses the API when `GOOGLE_MAPS_API_KEY` is set
and falls back to the browser otherwise.

Scraping the Maps web UI is against Google's Terms of Service, and heavy use
gets rate-limited or blocked. Prefer the Places API for anything you rely on;
check the terms and local rules before pointing the browser backend at a real
workload, and keep the request rate polite.

## Install

```bash
pip install -r requirements.txt          # or: pip install -e .
playwright install chromium              # only for --engine browser
```

## Use

```bash
# Places API, straight to CSV
export GOOGLE_MAPS_API_KEY=...
gmaps-scrape "coffee shops in Austin TX" -n 60 -o coffee.csv

# Around a point, restricted to a radius
gmaps-scrape "dentist" --near 30.2672,-97.7431 --radius 5000 -o dentists.json

# Nearby search with no text query, filtered by type
gmaps-scrape --near 30.2672,-97.7431 --radius 1500 --type restaurant

# No API key: drive the web UI, then open each listing for phone/website/hours
gmaps-scrape "plumbers in Austin" --engine browser -n 100 --details -o plumbers.jsonl

# Several queries at once; duplicates are merged across them
gmaps-scrape "tacos in Austin" "taquerias in Austin" -o tacos.csv
```

Output goes to stdout when `-o` is omitted, so it pipes:

```bash
gmaps-scrape "bike shops in Austin" -f jsonl -q | jq -r 'select(.rating > 4.5) | .name'
```

### Options worth knowing

| Flag | Effect |
| --- | --- |
| `-n, --limit` | Max results per query (default 20). |
| `-f, --format` | `csv`, `json` or `jsonl`. Inferred from `-o`'s extension. |
| `--details` | Browser only: open each listing for phone, website, plus code, hours. Roughly a second per listing. |
| `--near LAT,LNG` / `--radius` | Bias (API text search) or restrict (nearby search) to a circle. |
| `--min-rating` | Drop lower-rated places. |
| `--open-now` | API only: places open right now. |
| `--lang` / `--region` | Language and region codes, e.g. `--lang de --region DE`. |
| `--headful` | Browser only: show the window, useful when debugging selectors. |
| `--proxy` / `--chromium` | Browser only: proxy server, or a Chromium binary to use instead of Playwright's. |

## Sweeping a whole town

One search returns at most ~60 results (API) or ~120 (browser), so "every
business in this town" needs thousands of narrower searches merged together.
`gmaps-sweep` generates that task list from a config, runs it, and checkpoints
after every search so a multi-hour run can be interrupted and resumed.

`regions/odisha.json` ships configured for Bhubaneswar, Chandikhol, Dharmasala
and Jaraka — 55 Bhubaneswar localities, 3–4 per Jajpur town, and 122 business
categories.

```bash
# Always cost the run first
gmaps-sweep regions/odisha.json --dry-run --engine api

# Fill in coordinates for towns that ship without them (needed for grid mode)
gmaps-sweep regions/odisha.json --resolve-centers

# Run it — safe to Ctrl-C and rerun; finished searches are skipped
gmaps-sweep regions/odisha.json --engine api --region IN -o outlets.csv

# One town, or one category, to sanity-check before committing
gmaps-sweep regions/odisha.json --area "Jaraka, Jajpur, Odisha" -o jaraka.csv
gmaps-sweep regions/odisha.json --category pharmacy --max-tasks 5
```

Two sweep modes:

- `--mode localities` (default) — a text search per *category × locality*.
  Works with both engines. Coverage depends on the locality list being good.
- `--mode grid` — a nearby search per *category × map cell*, tiling the town
  with overlapping circles. API only, more complete, and much larger. Needs
  `center` and `radius_m`; tune density with `cell_radius_m`.

Progress lives in `--state` (default `.sweep/`): `places.jsonl` grows as
results arrive, `state.json` tracks finished searches. Delete that directory
to start over. Searches that error are *not* marked done, so a rerun retries
them.

A run of this size is a real commitment — check `--dry-run` output before
starting, and trim `categories` or `localities` to fit your budget.

## As a library

```python
from gmaps_scraper.places_api import PlacesApiClient
from gmaps_scraper.export import write

client = PlacesApiClient("YOUR_KEY")
places = list(client.search_text("coffee shops in Austin TX", limit=40))
write(places, "coffee.csv", "csv")
```

```python
from gmaps_scraper.browser import BrowserScraper

with BrowserScraper(headless=True) as scraper:
    places = scraper.search("coffee shops in Austin TX", limit=20, details=True)
```

Both return `Place` objects (see `gmaps_scraper/models.py`), which carry a
`source` field so API and browser records stay distinguishable after merging.

## How it works

- `places_api.py` — Places API (New) text and nearby search, with a field mask,
  `nextPageToken` pagination and retries on 429/5xx.
- `browser.py` — drives Chromium: dismisses the consent interstitial, scrolls
  the results feed until it has enough cards, then extracts each card in one
  `page.evaluate` call. Every selector lives at the top of this module.
- `sweep.py` / `grid.py` — town-wide sweeps: task generation, circle tiling,
  checkpointing and resume.
- `parsing.py` — turns scraped text into fields. Card layouts vary by business
  type and locale, so it classifies dot-separated tokens (price, rating,
  opening status, service, address, category) rather than assuming a fixed
  order.
- `models.py` — the shared `Place` record, plus the de-duplication key
  (place id → feature id → name+coordinates → name+address) used to merge
  repeat hits across queries.

## Tests

```bash
pip install pytest playwright
python -m pytest
```

106 tests, no network access required. The browser tests run the real
extraction JavaScript against fixture markup in headless Chromium, and skip
themselves if Playwright or a Chromium build is missing.

## When the browser backend breaks

Google reshuffles its markup periodically. Symptoms and where to look:

- **No results at all** — the feed selector changed, or a consent wall
  appeared. Run with `--headful` and check `FEED_SELECTOR` / `CONSENT_PATTERN`.
- **Names but no ratings/addresses** — card text moved. Adjust
  `_COLLECT_CARDS_JS`, then the token classifiers in `parsing.py`.
- **Details missing** — the `data-item-id` attributes changed. See
  `_COLLECT_DETAILS_JS`.

The tests in `tests/test_browser_extraction.py` pin the current DOM shape;
update those fixtures alongside any selector fix.
