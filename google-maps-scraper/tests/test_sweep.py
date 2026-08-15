import json
from pathlib import Path

import pytest

from gmaps_scraper.grid import bounding_box, circle_grid, haversine_m, metres_per_degree_lng
from gmaps_scraper.models import Place
from gmaps_scraper.sweep import (
    Area,
    Checkpoint,
    SweepConfig,
    Task,
    build_tasks,
    resolve_centers,
    run_sweep,
)

REGIONS = Path(__file__).resolve().parents[1] / "regions"
BHUBANESWAR = (20.2961, 85.8245)


class TestGrid:
    def test_haversine_matches_a_known_distance(self):
        # One degree of latitude is ~111 km anywhere on the globe.
        assert haversine_m((20.0, 85.0), (21.0, 85.0)) == pytest.approx(111_000, rel=0.01)

    def test_longitude_degrees_shrink_away_from_the_equator(self):
        assert metres_per_degree_lng(60.0) == pytest.approx(111_320 / 2, rel=0.01)

    def test_every_cell_lies_inside_the_area(self):
        cells = circle_grid(BHUBANESWAR, 5000, 1000)
        assert all(haversine_m(BHUBANESWAR, cell) <= 5000 for cell in cells)

    def test_cells_are_dense_enough_to_cover_the_area(self):
        # Any point in the area must be within one cell radius of some centre.
        cells = circle_grid(BHUBANESWAR, 4000, 1000)
        probe = (BHUBANESWAR[0] + 0.01, BHUBANESWAR[1] + 0.01)
        assert min(haversine_m(probe, cell) for cell in cells) <= 1000

    def test_smaller_cells_produce_more_of_them(self):
        assert len(circle_grid(BHUBANESWAR, 5000, 500)) > len(
            circle_grid(BHUBANESWAR, 5000, 1500)
        )

    def test_a_cell_larger_than_the_area_is_a_single_search(self):
        assert circle_grid(BHUBANESWAR, 1000, 2000) == [BHUBANESWAR]

    def test_rejects_nonsense_radii(self):
        with pytest.raises(ValueError):
            circle_grid(BHUBANESWAR, 0, 100)
        with pytest.raises(ValueError):
            circle_grid(BHUBANESWAR, 1000, -1)

    def test_bounding_box_brackets_the_centre(self):
        south, west, north, east = bounding_box(BHUBANESWAR, 1000)
        assert south < BHUBANESWAR[0] < north
        assert west < BHUBANESWAR[1] < east


class TestTask:
    def test_query_combines_category_and_locality(self):
        task = Task(area="Bhubaneswar", category="pharmacy", locality="Patia, Bhubaneswar")
        assert task.query == "pharmacy in Patia, Bhubaneswar"

    def test_query_falls_back_to_the_area_name(self):
        assert Task(area="Jaraka", category="bakery").query == "bakery in Jaraka"

    def test_keys_are_unique_per_locality_and_category(self):
        a = Task(area="X", category="bakery", locality="L1")
        b = Task(area="X", category="bakery", locality="L2")
        c = Task(area="X", category="salon", locality="L1")
        assert len({a.key, b.key, c.key}) == 3

    def test_grid_tasks_key_on_coordinates(self):
        task = Task(area="X", category="bakery", center=(20.1, 85.2), radius_m=1000)
        assert "20.10000,85.20000" in task.key


