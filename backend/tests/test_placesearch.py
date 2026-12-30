import pytest

from app import geocoding, placesearch


def way(identifier, name, tags, minlat, minlon, maxlat, maxlon):
    return {"type": "way", "id": identifier, "tags": {"name": name, **tags},
            "bounds": {"minlat": minlat, "minlon": minlon, "maxlat": maxlat, "maxlon": maxlon}}


ELEMENTS = [
    {"type": "node", "id": 1, "lat": 37.4018, "lon": 126.9015, "tags": {"name": "박달2동 행정복지센터", "amenity": "townhall"}},
    way(380192846, "박달한신휴플러스1차아파트", {"landuse": "residential"}, 37.4042, 126.9046, 37.4053, 126.9057),
    way(380192847, "한신휴플러스 2차아파트", {"landuse": "residential"}, 37.4042, 126.9054, 37.4059, 126.9070),
    way(379863848, "꿈마을7단지 한신아파트", {"landuse": "residential"}, 37.3830, 126.9650, 37.3852, 126.9677),
    way(681623233, "한신빌딩", {"building": "commercial"}, 37.3708, 126.9589, 37.3710, 126.9591),
]
ROOFS = [  # mapfeatures rows inside the 2차 complex; the larger roof should be chosen
    {"id": "way/380192847", "feature_type": "land", "area_m2": 9000, "latitude": 37.405, "longitude": 126.906,
     "geometry": {"type": "Polygon", "coordinates": [[[126.9054, 37.4042], [126.9070, 37.4042], [126.9070, 37.4059], [126.9054, 37.4059], [126.9054, 37.4042]]]}},
    {"id": "way/1", "feature_type": "building", "area_m2": 400, "latitude": 37.4045, "longitude": 126.9058, "geometry": {}},
    {"id": "way/2", "feature_type": "building", "area_m2": 900, "latitude": 37.4051, "longitude": 126.9062, "geometry": {}},
    {"id": "way/3", "feature_type": "building", "area_m2": 5000, "latitude": 37.4100, "longitude": 126.9100, "geometry": {}},
]


def fake_overpass(monkeypatch):
    queries = []
    monkeypatch.setattr(placesearch.osm, "_request", lambda query: queries.append(query) or {"elements": ELEMENTS})
    monkeypatch.setattr(placesearch.mapfeatures, "_load", lambda bounds: ROOFS)
    placesearch._cache.clear()
    return queries


@pytest.mark.parametrize("province", ["경기도", "경기"])
def test_numbered_complex_in_named_city_selects_its_largest_roof(monkeypatch, province):
    queries = fake_overpass(monkeypatch)
    monkeypatch.setenv("GEOCODING_PROVIDER", "local")
    result = geocoding.search_places(f"{province} 안양시 박달동 한신아파트2차")
    assert result["provider"] == "osm" and result["warning"] is None
    first = result["results"][0]
    assert first["label"] == "한신휴플러스 2차아파트" and first["kind"] == "place"
    assert (first["latitude"], first["longitude"]) == (37.4051, 126.9062)
    assert "한신빌딩" not in [row["label"] for row in result["results"]][:3]
    assert '"name"~"한신"' in queries[0] and "36" not in queries[0].split("(")[2][:2]  # 안양시, not 경기도 box


def test_dong_without_city_uses_the_visible_map(monkeypatch):
    queries = fake_overpass(monkeypatch)
    result = geocoding.search_places("박달2동 한신아파트", (126.89, 37.39, 126.92, 37.41))
    assert [row["label"] for row in result["results"]][:2] == ["박달한신휴플러스1차아파트", "한신휴플러스 2차아파트"]
    assert len(queries) == 1
    geocoding.search_places("박달2동 한신아파트", (126.89, 37.39, 126.92, 37.41))
    assert len(queries) == 1  # cached


def test_no_area_or_name_means_no_upstream_request(monkeypatch):
    queries = fake_overpass(monkeypatch)
    assert geocoding.search_places("박달2동 한신아파트")["results"] == []
    assert geocoding.search_places("충주시")["results"][0]["kind"] == "region"
    assert placesearch.search("박달2동 한신아파트", (124.0, 33.0, 131.0, 38.9)) == []  # whole country in view
    assert queries == []


def test_parse_splits_region_dong_and_name():
    assert placesearch.parse("안양시 만안구 박달2동 한신아파트2차", ["안양시"]) == {
        "dong": ("박달", "2"), "core": ["한신"], "numbers": ["2차"], "apartment": True}
