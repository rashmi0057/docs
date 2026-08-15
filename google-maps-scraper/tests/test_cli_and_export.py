import csv
import json

import pytest

from gmaps_scraper.cli import infer_format, main, parse_center
from gmaps_scraper.export import write
from gmaps_scraper.models import Place

PLACES = [
    Place(
        name="Blue Bottle Coffee",
        place_id="X",
        address="123 Main St",
        rating=4.5,
        reviews_count=1234,
        hours=["Mon: 7 AM–6 PM", "Tue: 7 AM–6 PM"],
        types=["cafe", "food"],
    ),
    Place(name="Café Ubuntu", place_id="Y", address="9 Rue de l'Église"),
]


class TestExport:
    def test_csv_has_a_header_and_flattens_lists(self, tmp_path):
        out = tmp_path / "places.csv"
        write(PLACES, str(out), "csv")

        rows = list(csv.DictReader(out.open(encoding="utf-8")))
        assert len(rows) == 2
        assert rows[0]["name"] == "Blue Bottle Coffee"
        assert rows[0]["hours"] == "Mon: 7 AM–6 PM | Tue: 7 AM–6 PM"
        assert rows[0]["types"] == "cafe, food"

    def test_json_round_trips(self, tmp_path):
        out = tmp_path / "places.json"
        write(PLACES, str(out), "json")

        data = json.loads(out.read_text(encoding="utf-8"))
        assert [row["name"] for row in data] == ["Blue Bottle Coffee", "Café Ubuntu"]
        assert data[0]["hours"] == ["Mon: 7 AM–6 PM", "Tue: 7 AM–6 PM"]

    def test_jsonl_writes_one_object_per_line(self, tmp_path):
        out = tmp_path / "places.jsonl"
        write(PLACES, str(out), "jsonl")

        lines = out.read_text(encoding="utf-8").strip().splitlines()
        assert len(lines) == 2
        assert json.loads(lines[1])["name"] == "Café Ubuntu"

    def test_creates_missing_directories(self, tmp_path):
        out = tmp_path / "nested" / "dir" / "places.json"
        write(PLACES, str(out), "json")
        assert out.exists()

    def test_rejects_an_unknown_format(self):
        with pytest.raises(ValueError, match="Unknown format"):
            write(PLACES, None, "xlsx")

    def test_writes_to_stdout_without_a_destination(self, capsys):
        write(PLACES, None, "jsonl")
        assert len(capsys.readouterr().out.strip().splitlines()) == 2


class TestParseCenter:
    def test_parses_a_coordinate_pair(self):
        assert parse_center("30.2672,-97.7431") == (30.2672, -97.7431)

    def test_returns_none_when_absent(self):
        assert parse_center(None) is None

    def test_rejects_malformed_input(self):
        with pytest.raises(SystemExit):
            parse_center("Austin")

    def test_rejects_out_of_range_coordinates(self):
        with pytest.raises(SystemExit):
            parse_center("91,0")


class TestInferFormat:
    def test_explicit_flag_wins(self):
        assert infer_format("out.csv", "json") == "json"

    def test_infers_from_the_extension(self):
        assert infer_format("out.csv", None) == "csv"
        assert infer_format("out.jsonl", None) == "jsonl"

    def test_defaults_to_json(self):
        assert infer_format(None, None) == "json"
        assert infer_format("out.txt", None) == "json"


class TestMain:
    def test_no_arguments_prints_help(self, capsys):
        assert main([]) == 2
        assert "usage:" in capsys.readouterr().err

    def test_end_to_end_with_a_stubbed_engine(self, tmp_path, monkeypatch):
        def fake_run_api(args, center, results):
            results.extend(PLACES)

        monkeypatch.setattr("gmaps_scraper.cli.run_api", fake_run_api)
        out = tmp_path / "out.csv"

        assert main(["coffee", "--engine", "api", "--api-key", "k", "-o", str(out), "-q"]) == 0
        assert len(list(csv.DictReader(out.open(encoding="utf-8")))) == 2

    def test_engine_failure_reports_an_error(self, monkeypatch, capsys):
        def boom(args, center, results):
            raise RuntimeError("quota exceeded")

        monkeypatch.setattr("gmaps_scraper.cli.run_api", boom)

        assert main(["coffee", "--engine", "api", "--api-key", "k", "-q"]) == 1
        assert "quota exceeded" in capsys.readouterr().err

    def test_partial_results_are_kept_after_a_failure(self, monkeypatch, capsys):
        def boom(args, center, results):
            results.extend(PLACES)
            raise RuntimeError("connection reset")

        monkeypatch.setattr("gmaps_scraper.cli.run_api", boom)

        assert main(["coffee", "--engine", "api", "--api-key", "k", "-q", "-f", "jsonl"]) == 0
        assert len(capsys.readouterr().out.strip().splitlines()) == 2

    def test_min_rating_filters_results(self, monkeypatch, capsys):
        monkeypatch.setattr(
            "gmaps_scraper.cli.run_api", lambda args, center, results: results.extend(PLACES)
        )

        main(["coffee", "--engine", "api", "--api-key", "k", "--min-rating", "4", "-q"])

        assert [row["name"] for row in json.loads(capsys.readouterr().out)] == [
            "Blue Bottle Coffee"
        ]

    def test_auto_engine_picks_the_browser_without_a_key(self, monkeypatch, capsys):
        monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
        called = {}

        def fake_browser(args, center, results):
            called["yes"] = True

        monkeypatch.setattr("gmaps_scraper.cli.run_browser", fake_browser)
        main(["coffee", "-q"])
        assert called == {"yes": True}
