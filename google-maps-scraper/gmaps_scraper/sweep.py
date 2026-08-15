"""Sweep whole towns: every category, across every locality or grid cell.

One search returns at most ~60 (API) or ~120 (UI) results, so a town-wide
census means running thousands of narrower searches and merging them. This
module generates that task list, runs it, and checkpoints as it goes so a run
that takes hours can be interrupted and resumed without losing or repeating
work.

    gmaps-sweep regions/odisha.json --dry-run          # count the work first
    gmaps-sweep regions/odisha.json -o outlets.csv     # then run it
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator, Sequence

from .export import FORMATS, write
from .grid import circle_grid
from .models import Place
from .parsing import dedupe


@dataclass(frozen=True)
class Task:
    """One search to run: a category within one locality or grid cell."""

    area: str
    category: str
    locality: str | None = None
    center: tuple[float, float] | None = None
    radius_m: float | None = None

    @property
    def key(self) -> str:
        """Stable identity used to skip already-completed work on resume."""
        where = self.locality or (
            f"{self.center[0]:.5f},{self.center[1]:.5f}" if self.center else "-"
        )
        return f"{self.area}|{where}|{self.category}"

    @property
    def query(self) -> str:
        where = self.locality or self.area
        return f"{self.category} in {where}"


@dataclass
class Area:
    """A town (or part of one) to sweep."""

    name: str
    localities: list[str] = field(default_factory=list)
    center: tuple[float, float] | None = None
    radius_m: float | None = None
    cell_radius_m: float | None = None

    @classmethod
    def from_dict(cls, raw: dict) -> "Area":
        center = raw.get("center")
        return cls(
            name=raw["name"],
            localities=list(raw.get("localities") or []),
            center=(float(center[0]), float(center[1])) if center else None,
            radius_m=float(raw["radius_m"]) if raw.get("radius_m") else None,
            cell_radius_m=float(raw["cell_radius_m"]) if raw.get("cell_radius_m") else None,
        )


@dataclass
class SweepConfig:
    areas: list[Area]
    categories: list[str]

    @classmethod
    def load(cls, path: str | Path) -> "SweepConfig":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        areas = [Area.from_dict(area) for area in raw["areas"]]
        categories = list(raw["categories"])
        if not areas or not categories:
            raise ValueError("Config needs at least one area and one category.")
        return cls(areas=areas, categories=categories)


def build_tasks(config: SweepConfig, mode: str = "localities") -> list[Task]:
    """Expand the config into the full list of searches to run.

    ``mode`` is ``localities`` (text searches per named locality — works with
    both engines), ``grid`` (nearby searches per map cell — API only, but the
    most complete), or ``both``.
    """
    tasks: list[Task] = []
    for area in config.areas:
        for category in config.categories:
            if mode in ("localities", "both"):
                places = area.localities or [area.name]
                for locality in places:
                    tasks.append(Task(area=area.name, category=category, locality=locality))
            if mode in ("grid", "both") and area.center and area.radius_m:
                cells = circle_grid(
                    area.center, area.radius_m, area.cell_radius_m or area.radius_m
                )
                for cell in cells:
                    tasks.append(
                        Task(
                            area=area.name,
                            category=category,
                            center=cell,
                            radius_m=area.cell_radius_m or area.radius_m,
                        )
                    )
    return tasks


class Checkpoint:
    """Append-only results plus a set of finished task keys.

    Every place is flushed to disk as it is found, so killing a run mid-sweep
    costs at most the task in flight.
    """

    def __init__(self, directory: str | Path) -> None:
        self.dir = Path(directory)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.places_path = self.dir / "places.jsonl"
        self.state_path = self.dir / "state.json"
        self.done: set[str] = set()
        if self.state_path.exists():
            self.done = set(json.loads(self.state_path.read_text(encoding="utf-8"))["done"])

    def load_places(self) -> list[Place]:
        if not self.places_path.exists():
            return []
        places = []
        for line in self.places_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                places.append(Place(**json.loads(line)))
        return places

    def record(self, task: Task, places: Sequence[Place]) -> None:
        with self.places_path.open("a", encoding="utf-8") as handle:
            for place in places:
                handle.write(json.dumps(place.to_dict(), ensure_ascii=False) + "\n")
        self.done.add(task.key)
        self.state_path.write_text(
            json.dumps({"done": sorted(self.done)}, ensure_ascii=False), encoding="utf-8"
        )


def resolve_centers(
    config: SweepConfig, config_path: str | Path, client, *, quiet: bool = False
) -> int:
    """Look up and store the coordinates of any area that lacks a centre.

    Grid mode needs a real centre per town. Rather than ship guessed
    coordinates, ask Google for them once and write them back to the config.
    """
    path = Path(config_path)
    raw = json.loads(path.read_text(encoding="utf-8"))
    by_name = {area["name"]: area for area in raw["areas"]}
    resolved = 0

    for area in config.areas:
        if area.center:
            continue
        found = list(client.search_text(area.name, limit=1))
        if not found or found[0].latitude is None:
            if not quiet:
                print(f"  could not locate {area.name}", file=sys.stderr)
            continue
        place = found[0]
        area.center = (place.latitude, place.longitude)
        by_name[area.name]["center"] = [place.latitude, place.longitude]
        by_name[area.name].pop("center_note", None)
        resolved += 1
        if not quiet:
            print(f"  {area.name} → {place.latitude:.5f},{place.longitude:.5f}", file=sys.stderr)

    if resolved:
        path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return resolved


def _api_runner(args: argparse.Namespace):
    from .places_api import PlacesApiClient

    client = PlacesApiClient(args.api_key, language=args.lang, region=args.region)

    def run(task: Task) -> list[Place]:
        if task.center and task.radius_m:
            return list(
                client.search_nearby(task.center, task.radius_m, limit=args.limit)
            )
        return list(client.search_text(task.query, limit=args.limit))

    return run, None


def _browser_runner(args: argparse.Namespace):
    from .browser import BrowserScraper

    scraper = BrowserScraper(
        headless=not args.headful,
        language=args.lang,
        scroll_pause=args.scroll_pause,
        proxy=args.proxy,
        executable_path=args.chromium,
    )
    scraper.__enter__()

    def run(task: Task) -> list[Place]:
        # The UI has no radius control, so grid tasks fall back to their text form.
        return scraper.search(task.query, limit=args.limit, details=args.details)

    return run, scraper


def run_sweep(
    tasks: Sequence[Task],
    runner,
    checkpoint: Checkpoint,
    *,
    delay: float = 0.0,
    quiet: bool = False,
    on_error: str = "continue",
) -> list[Place]:
    """Run every outstanding task, checkpointing after each one."""
    pending = [task for task in tasks if task.key not in checkpoint.done]
    total = len(pending)
    if not quiet:
        skipped = len(tasks) - total
        print(
            f"{total} searches to run" + (f" ({skipped} already done)" if skipped else ""),
            file=sys.stderr,
        )

    failures = 0
    for index, task in enumerate(pending, start=1):
        try:
            found = runner(task)
        except KeyboardInterrupt:
            raise
        except Exception as exc:
            failures += 1
            if not quiet:
                print(f"  [{index}/{total}] {task.key} failed: {exc}", file=sys.stderr)
            if on_error == "stop":
                break
            continue

        checkpoint.record(task, found)
        if not quiet:
            print(f"  [{index}/{total}] {task.key} → {len(found)}", file=sys.stderr)
        if delay:
            time.sleep(delay)

    if failures and not quiet:
        print(f"{failures} searches failed and were skipped.", file=sys.stderr)
    return dedupe(checkpoint.load_places())


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gmaps-sweep",
        description="Sweep every category across every locality of one or more towns.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Examples:\n"
            "  gmaps-sweep regions/odisha.json --dry-run\n"
            "  gmaps-sweep regions/odisha.json --engine api -o outlets.csv\n"
            "  gmaps-sweep regions/odisha.json --area Bhubaneswar --mode grid\n"
        ),
    )
    parser.add_argument("config", help="Sweep config JSON (see regions/).")
    parser.add_argument(
        "--mode", choices=("localities", "grid", "both"), default="localities",
        help="localities: text search per named locality (default, both engines). "
             "grid: nearby search per map cell (API only, most complete).",
    )
    parser.add_argument("--engine", choices=("api", "browser"), default=None,
                        help="Defaults to api when a key is set, else browser.")
    parser.add_argument("--area", action="append", help="Limit to these areas. Repeatable.")
    parser.add_argument("--category", action="append", help="Limit to these categories.")
    parser.add_argument("-n", "--limit", type=int, default=60, help="Max results per search.")
    parser.add_argument("-o", "--out", default=None, help="Final output file.")
    parser.add_argument("-f", "--format", choices=FORMATS, default=None)
    parser.add_argument("--state", default=".sweep", help="Checkpoint directory (default: .sweep).")
    parser.add_argument("--dry-run", action="store_true", help="Count the work and exit.")
    parser.add_argument(
        "--resolve-centers", action="store_true",
        help="Look up missing area coordinates via the API and save them to the config.",
    )
    parser.add_argument("--max-tasks", type=int, default=None, help="Stop after N searches.")
    parser.add_argument("--delay", type=float, default=0.0, help="Seconds between searches.")
    parser.add_argument("--on-error", choices=("continue", "stop"), default="continue")

    parser.add_argument("--api-key", default=os.environ.get("GOOGLE_MAPS_API_KEY"))
    parser.add_argument("--lang", default="en")
    parser.add_argument("--region", default=None, help="Region code, e.g. IN.")
    parser.add_argument("--details", action="store_true", help="Browser: open each listing.")
    parser.add_argument("--headful", action="store_true")
    parser.add_argument("--scroll-pause", type=float, default=1.2)
    parser.add_argument("--proxy", default=None)
    parser.add_argument("--chromium", default=None)
    parser.add_argument("-q", "--quiet", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    try:
        config = SweepConfig.load(args.config)
    except (OSError, KeyError, ValueError, json.JSONDecodeError) as exc:
        print(f"error: could not load config: {exc}", file=sys.stderr)
        return 1

    if args.area:
        wanted = {name.casefold() for name in args.area}
        config.areas = [area for area in config.areas if area.name.casefold() in wanted]
        if not config.areas:
            print(f"error: no areas matched {args.area}", file=sys.stderr)
            return 1
    if args.category:
        config.categories = list(args.category)

    engine = args.engine or ("api" if args.api_key else "browser")

    if args.resolve_centers:
        from .places_api import PlacesApiClient

        try:
            client = PlacesApiClient(args.api_key, language=args.lang, region=args.region)
            count = resolve_centers(config, args.config, client, quiet=args.quiet)
        except Exception as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        if not args.quiet:
            print(f"resolved {count} area centres", file=sys.stderr)

    tasks = build_tasks(config, mode=args.mode)
    if args.mode in ("grid", "both"):
        missing = [area.name for area in config.areas if not (area.center and area.radius_m)]
        if missing:
            print(
                f"note: no centre/radius for {', '.join(missing)} — their grid searches "
                "were skipped. Run once with --resolve-centers to fill them in.",
                file=sys.stderr,
            )
    if args.max_tasks:
        tasks = tasks[: args.max_tasks]

    if args.dry_run:
        _report_plan(config, tasks, engine)
        return 0

    checkpoint = Checkpoint(args.state)
    runner, closable = (_api_runner if engine == "api" else _browser_runner)(args)
    try:
        places = run_sweep(
            tasks,
            runner,
            checkpoint,
            delay=args.delay,
            quiet=args.quiet,
            on_error=args.on_error,
        )
    except KeyboardInterrupt:
        print("\ninterrupted — progress saved, rerun to resume.", file=sys.stderr)
        places = dedupe(checkpoint.load_places())
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        places = dedupe(checkpoint.load_places())
        if not places:
            return 1
    finally:
        if closable is not None:
            closable.__exit__(None, None, None)

    fmt = args.format or (
        args.out.rsplit(".", 1)[-1].lower() if args.out and "." in args.out else "json"
    )
    write(places, args.out, fmt if fmt in FORMATS else "json")
    if not args.quiet:
        print(f"{len(places)} unique places → {args.out or 'stdout'}", file=sys.stderr)
    return 0


def _report_plan(config: SweepConfig, tasks: Sequence[Task], engine: str) -> None:
    per_area: dict[str, int] = {}
    for task in tasks:
        per_area[task.area] = per_area.get(task.area, 0) + 1

    print(f"engine: {engine}")
    print(f"categories: {len(config.categories)}")
    for area in config.areas:
        spots = len(area.localities) or 1
        print(f"  {area.name}: {spots} localities → {per_area.get(area.name, 0)} searches")
    print(f"total searches: {len(tasks)}")
    if engine == "api":
        # Text Search (Pro) is billed per request; confirm current rates before
        # committing to a run this size.
        low, high = len(tasks) * 0.030, len(tasks) * 0.035
        print(f"rough API cost: ${low:,.0f}–${high:,.0f} (check current Places pricing)")
    else:
        hours = len(tasks) * 25 / 3600
        print(f"rough browser runtime: {hours:,.1f} h at ~25 s/search")


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
