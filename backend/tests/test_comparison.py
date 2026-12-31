"""같은 기준 비교(v8), 모델 오차를 합친 P90, 빠진 비용 안내, 예시 후보지 복원, 한국어 입력 오류."""
from copy import deepcopy

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import comparison, seed, team_v8
from app.engine import run_analysis
from app.main import create_app
from app.schemas import STRUCTURE_PER_KW, defaults
from app.store import LocalRepository
from tests.test_energy_cache import snapshot  # noqa: F401  (fixture)
from tests.test_team_model import rainy_weather  # noqa: F401  (fixture)
from tests.test_team_v8 import stations  # noqa: F401  (fixture)


@pytest.fixture
def repository(tmp_path):
    repo = LocalRepository(tmp_path / "test.sqlite3")
    yield repo
    repo.close()


def analysed(snapshot, basis, identifier, **costs):  # noqa: F811
    data = deepcopy(snapshot)
    data["design"]["equipment"]["energy_basis"] = basis
    data["design"]["costs"].update(costs)
    data.setdefault("as_of", "2026-11-30")
    return {"id": identifier, "project_id": "p", "design_id": identifier, "status": "completed",
            "created_at": "2026-12-01T00:00:00+00:00", "snapshot": data, "result": run_analysis(deepcopy(data))}


def test_mixed_models_are_compared_on_v8_without_touching_saved_runs(snapshot, rainy_weather, stations, repository):  # noqa: F811
    v8, physics = analysed(snapshot, "v8", "a"), analysed(snapshot, "physics", "b")
    del physics["result"]["team_v8"]  # v8을 계산하지 않던 때 저장한 결과
    assert v8["result"]["annual_kwh"] != pytest.approx(physics["result"]["annual_kwh"], rel=.01)
    with TestClient(create_app(repository, seed=False)) as client:
        repository.put("projects", {"id": "p", "name": "비교", "created_at": "2026-12-01", "updated_at": "2026-12-01"})
        for run in (v8, physics):
            repository.put("runs", run)
        body = client.post("/api/projects/p/comparison", json={"run_ids": ["a", "b"]}).json()
    assert body["basis"] == "v8" and body["mixed"] and body["unmatched"] == {}
    first, second = body["results"]["a"], body["results"]["b"]
    # 설비와 비용이 같으므로 같은 모델로 맞추면 발전량과 B/C도 같아야 한다.
    assert second["annual_kwh"] == pytest.approx(first["annual_kwh"], rel=1e-6)
    assert second["economics"]["bc"] == pytest.approx(v8["result"]["economics"]["bc"], rel=1e-6)
    assert sum(row["energy_kwh"] for row in second["monthly"]) == pytest.approx(second["annual_kwh"], rel=1e-6)
    assert repository.get("runs", "b")["result"]["energy_basis"] == "physics"


def test_csv_of_a_v8_run_names_the_station_and_past_periods(snapshot, rainy_weather, stations, repository):  # noqa: F811
    run = analysed(snapshot, "v8", "a")
    run["snapshot"]["engine_version"] = "test"
    v8 = run["result"]["team_v8"]
    with TestClient(create_app(repository, seed=False)) as client:
        repository.put("runs", run)
        text = client.get("/api/runs/a/csv").text
    row = next(line for line in text.splitlines() if line.startswith("weather,"))
    assert v8["station"]["name"] in row and f"과거 {len(v8['periods'])}개 기간" in row
    assert "weather_physics_reference," in text


def test_future_weather_error_is_stated_the_same_way_everywhere():
    spec = team_v8.spec()
    value = spec["validation"]["forecast_weather_wape_pct"]
    assert any(f"{value}%" in text for text in spec["limits"])
    assert not any("검증 전" in text for text in spec["limits"])


def test_rejected_design_names_the_field(repository):
    """화면은 loc의 마지막 항목으로 틀린 칸을 찾는다."""
    with TestClient(create_app(repository, seed=False)) as client:
        repository.put("projects", {"id": "p", "name": "x", "created_at": "2026-12-01", "updated_at": "2026-12-01"})
        base = defaults()
        repository.put("designs", {"id": "d", "project_id": "p", "candidate_id": "c", "name": "안", **deepcopy(base)})
        repository.put("candidates", {"id": "c", "project_id": "p", "name": "부지", "latitude": 37., "longitude": 127.})
        saved = client.patch("/api/designs/d", json={"finance": {**base["finance"], "fixed_price": -100}})
        bad = repository.get("designs", "d")
        bad["finance"]["fixed_price"] = -100  # 막기 전에 저장된 설계
        repository.put("designs", bad)
        started = client.post("/api/designs/d/runs")
    for response in (saved, started):
        assert response.status_code == 422
        error, = response.json()["detail"]
        assert error["loc"][-1] == "fixed_price" and "0 이상" in error["msg"]


def test_same_model_is_not_recalculated_and_unmatchable_run_says_why(snapshot, rainy_weather, stations):  # noqa: F811
    physics = analysed(snapshot, "physics", "b")
    assert comparison.compare([physics])["results"] == {}
    asset = deepcopy(physics) | {"id": "c"}
    asset["snapshot"]["candidate"]["solartech_source"] = {"sheet": "x"}
    result = comparison.compare([analysed(snapshot, "v8", "a"), asset])
    assert "물리 모델" in result["unmatched"]["c"] and "a" in result["results"]


