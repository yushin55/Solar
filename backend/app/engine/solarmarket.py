"""Public Solarmarket design data and matched product-page specifications."""

import json
import re
from pathlib import Path

SITE = "https://www.solarmarket.co.kr"
CATALOG_URL = f"{SITE}/tools/string-design/"
DATA = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
UPDATED = DATA["updated"]
REFERENCES = DATA["references"]


def _id(row):
    brand = row["page"].strip("/").rsplit("/", 1)[-1]
    model = re.sub(r"[^a-z0-9]+", "_", row["model"].lower()).strip("_")
    return f"solarmarket_{brand.replace('-', '_')}_{model}"


def _source(row):
    return {
        "catalog_updated": UPDATED,
        "availability": row["status"],
        "source": f"쏠라마켓 · {row['src']}",
        "source_url": SITE + row["page"],
        "documents": row.get("documents", []),
        "image": row["image"],
    }


def module(row):
    length, width, thickness = row["dimensions_mm"]
    bnpi = row.get("bnpi") or {}
    # An identical module's STC current is used if no separate BNPI test value exists.
    return {
        **_source(row),
        "catalog_provider": "solarmarket",
        "manufacturer": row["brand"],
        "label": row["model"],
        "series": row["model"],
        "module_power_w": row["pmax"],
        "module_width_m": width / 1000,
        "module_height_m": length / 1000,
        "thickness_mm": thickness,
        "weight_kg": row["weight_kg"],
        "module_price": row["pmax"] * 500,
        "price_basis": "가이드라인 표 3-9의 500원/W 환산 가정 · 공급가 미공개",
        "price_source": "가이드라인 표 3-9의 500원/W 환산 가정 · 공급가 미공개",
        "vmp_v": row["vmp"], "voc_v": row["voc"],
        "imp_a": row["imp"], "isc_a": row["isc"],
        "voltage_temp_coeff_pct": row["tVoc"],
        "vmp_temp_coeff_pct": row["tVmp"] if row["tVmp"] is not None else round(row["tPmax"] - row["tIsc"], 5),
        "vmp_temp_coeff_estimated": row["tVmp"] is None,
        "isc_temp_coeff_pct": row["tIsc"],
        "gamma_pdc": row["tPmax"] / 100,
        "estimated_temperature_coefficients": row.get("tcEst", []),
        "efficiency_pct": round(row["pmax"] / (length * width / 1e3) * 100, 2),
        "max_system_voltage_v": row["vsys"],
        "max_series_fuse_a": row["fuse"],
        "bifacial": row["bifacial"],
        "bnpi_power_w": bnpi.get("pmax") if row["bifacial"] else None,
        "bnpi_voc_v": bnpi.get("voc") if row["bifacial"] else None,
        "bnpi_vmp_v": bnpi.get("vmp") if row["bifacial"] else None,
        "bnpi_isc_a": bnpi.get("isc") if row["bifacial"] else None,
        "bnpi_imp_a": bnpi.get("imp") if row["bifacial"] else None,
        "bnpi_basis": bnpi.get("cond") if row["bifacial"] else None,
        "warranty": row["warranty"],
        "performance_warranty": row["performance_warranty"],
        "warranty_terms": row["warranty_terms"],
        "carbon_grade": row["grade"],
        "load_rating": row["load"],
        "catalog_use": row["use"],
        "floating": "unconfirmed",
        "floating_note": "제조사에 수상 설치 조건과 인증서 적용 범위를 확인하세요.",
        "missing_electrical": [],
    }


def inverter(row):
    kw = row["pac"]
    # Interpolate the guideline's installed-size reference points for early estimates.
    if kw <= 100:
        unit_cost = kw * 150000
    elif kw <= 500:
        unit_cost = 15e6 + (kw - 100) * 62500
    elif kw <= 1000:
        unit_cost = 40e6 + (kw - 500) * 48000
    else:
        unit_cost = kw * 64000
    ports = row.get("strMap") or [row["strPerMppt"]] * row["nMppt"]
    channels = row.get("strTotal") or (sum(ports) if all(p is not None for p in ports) else None)
    return {
        **_source(row),
        "catalog_provider": "solarmarket",
        "manufacturer": row["brand"], "model": row["model"], "kw": kw,
        "unit_cost": round(unit_cost),
        "price_basis": "가이드라인 표 3-12 용량별 구매비 환산 가정 · 공급가 미공개",
        "mppt": row["nMppt"], "channels": channels,
        "strings_per_mppt": ports,
        "requires_combiner": row.get("central", False),
        "mppt_min_v": row["vmpMin"], "mppt_max_v": row["vmpMax"], "max_dc_voltage_v": row["vdcMax"],
        "startup_voltage_v": row["vStart"], "nominal_dc_voltage_v": row.get("nominal_dc_voltage_v"),
        "max_input_current_a": row["iMppt"], "max_short_circuit_current_a": row["iscMppt"],
        "max_pv_capacity_kwp": row["pdcMax"], "fuse_a": row["fuse"], "fuse_options_a": row["fuses"],
        "max_efficiency_pct": row.get("max_efficiency_pct"), "euro_efficiency_pct": row.get("euro_efficiency_pct"),
        **{key: row[key] for key in ("warranty", "protection", "ac_rating", "size_mm", "weight_label",
                                    "operating_temp_c", "manufacturer_datasheet") if key in row},
    }


MODULE_ALIAS = "senergy_sl85_66hdx_730u"
INVERTER_ALIAS = "dass_dsp_33125kshk_nj1"
MODULES = {(_id(row) if row["model"] != "SL85-66HDX-730U" else MODULE_ALIAS): module(row)
           for row in DATA["modules"]}
INVERTERS = {(_id(row) if row["model"] != "DASS 125i · NJ1" else INVERTER_ALIAS): inverter(row)
             for row in DATA["inverters"]}