class TestBuildTasks:
    CONFIG = SweepConfig(
        areas=[
            Area(name="Town A", localities=["L1", "L2"], center=(20.0, 85.0),
                 radius_m=2000, cell_radius_m=1000),
            Area(name="Town B", localities=["L3"]),
        ],
        categories=["bakery", "salon"],
    )

    def test_localities_mode_covers_every_locality_and_category(self):
        tasks = build_tasks(self.CONFIG, mode="localities")
        assert len(tasks) == (2 + 1) * 2
        assert all(task.locality for task in tasks)

    def test_grid_mode_only_covers_areas_with_coordinates(self):
        tasks = build_tasks(self.CONFIG, mode="grid")
        assert {task.area for task in tasks} == {"Town A"}
        assert all(task.center for task in tasks)

    def test_both_mode_includes_each_kind(self):
        tasks = build_tasks(self.CONFIG, mode="both")
        assert any(task.locality for task in tasks)
        assert any(task.center for task in tasks)

    def test_an_area_without_localities_uses_its_own_name(self):
        config = SweepConfig(areas=[Area(name="Jaraka")], categories=["bakery"])
        assert build_tasks(config)[0].locality == "Jaraka"

    def test_task_keys_are_all_distinct(self):
        tasks = build_tasks(self.CONFIG, mode="both")
        assert len({task.key for task in tasks}) == len(tasks)


class TestSweepConfig:
    def test_loads_areas_and_categories(self, tmp_path):
        path = tmp_path / "region.json"
        path.write_text(
            json.dumps(
                {
                    "areas": [
                        {
                            "name": "Chandikhol",
                            "localities": ["Chandikhol Chhak"],
                            "center": [20.7, 86.2],
                            "radius_m": 5000,
                            "cell_radius_m": 1000,
                        }
                    ],
                    "categories": ["pharmacy"],
                }
            )
        )
        config = SweepConfig.load(path)
        assert config.areas[0].name == "Chandikhol"
        assert config.areas[0].center == (20.7, 86.2)
        assert config.categories == ["pharmacy"]

    def test_area_without_a_centre_is_allowed(self, tmp_path):
        path = tmp_path / "region.json"
        path.write_text(
            json.dumps({"areas": [{"name": "Jaraka"}], "categories": ["bakery"]})
        )
        assert SweepConfig.load(path).areas[0].center is None

    def test_rejects_an_empty_config(self, tmp_path):
        path = tmp_path / "region.json"
        path.write_text(json.dumps({"areas": [], "categories": []}))
        with pytest.raises(ValueError):
            SweepConfig.load(path)

    def test_the_shipped_odisha_config_is_usable(self):
        config = SweepConfig.load(REGIONS / "odisha.json")
        names = [area.name for area in config.areas]
        assert any("Bhubaneswar" in name for name in names)
        assert any("Chandikhol" in name for name in names)
        assert any("Dharmasala" in name for name in names)
        assert any("Jaraka" in name for name in names)
        assert len(config.categories) > 50
        assert build_tasks(config, mode="localities")


class TestCheckpoint:
    def test_records_places_and_marks_the_task_done(self, tmp_path):
        checkpoint = Checkpoint(tmp_path / "state")
        task = Task(area="A", category="bakery", locality="L1")
        checkpoint.record(task, [Place(name="Sweet Corner", place_id="p1")])

        assert task.key in checkpoint.done
        assert [p.name for p in checkpoint.load_places()] == ["Sweet Corner"]

    def test_reloads_progress_from_disk(self, tmp_path):
        task = Task(area="A", category="bakery", locality="L1")
        first = Checkpoint(tmp_path / "state")
        first.record(task, [Place(name="Sweet Corner", place_id="p1", hours=["Mon: 9-6"])])

        resumed = Checkpoint(tmp_path / "state")
        assert task.key in resumed.done
        assert resumed.load_places()[0].hours == ["Mon: 9-6"]

    def test_starts_clean_when_nothing_is_saved(self, tmp_path):
        checkpoint = Checkpoint(tmp_path / "fresh")
        assert checkpoint.done == set()
        assert checkpoint.load_places() == []


