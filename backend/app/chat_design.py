"""Design conditions the chatbot sets: recommended values for the selected site, plus any the user asked for."""
from typing import Literal

from pydantic import Field, ValidationError

from .input_errors import korean
from .chat_import import HEADINGS, SITE_TYPES, parse_cell
from .engine import guideline, siting
from .engine.analysis import _layout, capacity_plan
from .legacy_data import readable
from .schemas import DesignCreate, StrictModel, defaults

DESIGN_KEYS = ("target_capacity_kw", "module_power_w", "module_count", "site_area_m2", "tilt", "azimuth",
               "shading_loss_pct", "fixed_price", "discount_pct", "years")
DIRECTIONS = {90: "동", 135: "남동", 180: "정남", 225: "남서", 270: "서"}
# Same share of the boundary as a site picked on the map (App.prepareMappedSite).
AREA_USE = {"floating": 10}


class DesignRequest(StrictModel):
    candidate_id: str = Field(min_length=1, max_length=100)
    design_id: str = Field(default="", max_length=100)
    mode: Literal["recommend", "change"] = "recommend"
    values: dict[str, str] = Field(default_factory=dict, max_length=len(DESIGN_KEYS))


def _values(raw):
    values = {}
    for key, text in raw.items():
        if key not in DESIGN_KEYS:
            raise ValueError("설계 조건으로 바꿀 수 없는 항목입니다.")
        if text.strip():
            try:
                values[key] = parse_cell(key, text.strip())
            except ValueError as error:
                raise ValueError(f"{HEADINGS[key][0]}: {error}") from error
    return values


def build(repo, project_id, payload):
    """Return (design, summary lines). Nothing is saved here."""
    site = next((c for c in repo.list("candidates") if c["id"] == payload.candidate_id and c["project_id"] == project_id), None)
    if not site:
        raise ValueError("설계를 적용할 후보지를 찾을 수 없습니다. 1단계 지도에서 부지를 고른 뒤 다시 요청하세요.")
    candidate = readable("candidates", site)
    values = _values(payload.values)
    kind = candidate["site_type"]
    settings = defaults(kind)
    base = None
    if payload.mode == "change" and payload.design_id:
        base = next((readable("designs", d) for d in repo.list("designs")
                     if d["id"] == payload.design_id and d["candidate_id"] == candidate["id"]), None)
    eq = settings["equipment"]
    if base:
        for group in settings:
            settings[group].update(base[group])
    else:
        if kind == "building":
            settings["costs"]["civil"] = 0
        eq.update(tilt_mode="guideline", azimuth=180, shading_loss_pct=0, structure_type="fixed")
        if candidate.get("geometry"):
            eq.update(capacity_mode="area", area_use_pct=AREA_USE.get(kind, 65))
        else:
            eq.update(capacity_mode="capacity", target_capacity_kw=100 if kind == "building" else 1000)
    for field, value in values.items():
        (eq if field in eq else settings["finance"])[field] = value
    if "fixed_price" in values:
        settings["finance"]["sale_mode"] = "fixed"
    if "tilt" in values:
        eq["tilt_mode"] = "manual"
    if "module_power_w" in values:
        eq.update(module_preset="custom", module_model=f"요청 {values['module_power_w']:g} W 모듈",
                  module_manufacturer="", module_source="챗봇 요청 · 크기·전압 등은 기본 모듈 값",
                  module_price=values["module_power_w"] * (500 if kind == "floating" else 480))
    for field, mode in (("target_capacity_kw", "capacity"), ("module_count", "count"), ("site_area_m2", "site_area")):
        if field in values:
            eq["capacity_mode"] = mode
            break

    factors = guideline.site_factors(candidate["latitude"], candidate["longitude"])
    resolved, pitch, warnings = siting.resolve(candidate, eq, factors)
    _, maximum = _layout(candidate, resolved, pitch) if eq["capacity_mode"] == "area" else (None, None)
    if eq["capacity_mode"] == "area" and not maximum:
        # The boundary is too small for the guideline spacing: fall back to a stated capacity.
        eq.update(capacity_mode="capacity", target_capacity_kw=100 if kind == "building" else 1000)
    plan = capacity_plan(resolved | {"capacity_mode": eq["capacity_mode"], "target_capacity_kw": eq["target_capacity_kw"]},
                         pitch, maximum)
    name = "챗봇 추천안" if payload.mode == "recommend" else "챗봇 수정안"
    try:
        design = DesignCreate(name=name, candidate_id=candidate["id"], **settings).model_dump()
    except ValidationError as error:
        raise ValueError("요청한 값으로 설계를 만들 수 없습니다: " + " ".join(e["msg"] for e in korean(error.errors()))[:300]) from error

    asked = set(values)
    tag = lambda key, reason: " (요청값)" if key in asked else f" ({reason})" if reason else ""  # noqa: E731
    if plan["mode"] == "area":
        size = (f"경계 안에 가이드라인 이격으로 놓을 수 있는 {maximum:,}장의 {eq['area_use_pct']:g}%를 쓰는 기준"
                f" → 모듈 {plan['requested_modules']:,}장, 약 {plan['requested_dc_kw']:,.1f} kW")
    elif plan["mode"] == "capacity":
        reason = "" if "target_capacity_kw" in asked else (" · 부지 경계가 없어 기본 규모를 썼으니 경계를 그리면 면적에 맞춰집니다"
                                                            if not candidate.get("geometry") else " · 경계가 작아 기본 규모를 씀")
        size = f"목표 설비용량 {eq['target_capacity_kw']:,g} kW → 모듈 {plan['requested_modules']:,}장{tag('target_capacity_kw', '')}{reason}"
    elif plan["mode"] == "count":
        size = f"모듈 {plan['requested_modules']:,}장, 약 {plan['requested_dc_kw']:,.1f} kW (요청값)"
    else:
        size = f"부지 면적 {eq['site_area_m2']:,g} ㎡ → 모듈 {plan['requested_modules']:,}장, 약 {plan['requested_dc_kw']:,.1f} kW (요청값)"
    tilt = resolved["tilt"]
    if "tilt" in asked:
        tilt_reason = "요청값"
    elif eq["tilt_mode"] == "manual":
        tilt_reason = "현재 설계값"
    elif resolved.get("tilt_mode") == "manual":
        tilt_reason = "지붕 밀착형이라 지붕 경사를 따름"
    else:
        tilt_reason = factors["tilt_basis"]
    azimuth = resolved["azimuth"]
    finance = settings["finance"]
    lines = [
        f"후보지: {candidate['name']} ({SITE_TYPES.get(kind, kind)})",
        f"모듈: {resolved['module_model']} · {resolved['module_power_w']:g} W{tag('module_power_w', '' if base else '설치 유형별 기본 모듈')}",
        f"규모: {size}",
        f"경사각 {tilt:g}° ({tilt_reason}) · 방위각 {azimuth:g}°"
        f"{' ' + DIRECTIONS[int(azimuth)] if azimuth in DIRECTIONS else ''}{tag('azimuth', '' if base else '발전량이 가장 많은 정남향')}",
        f"음영 손실 {eq['shading_loss_pct']:g}%{tag('shading_loss_pct', '')} · 시스템 손실 {eq['system_loss_pct']:g}%",
        f"판매단가 {finance['fixed_price']:g}원/kWh{tag('fixed_price', '')} · 사업기간 {finance['years']}년{tag('years', '')}"
        f" · 할인율 {finance['discount_pct']:g}%{tag('discount_pct', '')}",
        *warnings,
    ]
    return design, lines
