"""Collect candidate and design inputs for an attached document across chat turns."""
import re
import unicodedata

import httpx
from pydantic import Field

from . import chat_import, doc_conditions
from .geocoding import search_places


class DocumentRequest(chat_import.ApplyRow):
    filename: str = Field(default="", max_length=255)
    values: dict[str, str] = Field(default_factory=dict, max_length=len(chat_import.HEADINGS))
    question: str = Field(default="", max_length=2000)
    missing: list[str] = Field(default_factory=list, max_length=len(chat_import.HEADINGS))
    # JSON represents the map bounds as an array, even in strict requests.
    view: tuple[float, float, float, float] | None = Field(default=None, strict=False)


SIZE_INPUTS = {
    "target_capacity_kw": r"\s*(?:mwp?|kwp?)(?![a-z])",
    "module_count": r"\s*(?:장|매)(?=$|[^가-힣]|으로|로|을|이요|입니다)",
    "site_area_m2": r"\s*(?:m2|m²|㎡|ha(?![a-z])|평)",
}
POINT = re.compile(r"(?<![\d.])([+-]?\d{2}(?:\.\d+)?)\s*[,/]\s*([+-]?\d{3}(?:\.\d+)?)(?![\d.])")
TYPE_WORD = re.compile(r"(?<![가-힣a-z])(수상|지상|육상|건축물|건물|옥상|지붕|정수장|침전지)(?=$|[^가-힣]|형|용|으로|로|에|이요|입니다|태양광)")
TYPE_IN_NAME = (("침전지", "basin"), ("정수장", "plant"), ("저수지|댐|호수", "floating"),
                ("아파트|빌딩|타워|오피스텔|옥상|지붕", "building"))
LOCATION_PREFIX = re.compile(r"^(?:설치\s*)?(?:장소|위치|주소|소재지|후보지|부지)(?:의 주소|는|은|가|를)?(?=[:=\s]|$)\s*[:=]?\s*")
REFERENCE_PREFIX = re.compile(r"^(?:(?:이 |첨부한? |올린 )?(?:pdf|가이드라인|지침서|문서|조건서|조건)|이거|이걸|이걸로|이걸대로|이거대로|이것으로)(?:을 바탕으로|를 바탕으로|을 기준으로|를 기준으로| 기준으로| 바탕으로|에 따라|을|를|으로|로|대로)?\s+", re.I)
REQUEST_TAIL = re.compile(r"\s+(?:태양광\s+)?(?:발전량|사업성|경제성|예측|설치|분석|검토|적용|계산|진행)(?:\s|을|를|과|은|는|해|하|부터|까지|$).*")
REQUEST_ONLY = re.compile(r"^(?:이 조건|가이드라인|지침서|조건서|첨부 문서|분석|예측|계산|진행|사업성|경제성|수익성|발전량|태양광|설치해|적용해|해\s*줘|그대로|좋아요|좋습니다|추천|기본값|특정\s*장소|설비용량|설치용량|경사각|부지면적|모듈)(?:\b|을|를|으로|대로|해|고|과|은|는|이|가)")


def _place_query(question, explicit, expected):
    if not explicit and not expected:
        return None
    candidate = LOCATION_PREFIX.sub("", question) if explicit else REFERENCE_PREFIX.sub("", question)
    query = REQUEST_TAIL.split(candidate, 1)[0].strip()
    # '예당저수지에서 용량 1 MW' or '예당저수지에 해줘'.
    locative = re.search(r"(?:에서|에)\s+", query)
    if locative:
        query = query[:locative.start()]
    query = re.split(r"\s+(?:경사각|설비용량|설치용량|목표용량|부지면적|모듈|설치유형)(?=\s|:|은|는|을|를|\d)|[,;\n]", query, 1)[0]
    query = re.split(r"\s+[\d,.]+\s*(?:mwp?|kwp?)(?![a-z])", query, 1, flags=re.I)[0]
    query = re.sub(r"\s*(?:해\s*줘|해\s*주세요|입니다|이요)[.!?]*$", "", query).strip(" \"'“”.!?")
    if not locative and query != candidate.strip(" \"'“”.!?"):
        query = re.sub(r"(?:에서|으로|에|의)$", "", query)
    current_site = re.fullmatch(r"(?:선택한|고른|현재|이|해당|내)\s*(?:부지|후보지|장소)", query)
    if not 2 <= len(query) <= 120 or current_site or REQUEST_ONLY.match(query) or chat_import.normalized(query) in chat_import.SITE_ALIASES:
        return None
    return query