class TestRunSweep:
    def _tasks(self):
        return [
            Task(area="A", category="bakery", locality="L1"),
            Task(area="A", category="salon", locality="L1"),
        ]

    def test_runs_every_task_and_returns_unique_places(self, tmp_path, capsys):
        calls = []

        def runner(task):
            calls.append(task.key)
            return [Place(name=task.category.title(), place_id=task.category)]

        places = run_sweep(self._tasks(), runner, Checkpoint(tmp_path / "s"), quiet=True)

        assert len(calls) == 2
        assert sorted(p.name for p in places) == ["Bakery", "Salon"]

    def test_merges_the_same_place_found_by_two_searches(self, tmp_path):
        def runner(task):
            if task.category == "bakery":
                return [Place(name="Corner Shop", place_id="p1", phone="123456789")]
            return [Place(name="Corner Shop", place_id="p1", website="https://x.example")]

        places = run_sweep(self._tasks(), runner, Checkpoint(tmp_path / "s"), quiet=True)

        assert len(places) == 1
        assert places[0].phone == "123456789"
        assert places[0].website == "https://x.example"

    def test_resumes_without_repeating_finished_work(self, tmp_path):
        tasks = self._tasks()
        checkpoint = Checkpoint(tmp_path / "s")
        checkpoint.record(tasks[0], [Place(name="Bakery", place_id="b")])

        calls = []

        def runner(task):
            calls.append(task.key)
            return [Place(name="Salon", place_id="s")]

        places = run_sweep(tasks, runner, Checkpoint(tmp_path / "s"), quiet=True)

        assert calls == [tasks[1].key]
        assert len(places) == 2

    def test_a_failing_search_does_not_stop_the_sweep(self, tmp_path, capsys):
        def runner(task):
            if task.category == "bakery":
                raise RuntimeError("rate limited")
            return [Place(name="Salon", place_id="s")]

        places = run_sweep(self._tasks(), runner, Checkpoint(tmp_path / "s"))

        assert [p.name for p in places] == ["Salon"]
        assert "rate limited" in capsys.readouterr().err

    def test_a_failed_task_is_retried_on_the_next_run(self, tmp_path):
        attempts = []

        def flaky(task):
            attempts.append(task.key)
            if task.category == "bakery" and attempts.count(task.key) == 1:
                raise RuntimeError("transient")
            return [Place(name=task.category, place_id=task.category)]

        run_sweep(self._tasks(), flaky, Checkpoint(tmp_path / "s"), quiet=True)
        places = run_sweep(self._tasks(), flaky, Checkpoint(tmp_path / "s"), quiet=True)

        assert sorted(p.name for p in places) == ["bakery", "salon"]

    def test_on_error_stop_halts_the_run(self, tmp_path):
        calls = []

        def runner(task):
            calls.append(task.key)
            raise RuntimeError("boom")

        run_sweep(
            self._tasks(), runner, Checkpoint(tmp_path / "s"), quiet=True, on_error="stop"
        )
        assert len(calls) == 1


class TestResolveCenters:
    def test_fills_in_and_saves_missing_coordinates(self, tmp_path):
        path = tmp_path / "region.json"
        path.write_text(
            json.dumps(
                {
                    "areas": [
                        {"name": "Jaraka", "center_note": "run --resolve-centers"},
                        {"name": "Known", "center": [1.0, 2.0]},
                    ],
                    "categories": ["bakery"],
                }
            )
        )
        config = SweepConfig.load(path)

        class FakeClient:
            def search_text(self, query, limit=1):
                return [Place(name=query, latitude=20.75, longitude=86.15)]

        assert resolve_centers(config, path, FakeClient(), quiet=True) == 1

        saved = json.loads(path.read_text())
        assert saved["areas"][0]["center"] == [20.75, 86.15]
        assert "center_note" not in saved["areas"][0]
        assert saved["areas"][1]["center"] == [1.0, 2.0]

    def test_leaves_the_config_alone_when_nothing_is_found(self, tmp_path):
        path = tmp_path / "region.json"
        original = {"areas": [{"name": "Nowhere"}], "categories": ["bakery"]}
        path.write_text(json.dumps(original))
        config = SweepConfig.load(path)

        class EmptyClient:
            def search_text(self, query, limit=1):
                return []

        assert resolve_centers(config, path, EmptyClient(), quiet=True) == 0
        assert json.loads(path.read_text()) == original
