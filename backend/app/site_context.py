"""챗봇이 '지금 화면에 열린 후보지'를 알도록 저장된 자료를 짧은 문장으로 정리한다.

위험 질문은 언어 모델 없이 저장된 분석 결과와 입지 1차 판정만으로 답한다.
"""

import asyncio
import logging
import re

from . import comparison, siting_review, team_v8
from .engine.analysis import cost_gaps

logger = logging.getLogger(__name__)
TYPES = {"floating": "수상", "land": "지상", "building": "건축물(지붕)", "plant": "기존 발전소"}
BASIS = {"v8": "팀 v8 예측식", "team": "팀 v1 산식", "calibrated": "운영실적 보정 모델", "physics": "물리 모델"}
RISK = re.compile(r"위험|리스크|문제점|문제\s*(?:가|는|될|있|없)|주의\s*(?:할|점|사항)|단점|걸림돌|취약")
RUN_ANALYSIS = re.compile(r"(?:분석|예측|계산)\s*(?:을|를)?\s*(?:해|하고|부탁)")
CURRENT = re.compile(r"(?:^|\s)(?:이|현재|지금|선택한|고른|열린|화면의?|해당|내)\s+\S*(?:후보지|부지|위치|곳|장소|저수지|건물|지붕|땅)|여기")
GENERIC = {"저수지", "호수", "댐", "건물", "아파트", "학교", "공장", "주차장", "병원", "센터", "빌딩"}
REVIEW_TIMEOUT = 20


def _norm(text):
    return re.sub(r"[\W_]+", "", text).casefold()


def won(value):
    if value is None:
        return "산정 불가"
    sign, value = "-" if value < 0 else "", abs(value)
    return f"{sign}{value / 1e8:,.1f}억 원" if value >= 1e8 else f"{sign}{value / 1e4:,.0f}만 원"


def load(repo, candidate_id="", design_id="", site=None):
    """현재 후보지 자료. 열린 후보지가 없으면 None."""
    if site:
        return {"name": site["name"], "site_type": site["site_type"], "target": site, "result": None, "newer": False}
    candidate = repo.get("candidates", candidate_id) if repo and candidate_id else None
    if not candidate:
        return None
    designs = {row["id"]: row for row in repo.list_meta("designs", candidate_id=candidate_id)}
    chosen = [design_id] if design_id in designs else list(designs)
    runs = [row for key in chosen for row in repo.list_meta("runs", design_id=key) if row.get("status") == "completed"]
    latest = max(runs, key=lambda row: row["created_at"], default=None)
    run = repo.get("runs", latest["id"]) if latest else None
    changed = max([candidate.get("updated_at") or ""] + ([designs[latest["design_id"]].get("updated_at") or ""] if latest else []))
    return {"name": candidate["name"], "site_type": candidate.get("site_type", "floating"), "target": candidate,
            "result": run and run["result"], "run": run, "costs": run and run["snapshot"]["design"].get("costs") or {},
            "design": run and run["snapshot"]["design"]["name"], "newer": bool(latest) and changed > latest["created_at"]}


def is_current(question, site, named=None):
    """질문이 화면에 열린 후보지를 가리키는가. ``named``는 질문에서 뽑은 장소 이름."""
    if not site:
        return False
    if named and named not in GENERIC:
        return _norm(named) in _norm(site["name"]) or bool(CURRENT.search(question))
    return True


def result_lines(site):
    result = site.get("result")
    if not result:
        return ["아직 완료된 분석이 없습니다."]
    economics = result["economics"]
    lines = [f"설계안 ‘{site['design']}’ · 설비용량 {result['capacity_dc_kw']:,.1f} kW",
             f"연간 예상 발전량 {result['annual_kwh'] / 1000:,.1f} MWh ({BASIS.get(result['energy_basis'], result['energy_basis'])})",
             f"B/C {economics['bc']:.2f} · NPV {won(economics['npv'])} · 초기 투자비 {won(economics['capex'])}"]
    if economics.get("required_price_per_kwh") is not None:
        lines.append(f"손익분기 판매단가 {economics['required_price_per_kwh']:,.1f}원/kWh"
                     f" (적용 단가 {economics.get('effective_price_per_kwh') or 0:,.1f}원/kWh)")
    if site["newer"]:
        lines.append("이 분석 뒤에 후보지나 설계 조건이 바뀌었습니다.")
    return lines


