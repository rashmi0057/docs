from gmaps_scraper.models import Place
from gmaps_scraper.parsing import (
    dedupe,
    looks_like_phone,
    parse_maps_url,
    parse_rating,
    parse_reviews_count,
    place_from_card,
    split_category_address,
    strip_label_prefix,
)


class TestParseRating:
    def test_reads_star_aria_label(self):
        assert parse_rating("4.5 stars 1,234 Reviews") == 4.5

    def test_reads_compact_card_text(self):
        assert parse_rating("4.6(1,234)") == 4.6

    def test_reads_comma_decimal(self):
        assert parse_rating("4,2 étoiles") == 4.2

    def test_ignores_review_count_alone(self):
        assert parse_rating("1,234 Reviews") is None

    def test_ignores_missing_rating(self):
        assert parse_rating(None) is None
        assert parse_rating("Open 24 hours") is None


class TestParseReviewsCount:
    def test_reads_parenthesised_count(self):
        assert parse_reviews_count("4.6(1,234)") == 1234

    def test_reads_worded_count(self):
        assert parse_reviews_count("4.5 stars 12,987 Reviews") == 12987

    def test_reads_dot_grouped_count(self):
        assert parse_reviews_count("(1.234)") == 1234

    def test_returns_none_without_a_count(self):
        assert parse_reviews_count("No reviews yet") is None


class TestSplitCategoryAddress:
    def test_splits_on_middle_dot(self):
        assert split_category_address("Coffee shop · 123 Main St") == (
            "Coffee shop",
            "123 Main St",
        )

    def test_treats_lone_line_as_address(self):
        assert split_category_address("123 Main St") == (None, "123 Main St")

    def test_handles_empty(self):
        assert split_category_address(None) == (None, None)


class TestParseMapsUrl:
    URL = (
        "https://www.google.com/maps/place/Blue+Bottle+Coffee/"
        "@30.2672,-97.7431,17z/data=!3m1!4b1!4m6!3m5!1s0x8644b59929f0c7d5:0x2fb3f7b2f8b7c6e"
        "!8m2!3d30.2672123!4d-97.7431456!16s%2Fg%2F11abc"
    )

    def test_extracts_name(self):
        assert parse_maps_url(self.URL)["name"] == "Blue Bottle Coffee"

    def test_prefers_place_coordinates_over_viewport(self):
        parsed = parse_maps_url(self.URL)
        assert parsed["latitude"] == 30.2672123
        assert parsed["longitude"] == -97.7431456

    def test_extracts_feature_id(self):
        assert parse_maps_url(self.URL)["feature_id"] == "0x8644b59929f0c7d5:0x2fb3f7b2f8b7c6e"

    def test_falls_back_to_viewport_coordinates(self):
        parsed = parse_maps_url("https://www.google.com/maps/place/Cafe/@1.5,-2.5,17z/")
        assert (parsed["latitude"], parsed["longitude"]) == (1.5, -2.5)

    def test_extracts_place_id_query_param(self):
        parsed = parse_maps_url("https://www.google.com/maps/search/?q=x&place_id=ChIJabc123")
        assert parsed["place_id"] == "ChIJabc123"

    def test_empty_url_is_empty_dict(self):
        assert parse_maps_url(None) == {}


class TestLooksLikePhone:
    def test_accepts_formatted_number(self):
        assert looks_like_phone("(512) 555-1234")

    def test_accepts_international_number(self):
        assert looks_like_phone("+44 20 7946 0958")

    def test_rejects_text(self):
        assert not looks_like_phone("Open ⋅ Closes 6 PM")

    def test_rejects_short_digit_runs(self):
        assert not looks_like_phone("123")


def test_strip_label_prefix():
    assert strip_label_prefix("Address: 123 Main St, Austin") == "123 Main St, Austin"
    assert strip_label_prefix("Phone: +1 512-555-1234") == "+1 512-555-1234"
    assert strip_label_prefix(None) is None