def test_p90_includes_model_error(stations):  # noqa: F811
    result = team_v8.forecast(36.79, 127.0, 1000, 30, 180, as_of="2026-11-30")
    totals = np.array([row["energy_kwh"] for row in result["periods"]])
    model = result["annual_kwh"] * result["validation"]["annual_wape_pct"] / 100 * (np.pi / 2) ** .5
    expected = result["annual_kwh"] - 1.2816 * np.hypot(totals.std(ddof=1), model)
    assert result["annual_conservative_kwh"] == pytest.approx(expected)
    assert result["annual_conservative_kwh"] < result["weather_conservative_kwh"] == pytest.approx(np.percentile(totals, 10))
    old = {key: value for key, value in result.items() if key != "model_error_pct"}
    old["annual_conservative_kwh"] = result["weather_conservative_kwh"]
    assert team_v8.with_model_error(old)["annual_conservative_kwh"] == pytest.approx(expected)


def test_land_structure_default_and_missing_cost_warnings(snapshot, rainy_weather):  # noqa: F811
    assert defaults("land")["costs"]["structure_per_kw"] == STRUCTURE_PER_KW > 0
    assert defaults("floating")["costs"]["structure_per_kw"] == 0
    data = deepcopy(snapshot)
    data["candidate"].update(site_type="land", geometry=None)
    data["design"]["equipment"].update(energy_basis="physics", capacity_mode="capacity", target_capacity_kw=500)
    data["design"]["costs"].update(float_per_kw=0, mooring_per_kw=0, structure_per_kw=0)
    free = run_analysis(deepcopy(data))
    gaps = free["steps"]["costs"]["gaps"]
    assert any("구조물비가 0원" in gap for gap in gaps) and any("임대료" in gap for gap in gaps)
    assert free["provenance"]["warnings"][0] == gaps[0]
    data["design"]["costs"].update(structure_per_kw=STRUCTURE_PER_KW, land_cost=50_000_000, annual_rent=3_000_000)
    paid = run_analysis(deepcopy(data))
    assert paid["steps"]["costs"]["gaps"] == []
    added = paid["economics"]["capex"] - free["economics"]["capex"]
    assert added == pytest.approx(paid["capacity_dc_kw"] * STRUCTURE_PER_KW + 50_000_000)
    assert paid["economics"]["annual_opex"] - free["economics"]["annual_opex"] == pytest.approx(3_000_000)
    assert paid["economics"]["bc"] < free["economics"]["bc"]


WATER = {"id": "relation/1675743", "name": "예당저수지", "kind": "저수지", "latitude": 36.6033, "longitude": 126.8075,
         "area_m2": 9e6, "geometry": {"type": "Polygon", "coordinates": [[[126.80, 36.60], [126.81, 36.60], [126.81, 36.61], [126.80, 36.60]]]}}


def test_misplaced_demo_reservoir_is_restored_once(repository, monkeypatch):
    monkeypatch.setattr(seed, "RESERVOIRS", ["예당저수지"])
    base = {"project_id": "p", "source": "OSM · relation/1675743 · 면적 928 ha", "geometry": None, "updated_at": "old"}
    repository.put("candidates", {**base, "id": "demo", "demo": True, "latitude": 36.4317, "longitude": 126.4890})
    repository.put("candidates", {**base, "id": "mine", "demo": False, "latitude": 36.4317, "longitude": 126.4890})
    monkeypatch.setattr(seed, "_cached_water", lambda name: None)
    assert seed.repair_demo_sites(repository, "now") == [] and not repository.get("meta", "demo_sites_v1")
    monkeypatch.setattr(seed, "_cached_water", lambda name: WATER)
    assert seed.repair_demo_sites(repository, "now") == ["demo"]
    fixed = repository.get("candidates", "demo")
    assert (fixed["latitude"], fixed["longitude"], fixed["geometry"]) == (36.6033, 126.8075, WATER["geometry"])
    assert repository.get("candidates", "mine")["latitude"] == 36.4317  # 사용자가 만든 후보지는 그대로
    repository.put("candidates", {**fixed, "latitude": 36.4317})
    assert seed.repair_demo_sites(repository, "later") == []  # 이후 사용자가 옮기면 되돌리지 않는다


def test_negative_price_and_input_errors_are_korean(repository):
    with TestClient(create_app(repository, seed=False)) as client:
        project = client.post("/api/projects", json={"name": "검토"}).json()["id"]
        site = client.post(f"/api/projects/{project}/candidates", json={
            "name": "부지", "latitude": 37.26, "longitude": 127.03, "geometry": None, "site_type": "land"}).json()["id"]
        design = client.post(f"/api/projects/{project}/designs", json={"name": "안", "candidate_id": site, **defaults("land")}).json()
        bad = client.patch(f"/api/designs/{design['id']}", json={"finance": {"fixed_price": -100}})
        assert bad.status_code == 422 and bad.json()["detail"][0]["msg"] == "판매단가: 0 이상이어야 합니다."
        # 규칙이 생기기 전에 저장된 음수 단가로도 분석(보고서)을 시작할 수 없다.
        repository.put("designs", {**design, "finance": {**design["finance"], "fixed_price": -100}})
        started = client.post(f"/api/designs/{design['id']}/runs")
        assert started.status_code == 422 and "판매단가" in started.json()["detail"][0]["msg"]
        missing = client.post(f"/api/projects/{project}/candidates", json={"name": "", "latitude": "가", "longitude": 127})
        messages = [row["msg"] for row in missing.json()["detail"]]
        assert "이름: 빈칸으로 둘 수 없습니다." in messages and "위도: 숫자로 입력하세요." in messages
