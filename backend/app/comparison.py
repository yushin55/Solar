"""후보지 비교를 같은 발전량 기준으로 맞춘다.

대안마다 고른 발전량 모델이 다르면 같은 지역에서도 용량당 발전량이 20% 가까이
벌어져 B/C 순서가 뒤집힌다. 저장된 분석은 바꾸지 않고, 비교할 때만 팀 v8
예측식 발전량으로 같은 공사비·재무 조건의 경제성을 다시 계산한다.
"""

from . import team_v8
from .engine.analysis import stress_cases
from .engine.finance import calculate_finance
from .legacy_data import readable

BASIS = "v8"


def _forecast(run):
    result, snapshot = run["result"], run["snapshot"]
    site, candidate = result["steps"]["site"], snapshot["candidate"]
    seasonal = site.get("seasonal_tilts") if site.get("structure_type") == "seasonal" else None
    return team_v8.forecast(candidate["latitude"], candidate["longitude"], result["capacity_dc_kw"], site["tilt"],
                            site.get("azimuth", 180), seasonal,
                            1 - (result["steps"]["equipment"].get("shading_loss_pct") or 0) / 100,
                            snapshot.get("as_of") or run["created_at"][:10])


def on_v8(run):
    """이 분석을 v8 발전량으로 다시 계산한 값(바뀌는 항목만). 맞출 수 없으면 ValueError."""
    result, snapshot = run["result"], run["snapshot"]
    if snapshot["candidate"].get("solartech_source"):
        raise ValueError("설비정보 엑셀에서 가져온 부지는 물리 모델로만 검토합니다.")
    v8 = result.get("team_v8") or _forecast(run)
    if not v8:
        raise ValueError("v8 예측식에 쓸 기상청 관측 자료가 없습니다.")
    v8 = team_v8.with_model_error(v8)
    annual, capacity, costs = v8["annual_kwh"], result["capacity_dc_kw"], result["steps"]["costs"]
    finance = readable("designs", snapshot["design"])["finance"]
    purpose = result["steps"]["equipment"].get("purpose", "sale")
    operating = {"annual_om": costs["annual_om"] + costs.get("annual_rent", 0),
                 "replacement_cost": costs["replacement_cost"], "replacement_year": costs["replacement_year"]}
    capex = result["economics"]["capex"]
    by_month = {row["month"]: row for row in v8["monthly"]}
    return {
        "energy_basis": BASIS, "team_v8": v8, "annual_kwh": annual, "specific_yield": annual / capacity,
        "capacity_factor_pct": annual / (capacity * 8760) * 100, "daily_hours": annual / capacity / 365,
        "monthly": [{**row, "energy_kwh": by_month[row["month"]]["energy_kwh"],
                     "p10_kwh": by_month[row["month"]]["conservative_kwh"],
                     "p90_kwh": by_month[row["month"]]["optimistic_kwh"]} for row in result["monthly"]],
        "economics": calculate_finance(annual, capex, operating, finance, purpose),
        "stress": stress_cases(annual, capex, operating, finance, purpose, team_v8.low_case(v8)),
    }


def compare(runs):
    """{basis, mixed, results: {run id: 바뀐 값}, unmatched: {run id: 이유}}"""
    bases = {run["result"]["energy_basis"] for run in runs}
    results, unmatched = {}, {}
    if len(bases) == 1 and BASIS not in bases:
        return {"basis": bases.pop(), "mixed": False, "results": results, "unmatched": unmatched}
    for run in runs:
        try:
            results[run["id"]] = on_v8(run)
        except (ValueError, KeyError, TypeError) as error:
            unmatched[run["id"]] = str(error) if isinstance(error, ValueError) else "예전 형식의 결과라 다시 분석해야 합니다."
    return {"basis": BASIS, "mixed": len(bases) > 1, "results": results, "unmatched": unmatched}