class TestPlaceFromCard:
    CARD = {
        "url": (
            "https://www.google.com/maps/place/Blue+Bottle+Coffee/data=!4m2!3m1!1s0xab:0xcd"
            "!8m2!3d30.2672!4d-97.7431"
        ),
        "name": "Blue Bottle Coffee",
        "rating_label": "4.5 stars 1,234 Reviews",
        "text": (
            "Blue Bottle Coffee\n"
            "4.5(1,234)\n"
            "$$\n"
            "Coffee shop · 123 Main St\n"
            "Open ⋅ Closes 6 PM\n"
            "(512) 555-1234\n"
        ),
        "website": "https://bluebottlecoffee.com/",
    }

    def test_maps_every_card_field(self):
        place = place_from_card(self.CARD, query="coffee")
        assert place.name == "Blue Bottle Coffee"
        assert place.rating == 4.5
        assert place.reviews_count == 1234
        assert place.category == "Coffee shop"
        assert place.address == "123 Main St"
        assert place.phone == "(512) 555-1234"
        assert place.website == "https://bluebottlecoffee.com/"
        assert place.price_level == "$$"
        assert (place.latitude, place.longitude) == (30.2672, -97.7431)
        assert place.feature_id == "0xab:0xcd"
        assert place.source == "browser"
        assert place.query == "coffee"

    def test_survives_a_sparse_card(self):
        place = place_from_card({"url": "", "name": "Corner Store", "text": "Corner Store\n"})
        assert place.name == "Corner Store"
        assert place.rating is None
        assert place.address is None

    def test_falls_back_to_name_in_url(self):
        place = place_from_card(
            {"url": "https://www.google.com/maps/place/Taco+Truck/", "text": ""}
        )
        assert place.name == "Taco Truck"

    def test_does_not_mistake_a_phone_line_for_an_address(self):
        card = dict(self.CARD, text="Blue Bottle Coffee\nDine-in · (512) 555-1234\n")
        place = place_from_card(card)
        assert place.address is None
        assert place.phone == "(512) 555-1234"

    def test_handles_the_price_first_card_layout(self):
        card = dict(
            self.CARD,
            text=(
                "Blue Bottle Coffee\n"
                "4.5(1,234)\n"
                "$$ · Coffee shop\n"
                "123 Main St\n"
                "Open ⋅ Closes 6 PM\n"
                "Dine-in · Takeout · Delivery\n"
            ),
        )
        place = place_from_card(card)
        assert place.category == "Coffee shop"
        assert place.address == "123 Main St"
        assert place.price_level == "$$"

    def test_handles_a_single_line_card_layout(self):
        card = dict(self.CARD, text="Blue Bottle Coffee\n4.5(1,234) · Coffee shop · 123 Main St\n")
        place = place_from_card(card)
        assert place.category == "Coffee shop"
        assert place.address == "123 Main St"

    def test_ignores_opening_status_and_service_tokens(self):
        card = dict(
            self.CARD,
            text="Corner Cafe\nOpen ⋅ Closes 6 PM\nDine-in · Takeout\nCafe\n",
        )
        place = place_from_card(card)
        assert place.category == "Cafe"
        assert place.address is None


class TestDedupe:
    def test_merges_on_place_id_and_fills_gaps(self):
        first = Place(name="A", place_id="X", phone=None, website="https://a.example")
        second = Place(name="A", place_id="X", phone="555-1234")
        merged = dedupe([first, second])
        assert len(merged) == 1
        assert merged[0].phone == "555-1234"
        assert merged[0].website == "https://a.example"

    def test_merges_on_coordinates_when_ids_are_missing(self):
        first = Place(name="Cafe", latitude=1.0, longitude=2.0)
        second = Place(name="cafe", latitude=1.0, longitude=2.0, rating=4.1)
        assert len(dedupe([first, second])) == 1

    def test_keeps_distinct_places(self):
        places = [Place(name="A", place_id="X"), Place(name="B", place_id="Y")]
        assert len(dedupe(places)) == 2

    def test_preserves_input_order(self):
        places = [Place(name="B", place_id="Y"), Place(name="A", place_id="X")]
        assert [p.name for p in dedupe(places)] == ["B", "A"]