def facts(site):
    """언어 모델에 넘기는 요약. 좌표·주소·경계는 넣지 않는다."""
    return "\n".join([f"후보지 이름: {site['name']}", f"유형: {TYPES.get(site['site_type'], site['site_type'])}", *result_lines(site)])


def business_risks(site):
    result = site.get("result")
    if not result:
        return ["아직 완료된 분석이 없어 사업성 위험은 계산하지 못했습니다. 2단계에서 ‘저장하고 분석’을 눌러 주세요."]
    economics, rows = result["economics"], []
    bc = economics["bc"]
    needed, price = economics.get("required_price_per_kwh"), economics.get("effective_price_per_kwh")
    if bc < 1:
        rows.append(f"B/C {bc:.2f} — 1보다 낮아 현재 조건에서는 비용을 회수하지 못합니다."
                    + (f" 판매단가가 {needed:,.0f}원/kWh는 되어야 합니다(현재 {price:,.0f}원)." if needed and price else ""))
    else:
        rows.append(f"B/C {bc:.2f} — 1 이상이지만 여유는 {(bc - 1) * 100:.0f}%입니다.")
    if result["energy_basis"] == "physics" and site.get("run"):
        try:
            aligned = comparison.on_v8(site["run"])["economics"]["bc"]
            rows.append(f"발전량을 물리 모델로 계산한 결과입니다. 기본 모델인 팀 v8 예측식으로 맞추면 B/C는 {aligned:.2f}입니다.")
        except (ValueError, KeyError, TypeError):
            pass  # 관측 자료가 없거나 예전 형식이면 안내를 생략한다
    stress = result.get("stress") or []
    if stress:
        low = min(stress, key=lambda row: row["bc"])
        rows.append(f"발전량이 {low['label'].replace('발전량 ', '')} 수준이면 B/C는 {low['bc']:.2f}입니다.")
    if result["energy_basis"] == "v8" and result.get("team_v8"):
        v8 = team_v8.with_model_error(result["team_v8"])
        if v8["annual_conservative_kwh"] is not None:
            rows.append(f"발전량 예측 오차: 보수적(P90)으로 보면 연 {v8['annual_conservative_kwh'] / 1000:,.0f} MWh"
                        f"(중심값 {v8['annual_kwh'] / 1000:,.0f} MWh)입니다.")
    rows += cost_gaps(site["costs"], site["site_type"] == "floating", site["site_type"] == "plant")
    if site["newer"]:
        rows.append("이 분석 뒤에 조건이 바뀌었으니 2단계에서 다시 분석하세요.")
    return rows


async def regulation_risks(site):
    if site["site_type"] == "plant":
        return ["이미 운영 중인 발전소라 입지 판정 대상이 아닙니다."]
    target = {key: site["target"].get(key) for key in ("latitude", "longitude", "geometry", "water_depth_m")}
    capacity = (site.get("result") or {}).get("capacity_dc_kw")
    try:
        review = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(
            None, siting_review.review, target, site["site_type"], capacity), REVIEW_TIMEOUT)
    except Exception as error:  # 외부 지도 서비스 실패·시간 초과: 판정하지 못했다고 그대로 알린다
        logger.warning("Chat siting review failed (%s)", type(error).__name__)
        return ["입지 규제 판정을 지금 불러오지 못했습니다. 1단계 ‘규제요인’에서 다시 확인하세요."]
    rows = [f"종합: {review['overall_label']}"]
    found = sorted((row for row in review["items"] if row["result"] in ("BLOCK", "COND", "CONSULT", "CHECK")),
                   key=lambda row: -siting_review.RANK[row["result"]])
    for row in found[:4]:
        reason = re.split(r"(?<=다)\. ", row["reason"])[0].rstrip(".")
        rows.append(f"{row['name']} — {row['label']}: {reason}.")
    unknown = [row["name"] for row in review["items"] if row["result"] == "UNJUDGED"]
    if unknown:
        rows.append(f"확인하지 못한 항목: {', '.join(unknown)}. 토지이음의 토지이용계획확인서와 시·군 사전협의로 확인하세요.")
    return rows


async def risk_answer(site):
    regulation = await regulation_risks(site)
    bullets = lambda rows: "\n".join(f"• {row}" for row in rows)  # noqa: E731
    return (f"지금 열린 후보지 ‘{site['name']}’({TYPES.get(site['site_type'], site['site_type'])})에서 확인된 위험입니다.\n\n"
            f"[입지 규제 · 1차 검토]\n{bullets(regulation)}\n\n[사업성]\n{bullets(business_risks(site))}")