def read_answer(request):
    """Overlay stated values and accept unlabeled answers to the current questions."""
    values = dict(request.values)
    question = unicodedata.normalize("NFKC", request.question).strip()
    if not question:
        return values
    missing = set(request.missing)
    rows = doc_conditions._rule_sites(question)
    stated = {key: value for key, value in (rows[0][0] if rows else {}).items()
              if key not in {"name", "address", "site_type", "design_name", "module_model"}}
    for key, unit in SIZE_INPUTS.items():
        amount = re.search(doc_conditions._NUMBER + unit, question, re.I)
        if key not in stated and amount:
            stated[key] = doc_conditions._rule_value(key, amount.group())
    if not stated.keys() & {"tilt", "azimuth", "latitude", "longitude"}:
        angle = re.search(r"(?:^|[,;\n])\s*" + doc_conditions._NUMBER + r"\s*(?:°|도)(?!로명)", question)
        if angle:
            stated["tilt"] = angle.group(1)
    if "tilt" not in stated and re.search(r"(?:가이드라인|권장|추천|기본값)", question) and (
        re.search(r"경사각|설치각", question) or ("tilt" in missing and re.fullmatch(r"(?:가이드라인|권장|추천|기본값).{0,12}", question))
    ):
        stated["tilt"] = chat_import.GUIDELINE_TILT
    if site_type := TYPE_WORD.search(question):
        stated["site_type"] = chat_import.SITE_ALIASES[site_type.group(1)]
    elif chat_import.normalized(question) in chat_import.SITE_ALIASES:
        stated["site_type"] = chat_import.SITE_ALIASES[chat_import.normalized(question)]
    point = POINT.search(question)
    if point:
        stated.update(zip(("latitude", "longitude"), point.groups()))
    if not stated and len(missing) == 1:
        key = next(iter(missing))
        if key in doc_conditions.UNITS and re.match(doc_conditions._NUMBER, question):
            stated[key] = doc_conditions._rule_value(key, question)
    if stated.keys() & SIZE_INPUTS.keys():
        for key in SIZE_INPUTS:
            values.pop(key, None)

    explicit = bool(LOCATION_PREFIX.match(question)) and not any(key in stated for key in ("latitude", "longitude"))
    has_point = values.get("latitude") and values.get("longitude")
    expects_place = not request.candidate_id and not has_point and (not missing or "location" in missing)
    # A reply consisting solely of conditions is never sent to the place search.
    has_place_words = bool(re.search(r"(?:에서|에)\s+|아파트|저수지|정수장|빌딩|학교|\S+(?:로|길)\s+\d", question))
    if not point and (explicit or has_place_words or (expects_place and not stated)):
        if query := _place_query(question, explicit, expects_place or has_place_words):
            for key in ("name", "address", "latitude", "longitude"):
                values.pop(key, None)
            values["address"] = query
    if "site_type" not in values and "site_type" not in stated:
        name = values.get("name", "") + " " + values.get("address", "")
        for hint, kind in TYPE_IN_NAME:
            if re.search(hint, name):
                stated["site_type"] = kind
                break
    return {**values, **stated}


def places_for(values, view):
    query = values.get("address") or values.get("name")
    if not query:
        return []
    try:
        return [place for place in search_places(query, view)["results"] if place["kind"] == "place"
                and 33 <= place["latitude"] <= 39 and 124 <= place["longitude"] <= 132]
    except (ValueError, httpx.HTTPError):
        return []
