"""Command-line entry point."""

from __future__ import annotations

import argparse
import os
import sys
from typing import Sequence

from . import __version__
from .export import FORMATS, write
from .models import Place
from .parsing import dedupe


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gmaps-scrape",
        description="Collect Google Maps business listings into CSV, JSON or JSONL.",
        epilog=(
            "Examples:\n"
            '  gmaps-scrape "coffee shops in Austin TX" -o coffee.csv\n'
            '  gmaps-scrape "dentist" --near 30.2672,-97.7431 --radius 5000 --details\n'
            '  gmaps-scrape "plumber" --engine browser --limit 100 -f jsonl\n'
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("queries", nargs="*", help="One or more search queries.")
    parser.add_argument(
        "--engine",
        choices=("auto", "api", "browser"),
        default="auto",
        help="auto (default) uses the Places API when a key is set, else the browser.",
    )
    parser.add_argument(
        "-n", "--limit", type=int, default=20, help="Max results per query (default: 20)."
    )
    parser.add_argument(
        "-o", "--out", default=None, help="Output file. Defaults to stdout."
    )
    parser.add_argument(
        "-f", "--format", choices=FORMATS, default=None,
        help="Output format. Inferred from --out's extension, else json.",
    )
    parser.add_argument(
        "--details",
        action="store_true",
        help="Browser engine only: open each listing for phone, website and hours.",
    )

    location = parser.add_argument_group("location")
    location.add_argument(
        "--near", metavar="LAT,LNG", help="Bias or restrict results around a point."
    )
    location.add_argument(
        "--radius", type=float, default=5000.0, help="Radius in metres (default: 5000)."
    )
    location.add_argument(
        "--type",
        dest="types",
        action="append",
        help="Places API type filter, e.g. --type restaurant. Repeatable.",
    )

    api = parser.add_argument_group("places api")
    api.add_argument(
        "--api-key", default=os.environ.get("GOOGLE_MAPS_API_KEY"),
        help="Places API key. Defaults to $GOOGLE_MAPS_API_KEY.",
    )
    api.add_argument("--lang", default="en", help="Language code (default: en).")
    api.add_argument("--region", default=None, help="Region code, e.g. US.")
    api.add_argument("--min-rating", type=float, default=None, help="Drop lower-rated places.")
    api.add_argument("--open-now", action="store_true", help="Only places open right now.")

    browser = parser.add_argument_group("browser")
    browser.add_argument("--headful", action="store_true", help="Show the browser window.")
    browser.add_argument(
        "--scroll-pause", type=float, default=1.2,
        help="Seconds between result-feed scrolls (default: 1.2).",
    )
    browser.add_argument("--proxy", default=None, help="Proxy server, e.g. http://host:3128.")
    browser.add_argument(
        "--chromium", default=None, help="Path to a Chromium binary to use instead of Playwright's."
    )

    parser.add_argument("-q", "--quiet", action="store_true", help="Suppress progress output.")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser


def parse_center(value: str | None) -> tuple[float, float] | None:
    if not value:
        return None
    try:
        lat, lng = (float(part) for part in value.split(",", 1))
    except ValueError:
        raise SystemExit(f"--near expects LAT,LNG; got {value!r}")
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise SystemExit(f"--near is out of range: {value!r}")
    return lat, lng


def infer_format(out: str | None, explicit: str | None) -> str:
    if explicit:
        return explicit
    if out:
        suffix = out.rsplit(".", 1)[-1].lower()
        if suffix in FORMATS:
            return suffix
    return "json"


def _log(message: str, quiet: bool) -> None:
    if not quiet:
        print(message, file=sys.stderr)


def run_api(
    args: argparse.Namespace,
    center: tuple[float, float] | None,
    results: list[Place],
) -> None:
    """Collect Places API results, appending as they arrive.

    Results accumulate in the caller's list so a Ctrl-C mid-run still writes
    everything fetched up to that point.
    """
    from .places_api import PlacesApiClient

    client = PlacesApiClient(args.api_key, language=args.lang, region=args.region)

    if not args.queries:
        if center is None:
            raise SystemExit("Provide a query, or --near LAT,LNG for a nearby search.")
        _log(f"Nearby search around {center[0]},{center[1]}…", args.quiet)
        for place in client.search_nearby(
            center, args.radius, included_types=args.types, limit=args.limit
        ):
            results.append(place)
        return

    for query in args.queries:
        _log(f"Places API: {query!r}…", args.quiet)
        for place in client.search_text(
            query,
            limit=args.limit,
            center=center,
            radius_m=args.radius if center else None,
            open_now=args.open_now,
            min_rating=args.min_rating,
        ):
            results.append(place)


def run_browser(
    args: argparse.Namespace,
    center: tuple[float, float] | None,
    results: list[Place],
) -> None:
    """Collect browser results, appending per query as each one finishes."""
    from .browser import BrowserScraper

    if not args.queries:
        raise SystemExit("The browser engine needs at least one query.")

    with BrowserScraper(
        headless=not args.headful,
        language=args.lang,
        scroll_pause=args.scroll_pause,
        proxy=args.proxy,
        executable_path=args.chromium,
    ) as scraper:
        for query in args.queries:
            # The UI has no radius parameter, so fold the location into the text.
            text = f"{query} near {center[0]},{center[1]}" if center else query
            _log(f"Browser: {text!r}…", args.quiet)
            results.extend(scraper.search(text, limit=args.limit, details=args.details))


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.queries and not args.near:
        build_parser().print_help(sys.stderr)
        return 2

    center = parse_center(args.near)
    engine = args.engine
    if engine == "auto":
        engine = "api" if args.api_key else "browser"
        _log(
            f"Engine: {engine}"
            + ("" if args.api_key else " (no GOOGLE_MAPS_API_KEY found)"),
            args.quiet,
        )
    if engine == "api" and args.details:
        _log("--details is a browser-engine option; the Places API already returns it.", args.quiet)

    places: list[Place] = []
    try:
        if engine == "api":
            run_api(args, center, places)
        else:
            run_browser(args, center, places)
    except KeyboardInterrupt:
        _log("Interrupted; writing what was collected so far.", args.quiet)
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        if not places:
            return 1
        _log("Writing partial results.", args.quiet)

    places = dedupe(places)
    if args.min_rating is not None:
        places = [p for p in places if p.rating is not None and p.rating >= args.min_rating]

    write(places, args.out, infer_format(args.out, args.format))
    _log(f"Wrote {len(places)} places to {args.out or 'stdout'}.", args.quiet)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
