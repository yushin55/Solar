"""입력 검증 오류(pydantic, 기본 영어)를 화면에 보일 한국어 문장으로 바꾼다."""

LABELS = {
    "name": "이름", "description": "설명", "latitude": "위도", "longitude": "경도", "geometry": "부지 경계",
    "exclusions": "제외 구역", "grid_point": "연결 지점", "cable_distance_m": "연계거리", "water_depth_m": "수심",
    "water_level_m": "수위", "site_type": "설치장소 유형", "boundary_setback_m": "경계 이격", "terrain_slope_deg": "지형 경사도",
    "slope_limit_deg": "경사 제한", "roof_mount": "지붕 설치 방식", "roof_tilt_deg": "지붕 경사", "roof_azimuth_deg": "지붕 방위각",
    "roof_allowable_load_kg_m2": "지붕 허용하중", "roof_system_load_kg_m2": "설비 하중", "source": "출처",
    "structure_type": "구조물 형식", "tilt_mode": "경사각 방식", "tilt": "경사각", "azimuth": "방위각",
    "module_preset": "모듈", "module_model": "모듈명", "module_manufacturer": "모듈 제조사", "module_power_w": "모듈 출력",
    "module_width_m": "모듈 가로", "module_height_m": "모듈 세로", "module_price": "모듈 단가", "vmp_v": "모듈 최대전압 Vmp",
    "voc_v": "모듈 개방전압 Voc", "voltage_temp_coeff_pct": "전압 온도계수", "capacity_mode": "용량 산정 방식",
    "module_count": "모듈 수", "site_area_m2": "부지 면적", "target_capacity_kw": "목표 설비용량", "reserve_pct": "여유 면적",
    "area_use_pct": "면적 이용률", "array_rows": "어레이 단수", "row_spacing_m": "행간 이격", "inverter_model": "인버터",
    "gamma_pdc": "출력 온도계수", "inverter_efficiency": "인버터 효율", "system_loss_pct": "시스템 손실률",
    "shading_loss_pct": "음영 손실", "energy_basis": "발전량 모델", "float_per_kw": "부유체 단가", "mooring_per_kw": "계류장치 단가",
    "structure_per_kw": "구조물 단가", "electrical_per_kw": "전기공사 단가", "junction_box_unit": "접속반 단가",
    "cable_per_m": "케이블 단가", "civil": "토목공사비", "design_permitting": "설계·인허가비", "grid_connection": "계통연계비",
    "land_cost": "토지 매입비", "annual_rent": "연간 임대료", "annual_om_per_kw": "연간 유지관리비", "replacement_year": "인버터 교체 연차",
    "module_unit_price": "모듈 견적 단가", "inverter_unit_price": "인버터 견적 단가", "years": "사업기간", "discount_pct": "할인율",
    "degradation_pct": "연간 열화율", "sale_mode": "판매 방식", "fixed_price": "판매단가", "smp_price": "SMP", "rec_price": "REC 가격",
    "rec_weight": "REC 가중치", "curtailment_pct": "출력제한 가정", "self_use_kwh": "소내 소비전력량", "retail_price": "소내 전력 단가",
    "stress_pcts": "발전량 감소 점검", "loan_pct": "융자 비율", "loan_rate_pct": "융자 금리", "loan_years": "상환 기간",
    "grace_years": "거치 기간", "price_scenarios": "판매단가 시나리오", "capacity_kw": "설비용량", "question": "질문",
}


def _value(limit):
    try:
        return f"{int(limit):,}" if float(limit).is_integer() else f"{limit:g}"
    except (TypeError, ValueError):
        return str(limit)


def message(error):
    """항목 이름을 뺀 문장 하나."""
    kind, context = error.get("type", ""), error.get("ctx") or {}
    if kind in ("value_error", "assertion_error"):
        return str(error.get("msg", "")).split("error, ", 1)[-1]
    for key, text in (("greater_than_equal", "ge"), ("less_than_equal", "le"), ("greater_than", "gt"), ("less_than", "lt")):
        if kind == key:
            suffix = {"ge": "이상이어야 합니다", "le": "이하여야 합니다", "gt": "보다 커야 합니다", "lt": "보다 작아야 합니다"}[text]
            return f"{_value(context.get(text))}{'' if text in ('gt', 'lt') else ' '}{suffix}."
    if kind == "missing":
        return "필수 입력값입니다."
    if kind.startswith("int_"):
        return "정수로 입력하세요."
    if kind.startswith(("float_", "decimal_")) or kind == "finite_number":
        return "숫자로 입력하세요."
    if kind == "string_too_short":
        return "빈칸으로 둘 수 없습니다." if context.get("min_length", 1) <= 1 else f"{context['min_length']}자 이상 입력하세요."
    if kind == "string_too_long":
        return f"{_value(context.get('max_length'))}자 이하로 입력하세요."
    if kind == "too_long":
        return f"{_value(context.get('max_length'))}개 이하로 입력하세요."
    if kind == "too_short":
        return f"{_value(context.get('min_length'))}개 이상 입력하세요."
    if kind in ("literal_error", "enum"):
        return "선택할 수 있는 값이 아닙니다."
    if kind == "extra_forbidden":
        return "사용할 수 없는 항목입니다."
    if kind.startswith("json_"):
        return "요청 형식이 올바르지 않습니다."
    return "입력 형식이 올바르지 않습니다."


def korean(errors):
    """[{type, loc, msg}] — msg는 '판매단가: 0 이상이어야 합니다.'처럼 항목 이름을 앞에 붙인다."""
    rows = []
    for error in errors:
        loc = tuple(error.get("loc", ()))
        text = message(error)
        names = [part for part in loc if isinstance(part, str) and part not in ("body", "query", "path")]
        label = next((LABELS[part] for part in reversed(names) if part in LABELS), names[-1] if names else "")
        if label and error.get("type") not in ("value_error", "assertion_error"):
            text = f"{label}: {text}"
        rows.append({"type": error.get("type", ""), "loc": loc, "msg": text})
    return rows
